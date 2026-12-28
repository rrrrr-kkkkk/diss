import json
from datetime import datetime, timedelta, timezone

import jwt
from pathlib import Path

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text

from app.core.config import local_profile
from app.core.security import AUDIENCE, ISSUER, SUBJECT
from app.main import create_app
from app.modules.settings.service import SettingsService

SERVER = Path(__file__).resolve().parents[1]
TOKEN = "local-backend-test-only-token"
ACCESS = {"Authorization": f"Bearer {TOKEN}"}


def test_connection_settings_and_logging(tmp_path):
    config_path = tmp_path / "settings.json"
    folder = tmp_path / "data"
    env = {"LOCAL_API_TOKEN": TOKEN, "DATA_FOLDER": str(folder), "API_PORT": "8002", "LOCAL_PROFILE_NAME": "Test Operator", "LOCAL_PROFILE_DISPLAY_NAME": "Operator"}
    with TestClient(create_app(env, config_path)) as client:
        assert client.get("/api/health").status_code == 401
        assert client.get("/api/health", headers={"Authorization": "Bearer wrong"}).status_code == 401
        assert client.post("/api/session", headers={"Authorization": "Bearer wrong"}).status_code == 401
        assert client.get("/api/health", headers=ACCESS).status_code == 401
        session = client.post("/api/session", headers=ACCESS)
        assert session.status_code == 200 and session.headers["cache-control"] == "no-store"
        token = session.json()["token"]
        auth = {"Authorization": f"Bearer {token}"}
        assert client.post("/api/session", headers=auth).status_code == 401
        health = client.get("/api/health", headers=auth)
        assert health.json()["profile"] == {"name": "Test Operator", "display_name": "Operator", "language": "en-IN"}
        assert health.json()["llm_key_configured"] is False
        assert client.get("/docs").status_code == 200
        preflight = {"Access-Control-Request-Method": "PATCH", "Access-Control-Request-Headers": "authorization"}
        assert client.options("/api/settings", headers={**preflight, "Origin": "http://127.0.0.1:5173"}).status_code == 200
        assert client.options("/api/settings", headers={**preflight, "Origin": "https://external.example"}).status_code == 400
        assert client.patch("/api/settings", headers=auth, json={"values": {"api_port": 8003}}).status_code == 422
        assert client.patch("/api/settings", headers=auth, json={"values": {"max_parallel_jobs": 17}}).status_code == 422
        assert not config_path.exists()
        update = client.patch("/api/settings", headers=auth, json={"values": {"dry_run_default": True, "max_parallel_jobs": 4}})
        assert update.status_code == 200
        fields = {item["key"]: item for item in update.json()}
        assert fields["max_parallel_jobs"]["pending"] and fields["max_parallel_jobs"]["active_value"] == 2
        assert fields["dry_run_default"]["active_value"] is True
        assert client.get("/api/health", headers=auth).json()["dry_run"] is True
    log = (folder / "logs/app.log").read_text()
    assert TOKEN not in log and token not in log and "Bearer" not in log
    entry = next(row for line in log.splitlines() if (row := json.loads(line))["run_id"] == health.headers["X-Run-ID"])
    assert entry["operation"] == "health" and entry["duration_ms"] >= 0
    restarted = SettingsService(config_path, env, {"api_port": 8004})
    assert restarted.active["max_parallel_jobs"] == 4 and restarted.active["api_port"] == 8004


def test_folder_picker_requires_session_and_leaves_settings_unchanged(tmp_path, monkeypatch):
    selected = tmp_path / "chosen folder"
    selected.mkdir()
    active = tmp_path / "active folder"
    settings_path = tmp_path / "settings.json"
    monkeypatch.setattr("app.modules.settings.controller.choose_directory", lambda initial: str(selected) if initial == active else None)
    with TestClient(create_app({"LOCAL_API_TOKEN": TOKEN, "DATA_FOLDER": str(active)}, settings_path)) as client:
        assert client.post("/api/settings/folder-picker").status_code == 401
        token = client.post("/api/session", headers=ACCESS).json()["token"]
        auth = {"Authorization": f"Bearer {token}"}
        response = client.post("/api/settings/folder-picker", headers=auth)
        assert response.status_code == 200
        assert response.json() == {"path": str(selected)}
        assert not settings_path.exists()


