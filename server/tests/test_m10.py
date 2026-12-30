from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import insert, select, update

from app.main import create_app
from app.modules.llm.model import attempts, configuration, models
from app.modules.llm.providers import ModelOutput, ProviderFailure
from app.modules.monitoring.quality import summarize
from app.modules.records.schema import CreateRecord
from app.modules.work.model import jobs


def test_cost_lookup_and_crash_privacy_with_large_attempt_history(tmp_path):
    token = "monitoring-isolated-test-token"
    app = create_app({"LOCAL_API_TOKEN": token, "DATA_FOLDER": str(tmp_path / "store")}, tmp_path / "settings.json")
    secret = "private notes and contact alice@example.test"

    @app.get("/api/test/failing")
    def failing():
        return JSONResponse({"detail": secret}, status_code=500)

    with TestClient(app) as client:
        session = client.post("/api/session", headers={"Authorization": f"Bearer {token}"}).json()["token"]
        client.headers["Authorization"] = f"Bearer {session}"
        base = "/api/v1/monitoring"
        assert client.get(base + "/crash").json() == {"enabled": False, "report": None}
        old_failure = client.get("/api/test/failing")
        assert client.patch(base + "/crash", json={"enabled": True}).json()["report"] is None
        failure = client.get("/api/test/failing")
        report = client.get(base + "/crash").json()["report"]
        assert report["status"] == 500 and report["operation"] == "failing"
        assert secret not in str(report)
        assert client.get(base + "/run", params={"id": failure.headers["X-Run-ID"]}).json()["trace"][0]["status"] == 500
        assert client.patch(base + "/crash", json={"enabled": False}).json()["report"] is None

        run_id = str(uuid4())
        now = datetime.now(timezone.utc)
        with app.state.work.write() as connection:
            connection.execute(insert(attempts), [{
                "job_id": run_id, "generation": 0, "provider": "compatible", "model": secret,
                "status": "succeeded", "input": secret, "output": secret, "input_tokens": 1, "output_tokens": 1,
                "cost": "0.002" if index % 100 else None, "created_at": (now - timedelta(days=(index % 20) + 1)).isoformat(),
            } for index in range(10_050)])
        trace = client.get(base + "/run", params={"id": run_id}).json()
        assert len(trace["attempts"]) == 100 and trace["more_attempts"]
        metadata = client.get(base + "/run", params={"id": run_id, "include_attempts": "false"}).json()
        assert metadata["attempts"] == []
        assert metadata["attempt_summary"]["total"] == 10_050
        assert metadata["attempt_summary"]["cost"] == pytest.approx(19.898)
        assert metadata["attempt_summary"]["unknown"] == 101
        attempt_params = {"id": run_id, "through": metadata["attempt_summary"]["through"]}
        first_page = client.get(base + "/run/attempts", params=attempt_params).json()
        last_page = client.get(base + "/run/attempts", params={**attempt_params, "offset": 10_025}).json()
        assert first_page["total"] == last_page["total"] == 10_050
        assert first_page["offset"] == 0 and last_page["offset"] == 10_025
        assert len(first_page["items"]) == len(last_page["items"]) == 25
        assert first_page["items"] != last_page["items"]
        assert secret not in str(trace) and "alice@example.test" not in str(trace)
        overview = client.get(base + "/overview").json()
        assert overview["cost"]["unknown"] == 101
        assert 7 <= overview["cost"]["training_days"] <= 20
        assert len(overview["cost"]["quarter"]) == 200
        assert overview["cost"]["quarter"] == sorted(overview["cost"]["quarter"])
        assert overview["health"]["status"] == "healthy"
        assert client.get(base + "/run", params={"id": old_failure.headers["X-Run-ID"]}).status_code == 200


def test_quality_runs_synthetic_cases_and_persists_only_scores(tmp_path, monkeypatch):
    token = "monitoring-isolated-quality-token"
    env = {"LOCAL_API_TOKEN": token, "DATA_FOLDER": str(tmp_path / "store"),
           "LUMI_COMPATIBLE_BASE_URL": "http://127.0.0.1:9999/v1", "LUMI_COMPATIBLE_API_KEY": "mock-only"}
    app = create_app(env, tmp_path / "settings.json")
    calls = []

    async def generate(provider, model, system, user, timeout, output_limit):
        calls.append(system)
        text = '{"first_pass":true,"second_pass":true}' if system.startswith("Score the two") else '{"answer":"Synthetic answer"}'
        return ModelOutput(text, 30, 10)

    with TestClient(app) as client:
        session = client.post("/api/session", headers={"Authorization": f"Bearer {token}"}).json()["token"]
        client.headers["Authorization"] = f"Bearer {session}"
        monkeypatch.setattr(app.state.gateway.providers, "generate", generate)
        model_id = str(uuid4())
        with app.state.work.write() as connection:
            connection.execute(insert(models).values(id=model_id, provider="compatible", model="mock", label="Mock",
                                                     input_price="1.00", output_price="2.00", strength=1, enabled=1, version=1))
            connection.execute(update(configuration).where(configuration.c.id == 1).values(settings={"default_model_id": model_id}))
        path = "/api/v1/monitoring/quality"
        assert len(client.get(path + "/cases", params={"per_category": 2}).json()["cases"]) == 10
        response = client.post(path, json={"baseline": "baseline", "candidate": "grounded", "per_category": 1})
        assert response.status_code == 200, response.text
        report = response.json()
        assert len(calls) == 15 and len(report["categories"]) == 5
        assert report["verdict"] == "inconclusive"
        assert report["p_value"] == 1
        assert client.get(path).json()["report"] == report
        assert "Synthetic answer" not in str(report)

        async def stalled(*args):
            raise ProviderFailure("timeout")

        monkeypatch.setattr(app.state.gateway.providers, "generate", stalled)
        failed = client.post(path, json={"baseline": "baseline", "candidate": "grounded", "per_category": 1})
        assert failed.status_code == 502
        assert client.get(path).json()["report"] == report


def test_paired_comparison_detects_consistent_candidate_gain():
    rows = [(category, False, True) for category in ("calendar", "task", "documents", "email", "workflow") for _ in range(2)]
    result = summarize(rows)
    assert result["verdict"] == "candidate_better"
    assert result["p_value"] < .05


def test_interrupted_save_and_startup_recovery(tmp_path):
    token = "monitoring-isolated-recovery-token"
    env = {"LOCAL_API_TOKEN": token, "DATA_FOLDER": str(tmp_path / "store")}
    settings = tmp_path / "settings.json"
    app = create_app(env, settings)
    record = CreateRecord(operation_id=uuid4(), kind="task", fields={"title": "Recovery fixture"})

    def interrupt(connection, row):
        raise RuntimeError("Injected failure before commit")

    with TestClient(app):
        with pytest.raises(RuntimeError, match="Injected failure"):
            app.state.records.create(record, after_save=interrupt)
        committed = app.state.records.create(record)
        assert app.state.records.create(record)["id"] == committed["id"]
        with app.state.work.write() as connection:
            row = app.state.work.insert_job(connection, "chat", "Synthetic interrupted job", {}, 1, state="running")
    restarted = create_app(env, settings)
    with TestClient(restarted):
        assert restarted.state.recovered_jobs == 1
        with restarted.state.work.engine.connect() as connection:
            assert connection.scalar(select(jobs.c.state).where(jobs.c.id == row["id"])) == "stopped"

    malformed = '{"broken":'
    settings.write_text(malformed)
    with pytest.raises(ValueError, match="Expected a readable JSON object"):
        with TestClient(create_app(env, settings)):
            pass
    assert settings.read_text() == malformed
