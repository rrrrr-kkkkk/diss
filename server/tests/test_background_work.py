import asyncio
from base64 import b64encode
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
from uuid import uuid4

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select, update

from app.core.config import ROOT
from app.core.database import make_engine
from app.main import create_app
from app.modules.work.model import jobs
from app.modules.work.runner import WorkRunner
from app.modules.work.schema import CHUNK_SIZE, ChatInput
from app.modules.work.service import stamp

WORK = "/api/v1/work"
TOKEN = "isolated-background-work-test-token"
UTC = timezone.utc


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    async def idle(self, closing):
        await closing.wait()

    monkeypatch.setattr(WorkRunner, "run", idle)
    env = {"DATA_FOLDER": str(tmp_path), "LOCAL_API_TOKEN": TOKEN}
    return env, tmp_path / "settings.json"


def auth(client):
    response = client.post("/api/session", headers={"Authorization": "Bearer " + TOKEN})
    assert response.status_code == 200
    client.headers["Authorization"] = "Bearer " + response.json()["token"]


def post(client, path, body, status=200):
    response = client.post(WORK + path, json=body)
    assert response.status_code == status, response.text
    return response.json()


def execute(work, job):
    async def once():
        await WorkRunner(work).execute(job, asyncio.Event())
    asyncio.run(once())


def find_job(client, job_id):
    return next(job for job in client.get(WORK).json()["jobs"] if job["id"] == job_id)


def test_assistant_history_separates_existing_mixed_thread(workspace):
    thread = str(uuid4())
    with TestClient(create_app(*workspace)) as client:
        auth(client)
        started = {}
        for assistant in ("personal", "task"):
            started[assistant] = post(client, "/chat", {"operation_id": str(uuid4()), "thread_id": thread,
                                  "message": f"Shared {assistant} message", "assistant": assistant}, 201)
        for assistant in ("personal", "task"):
            response = client.get(WORK + "/chat/history", params={"thread_id": thread, "assistant": assistant, "search": "shared"})
            assert response.status_code == 200
            assert [job["payload"]["message"] for job in response.json()["items"]] == [f"Shared {assistant} message"]
        endpoint = WORK + f"/chat/history/{thread}/delete?assistant=task"
        assert client.post(endpoint).status_code == 409
        task = started["task"]
        post(client, f"/jobs/{task['id']}/actions", {"action": "stop", "version": task["run"]})
        assert client.post(endpoint).json() == {"deleted": 1}
        assert client.post(endpoint).json() == {"deleted": 0}
        assert client.get(WORK + "/chat/history", params={"assistant": "task"}).json()["items"] == []
        assert len(client.get(WORK + "/chat/history", params={"assistant": "personal"}).json()["items"]) == 1


def test_chat_history_searches_outputs_beyond_live_feed_after_restart(workspace):
    thread = uuid4()
    with TestClient(create_app(*workspace)) as client:
        work = client.app.state.work
        for index in range(105):
            work.start_chat(ChatInput(thread_id=thread if index == 0 else uuid4(), operation_id=uuid4(),
                                      message="Original message" if index == 0 else "Later chat"))
            job = work.claim(())
            work.advance(job, state="finished", output="Archived invoice 25%" if index == 0 else "Later reply")
        assert not any(job["payload"]["thread_id"] == str(thread) for job in work.snapshot()["jobs"])

    with TestClient(create_app(*workspace)) as client:
        url = WORK + "/chat/history"
        assert client.get(url).status_code == 401
        auth(client)
        assert client.get(url).json()["has_more"]
        assert len(client.get(url, params={"offset": 90}).json()["items"]) == 15
        found = client.get(url, params={"search": "INVOICE 25%"}).json()["items"]
        assert [job["payload"]["thread_id"] for job in found] == [str(thread)]
        assert client.get(url, params={"thread_id": str(thread)}).json()["items"][0]["output"] == "Archived invoice 25%"


