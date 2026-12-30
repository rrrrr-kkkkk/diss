from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.core.security import authenticate
from app.modules.llm.gateway import Exhausted
from app.modules.safety.schema import document_assistant

router = APIRouter(prefix="/api/v1/knowledge", tags=["Documents"], dependencies=[Depends(authenticate)])


class IndexInput(BaseModel):
    folder_id: UUID
    repair: bool = False


class Question(BaseModel):
    folder_id: UUID
    question: str = Field(min_length=1, max_length=1000, pattern=r"\S")
    mode: Literal["documents", "research", "table"] = "documents"
    use_model: bool = True


@router.get("")
def status(request: Request):
    return request.app.state.knowledge.status()


@router.get("/files/{folder_id}")
def indexed_files(request: Request, folder_id: UUID, q: str = Query("", max_length=150),
                  offset: int = Query(0, ge=0, le=2_147_483_647), limit: int = Query(25, ge=1, le=100)):
    return request.app.state.knowledge.file_page(str(folder_id), q.strip(), offset, limit)


@router.get("/evaluations")
def evaluation_history(request: Request, offset: int = Query(0, ge=0, le=2_147_483_647),
                       limit: int = Query(10, ge=1, le=100)):
    return request.app.state.knowledge.evaluation_page(offset, limit)


@router.post("/index", status_code=202)
def index(request: Request, body: IndexInput):
    return request.app.state.knowledge.queue(str(body.folder_id), body.repair)


@router.post("/ask")
async def ask(request: Request, body: Question):
    knowledge = request.app.state.knowledge
    folder_id = str(body.folder_id)
    reply = await run_in_threadpool(knowledge.ask, folder_id, body.question, body.mode)
    reply.update(model=None, model_notice=None)
    if body.use_model and reply["sources"]:
        try:
            generated = await request.app.state.gateway.answer_documents(
                folder_id, body.question, body.mode, reply["sources"]
            )
        except Exhausted as error:
            reply["model_notice"] = str(error) + " Showing local evidence."
        else:
            conflicts = {number for conflict in reply["contradictions"] for number in conflict["sources"]}
            if generated["sufficient_evidence"] and conflicts.issubset(generated["citations"]):
                reply["model"] = generated["model"]
                reply["answer"] = generated["answer"]
            elif not reply["contradictions"]:
                reply["answer"] = "The retrieved passages don’t provide enough evidence to answer this question."
            else:
                reply["model_notice"] = "Showing the conflicting passages for review."
        await run_in_threadpool(knowledge.check_access, folder_id)
        await run_in_threadpool(request.app.state.safety.guard, document_assistant(body.mode),
                                "read_documents", folder_id, log_allowed=False)
    return reply


@router.post("/evaluate")
def evaluate(request: Request):
    return request.app.state.knowledge.run_evaluation()
