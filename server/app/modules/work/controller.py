import asyncio
import json
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse

from app.core.security import authenticate
from app.modules.work.schema import Assistant, ChatInput, ChunkInput, CreateSchedule, EditSchedule, JobAction, QueueState, ReviewAction, ScheduleAction, UploadAction, UploadInput

router = APIRouter(prefix="/api/v1/work", tags=["Work"], dependencies=[Depends(authenticate)])


@router.get("")
def workspace(request: Request):
    return request.app.state.work.snapshot()


@router.post("/queue")
def queue_state(request: Request, body: QueueState):
    return request.app.state.work.set_queue_paused(body.paused)


@router.get("/events", response_class=StreamingResponse)
async def progress(request: Request):
    state = request.app.state
    work = state.work
    session = state.session_key

    async def events():
        previous = None
        for tick in range(120):
            if state.maintenance or state.session_key != session:
                return
            result = await asyncio.to_thread(work.snapshot, previous)
            if result is not None:
                previous = result["sequence"]
                yield "event: workspace\ndata: " + json.dumps(result, ensure_ascii=False) + "\n\n"
            elif tick % 15 == 0:
                yield ": heartbeat\n\n"
            if await request.is_disconnected():
                return
            await asyncio.sleep(0.35)
        yield "event: reconnect\n\n"

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.post("/chat", status_code=201)
def start_chat(request: Request, body: ChatInput):
    gateway = request.app.state.gateway
    cleaned = body.model_copy(update={"message": gateway.redact(body.message)})
    return request.app.state.work.start_chat(cleaned, choose_model=lambda: gateway.catalog.choose(body.model_id))


@router.get("/chat/history")
def chat_history(request: Request, thread_id: UUID | None = None,
                 search: Annotated[str, Query(max_length=200)] = "",
                 offset: Annotated[int, Query(ge=0)] = 0, assistant: Assistant | None = None):
    return request.app.state.work.chat_history(str(thread_id) if thread_id else None, search, offset, assistant=assistant)


@router.post("/chat/history/{thread_id}/delete")
def delete_chat(request: Request, thread_id: UUID, assistant: Assistant):
    return request.app.state.work.delete_chat(str(thread_id), assistant)


@router.post("/jobs/{job_id}/actions")
def job_action(request: Request, job_id: UUID, body: JobAction):
    return request.app.state.work.action(str(job_id), body)


@router.post("/jobs/{job_id}/review")
def review_job(request: Request, job_id: UUID, body: ReviewAction):
    return request.app.state.work.review(str(job_id), body.action)


@router.post("/schedules", status_code=201)
def add_schedule(request: Request, body: CreateSchedule):
    return request.app.state.work.change_schedule(body)


@router.patch("/schedules/{schedule_id}")
def edit_schedule(request: Request, schedule_id: UUID, body: EditSchedule):
    return request.app.state.work.change_schedule(body, str(schedule_id))


@router.post("/schedules/{schedule_id}/actions")
def schedule_action(request: Request, schedule_id: UUID, body: ScheduleAction):
    return request.app.state.work.schedule_action(str(schedule_id), body)


@router.post("/uploads", status_code=201)
def add_upload(request: Request, body: UploadInput):
    return request.app.state.work.begin_upload(body)


@router.post("/uploads/{upload_id}/chunks")
def upload_chunk(request: Request, upload_id: UUID, body: ChunkInput):
    return request.app.state.work.add_chunk(str(upload_id), body)


@router.post("/uploads/{upload_id}/actions")
def upload_action(request: Request, upload_id: UUID, body: UploadAction):
    return request.app.state.work.upload_action(str(upload_id), body.action)