def test_swagger_background_work_samples(workspace):
    samples = Path(__file__).resolve().parents[2] / "docs" / "swagger" / "background-work"

    def sample(name):
        return json.loads((samples / name).read_text(encoding="utf-8"))

    with TestClient(create_app(*workspace)) as client:
        assert client.get(WORK).status_code == 401
        assert client.get(WORK + "/events").status_code == 401
        assert WORK + "/chat" in client.get("/openapi.json").json()["paths"]
        auth(client)
        body = sample("01-start-chat.json")
        chat = post(client, "/chat", body, 201)
        assert post(client, "/chat", body, 201)["id"] == chat["id"]
        post(client, "/chat", {**body, "message": "A different message"}, 409)
        weekly = post(client, "/schedules", sample("02-schedule-reminder.json"), 201)
        daily = post(client, "/schedules", sample("03-schedule-briefing.json"), 201)
        assert weekly["repeat"] == "weekly" and daily["next_at"].startswith("2030-03-31T05:30")
        upload = post(client, "/uploads", sample("04-start-upload.json"), 201)
        assert upload["offset"] == 0
        path = "/uploads/" + upload["id"]
        ch = {"offset": 0, "data": "THVtaSB1" }
        post(client, path + "/chunks", ch, 422)
        ch["data"] = "THVtaSBzYW1wbGUgaW1wb3J0Cg=="
        assert post(client, path + "/chunks", ch)["offset"] == 19
        assert post(client, path + "/chunks", ch)["offset"] == 19
        post(client, path + "/actions", {"action": "pause"})
        post(client, path + "/actions", {"action": "resume"})
        importing = post(client, path + "/actions", {"action": "import"})
        assert post(client, path + "/actions", {"action": "import"})["job_id"] == importing["job_id"]

        work = client.app.state.work
        queued_chat = work.claim(())
        assert queued_chat["id"] == chat["id"]
        work.advance(queued_chat, output="Local workspace reply\n\n", progress=5)
        action_path = "/jobs/" + chat["id"] + "/actions"
        stopped = post(client, action_path, {"action": "stop", "version": queued_chat["run"]})
        assert stopped["state"] == "stopped"
        assert not work.advance(queued_chat, output="This should never be written.")
        post(client, action_path, {"action": "continue", "version": stopped["run"]})
        continued = work.claim(())
        assert continued["output"] == stopped["output"]
        order = work.claim(())
        assert order["id"] == importing["job_id"]
        assert work.claim(()) is None
        execute(work, order)
        assert "19 characters" in find_job(client, order["id"])["output"]
        assert client.get(WORK).json()["uploads"][0]["state"] == "finished"


def test_schedule_dst_missed_policy_and_edit(workspace):
    with TestClient(create_app(*workspace)) as client:
        auth(client)
        fields = {"start_local": "2030-03-29T09:00:00", "timezone": "Europe/Zurich", "repeat": "daily", "enabled": True}
        reminder = post(client, "/schedules", {"operation_id": str(uuid4()), "kind": "reminder", "title": "Daily check", **fields}, 201)
        briefing = post(client, "/schedules", {"operation_id": str(uuid4()), "kind": "briefing", "title": "Daily view", **fields}, 201)
        work = client.app.state.work
        work.schedule_due(datetime(2030, 4, 1, 9, tzinfo=UTC))
        state = client.get(WORK).json()
        assert {job["state"] for job in state["jobs"]} == {"waiting", "missed"}
        assert {job["payload"]["missed_count"] for job in state["jobs"]} == {3}
        assert all(item["next_at"].startswith("2030-04-02T07:00") for item in state["schedules"])
        work.schedule_due(datetime(2030, 4, 1, 9, tzinfo=UTC))
        assert len(client.get(WORK).json()["jobs"]) == 3
        path = WORK + "/schedules/" + reminder["id"]
        body = {"kind": "reminder", "title": "Daily check updated", **fields, "version": 1}
        edit = client.patch(path, json=body)
        assert edit.status_code == 200 and edit.json()["next_at"].startswith("2030-04-02T07:00")
        assert client.patch(path, json=body).status_code == 409
        selected = work.claim(())
        assert selected["payload"]["schedule_id"] == reminder["id"]
        assert "Ran after" not in selected["output"]
        execute(work, selected)
        selected = work.claim(())
        assert selected["payload"]["schedule_id"] == briefing["id"]
        execute(work, selected)
        assert "Merged 3 earlier briefing occurrences" in find_job(client, selected["id"])["output"]


