import json
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from app.main import create_app
from app.modules.calendar.service import interpret

CALENDAR = "/api/v1/calendar"
FOLDERS = "/api/v1/files/folders"


def operation(**body):
    return {"operation_id": str(uuid4()), **body}


@pytest.fixture
def local(tmp_path):
    token = "isolated-calendar-files-backend-test-token"
    with TestClient(create_app({"LOCAL_API_TOKEN": token, "DATA_FOLDER": str(tmp_path / "data")},
                              tmp_path / "settings.json")) as client:
        for path in (CALENDAR, FOLDERS, "/api/v1/changes"):
            assert client.get(path).status_code == 401
        session = client.post("/api/session", headers={"Authorization": f"Bearer {token}"})
        yield client, {"Authorization": "Bearer " + session.json()["token"]}


def event(**changes):
    return {"title": "Weekly sync", "start_local": "2026-03-25T09:00", "end_local": "2026-03-25T10:00",
            "timezone": "Europe/Zurich", "repeat": "weekly", **changes}


def test_dst_clashes_midnight_and_phrase(local):
    client, headers = local
    for body in (event(), event(title="Overnight", start_local="2026-03-31T23:30", end_local="2026-04-01T01:30", repeat="none"),
                 event(title="Overlap", start_local="2026-04-01T09:15", end_local="2026-04-01T09:30", repeat="none")):
        response = client.post(CALENDAR + "/events", headers=headers, json=operation(event=body))
        assert response.status_code == 201, response.text
    response = client.get(CALENDAR, headers=headers, params={"start": "2026-03-25", "end": "2026-04-02", "timezone": "UTC"})
    assert response.status_code == 200, response.text
    first, overnight, second, clash = response.json()
    assert first["local_start"].startswith("2026-03-25T08:00")
    assert second["local_start"].startswith("2026-04-01T07:00") and second["dst_change"]
    assert second["clash"] and clash["clash"] and not overnight["clash"]
    assert overnight["source_start"].startswith("2026-03-31") and overnight["source_end"].startswith("2026-04-01")
    preview = client.post(CALENDAR + "/preview", headers=headers, json={"event": event(
        start_local="2026-04-01T09:20", end_local="2026-04-01T09:45", repeat="none",
    )})
    assert preview.json()["clashes"] == ["Weekly sync", "Overlap"]
    invalid = event(start_local="2026-03-29T02:15", end_local="2026-03-29T03:30")
    assert client.post(CALENDAR + "/events", headers=headers, json=operation(event=invalid)).status_code == 422
    parsed = interpret("next Friday 5pm", "Asia/Kolkata", datetime(2026, 3, 25, tzinfo=timezone.utc))
    assert parsed["local"] == "2026-03-27T17:00" and parsed["instant"] == "2026-03-27T11:30:00+00:00"
    weekly = interpret("every Wednesday 3pm", "Asia/Kolkata", datetime(2026, 3, 25, tzinfo=timezone.utc))
    assert weekly["repeat"] == "weekly" and weekly["local"] == "2026-03-25T15:00"
    ambiguous = event(start_local="2026-10-25T02:30", end_local="2026-10-25T03:15", repeat="none")
    assert client.post(CALENDAR + "/events", headers=headers, json=operation(event=ambiguous)).status_code == 201
    rows = client.get(CALENDAR, headers=headers, params={"start": "2026-10-25", "end": "2026-10-26", "timezone": "UTC"}).json()
    assert rows[0]["start"] == "2026-10-25T00:30:00+00:00"


