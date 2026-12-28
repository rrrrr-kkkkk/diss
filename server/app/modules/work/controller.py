import asyncio
import json
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from app.core.security import authenticate
from app.modules.work.schema import ChatInput, ChunkInput, CreateSchedule, EditSchedule, JobAction, QueueState, ReviewAction, ScheduleAction, UploadAction, UploadInput

router = APIRouter(prefix="/api/v1/work", tags=["Work"], dependencies=[Depends(authenticate)])


@router.get("")
def workspace(request: Request):
    return request.app.state.work.snapshot()


@router.post("/queue")
def queue_state(request: Request, body: QueueState):
    return request.app.state.work.set_queue_paused(body.paused)


@router.get("/events", response_class=StreamingResponse)
async def progress(request: Request):
    work = request.app.state.work

    async def events():
        previous = None
        for tick in range(120):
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
    return request.app.state.work.start_chat(body)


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