def test_restart_recovers_reply_and_resumes_upload(workspace):
    env, settings = workspace
    engine = make_engine(env)
    config = Config(str(ROOT / "server/alembic.ini"))
    try:
        with engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "0003_m3")
    finally:
        engine.dispose()
    data = b"x" * CHUNK_SIZE + b"end"
    with TestClient(create_app(env, settings)) as client:
        auth(client)
        chat = post(client, "/chat", {"operation_id": str(uuid4()), "thread_id": str(uuid4()), "message": "hello"}, 201)
        work = client.app.state.work
        running = work.claim(())
        work.advance(running, output="Local workspace reply", progress=4)
        created = post(client, "/uploads", {"operation_id": str(uuid4()), "name": "restart.txt", "size": len(data),
                                            "digest": sha256(data).hexdigest()}, 201)
        path = "/uploads/" + created["id"]
        post(client, path + "/chunks", {"offset": 0, "data": b64encode(data[:CHUNK_SIZE]).decode()})
        post(client, path + "/actions", {"action": "pause"})
    with TestClient(create_app(env, settings)) as second:
        auth(second)
        recovered = find_job(second, chat["id"])
        assert recovered["state"] == "stopped" and recovered["output"] == "Local workspace reply"
        assert post(second, path + "/actions", {"action": "resume"})["offset"] == CHUNK_SIZE
        post(second, path + "/chunks", {"offset": CHUNK_SIZE, "data": b64encode(data[CHUNK_SIZE:]).decode()})
        importing = post(second, path + "/actions", {"action": "import"})
        work = second.app.state.work
        running = work.claim(())
        work.advance(running, progress=70)
        result = post(second, path + "/actions", {"action": "cancel"})
        assert result["state"] == "cancelled" and not work.advance(running, state="finished")
        assert find_job(second, importing["job_id"])["state"] == "cancelled"


def test_retry_delay_and_invalid_text_detection(workspace):
    with TestClient(create_app(*workspace)) as client:
        auth(client)
        work = client.app.state.work
        chat = post(client, "/chat", {"operation_id": str(uuid4()), "thread_id": str(uuid4()), "message": "test retries"}, 201)
        for attempt in range(1, 4):
            job = work.claim(())
            assert job["attempts"] == attempt
            work.fail(job, "Transient test failure", True)
            current = find_job(client, chat["id"])
            if attempt < 3:
                assert current["state"] == "retrying"
                assert datetime.fromisoformat(current["available_at"]) >= datetime.now(UTC) + timedelta(seconds=2 ** attempt - 1)
                assert work.claim(()) is None
                with work.write() as connection:
                    connection.execute(update(jobs).where(jobs.c.id == chat["id"]).values(available_at=stamp()))
            else:
                assert current["state"] == "failed" and current["error"] == "Transient test failure"
        invalid = b"test\xff"
        body = {"operation_id": str(uuid4()), "name": "invalid.txt", "size": len(invalid), "digest": sha256(invalid).hexdigest()}
        upload = post(client, "/uploads", body, 201)
        path = "/uploads/" + upload["id"]
        post(client, path + "/chunks", {"offset": 0, "data": b64encode(invalid).decode()})
        result = post(client, path + "/actions", {"action": "import"})
        execute(work, work.claim(()))
        failed = find_job(client, result["job_id"])
        assert failed["state"] == "failed" and "UTF-8" in failed["error"]
        with work.engine.connect() as connection:
            assert connection.scalar(select(jobs.c.attempts).where(jobs.c.id == failed["id"])) == 1


