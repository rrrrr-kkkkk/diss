from uuid import UUID

from fastapi import APIRouter, Depends, Path, Request
from fastapi.responses import HTMLResponse

from app.core.security import authenticate
from app.modules.agents.schema import Derive, MemoryInput, RunInput

router = APIRouter(prefix="/api/v1/assistants", tags=["Assistant runs and memory"], dependencies=[Depends(authenticate)])


@router.get("/runs")
def runs(request: Request):
    return request.app.state.agents.list()


@router.post("/runs", status_code=202)
def start(request: Request, body: RunInput):
    return request.app.state.agents.queue(body)


@router.get("/runs/{run_id}")
def detail(request: Request, run_id: UUID):
    return request.app.state.agents.detail(str(run_id))


@router.post("/runs/{run_id}/derive", status_code=202)
def derive(request: Request, run_id: UUID, body: Derive):
    return request.app.state.agents.queue(body, str(run_id))


@router.post("/runs/{run_id}/commitments/{index}")
def create_task(request: Request, run_id: UUID, index: int = Path(ge=0)):
    return request.app.state.agents.add_task(str(run_id), index)


@router.post("/runs/{run_id}/commitments/{index}/preview")
def preview_task(request: Request, run_id: UUID, index: int = Path(ge=0)):
    return request.app.state.agents.add_task(str(run_id), index, preview=True)


@router.get("/runs/{run_id}/presentation", response_class=HTMLResponse)
def download(request: Request, run_id: UUID):
    return HTMLResponse(request.app.state.agents.artifact(str(run_id)), headers={
        "Content-Disposition": 'attachment; filename="lumi-presentation.html"',
        "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        "X-Content-Type-Options": "nosniff",
    })


@router.get("/trends")
def trends(request: Request):
    return request.app.state.agents.trends()


@router.get("/memory")
def memory(request: Request):
    return request.app.state.agents.memory_list()


@router.post("/memory", status_code=201)
def remember(request: Request, body: MemoryInput):
    return request.app.state.agents.save_memory(body)


@router.patch("/memory/{item_id}")
def edit_memory(request: Request, item_id: UUID, body: MemoryInput):
    return request.app.state.agents.save_memory(body, str(item_id))


@router.post("/memory/{item_id}/delete")
def delete_memory(request: Request, item_id: UUID):
    return request.app.state.agents.delete_memory(str(item_id))


@router.post("/memory/{item_id}/resolve")
def resolve_memory(request: Request, item_id: UUID):
    return request.app.state.agents.resolve_memory(str(item_id))
