from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text

from app.main import create_app
from app.modules.records import repository

RECORDS = "/api/records"
TOKEN = "m2-local-test-credential-only"


def operation(**values):
    return {"operation_id": str(uuid4()), **values}


@pytest.fixture
def context(tmp_path):
    env = {"LOCAL_API_TOKEN": TOKEN, "DATA_FOLDER": str(tmp_path / "local data")}
    settings = tmp_path / "settings.json"
    with TestClient(create_app(env, settings)) as client:
        assert client.get(RECORDS).status_code == 401
        jwt = client.post("/api/session", headers={"Authorization": f"Bearer {TOKEN}"}).json()["token"]
        yield client, {"Authorization": f"Bearer {jwt}"}, env, settings


def create(client, headers, kind, title, **fields):
    response = client.post(RECORDS, headers=headers, json=operation(kind=kind, fields={"title": title, **fields}))
    assert response.status_code == 201, response.text
    return response.json()


def action(client, headers, item, name, **extra):
    response = client.post(f'{RECORDS}/{item["id"]}/actions', headers=headers, json=operation(version=item["version"], action=name, **extra))
    assert response.status_code == 200, response.text
    return response.json()


def test_list_filters_search_and_paging(context):
    client, headers, _, _ = context
    create(client, headers, "task", "Review Alpha", body="Cutover checklist", project="Alpha", priority="high", due="2028-04-15")
    create(client, headers, "task", "Book Alpha", project="Alpha", status="done", due="2028-04-12")
    create(client, headers, "task", "Beacon", project="Beacon")
    create(client, headers, "note", "Operations", body="CUTOVER is on Friday", pinned=True)
    conversation = create(client, headers, "conversation", "Launch planning")
    message = client.post(RECORDS, headers=headers, json=operation(
        kind="message", parent_id=conversation["id"], fields={"title": "Schedule", "body": "Cutover on Friday"},
    ))
    assert message.status_code == 201
    result = client.get(RECORDS, headers=headers, params={"q": "cutov"}).json()
    assert {row["kind"] for row in result["items"]} == {"task", "note", "message"}
    assert client.get(RECORDS, headers=headers, params={"q": '"" AND "*"}'}).status_code == 200
    query = {"kind": "task", "project": "Alpha", "sort": "due", "limit": 1}
    first = client.get(RECORDS, headers=headers, params=query).json()
    second = client.get(RECORDS, headers=headers, params={**query, "page": 2}).json()
    assert first["total"] == second["total"] == 2
    assert first["items"][0]["title"] == "Book Alpha"
    assert second["items"][0]["title"] == "Review Alpha"
    assert first["projects"] == ["Alpha", "Beacon"]
    assert client.get(RECORDS, headers=headers, params={**query, "status": "done"}).json()["total"] == 1
    assert client.get(RECORDS, headers=headers, params={"kind": "note", "pinned": True}).json()["total"] == 1
    assert client.post(RECORDS, headers=headers, json=operation(kind="task", fields={"title": "Too long", "body": "a" * 2001})).status_code == 422


def test_list_summaries_preserve_search_snippets_and_full_details(context):
    client, headers, _, _ = context
    full = "intro " * 600 + "the final cutover window"
    record = create(client, headers, "note", "Runbook", body=full, details={"source": "fixture"})
    unfiltered = client.get(RECORDS, params={"kind": "note", "summary": True}, headers=headers)
    item = unfiltered.json()["items"][0]
    assert len(item["body"]) == 320 and item["details"] == {}
    search = client.get(RECORDS, params={"kind": "note", "q": "cutover", "summary": True}, headers=headers)
    assert search.json()["total"] == 1
    assert "the final cutover window" in search.json()["items"][0]["body"]
    assert len(search.json()["items"][0]["body"]) < len(full)
    raw = client.get(RECORDS, params={"kind": "note"}, headers=headers).json()["items"][0]
    assert raw["body"] == full and raw["details"] == {"source": "fixture"}
    assert client.get(f'{RECORDS}/{record["id"]}', headers=headers).json()["body"] == full


def test_overdue_filter_excludes_done_archived_and_trash(context):
    client, headers, _, _ = context
    current = client.get(RECORDS, headers=headers).json()["today"]
    create(client, headers, "task", "Past due", due="1999-12-31")
    create(client, headers, "task", "Due today", due=current)
    create(client, headers, "task", "Completed", due="1999-12-31", status="done")
    old = create(client, headers, "task", "Archived", due="1999-12-31")
    action(client, headers, old, "archive")
    removed = create(client, headers, "task", "Trashed", due="1999-12-31")
    action(client, headers, removed, "trash")
    result = client.get(RECORDS, params={"kind": "task", "overdue": True}, headers=headers).json()
    assert [item["title"] for item in result["items"]] == ["Past due"]
    assert result["today"] == current