def test_scopes_idempotency_versions_and_hooks(local):
    client, headers = local
    create = operation(event=event())
    result = client.post(CALENDAR + "/events", headers=headers, json=create).json()
    assert client.post(CALENDAR + "/events", headers=headers, json=create).json() == result
    url = CALENDAR + "/events/" + result["id"]
    single = operation(version=1, occurrence="2026-04-01", scope="this",
                       event=event(title="Moved", start_local="2026-04-02T11:00", end_local="2026-04-02T12:00"))
    assert client.patch(url, headers=headers, json=single).status_code == 200
    assert client.patch(url, headers=headers, json={**single, "operation_id": str(uuid4())}).status_code == 409
    split = operation(version=2, occurrence="2026-04-08", scope="following",
                      event=event(title="Later series", start_local="2026-04-08T09:00", end_local="2026-04-08T10:00"))
    response = client.patch(url, headers=headers, json=split)
    assert response.status_code == 200, response.text
    later = response.json()
    assert later["id"] != result["id"]
    assert client.patch(url, headers=headers, json=split).json() == later
    later_url = CALENDAR + "/events/" + later["id"]
    all_edit = operation(version=1, occurrence="2026-04-15", scope="all",
                         event=event(title="All later events", start_local="2026-04-15T14:00", end_local="2026-04-15T15:00"))
    assert client.patch(later_url, headers=headers, json=all_edit).status_code == 200
    skip = operation(version=2, occurrence="2026-04-08", action="skip")
    assert client.post(later_url + "/exceptions", headers=headers, json=skip).status_code == 200
    query = {"start": "2026-04-01", "end": "2026-04-16", "timezone": "UTC"}
    items = client.get(CALENDAR, headers=headers, params=query).json()
    assert [(item["event"]["title"], item["exception"]) for item in items] == [
        ("Moved", "changed"), ("All later events", "skipped"), ("All later events", None),
    ]
    assert items[-1]["source_start"].startswith("2026-04-15T14:00")
    undo = operation(version=3, occurrence="2026-04-08", action="undo")
    assert client.post(later_url + "/exceptions", headers=headers, json=undo).status_code == 200
    assert client.post("/api/v1/records", headers=headers, json=operation(kind="task", fields={"title": "Feed item"})).status_code == 201
    assert client.post("/api/v1/records", headers=headers, json=operation(kind="note", fields={"title": "No hook"})).status_code == 201
    feed = client.get("/api/v1/changes", headers=headers).json()
    assert [item["operation"] for item in feed["items"]] == ["create", "edit", "split", "edit", "edit", "skip", "undo", "create"]
    assert feed["items"][-1]["kind"] == "task"
    assert client.get("/api/v1/changes", headers=headers, params={"after": feed["next_after"]}).json()["items"] == []


def test_folder_allow_list_boundaries_and_revoke(local, tmp_path):
    client, headers = local
    root = tmp_path / "workspace"
    root.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "private.txt").touch()
    child = root / "Quarterly"
    child.mkdir()
    (child / "report.txt").write_text("report")
    try:
        (root / "link").symlink_to(outside, target_is_directory=True)
    except OSError:
        pass
    grant = operation(path=str(root), mode="read")
    allowed = client.post(FOLDERS, headers=headers, json=grant)
    assert allowed.status_code == 201, allowed.text
    folder = allowed.json()
    assert client.post(FOLDERS, headers=headers, json=grant).json() == folder
    assert client.post(FOLDERS, headers=headers, json=operation(path=str(root))).status_code == 409
    entries = FOLDERS + "/" + folder["id"] + "/entries"
    assert [item["name"] for item in client.get(entries, headers=headers).json()["entries"]] == ["Quarterly"]
    assert client.get(entries, headers=headers, params={"path": "Quarterly"}).json()["entries"][0]["size"] == 6
    for path in ("../outside", "Quarterly/../../outside", str(outside), "Quarterly:stream", "link"):
        response = client.get(entries, headers=headers, params={"path": path})
        assert response.status_code == 403
        assert "private.txt" not in response.text
    assert client.get(FOLDERS + "/" + str(uuid4()) + "/entries", headers=headers).status_code == 403
    assert client.post(FOLDERS + "/" + folder["id"] + "/revoke", headers=headers).json() == {"revoked": True}
    assert client.get(entries, headers=headers).status_code == 403
    assert (child / "report.txt").exists()
    assert client.get(FOLDERS, headers=headers).json() == []


def test_body_limit(local):
    client, headers = local
    response = client.post(CALENDAR + "/interpret", headers=headers, content=b" " * (1_048_576 + 1))
    assert response.status_code == 413
    assert isinstance(response.json()["detail"], str)


def test_rate_limit_and_request_log(tmp_path, monkeypatch):
    from app.core import request_limits

    monkeypatch.setattr(request_limits, "monotonic", lambda: 120.0)
    app = create_app({"LOCAL_API_TOKEN": "isolated-rate-test-token", "DATA_FOLDER": str(tmp_path)},
                     tmp_path / "settings.json")
    with TestClient(app) as client:
        for _ in range(360):
            assert client.get(FOLDERS).status_code == 401
        rejected = client.get(FOLDERS)
        assert rejected.status_code == 429
        assert rejected.headers["Retry-After"] == "60"
        assert rejected.headers["X-Run-ID"] in (tmp_path / "logs/app.log").read_text()
        monkeypatch.setattr(request_limits, "monotonic", lambda: 180.0)
        assert client.get(FOLDERS).status_code == 401


