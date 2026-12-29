import asyncio
from decimal import Decimal
import json
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

from fastapi.testclient import TestClient
import httpx
import pytest

from app.main import create_app
from app.modules.llm.providers import ProviderClient
from app.modules.work.runner import WorkRunner
from app.modules.work.schema import JobAction

API = "/api/v1/llm"
WORK = "/api/v1/work"
LOCAL_TOKEN = "offline-assistant-test-token"
TEST_KEY = "offline-provider-credential-for-testing"


@pytest.fixture
def setup(tmp_path, monkeypatch):
    async def idle(self, closing):
        await closing.wait()

    monkeypatch.setattr(WorkRunner, "run", idle)
    env = {"LOCAL_API_TOKEN": LOCAL_TOKEN, "DATA_FOLDER": str(tmp_path), "OPENAI_API_KEY": TEST_KEY,
           "ANTHROPIC_API_KEY": "anthropic-test-secret", "GEMINI_API_KEY": "google-test-secret",
           "LUMI_COMPATIBLE_BASE_URL": "http://127.0.0.1:19888/v1"}
    return env, tmp_path / "settings.json"


def authenticated(setup, handler):
    return TestClient(create_app(*setup, model_transport=httpx.MockTransport(handler)))


def auth(client):
    token = client.post("/api/session", headers={"Authorization": "Bearer " + LOCAL_TOKEN}).json()["token"]
    client.headers["Authorization"] = "Bearer " + token


def post(client, path, body=None, expected=200):
    response = client.post(path, json=body)
    assert response.status_code == expected, response.text
    return response.json()


def model(client, name, **fields):
    return post(client, API + "/models", {"operation_id": str(uuid4()), "model": name, "label": name,
                                        "provider": "openai", "input_price": "1.2", "output_price": "4.5", **fields}, 201)


def work_once(client):
    work = client.app.state.work
    job = work.claim(())
    assert job is not None

    async def run():
        await WorkRunner(work, client.app.state.gateway).execute(job, asyncio.Event())
    asyncio.run(run())
    return next(row for row in work.snapshot()["jobs"] if row["id"] == job["id"])


def reply(answer, action=None):
    return {"choices": [{"message": {"content": json.dumps({"answer": answer, "action": action, "clarification": None})}}],
            "usage": {"prompt_tokens": 100, "completion_tokens": 20}}


def test_compatible_sdk_and_delete_default_preserves_usage(setup):
    setup[0]["LUMI_COMPATIBLE_API_KEY"] = TEST_KEY
    identifier = "@anthropic/claude-fable-5"

    def outbound(request):
        assert request.method == "POST"
        assert request.url.path == "/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer " + TEST_KEY
        payload = json.loads(request.content)
        assert payload["model"] == identifier
        assert set(payload) == {"model", "messages"}
        if len(payload["messages"]) == 1:
            assert payload["messages"] == [{"role": "user", "content": "Reply with OK."}]
            return httpx.Response(200, json=reply("OK"))
        return httpx.Response(200, json=reply("Gateway worked."))

    with authenticated(setup, outbound) as client:
        auth(client)
        saved = model(client, identifier, provider="compatible")
        post(client, API + "/default", {"model_id": saved["id"]})
        assert client.patch(API + "/policy", json={"fallbacks": [saved["id"]]}).is_success
        post(client, WORK + "/chat", {"operation_id": str(uuid4()), "thread_id": str(uuid4()), "message": "Hello"}, 201)
        url = API + f"/models/{saved['id']}/delete"
        assert client.post(url, json={"version": saved["version"]}).status_code == 409
        assert work_once(client)["output"] == "Gateway worked."
        assert client.post(url, json={"version": saved["version"] + 1}).status_code == 409
        assert post(client, url, {"version": saved["version"]}) == {"deleted": True}
        catalog = client.get(API + "/models").json()
        assert catalog["models"] == [] and catalog["default_model_id"] is None and catalog["policy"]["fallbacks"] == []
        usage = client.get(API + "/usage").json()
        assert usage["total_attempts"] == 2
        assert Decimal(usage["total_usd"]) == Decimal("0.00042")


def test_https_sdk_uses_the_quickstart_default_transport(monkeypatch):
    from app.modules.llm import sdk

    class SampleClient:
        def __init__(self, **options):
            assert options == {"api_key": TEST_KEY, "base_url": "https://gateway.example/v1", "timeout": 30, "max_retries": 0}
            self.chat = SimpleNamespace(completions=SimpleNamespace(create=self.complete))

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def complete(self, *, model, messages):
            assert model == "@anthropic/claude-fable-5"
            assert messages == [{"role": "user", "content": "Say Hello to the user!"}]
            answer = SimpleNamespace(message=SimpleNamespace(content="Hello"))
            return SimpleNamespace(choices=[answer], usage=None)

    monkeypatch.setattr(sdk, "OpenAI", SampleClient)
    provider = ProviderClient({"LUMI_COMPATIBLE_BASE_URL": "https://gateway.example/v1", "LUMI_COMPATIBLE_API_KEY": TEST_KEY})
    assert provider.compatible_completion("@anthropic/claude-fable-5", "", "Say Hello to the user!", 30).text == "Hello"


