import json
from datetime import datetime, timezone
from uuid import uuid4
import httpx

from fastapi.testclient import TestClient

from app.main import create_app
from app.modules.automation import mcp_tools
from app.modules.automation.mail import process_mail
from app.modules.automation.model import runs
from app.modules.automation.schema import Definition
from app.modules.automation.workflows import expire_reviews, review_message, scheduled_occurrence, start_due_workflows
from sqlalchemy import select, update
import re


def test_weekly_schedule_keeps_local_time_across_dst():
    definition = Definition.model_validate({
        "name": "Friday recap", "steps": [{"id": str(uuid4()), "kind": "weekly_summary"}],
        "schedule_at": "2025-03-07T16:00:00-05:00", "repeat": "weekly", "timezone": "America/New_York",
    })
    assert scheduled_occurrence(definition, datetime(2025, 3, 14, 19, 59, tzinfo=timezone.utc)).startswith("2025-03-07T21:00:00")
    assert scheduled_occurrence(definition, datetime(2025, 3, 14, 20, 0, tzinfo=timezone.utc)).startswith("2025-03-14T20:00:00")


def test_plugin_email_delivery_and_alternate_review(tmp_path, monkeypatch):
    token = "isolated-workflow-mail-test-token"
    app = create_app({"LOCAL_API_TOKEN": token, "DATA_FOLDER": str(tmp_path / "workspace"),
                      "LUMI_SMTP_HOST": "smtp.example.test", "LUMI_SMTP_FROM": "owner@example.test"},
                     tmp_path / "settings.json")
    with TestClient(app) as client:
        sent = []
        monkeypatch.setattr(app.state.mailer, "send", lambda *args: sent.append(args))
        session = client.post("/api/session", headers={"Authorization": f"Bearer {token}"}).json()["token"]
        client.headers["Authorization"] = f"Bearer {session}"
        assert client.patch("/api/settings", json={"values": {"dry_run_default": False}}).status_code == 200
        path = "/api/v1/workflows/" + str(uuid4())

        def step(kind, **fields):
            return {"id": str(uuid4()), "kind": kind, **fields}

        plugin = step("plugin", variable="processed", value="  summary  ",
                      program=json.dumps({"steps": [{"op": "trim"}, {"op": "upper"}]}))
        definition = {"name": "Mail review", "version": 0, "steps": [
            plugin, step("approval", alternate_reviewer="alternate@example.test"),
            step("email_draft", value="${processed}", recipient="recipient@example.test"),
        ]}
        invalid = {**definition, "steps": [{**plugin, "program": '{"steps":[{"op":"exec"}]}'}]}
        assert client.patch(path, json=invalid).status_code == 422
        assert client.patch(path, json=definition).status_code == 200
        simulate = client.post(path + "/runs", json={"id": str(uuid4()), "version": 1, "mode": "simulate"}).json()
        assert simulate["result"]["variables"]["processed"] == "SUMMARY"
        run = client.post(path + "/runs", json={"id": str(uuid4()), "version": 1, "mode": "run"}).json()
        assert run["result"]["status"] == "pending"
        assert sent == []
        with app.state.work.write() as connection:
            where = runs.c.id == run["id"]
            result = connection.scalar(select(runs.c.result).where(where))
            result["expires_at"] = "2020-01-01T00:00:00+00:00"
            connection.execute(update(runs).where(where).values(result=result))
        expire_reviews(app.state)
        process_mail(app.state, review_message)
        assert len(sent) == 1 and sent[0][0] == "alternate@example.test"
        code = re.search(r"Review code: ([a-f0-9]{32})", sent[0][2]).group(1)
        preview_url, decide_url = ("/api/v1/workflow-review/" + suffix for suffix in ("preview", "decide"))
        body = {"run_id": run["id"], "code": code}
        assert client.post(preview_url, json={**body, "run_id": str(uuid4())}).status_code == 404
        assert client.post(preview_url, json=body).json()["emails"][0]["body"] == "SUMMARY"
        assert client.post(decide_url, json={**body, "decision": "approve"}).json()["status"] == "applied"
        assert client.post(decide_url, json={**body, "decision": "approve"}).status_code == 404
        process_mail(app.state, review_message)
        process_mail(app.state, review_message)
        assert sent[1:] == [("recipient@example.test", "Weekly recap", "SUMMARY")]
        assert all(item["status"] == "sent" for item in client.get(path + "/runs").json()[0]["result"]["deliveries"])