def test_files_picker_is_authenticated_and_uses_browse_mode(local, monkeypatch, tmp_path):
    client, headers = local
    picked = tmp_path / "chosen folder"
    picked.mkdir()

    def pick(initial, *, for_files):
        assert for_files
        assert initial == tmp_path / "data"
        return str(picked)

    monkeypatch.setattr("app.modules.settings.controller.choose_directory", pick)
    route = "/api/settings/folder-picker?purpose=files"
    assert client.post(route).status_code == 401
    assert client.post(route, headers=headers).json() == {"path": str(picked)}
    assert client.get(FOLDERS, headers=headers).json() == []


def test_upgrade_retains_existing_m2_record(tmp_path):
    from alembic import command
    from alembic.config import Config
    from app.core.config import ROOT
    from app.core.database import make_engine
    from app.modules.records.repository import RecordRepository
    from app.modules.records.schema import CreateRecord
    from sqlalchemy import inspect

    env = {"DATA_FOLDER": str(tmp_path), "LOCAL_API_TOKEN": "isolated-calendar-files-migration-token"}
    engine = make_engine(env)
    config = Config(str(ROOT / "server/alembic.ini"))
    try:
        with engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "0002_m2")
        record = RecordRepository(engine).create(CreateRecord.model_validate(operation(kind="note", fields={"title": "Existing M2 note"})))
    finally:
        engine.dispose()

    with TestClient(create_app(env, tmp_path / "settings.json")) as client:
        session = client.post("/api/session", headers={"Authorization": "Bearer " + env["LOCAL_API_TOKEN"]})
        headers = {"Authorization": "Bearer " + session.json()["token"]}
        note = client.get("/api/v1/records/" + record["id"], headers=headers)
        assert note.status_code == 200 and note.json()["title"] == record["title"]
        assert {"allowed_folders", "record_changes"} <= set(inspect(client.app.state.records.engine).get_table_names())


def test_swagger_documentation_examples(local, tmp_path):
    client, headers = local
    samples = Path(__file__).resolve().parents[2] / "docs" / "swagger" / "calendar-files"

    def sample(filename):
        return json.loads((samples / filename).read_text(encoding="utf-8"))

    def post(path, body, expected):
        response = client.post(path, headers=headers, json=body)
        assert response.status_code == expected, response.text
        return response.json()

    recurring = sample("01-recurring-event.json")
    sync = post(CALENDAR + "/events", recurring, 201)
    assert post(CALENDAR + "/events", recurring, 201) == sync
    post(CALENDAR + "/events", sample("02-overlapping-event.json"), 201)
    query = {"start": "2027-03-24", "end": "2027-04-01", "timezone": "Asia/Kolkata"}
    rows = client.get(CALENDAR, headers=headers, params=query).json()
    assert sum(row["clash"] for row in rows) == 2
    assert any(row["dst_change"] for row in rows)

    phrase = post(CALENDAR + "/interpret", sample("03-date-phrase.json"), 200)
    assert phrase["timezone"] == "Asia/Kolkata" and phrase["local"].endswith("T17:00")

    sample_folder = tmp_path / "sample folder"
    sample_folder.mkdir()
    (sample_folder / "example.txt").write_text("Example", encoding="utf-8")
    grant = post(FOLDERS, {**sample("04-allow-folder.json"), "path": str(sample_folder)}, 201)
    folder_url = FOLDERS + "/" + grant["id"]
    listing = client.get(folder_url + "/entries", headers=headers)
    assert listing.status_code == 200 and listing.json()["entries"][0]["name"] == "example.txt"
    assert client.get(folder_url + "/entries", headers=headers, params={"path": ".."}).status_code == 403
    post(folder_url + "/revoke", None, 200)
    assert client.get(folder_url + "/entries", headers=headers).status_code == 403

    exception_url = CALENDAR + "/events/" + sync["id"] + "/exceptions"
    post(exception_url, sample("05-skip-occurrence.json"), 200)
    rows = client.get(CALENDAR, headers=headers, params=query).json()
    assert any(row["occurrence"] == "2027-03-31" and row["exception"] == "skipped" for row in rows)
    feed = client.get("/api/v1/changes", headers=headers, params={"after": 0}).json()
    assert [item["operation"] for item in feed["items"]] == ["create", "create", "skip"]
