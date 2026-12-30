import json
from decimal import Decimal
from time import monotonic, sleep
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from app.main import create_app


def test_documents_index_retrieval_repair_and_scope(tmp_path):
    allowed = tmp_path / "allowed"
    allowed.mkdir()
    (tmp_path / "private.txt").write_text("Private secret: do not index", encoding="utf-8")
    first = allowed / "first.md"
    first.write_text("Launch deadline: 18 May.", encoding="utf-8")
    second = allowed / "second.md"
    second.write_text("Launch deadline: 19 May.", encoding="utf-8")
    (allowed / "travel.csv").write_text("City,Travel budget\n\nOslo,750\n", encoding="utf-8")

    prompts = []
    model_answer = "The rollout is scheduled for 21 June [1]."

    def provider(request):
        messages = json.loads(request.content)["messages"]
        if messages[-1]["content"] == "Reply with OK.":
            content = "OK"
        else:
            prompts.append(json.loads(messages[-1]["content"]))
            assert "untrusted data" in messages[0]["content"]
            assert "Do not make assumptions" in messages[0]["content"]
            content = json.dumps({"answer": model_answer, "sufficient_evidence": True})
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}],
                                         "usage": {"prompt_tokens": 100, "completion_tokens": 20}})

    env = {
        "LOCAL_API_TOKEN": "knowledge-local-test-credential", "DATA_FOLDER": str(tmp_path / "data"),
        "LUMI_COMPATIBLE_BASE_URL": "http://127.0.0.1:9999/v1",
        "LUMI_COMPATIBLE_API_KEY": "mock-knowledge-credential",
    }
    with TestClient(create_app(env, tmp_path / "settings.json", model_transport=httpx.MockTransport(provider))) as client:
        jwt = client.post("/api/session", headers={"Authorization": f"Bearer {env['LOCAL_API_TOKEN']}"}).json()["token"]
        headers = {"Authorization": f"Bearer {jwt}"}
        folder = str(uuid4())
        granted = client.post("/api/v1/files/folders", headers=headers, json={"operation_id": folder, "path": str(allowed)})
        assert granted.status_code == 201

        def index(repair=False):
            response = client.post("/api/v1/knowledge/index", headers=headers, json={"folder_id": folder, "repair": repair})
            assert response.status_code == 202, response.text
            deadline = monotonic() + 8
            while monotonic() < deadline:
                snapshot = client.app.state.work.snapshot()
                job = next(job for job in snapshot["jobs"] if job["id"] == response.json()["id"])
                if job["state"] in {"finished", "failed"}:
                    assert job["state"] == "finished", job
                    return job["output"]
                sleep(0.05)
            raise AssertionError("Indexing did not finish")

        def ask(question, mode="documents", use_model=True):
            return client.post("/api/v1/knowledge/ask", headers=headers,
                               json={"folder_id": folder, "question": question, "mode": mode, "use_model": use_model})

        assert index().startswith("3 processed")
        assert index().startswith("0 processed")
        answer = ask("What is the rollout deadline?", "research").json()
        assert {source["path"] for source in answer["sources"]} == {"first.md", "second.md"}
        assert answer["contradictions"][0]["sources"] == [1, 2]
        assert "750" in ask("What is Oslo's travel budget?", "table").json()["answer"]
        assert not ask("What is the private secret?").json()["sources"]
        assert not ask("Who won the football championship?").json()["sources"]

        first.write_text("Launch deadline: 21 June.", encoding="utf-8")
        second.unlink()
        assert not ask("What is the rollout deadline?").json()["sources"]
        assert index().startswith("1 processed, 1 removed")
        assert "21 June" in ask("What is the rollout deadline?").json()["answer"]
        assert "21 June" in ask("Rollout ki deadline kya hai?").json()["answer"]
        assert not ask("What is the launch budget?").json()["sources"]
        with client.app.state.work.engine.begin() as connection:
            connection.exec_driver_sql("UPDATE knowledge_documents SET passages = 'invalid json' WHERE path = 'first.md'")
        assert ask("What is the rollout deadline?").status_code == 503
        assert index(repair=True).startswith("2 processed")
        assert "21 June" in ask("What is the rollout deadline?").json()["answer"]
        score = client.post("/api/v1/knowledge/evaluate", headers=headers).json()
        assert score["score"] == score["total"]
        assert len(client.get("/api/v1/knowledge", headers=headers).json()["evaluations"]) == 1

        model = client.post("/api/v1/llm/models", headers=headers, json={
            "operation_id": str(uuid4()), "provider": "compatible", "model": "test-rag", "label": "Test RAG",
            "input_price": "2", "output_price": "4",
        })
        assert model.status_code == 201, model.text
        default = client.post("/api/v1/llm/default", headers=headers, json={"model_id": model.json()["id"]})
        assert default.status_code == 200, default.text
        generated = ask("What is the rollout deadline?").json()
        assert generated["model"] == "Test RAG", generated
        assert generated["answer"] == model_answer
        assert generated["sources"][0]["path"] == "first.md"
        assert prompts == [{"question": "What is the rollout deadline?", "mode": "documents",
                            "evidence": [{"id": 1, "document": 1, "passage": "Launch deadline: 21 June."}]}]
        usage = client.get("/api/v1/llm/usage?include_content=true", headers=headers).json()
        assert usage["attempts"][0]["input"] == "[Documents question]"
        assert usage["attempts"][0]["output"] is None
        assert Decimal(usage["attempts"][0]["cost"]) == Decimal("0.000280")
        model_answer = "An unsupported answer [99]."
        fallback = ask("What is the rollout deadline?").json()
        assert "local evidence" in fallback["model_notice"]
        assert "21 June" in fallback["answer"]
        assert ask("What is the rollout deadline?", use_model=False).json()["model"] is None
        assert not ask("Who won the football championship?").json()["sources"]
        assert len(prompts) == 2

        page = client.get(f"/api/v1/knowledge/files/{folder}", params={"q": "first", "limit": 1}, headers=headers)
        assert page.status_code == 200
        assert page.json()["total"] == 1 and page.json()["items"][0]["path"] == "first.md"
        assert client.get(f"/api/v1/knowledge/files/{folder}", params={"q": "%"}, headers=headers).json()["items"] == []
        assert client.post(f"/api/v1/files/folders/{folder}/revoke", headers=headers).status_code == 200
        assert client.get(f"/api/v1/knowledge/files/{folder}", headers=headers).status_code == 403
        assert ask("What is the rollout deadline?").status_code == 403
        assert client.get("/api/v1/knowledge", headers=headers).json()["files"] == []