def test_stop_cancels_an_inflight_provider_call(setup, monkeypatch):
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def slow_provider(self, *args):
        started.set()
        try:
            await asyncio.sleep(60)
        finally:
            cancelled.set()

    monkeypatch.setattr(ProviderClient, "generate", slow_provider)
    with authenticated(setup, lambda request: httpx.Response(200, json={"id": "slow-model"})) as client:
        auth(client)
        picked = model(client, "slow-model")
        started_job = post(client, WORK + "/chat", {"thread_id": str(uuid4()), "operation_id": str(uuid4()),
                                                        "message": "Stop this response", "model_id": picked["id"]}, 201)
        work = client.app.state.work
        gateway = client.app.state.gateway
        job = work.claim(())

        async def run():
            task = asyncio.create_task(WorkRunner(work, gateway).execute(job, asyncio.Event()))
            await asyncio.wait_for(started.wait(), timeout=2)
            work.action(started_job["id"], JobAction(action="stop", version=job["run"]))
            await asyncio.wait_for(task, timeout=2)
            await asyncio.wait_for(cancelled.wait(), timeout=2)

        asyncio.run(run())
        assert work.snapshot()["jobs"][0]["state"] == "stopped"
        assert gateway.usage(job["id"])["attempts"][0]["status"] == "cancelled"


def test_swagger_samples_redaction_and_confirmed_task(setup):
    files = Path(__file__).resolve().parents[2] / "docs" / "swagger" / "models-and-assistants"

    def sample(name):
        return json.loads((files / name).read_text(encoding="utf-8"))

    def outbound(request):
        if request.method == "GET":
            return httpx.Response(200, json={"id": request.url.path.rsplit("/", 1)[-1]})
        messages = json.loads(request.content)["messages"]
        assert "Return exactly one JSON object" in messages[0]["content"]
        assert "Current user message" in messages[-1]["content"]
        return httpx.Response(200, json=reply("Review the invoice. " + TEST_KEY, {
            "type": "create_task", "title": "Review the invoice", "due": None, "body": "",
        }))

    with authenticated(setup, outbound) as client:
        assert client.get(API + "/models").status_code == 401
        auth(client)
        model_body = sample("01-add-model.json")
        item = post(client, API + "/models", model_body, 201)
        assert post(client, API + "/models", model_body, 201) == item
        post(client, API + "/default", sample("02-select-default.json"))
        assert client.patch(API + "/policy", json=sample("03-retry-policy.json")).status_code == 200
        chat = sample("04-task-assistant-chat.json")
        queued = post(client, WORK + "/chat", chat, 201)
        result = work_once(client)
        assert result["state"] == "finished" and TEST_KEY not in result["output"]
        assert client.get("/api/v1/records", params={"kind": "task"}).json()["total"] == 0
        details = client.get(API + "/replies/" + queued["id"]).json()
        assert details["action"]["type"] == "create_task"
        assert details["attempts"][0]["input_tokens"] == 100
        change = post(client, API + "/replies/" + queued["id"] + "/confirm")
        assert change["href"].startswith("/tasks?id=")
        assert post(client, API + "/replies/" + queued["id"] + "/confirm") == change
        assert client.get("/api/v1/records", params={"kind": "task"}).json()["total"] == 1
        usage = client.get(API + "/usage", params={"include_content": True})
        assert TEST_KEY not in usage.text and "[redacted]" in usage.text
        assert TEST_KEY not in client.get(API + "/models").text
    assert TEST_KEY not in (Path(setup[0]["DATA_FOLDER"]) / "logs" / "app.log").read_text(encoding="utf-8")