def test_mcp_manual_allowlist_dry_run_and_rules(tmp_path, monkeypatch):
    token = "isolated-mcp-local-test-token"
    env = {"LOCAL_API_TOKEN": token, "DATA_FOLDER": str(tmp_path / "workspace"), "LUMI_MCP_SERVERS": json.dumps({
        "local": {"name": "Test tools", "url": "http://127.0.0.1:8765/mcp", "tools": ["lookup"]},
    })}
    calls = []

    def fake_server(server, method, params=None):
        calls.append((method, params))
        if method == "tools/list":
            return {"tools": [{"name": "lookup", "description": "Look up a fixture"}, {"name": "other"}]}
        return {"content": [{"type": "text", "text": "fixture result"}]}

    monkeypatch.setattr(mcp_tools, "ask_server", fake_server)
    with TestClient(create_app(env, tmp_path / "settings.json")) as client:
        session = client.post("/api/session", headers={"Authorization": f"Bearer {token}"}).json()["token"]
        client.headers["Authorization"] = f"Bearer {session}"
        assert client.post("/api/v1/mcp/local/discover").json()[0]["name"] == "lookup"
        endpoint = "/api/v1/mcp/local/call"
        assert client.post(endpoint, json={"name": "other"}).status_code == 403
        client.patch("/api/settings", json={"values": {"dry_run_default": True}})
        assert client.post(endpoint, json={"name": "lookup"}).status_code == 409
        assert len(calls) == 1
        client.patch("/api/settings", json={"values": {"dry_run_default": False}})
        assert client.post(endpoint, json={"name": "lookup"}).json()["result"]["content"][0]["text"] == "fixture result"
        policy = client.get("/api/v1/safety/rules").json()
        rules = [{"assistant": "general", "actions": {"external_tool": "deny"}}]
        assert client.patch("/api/v1/safety/rules/permissions", json={"version": policy["version"], "rules": rules}).status_code == 200
        assert client.post(endpoint, json={"name": "lookup"}).status_code == 403
        assert len(calls) == 2


def test_mcp_http_session_and_event_stream():
    messages = []

    def responder(request):
        message = json.loads(request.content)
        messages.append(message["method"])
        if message["method"] == "initialize":
            return httpx.Response(200, headers={"Mcp-Session-Id": "fixture-session"}, json={
                "jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": mcp_tools.PROTOCOL, "capabilities": {"tools": {}}},
            })
        assert request.headers["Mcp-Session-Id"] == "fixture-session"
        assert request.headers["MCP-Protocol-Version"] == mcp_tools.PROTOCOL
        if message["method"] == "notifications/initialized":
            return httpx.Response(202)
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text=(
            'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"lookup"}]}}\n\n'
        ))

    server = mcp_tools.Server(name="Fixture", url="http://127.0.0.1:8765/mcp", tools=["lookup"])
    assert mcp_tools.ask_server(server, "tools/list", transport=httpx.MockTransport(responder))["tools"] == [{"name": "lookup"}]
    assert messages == ["initialize", "notifications/initialized", "tools/list"]


