"""Manual calls to owner-configured local MCP tools."""
import json
from time import monotonic
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Depends, Request
from pydantic import Field, JsonValue, TypeAdapter, ValidationError

from app.core.security import authenticate
from app.modules.records.repository import RecordError
from app.modules.work.schema import Input

router = APIRouter(prefix="/api/v1/mcp", tags=["Outside tools"], dependencies=[Depends(authenticate)])
PROTOCOL = "2025-06-18"
MAX_RESPONSE = 64 * 1024


class Server(Input):
    name: str = Field(min_length=1, max_length=80)
    url: str = Field(min_length=1, max_length=500)
    tools: list[str] = Field(min_length=1, max_length=30)


class Call(Input):
    name: str = Field(min_length=1, max_length=128)
    arguments: dict[str, JsonValue] = Field(default_factory=dict, max_length=40)


def configured(request):
    try:
        configs = TypeAdapter(dict[str, Server]).validate_json(request.app.state.mcp_config)
        for item in configs.values():
            url = urlsplit(item.url)
            if (url.scheme != "http" or url.hostname not in {"127.0.0.1", "::1"}
                    or not url.port or url.username or url.password or url.query or url.fragment):
                raise ValueError
    except (ValidationError, ValueError):
        raise RecordError(422, "Configure MCP with loopback HTTP URLs and explicit tool names.") from None
    return configs


def exchange(client, url, message, headers, request_id=None):
    deadline = monotonic() + 10
    with client.stream("POST", url, headers=headers, json={"jsonrpc": "2.0", **message}) as response:
        response.raise_for_status()
        if request_id is None:
            return {}, response.headers
        payload = bytearray()
        received = 0
        for chunk in response.iter_bytes():
            received += len(chunk)
            payload.extend(chunk)
            if received > MAX_RESPONSE or monotonic() > deadline:
                raise ValueError("MCP response exceeds the allowed size or duration.")
            if "text/event-stream" in response.headers.get("content-type", ""):
                events = bytes(payload).replace(b"\r\n", b"\n").split(b"\n\n")
                for event in events[:-1]:
                    data = b"\n".join(line[5:].strip() for line in event.splitlines() if line.startswith(b"data:"))
                    if data:
                        parsed = json.loads(data)
                        if isinstance(parsed, dict) and parsed.get("id") == request_id:
                            return rpc_result(parsed, request_id), response.headers
                payload = bytearray(events[-1])
        return rpc_result(json.loads(payload), request_id), response.headers


def rpc_result(payload, request_id):
    if not isinstance(payload, dict) or payload.get("id") != request_id or not isinstance(payload.get("result"), dict):
        raise ValueError("MCP did not return the expected response.")
    return payload["result"]


def ask_server(server, method, params=None, *, transport=None):
    headers = {"Accept": "application/json, text/event-stream"}
    try:
        with httpx.Client(timeout=httpx.Timeout(5), trust_env=False, follow_redirects=False, transport=transport) as client:
            hello, response_headers = exchange(client, server.url, {"id": 1, "method": "initialize", "params": {
                "protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": {"name": "Lumi", "version": "1"},
            }}, headers, 1)
            version = hello.get("protocolVersion")
            if version not in {PROTOCOL, "2025-03-26", "2025-11-25"} or "tools" not in hello.get("capabilities", {}):
                raise ValueError("MCP tool protocol is unavailable.")
            headers["MCP-Protocol-Version"] = version
            session = response_headers.get("mcp-session-id")
            if session:
                headers["Mcp-Session-Id"] = session
            exchange(client, server.url, {"method": "notifications/initialized"}, headers)
            result, _ = exchange(client, server.url, {"id": 2, "method": method, "params": params or {}}, headers, 2)
            if result.get("isError"):
                raise ValueError("MCP reported a tool error.")
            return result
    except (httpx.HTTPError, ValueError, TypeError):
        raise RecordError(502, "The configured MCP server could not complete the request.") from None


def authority(request, server_id):
    entry = configured(request).get(server_id)
    if not entry:
        raise RecordError(404, "MCP server is not configured.")
    return entry


@router.get("")
def list_servers(request: Request):
    return [{"id": key, "name": item.name, "tools": item.tools} for key, item in configured(request).items()]


@router.post("/{server_id}/discover")
def discover(request: Request, server_id: str):
    entry = authority(request, server_id)
    request.app.state.safety.guard("general", "external_tool", log_allowed=False)
    response = ask_server(entry, "tools/list")
    tools = response.get("tools", [])
    if not isinstance(tools, list):
        raise RecordError(502, "The configured MCP server returned an invalid tool list.")
    return [{"name": item["name"], "description": str(item.get("description", ""))[:4000],
             "input_schema": item.get("inputSchema", {})}
            for item in tools if isinstance(item, dict) and item.get("name") in entry.tools]


@router.post("/{server_id}/call")
def call(request: Request, server_id: str, body: Call):
    entry = authority(request, server_id)
    if body.name not in entry.tools:
        raise RecordError(403, "This tool is not authorized for the configured server.")
    if len(json.dumps(body.arguments)) > 8000:
        raise RecordError(422, "Tool arguments are too large.")
    state = request.app.state
    with state.safety.lock, state.settings.lock:
        if state.settings.active["dry_run_default"]:
            raise RecordError(409, "Dry run is on. No external tool call was sent.")
        with state.work.engine.connect() as connection:
            policy, _ = state.safety.state(connection)
            decision, reason = state.safety.decision(connection, policy, "general", "external_tool")
        if decision == "deny":
            raise RecordError(403, reason)
        try:
            result = ask_server(entry, "tools/call", {"name": body.name, "arguments": body.arguments})
        except RecordError:
            state.safety.log("general", "external_tool", "failed", "An approved MCP call failed.")
            raise
        state.safety.log("general", "external_tool", "applied", "User invoked an allowlisted MCP tool.")
    return {"result": result}