def test_session_rejects_invalid_claims_and_signatures(tmp_path):
    env = {"LOCAL_API_TOKEN": TOKEN, "DATA_FOLDER": str(tmp_path)}
    app = create_app(env, tmp_path / "settings.json")
    with TestClient(app) as client:
        now = datetime.now(timezone.utc)
        claims = {"iss": ISSUER, "aud": AUDIENCE, "sub": SUBJECT, "iat": now, "exp": now + timedelta(hours=1)}
        wrong_key = b"x" * 32
        for payload, key in [
            (claims, wrong_key),
            ({**claims, "exp": now - timedelta(seconds=1)}, app.state.session_key),
            ({**claims, "aud": "different-api"}, app.state.session_key),
            ({**claims, "sub": "another-profile"}, app.state.session_key),
            ({key: value for key, value in claims.items() if key != "exp"}, app.state.session_key),
        ]:
            token = jwt.encode(payload, key, algorithm="HS256")
            assert client.get("/api/health", headers={"Authorization": f"Bearer {token}"}).status_code == 401


def test_profile_uses_sample_only_when_requested():
    assert local_profile({})["name"] == "Local user"
    sample = {"PROFILE_FILE": "seed-data/profile/profile.json"}
    assert local_profile(sample)["name"] == "Meera Iyer"
    profile = local_profile({**sample, "LOCAL_PROFILE_NAME": "Alternate name"})
    assert profile["name"] == profile["display_name"] == "Alternate name"


def test_alembic_round_trip(tmp_path, monkeypatch):
    url = f"sqlite:///{(tmp_path / 'fresh.db').as_posix()}"
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("DATA_FOLDER", str(tmp_path))
    monkeypatch.setenv("SETTINGS_FILE", str(tmp_path / "settings.json"))
    config = Config(str(SERVER / "alembic.ini"))
    engine = create_engine(url)
    try:
        command.upgrade(config, "head")
        command.check(config)
        with engine.connect() as conn:
            assert conn.scalar(text("SELECT version_num FROM alembic_version")) == "0001_m1"
        command.downgrade(config, "base")
        assert "alembic_version" in inspect(engine).get_table_names()
        with engine.connect() as conn:
            assert conn.scalar(text("SELECT count(*) FROM alembic_version")) == 0
        command.upgrade(config, "head")
        with engine.connect() as conn:
            assert conn.scalar(text("SELECT version_num FROM alembic_version")) == "0001_m1"
    finally:
        engine.dispose()


def test_reset_and_data_folder_after_restart(tmp_path):
    settings_path = tmp_path / "config" / "settings.json"
    old_folder = tmp_path / "original data"
    new_folder = tmp_path / "chosen data"
    settings_path.parent.mkdir()
    settings_path.write_text(json.dumps({"data_folder": str(old_folder), "daily_briefing_time": "08:10"}))
    env = {"LOCAL_API_TOKEN": TOKEN}
    with TestClient(create_app(env, settings_path)) as client:
        jwt_token = client.post("/api/session", headers=ACCESS).json()["token"]
        auth = {"Authorization": f"Bearer {jwt_token}"}
        response = client.patch("/api/settings", headers=auth, json={
            "values": {"data_folder": str(new_folder), "daily_briefing_time": None},
        })
        assert response.status_code == 200
        fields = {item["key"]: item for item in response.json()}
        assert fields["daily_briefing_time"]["value"] == fields["daily_briefing_time"]["default_value"] == "07:30"
        assert fields["daily_briefing_time"]["source"] == "default"
        assert fields["data_folder"]["pending"]
        assert not new_folder.exists()
    assert "daily_briefing_time" not in json.loads(settings_path.read_text())
    old_log = (old_folder / "logs/app.log").read_bytes()
    with TestClient(create_app(env, settings_path)) as client:
        assert client.post("/api/session", headers=ACCESS).status_code == 200
        assert (new_folder / "lumi.db").is_file()
        assert (new_folder / "logs/app.log").is_file()
    assert (old_folder / "logs/app.log").read_bytes() == old_log