def test_review_state_survives_restart(workspace):
    with TestClient(create_app(*workspace)) as client:
        auth(client)
        start = datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=1)
        post(client, "/schedules", {"operation_id": str(uuid4()), "kind": "reminder", "title": "Review invoice",
                                    "timezone": "UTC", "start_local": start.isoformat(), "enabled": True}, 201)
        work = client.app.state.work
        work.schedule_due()
        job = work.claim(())
        execute(work, job)
        assert find_job(client, job["id"])["payload"]["review_status"] == "pending"
        path = "/jobs/" + job["id"] + "/review"
        snoozed = post(client, path, {"action": "snooze"})
        again = post(client, path, {"action": "snooze"})
        assert snoozed["payload"]["review_after"] == again["payload"]["review_after"]

    with TestClient(create_app(*workspace)) as client:
        auth(client)
        assert find_job(client, job["id"])["payload"]["review_after"] == snoozed["payload"]["review_after"]
        done = post(client, path, {"action": "done"})
        assert done["state"] == "finished" and done["payload"]["review_status"] == "done"
        assert post(client, path, {"action": "snooze"})["payload"]["review_status"] == "done"


def test_delete_restore_and_pause_queue(workspace):
    with TestClient(create_app(*workspace)) as client:
        auth(client)
        work = client.app.state.work
        start = datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=1)
        schedule = post(client, "/schedules", {"operation_id": str(uuid4()), "kind": "reminder", "title": "Invoice",
                                               "timezone": "UTC", "start_local": start.isoformat(), "repeat": "daily"}, 201)
        post(client, "/queue", {"paused": True})
        work.schedule_due()
        assert work.claim(()) is None
        queued = next(job for job in client.get(WORK).json()["jobs"] if job["payload"]["schedule_id"] == schedule["id"])
        job_path = "/jobs/" + queued["id"] + "/actions"
        post(client, job_path, {"action": "delete", "version": queued["run"]}, 409)
        schedule_path = "/schedules/" + schedule["id"] + "/actions"
        stopped = post(client, schedule_path, {"action": "stop", "version": schedule["version"]})
        assert stopped["next_at"] is None and not stopped["enabled"]
        assert find_job(client, queued["id"])["state"] == "cancelled"
        deleted = post(client, job_path, {"action": "delete", "version": queued["run"]})
        assert deleted["deleted_at"]
        assert post(client, job_path, {"action": "restore", "version": queued["run"]})["state"] == "cancelled"
        archived = post(client, schedule_path, {"action": "delete", "version": stopped["version"]})
        assert archived["deleted_at"]
        restored = post(client, schedule_path, {"action": "restore", "version": archived["version"]})
        assert restored["deleted_at"] is None and restored["next_at"] is None
        post(client, "/queue", {"paused": False})
        assert work.claim(()) is None


def test_invalid_schedule_is_not_queued(workspace):
    with TestClient(create_app(*workspace)) as client:
        auth(client)
        baseline = {"kind": "reminder", "title": "Invoice due", "timezone": "Europe/Zurich",
                    "start_local": "2030-03-25T09:00:00", "repeat": "none"}
        for invalid in ({"title": "  "}, {"title": "First line\nSecond line"}, {"timezone": "Invalid/Zone"},
                        {"start_local": "2030-02-30T09:00:00"}, {"start_local": "2030-03-25T09:00:00Z"},
                        {"start_local": "2030-03-31T02:30:00"}, {"kind": "briefing", "repeat": "weekly"}):
            post(client, "/schedules", {**baseline, **invalid, "operation_id": str(uuid4())}, 422)
        assert client.get(WORK).json()["schedules"] == []
        assert client.get(WORK).json()["jobs"] == []