def test_retries_concurrent_edits_history_and_restore(context):
    client, headers, _, _ = context
    request = operation(kind="note", fields={"title": "Runbook", "body": "First version"})
    with ThreadPoolExecutor(max_workers=2) as workers:
        responses = list(workers.map(lambda _: client.post(RECORDS, headers=headers, json=request), range(2)))
    assert all(response.status_code == 201 for response in responses)
    original = responses[0].json()
    assert responses[1].json() == original
    assert client.post(RECORDS, headers=headers, json={**request, "fields": {"title": "Different"}}).status_code == 409
    url = f'{RECORDS}/{original["id"]}'

    def edit(body):
        return client.patch(url, headers=headers, json=operation(version=1, fields={"title": "Runbook", "body": body}))

    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(workers.map(edit, ["Second version", "Another edit"]))
    assert sorted(response.status_code for response in results) == [200, 409]
    current = next(response.json() for response in results if response.status_code == 200)
    conflict = next(response.json()["detail"]["current"] for response in results if response.status_code == 409)
    assert current == conflict and current["version"] == 2
    assert client.post(RECORDS, headers=headers, json=request).json() == original
    restored = action(client, headers, current, "restore", restore_version=1)
    assert restored["body"] == "First version" and restored["version"] == 3
    history = client.get(f"{url}/history", headers=headers).json()
    assert [(row["snapshot"]["version"], row["operation"]) for row in history] == [(3, "restore"), (2, "edit"), (1, "create")]
    assert client.get(RECORDS, headers=headers, params={"q": "First"}).json()["total"] == 1


def test_archive_trash_retention_and_links(context, monkeypatch):
    client, headers, _, _ = context
    parent = create(client, headers, "conversation", "Planning")
    for kind in ("event", "workflow", "memory"):
        assert create(client, headers, kind, kind)["kind"] == kind
    bad = client.post(RECORDS, headers=headers, json=operation(kind="message", fields={"title": "Orphan"}))
    assert bad.status_code == 422
    child = client.post(RECORDS, headers=headers, json=operation(kind="message", parent_id=parent["id"], fields={"title": "Linked"})).json()
    archived = action(client, headers, create(client, headers, "task", "Old work"), "archive")
    assert client.get(RECORDS, headers=headers, params={"kind": "task", "view": "archived"}).json()["total"] == 1
    assert action(client, headers, archived, "unarchive")["archived_at"] is None
    note = create(client, headers, "note", "Old pricing ideas")
    assert action(client, headers, action(client, headers, note, "trash"), "recover")["deleted_at"] is None
    old = (datetime.now(timezone.utc) - timedelta(days=42)).isoformat()
    monkeypatch.setattr(repository, "now_utc", lambda: old)
    action(client, headers, parent, "trash")
    action(client, headers, child, "trash")
    assert client.post(f"{RECORDS}/retention", headers=headers).json() == {"eligible": 1, "removed": 0, "days": 30}
    assert client.post(f"{RECORDS}/retention?confirm=true", headers=headers).json()["removed"] == 1
    assert client.get(f'{RECORDS}/{child["id"]}', headers=headers).status_code == 404
    assert client.get(f'{RECORDS}/{parent["id"]}', headers=headers).status_code == 200
    assert client.post(f"{RECORDS}/retention?confirm=true", headers=headers).json()["removed"] == 1


def test_changed_retention_controls_eligibility_without_restart(context, monkeypatch):
    client, headers, _, _ = context
    record = create(client, headers, "note", "Retention check")
    old = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat(timespec="microseconds")
    monkeypatch.setattr(repository, "now_utc", lambda: old)
    action(client, headers, record, "trash")
    assert client.post(f"{RECORDS}/retention", headers=headers).json() == {"eligible": 0, "removed": 0, "days": 30}
    response = client.patch("/api/settings", headers=headers, json={"values": {"trash_retention_days": 5}})
    assert response.status_code == 200
    assert client.post(f"{RECORDS}/retention", headers=headers).json() == {"eligible": 1, "removed": 0, "days": 5}
    assert client.get(f'{RECORDS}/{record["id"]}', headers=headers).status_code == 200
    assert client.patch("/api/settings", headers=headers, json={"values": {"trash_retention_days": 0}}).status_code == 422


def test_migrate_m1_database_and_downgrade_disposable_copy(tmp_path, monkeypatch):
    folder = tmp_path / "local data"
    monkeypatch.setenv("DATA_FOLDER", str(folder))
    monkeypatch.setenv("DATABASE_URL", "sqlite:///upgrade.db")
    monkeypatch.setenv("SETTINGS_FILE", str(tmp_path / "settings.json"))
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    command.upgrade(config, "0001_m1")
    engine = create_engine(f"sqlite:///{(folder / 'upgrade.db').as_posix()}")
    try:
        assert inspect(engine).get_table_names() == ["alembic_version"]
        command.upgrade(config, "head")
        command.check(config)
        with engine.connect() as connection:
            assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0006_models_and_assistants"
        assert {"records", "record_versions", "record_receipts", "record_search"} <= set(inspect(engine).get_table_names())
        command.downgrade(config, "0001_m1")
        assert inspect(engine).get_table_names() == ["alembic_version"]
        command.upgrade(config, "head")
        assert "records" in inspect(engine).get_table_names()
    finally:
        engine.dispose()
