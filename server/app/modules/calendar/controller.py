from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field

from app.core.security import authenticate
from app.modules.calendar.service import CreateEvent, EditEvent, Event, ExceptionEdit, interpret
from app.modules.records.schema import RecordView

router = APIRouter(prefix="/api/v1/calendar", tags=["Calendar"], dependencies=[Depends(authenticate)])


class Phrase(BaseModel):
    phrase: str = Field(min_length=1, max_length=120)
    timezone: str = Field(max_length=80)


@router.get("")
def calendar(request: Request, start: date, end: date, timezone: str = Query(max_length=80)):
    return request.app.state.calendar.list(start, end, timezone)


@router.post("/interpret")
def interpret_phrase(body: Phrase):
    return interpret(body.phrase, body.timezone)


class PreviewEvent(BaseModel):
    event: Event
    id: UUID | None = None
    occurrence: date | None = None


@router.post("/preview")
def preview(request: Request, body: PreviewEvent):
    return {"clashes": request.app.state.calendar.preview(body.event, str(body.id), str(body.occurrence))}


@router.post("/events", response_model=RecordView, status_code=201)
def create_event(request: Request, body: CreateEvent):
    return request.app.state.calendar.create(body)


@router.patch("/events/{event_id}", response_model=RecordView)
def edit_event(request: Request, event_id: UUID, body: EditEvent):
    return request.app.state.calendar.mutate(str(event_id), body, "edit")


@router.post("/events/{event_id}/exceptions", response_model=RecordView)
def event_exception(request: Request, event_id: UUID, body: ExceptionEdit):
    return request.app.state.calendar.mutate(str(event_id), body, body.action)
