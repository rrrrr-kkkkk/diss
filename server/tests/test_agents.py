from collections import Counter
import json
from time import monotonic, sleep
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from app.main import create_app

BASE = "/api/v1/assistants"
TRANSCRIPT = "Asha: I will send the report.\nRavi: We agreed to use the existing budget."


def test_assistant_checkpoint_recovery_artifacts_and_memory(tmp_path):
    calls = Counter()
    fail_constraints = True

    def provider(request):
        messages = json.loads(request.content)["messages"]
        if messages[-1]["content"] == "Reply with OK.":
            value = "OK"
        else:
            system = messages[0]["content"]
            context = json.loads(messages[-1]["content"])
            if "Extract source-supported" in system:
                calls["evidence"] += 1
                result = {"observations": ["Facts extracted"]}
            elif "Identify uncertain" in system:
                calls["constraints"] += 1
                if fail_constraints:
                    return httpx.Response(400, json={})
                result = {"observations": []}
            elif "Check the draft" in system:
                calls["critique"] += 1
                result = {"issues": ["Check the source again"]}
            elif "meeting" in context["title"].casefold():
                calls["meeting"] += 1
                result = {"summary": "Use the existing budget.", "statements": ["Asha committed to sending the report."],
                          "commitments": [
                              {"title": "Send the report", "owner": "Ashs", "due": None, "evidence": "I will send the report."},
                              {"title": "Invented follow-up", "owner": None, "due": None, "evidence": "Unstated"},
                          ]}
            elif "presentation" in context["title"].casefold():
                result = {"title": "<script>markup</script>", "slides": [
                    {"title": "Results", "bullets": ["Tickets resolved"], "chart": [
                        {"label": "April", "value": 12}, {"label": "Unsupported", "value": 999},
                    ]},
                ]}
            else:
                assert any(item["subject"] == "Tone" for item in context["remembered_facts"])
                result = {"subject": "Re: schedule", "body": "Thanks. Could you confirm the date?"}
            value = json.dumps(result)
        return httpx.Response(200, json={"choices": [{"message": {"content": value}}],
                                         "usage": {"prompt_tokens": 24, "completion_tokens": 16}})

    env = {
        "LOCAL_API_TOKEN": "m7-isolated-local-test-credential",
        "DATA_FOLDER": str(tmp_path / "data"),
        "LUMI_COMPATIBLE_BASE_URL": "http://127.0.0.1:14285/v1",
        "LUMI_COMPATIBLE_API_KEY": "m7-mock-key",
    }

    def app():
        return TestClient(create_app(env, tmp_path / "settings.json", model_transport=httpx.MockTransport(provider)))

    def authorize(client):
        token = client.post("/api/session", headers={"Authorization": f"Bearer {env['LOCAL_API_TOKEN']}"}).json()["token"]
        client.headers["Authorization"] = f"Bearer {token}"

    def finish(client, run_id, expected="finished"):
        end = monotonic() + 12
        while monotonic() < end:
            result = client.get(f"{BASE}/runs/{run_id}").json()
            if result["job"]["state"] in {"finished", "failed"}:
                assert result["job"]["state"] == expected, result
                return result
            sleep(0.12)
        raise AssertionError("Assistant job did not finish")

    def start(client, kind, title, content):
        payload = {"operation_id": str(uuid4()), "kind": kind, "title": title, "input": content}
        response = client.post(BASE + "/runs", json=payload)
        assert response.status_code == 202, response.text
        assert client.post(BASE + "/runs", json=payload).json() == response.json()
        return response.json()["id"]

    with app() as client:
        assert client.get(BASE + "/runs").status_code == 401
        authorize(client)
        model = client.post("/api/v1/llm/models", json={"operation_id": str(uuid4()), "provider": "compatible",
                                                       "model": "m7-mock", "label": "Mock"})
        assert model.status_code == 201
        assert client.post("/api/v1/llm/default", json={"model_id": model.json()["id"]}).status_code == 200
        run_id = start(client, "meeting", "Steering meeting", TRANSCRIPT)
        blocked = finish(client, run_id, "failed")
        assert [(step["name"], step["status"]) for step in blocked["steps"]] == [
            ("evidence", "finished"), ("constraints", "failed"),
        ]
        assert calls["evidence"] == 1

    fail_constraints = False
    with app() as client:
        authorize(client)
        retry = client.post(f"/api/v1/work/jobs/{run_id}/actions",
                            json={"action": "retry", "version": blocked["job"]["run"]})
        assert retry.status_code == 200, retry.text
        run = finish(client, run_id)
        assert calls["evidence"] == 1
        assert len(run["steps"]) == 5
        assert len(run["commitments"]) == 1
        assert calls["meeting"] == 2
        task = client.post(f"{BASE}/runs/{run_id}/commitments/0")
        assert task.status_code == 200, task.text
        assert client.post(f"{BASE}/runs/{run_id}/commitments/0").json() == task.json()
        assert client.get(f"{BASE}/runs/{run_id}").json()["commitments"][0]["task_state"] == "open"
        record = client.get(f"/api/v1/records/{task.json()['id']}").json()
        assert record["details"]["meeting_task"] == {"owner": "Asha", "run_id": run_id}
        assert record["due"] is None
        assert record["body"] == "Meeting: Steering meeting\n\nTranscript excerpt:\nI will send the report."
        listing = client.get("/api/v1/records?kind=task&summary=true").json()["items"]
        assert listing[0]["details"] == {"meeting_task": {"owner": "Asha"}}

        for action in ("branch", "replay"):
            child = client.post(f"{BASE}/runs/{run_id}/derive", json={"operation_id": str(uuid4()), "action": action})
            assert child.status_code == 202
            derived = finish(client, child.json()["id"])
            assert derived["parent_id"] == run_id and derived["relation"] == action
            assert client.post(f"{BASE}/runs/{derived['id']}/commitments/0").json() == task.json()
        assert calls["evidence"] == 2
        assert client.get(BASE + "/trends").json()["meetings"] == 1
        task_id = task.json()["id"]
        trashed = client.post(f"/api/v1/records/{task_id}/actions", json={
            "operation_id": str(uuid4()), "version": record["version"], "action": "trash",
        })
        assert trashed.status_code == 200, trashed.text
        linked = client.get(f"{BASE}/runs/{run_id}").json()["commitments"][0]
        assert linked["task_id"] is None and linked["task_state"] == "trashed"
        replacement = client.post(f"{BASE}/runs/{run_id}/commitments/0")
        assert replacement.status_code == 200 and replacement.json()["id"] != task_id
        assert client.post(f"{BASE}/runs/{run_id}/commitments/0").json() == replacement.json()
        assert client.get(f"/api/v1/records/{task_id}").json()["deleted_at"]
        assert client.get("/api/v1/records?kind=task").json()["total"] == 1
        archived = client.post(f"/api/v1/work/jobs/{derived['id']}/actions", json={
            "action": "delete", "version": derived["job"]["run"],
        })
        assert archived.status_code == 200 and archived.json()["deleted_at"]
        assert client.get(f"{BASE}/runs/{derived['id']}").status_code == 404
        assert all(item["id"] != derived["id"] for item in client.get(BASE + "/runs").json())

        deck = start(client, "presentation", "Presentation on support", "April tickets resolved: 12.")
        finish(client, deck)
        artifact = client.get(f"{BASE}/runs/{deck}/presentation")
        assert artifact.status_code == 200
        assert "attachment" in artifact.headers["content-disposition"]
        assert "<script>" not in artifact.text and "&lt;script&gt;" in artifact.text
        assert "Bar chart" in artifact.text and "Unsupported" not in artifact.text

        def remember(value, source, expires=None):
            response = client.post(BASE + "/memory", json={"subject": "Tone", "value": value, "source": source,
                                                          "confidence": 85, "expires_on": expires})
            assert response.status_code == 201
            return response.json()

        first = remember("Concise", "Profile")
        assert remember("concise", "Confirmed by user")["id"] == first["id"]
        second = remember("Detailed", "Conversation")
        facts = client.get(BASE + "/memory").json()
        assert len(facts) == 2 and all(item["conflict"] for item in facts)
        assert client.app.state.agents.active_memory() == []
        assert client.post(f"{BASE}/memory/{first['id']}/resolve").json()["resolved"] == 1
        assert client.app.state.agents.active_memory() == [{"subject": "Tone", "value": "concise"}]
        assert client.post(f"{BASE}/memory/{second['id']}/delete").status_code == 200
        assert remember("Long", "Old note", "2020-01-01")["expired"]
        email = start(client, "email", "Scheduling draft", "Please draft a reply asking for the date.")
        assert finish(client, email)["result"]["body"] == "Thanks. Could you confirm the date?"
        assert client.post("/api/v1/work/queue", json={"paused": True}).status_code == 200
        child = client.post(f"{BASE}/runs/{run_id}/derive", json={"operation_id": str(uuid4()), "action": "branch"})
        interrupted = child.json()["id"]
        with client.app.state.work.write() as connection:
            connection.exec_driver_sql("UPDATE work_jobs SET state = 'running', run = 1, attempts = 1 WHERE id = ?", (interrupted,))
        evidence_calls = calls["evidence"]

    with app() as client:
        authorize(client)
        queued = client.get(f"{BASE}/runs/{interrupted}").json()
        assert queued["job"]["state"] == "waiting"
        assert client.post("/api/v1/work/queue", json={"paused": False}).status_code == 200
        assert finish(client, interrupted)["parent_id"] == run_id
        assert calls["evidence"] == evidence_calls