def test_routing_workflow_approval_and_atomic_failure(tmp_path):
    token = "isolated-m9-local-test-credential"
    env = {"LOCAL_API_TOKEN": token, "DATA_FOLDER": str(tmp_path / "workspace")}
    with TestClient(create_app(env, tmp_path / "settings.json")) as client:
        route = "/api/v1/ask/route"
        assert client.post(route, json={"message": "hello"}).status_code == 401
        session = client.post("/api/session", headers={"Authorization": f"Bearer {token}"}).json()["token"]
        client.headers["Authorization"] = f"Bearer {session}"
        message = "Schedule an event and create a task"
        assert [choice["assistant"] for choice in client.post(route, json={"message": message}).json()["matches"]] == ["calendar", "task"]
        assert client.post(route, json={"message": "xyz"}).json() == {"matches": []}
        assert client.post("/api/v1/ask/feedback", json={"message": message, "assistant": "personal"}).status_code == 200
        assert client.post(route, json={"message": message.upper()}).json()["matches"][0]["assistant"] == "personal"
        profile_id = str(uuid4())
        assert client.patch("/api/v1/ask/assistants/" + profile_id, json={
            "name": "Report editor", "keyword": "proofread", "instructions": "Check spelling.",
        }).status_code == 200
        assert client.post(route, json={"message": "Proofread the memo."}).json()["matches"][0]["profile_id"] == profile_id

        def step(kind, **values):
            return {"id": str(uuid4()), "kind": kind, **values}

        path = "/api/v1/workflows/" + str(uuid4())
        steps = [step("set", variable="title", value="Review report"),
                 step("create_task", value="${title}"), step("approval")]
        data = {"name": "Report review", "steps": steps, "version": 0}
        assert client.patch(path, json=data).status_code == 200
        assert client.patch(path, json=data).status_code == 409
        unready = {"id": str(uuid4()), "version": 1, "mode": "run"}
        assert client.post(path + "/runs", json=unready).status_code == 409

        def execute(version, mode):
            result = client.post(path + "/runs", json={"id": str(uuid4()), "version": version, "mode": mode})
            assert result.status_code == 200, result.text
            return result.json()

        def task_count():
            return client.get("/api/v1/records?kind=task").json()["total"]

        assert client.patch("/api/settings", json={"values": {"dry_run_default": False}}).status_code == 200
        simulated = execute(1, "simulate")
        assert simulated["result"]["tasks"] == ["Review report"] and task_count() == 0
        pending = execute(1, "run")
        assert pending["result"]["status"] == "pending" and task_count() == 0
        review = path + "/runs/" + pending["id"] + "/review"
        assert client.patch("/api/settings", json={"values": {"dry_run_default": True}}).status_code == 200
        assert client.post(review, json={"decision": "approve"}).status_code == 409
        assert client.patch("/api/settings", json={"values": {"dry_run_default": False}}).status_code == 200
        assert client.post(review, json={"decision": "approve"}).json()["result"]["status"] == "applied"
        assert client.post(review, json={"decision": "approve"}).json()["result"]["status"] == "applied"
        assert task_count() == 1
        assert client.patch(path, json={**data, "version": 1, "steps": [*steps, step("assert", variable="title", value="mismatch")]}).status_code == 200
        failed = execute(2, "simulate")["result"]
        assert failed["status"] == "failed" and failed["steps"][1]["status"] == "undone"
        assert task_count() == 1
        assert client.post(path + "/restore", json={"source": 1, "version": 2}).json()["version"] == 3
        assert [row["version"] for row in client.get(path + "/versions").json()] == [3, 2, 1]

        scheduled_path = "/api/v1/workflows/" + str(uuid4())
        scheduled = {**data, "schedule_at": "2025-01-01T12:00:00Z"}
        assert client.patch(scheduled_path, json=scheduled).status_code == 200
        start_due_workflows(client.app.state)
        assert client.get(scheduled_path + "/runs").json() == []
        assert client.post(scheduled_path + "/runs", json={
            "id": str(uuid4()), "version": 1, "mode": "simulate",
        }).status_code == 200
        start_due_workflows(client.app.state)
        start_due_workflows(client.app.state)
        assert sorted(row["result"]["status"] for row in client.get(scheduled_path + "/runs").json()) == ["finished", "pending"]

        watching = "/api/v1/workflows/" + str(uuid4())
        draft = {"name": "Follow-up", "version": 0, "steps": [step("set", value="ready")],
                 "event": "workflow_finished", "source_workflow": path.rsplit("/", 1)[-1]}
        assert client.patch(watching, json=draft).status_code == 200
        assert client.post(watching + "/runs", json={"id": str(uuid4()), "version": 1, "mode": "simulate"}).status_code == 200
        execute(3, "simulate")
        next_run = execute(3, "run")
        assert client.post(path + "/runs/" + next_run["id"] + "/review", json={"decision": "approve"}).status_code == 200
        start_due_workflows(client.app.state)
        assert sorted(row["mode"] for row in client.get(watching + "/runs").json()) == ["run", "simulate"]

        watched_folder = tmp_path / "watched"
        watched_folder.mkdir()
        grant = client.post("/api/v1/files/folders", json={"operation_id": str(uuid4()), "path": str(watched_folder)})
        assert grant.status_code == 201
        folder_watch = "/api/v1/workflows/" + str(uuid4())
        assert client.patch(folder_watch, json={
            "name": "File follow-up", "version": 0, "steps": [step("set", value="changed")],
            "event": "file_changed", "folder_id": grant.json()["id"],
        }).status_code == 200
        assert client.post(folder_watch + "/runs", json={"id": str(uuid4()), "version": 1, "mode": "simulate"}).status_code == 200
        start_due_workflows(client.app.state)
        (watched_folder / "review.txt").write_text("Test fixture.")
        start_due_workflows(client.app.state)
        start_due_workflows(client.app.state)
        assert sorted(row["mode"] for row in client.get(folder_watch + "/runs").json()) == ["run", "simulate"]

        repeated = "/api/v1/workflows/" + str(uuid4())
        assert client.patch(repeated, json={
            "name": "Repeat tasks", "version": 0,
            "steps": [step("loop", count=2, loop_steps=1), step("create_task", value="Review ${iteration}")],
        }).status_code == 200
        repeated_result = client.post(repeated + "/runs", json={
            "id": str(uuid4()), "version": 1, "mode": "simulate",
        }).json()
        assert repeated_result["result"]["tasks"] == ["Review 1", "Review 2"]

        recap = "/api/v1/workflows/" + str(uuid4())
        assert client.patch(recap, json={"name": "Weekly recap", "version": 0, "steps": [
            step("weekly_summary", variable="summary"), step("approval"), step("email_draft", value="${summary}"),
        ]}).status_code == 200
        assert client.post(recap + "/runs", json={"id": str(uuid4()), "version": 1, "mode": "simulate"}).json()["result"]["status"] == "finished"
        draft = client.post(recap + "/runs", json={"id": str(uuid4()), "version": 1, "mode": "run"}).json()
        assert draft["result"]["status"] == "pending"
        assert "Review report" in draft["result"]["emails"][0]["body"]
        approved = client.post(recap + "/runs/" + draft["id"] + "/review", json={"decision": "approve"}).json()
        assert approved["result"]["status"] == "applied"