def test_fallback_waiting_cost_and_exhaustion(setup):
    calls = []
    fail_all = False

    def outbound(request):
        if request.method == "GET":
            return httpx.Response(200, json={"id": request.url.path.rsplit("/", 1)[-1]})
        body = json.loads(request.content)
        calls.append((request.url.host, body["model"]))
        if body["model"] == "primary" or fail_all:
            return httpx.Response(429, json={"error": TEST_KEY})
        assert request.url.host == "api.anthropic.com"
        assert request.headers["x-api-key"] == "anthropic-test-secret"
        return httpx.Response(200, json={"content": [{"type": "text", "text": json.dumps({"answer": "Fallback worked."})}],
                                         "usage": {"input_tokens": 100, "output_tokens": 20}})

    with authenticated(setup, outbound) as client:
        auth(client)
        primary = model(client, "primary")
        fallback = model(client, "backup", provider="anthropic")
        post(client, API + "/default", {"model_id": primary["id"]})
        response = client.patch(API + "/policy", json={"retries": 1, "delay_ms": 0, "retry_on": ["rate_limit"],
                                                     "fallback_on": ["rate_limit"], "fallbacks": [fallback["id"]]})
        assert response.status_code == 200
        def send():
            return post(client, WORK + "/chat", {"operation_id": str(uuid4()), "thread_id": str(uuid4()), "message": "Hello"}, 201)
        send()
        assert work_once(client)["output"] == "Fallback worked."
        usage = client.get(API + "/usage").json()
        assert Decimal(usage["total_usd"]) == Decimal("0.00021")
        assert usage["unknown_cost_attempts"] == 2
        assert calls == [("api.openai.com", "primary"), ("api.openai.com", "primary"), ("api.anthropic.com", "backup")]
        fail_all = True
        send()
        failed = work_once(client)
        assert failed["state"] == "failed" and "No configured model could answer" in failed["error"]
        assert "openai/primary" in failed["error"] and "anthropic/backup" in failed["error"]
        assert TEST_KEY not in failed["error"]
        usage = client.get(API + "/usage").json()
        assert len(usage["attempts"]) == 7 and Decimal(usage["total_usd"]) == Decimal("0.00021")
        send()
        assert work_once(client)["state"] == "failed"
        first = client.get(API + "/usage").json()
        second = client.get(API + "/usage", params={"offset": 10}).json()
        assert len(first["attempts"]) == 10 and len(second["attempts"]) == 1
        assert first["attempts"][-1]["id"] > second["attempts"][0]["id"]
        assert first["total_attempts"] == second["total_attempts"] == 11
        assert Decimal(first["total_usd"]) == Decimal(second["total_usd"]) == Decimal("0.00021")


def test_default_requires_model_availability_and_confirmation(setup):
    def outbound(request):
        label = request.url.path.rsplit("/", 1)[-1]
        if label == "missing":
            return httpx.Response(404, json={"detail": TEST_KEY})
        return httpx.Response(200, json={"id": label})

    with authenticated(setup, outbound) as client:
        auth(client)
        base = model(client, "base")
        expensive = model(client, "expensive", input_price="10", strength=4)
        missing = model(client, "missing")
        disabled = model(client, "off", enabled=False)
        post(client, API + "/default", {"model_id": base["id"]})
        post(client, API + "/default", {"model_id": disabled["id"]}, 422)
        post(client, API + "/default", {"model_id": missing["id"], "confirm": True}, 422)
        warning = post(client, API + "/default", {"model_id": expensive["id"]}, 409)
        assert "more expensive" in warning["detail"]
        assert client.get(API + "/models").json()["default_model_id"] == base["id"]
        assert post(client, API + "/default", {"model_id": expensive["id"], "confirm": True})["default_model_id"] == expensive["id"]


def test_gemini_calendar_action_and_invalid_assistant_scope(setup):
    def outbound(request):
        assert request.headers["x-goog-api-key"] == "google-test-secret"
        if request.method == "GET":
            return httpx.Response(200, json={"name": "models/calendar-test"})
        plan = {"answer": "Review the proposed meeting.", "action": {
            "type": "create_event", "title": "Review meeting", "start_local": "2032-07-01T09:00:00",
            "end_local": "2032-07-01T10:00:00", "timezone": "Asia/Kolkata",
        }}
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(plan)}]}}],
                                        "usageMetadata": {"promptTokenCount": 14, "candidatesTokenCount": 7}})

    with authenticated(setup, outbound) as client:
        auth(client)
        selected = model(client, "calendar-test", provider="gemini")
        post(client, API + "/default", {"model_id": selected["id"]})
        def send(assistant):
            return post(client, WORK + "/chat", {"operation_id": str(uuid4()), "thread_id": str(uuid4()),
                                                "assistant": assistant, "message": "Schedule a meeting"}, 201)
        send("general")
        assert work_once(client)["state"] == "failed"
        job = send("calendar")
        assert work_once(client)["state"] == "finished"
        change = post(client, API + "/replies/" + job["id"] + "/confirm")
        assert change["href"] == "/calendar?date=2032-07-01"
        events = client.get("/api/v1/calendar", params={"start": "2032-07-01", "end": "2032-07-02", "timezone": "Asia/Kolkata"}).json()
        assert events[0]["event"]["title"] == "Review meeting"
