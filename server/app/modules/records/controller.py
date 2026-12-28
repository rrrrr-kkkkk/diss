from datetime import datetime
from typing import Annotated
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request

from app.core.security import authenticate
from app.modules.records.schema import (
    CreateRecord, EditRecord, HistoryEntry, Kind, RecordAction, RecordPage,
    RecordView, RetentionResult, Sort, Status, View,
)

router = APIRouter(prefix="/api/records", tags=["Records"], dependencies=[Depends(authenticate)])
Page = Annotated[int, Query(ge=1, le=100_000)]
Limit = Annotated[int, Query(ge=1, le=100)]


@router.get("", response_model=RecordPage)
def list_records(
    request: Request, kind: Kind | None = None, view: View = "active",
    q: Annotated[str, Query(max_length=200)] = "",
    status: Status | None = None, pinned: bool | None = None,
    project: Annotated[str, Query(max_length=80)] = "",
    due_today: bool = False, overdue: bool = False, summary: bool = False, sort: Sort = "updated", page: Page = 1, limit: Limit = 40,
):
    timezone = request.app.state.settings.active["default_timezone"]
    today = datetime.now(ZoneInfo(timezone)).date().isoformat()
    results = request.app.state.records.list(
        kind=kind, view=view, query=q.strip(), status=status, pinned=pinned,
        project=project, due=today if due_today else None, overdue_before=today if overdue else None,
        sort=sort, page=page, limit=limit, summary=summary,
    )
    return {**results, "today": today}


@router.post("", response_model=RecordView, status_code=201)
def add_record(request: Request, payload: CreateRecord):
    return request.app.state.records.create(payload)


@router.post("/retention", response_model=RetentionResult)
def run_retention(request: Request, confirm: bool = False):
    return request.app.state.records.purge(confirm, request.app.state.settings.active["trash_retention_days"])


@router.get("/{record_id}", response_model=RecordView)
def get_record(request: Request, record_id: UUID):
    return request.app.state.records.get(str(record_id))


@router.patch("/{record_id}", response_model=RecordView)
def edit_record(request: Request, record_id: UUID, payload: EditRecord):
    return request.app.state.records.edit(str(record_id), payload)


@router.post("/{record_id}/actions", response_model=RecordView)
def record_action(request: Request, record_id: UUID, payload: RecordAction):
    return request.app.state.records.act(str(record_id), payload)


@router.get("/{record_id}/history", response_model=list[HistoryEntry])
def record_history(request: Request, record_id: UUID, page: Page = 1, limit: Limit = 50):
    return request.app.state.records.history(str(record_id), page, limit)
