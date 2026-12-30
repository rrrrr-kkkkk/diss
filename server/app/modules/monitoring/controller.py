import platform
import re
from threading import Lock
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field, StrictBool
from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert

from app.core.security import authenticate
from app.modules.monitoring.model import monitoring
from app.modules.monitoring.quality import cases, evaluate
from app.modules.monitoring.reports import cost_report, run_attempt_page, run_lookup
from app.modules.records.repository import RecordError
from app.modules.work.schema import Input
from app.modules.work.service import stamp

router = APIRouter(prefix="/api/v1/monitoring", dependencies=[Depends(authenticate)], tags=["Monitoring"])
RUN_ID = r"^[a-fA-F0-9-]{32,36}(?::[0-9]{1,9})?$"
OPERATION = re.compile(r"^[a-z_]{1,80}$")


class Consent(Input):
    enabled: StrictBool


class Comparison(Input):
    baseline: Literal["baseline", "grounded"]
    candidate: Literal["baseline", "grounded"]
    per_category: int = Field(2, ge=1, le=4)


def read(state, key):
    with state.work.engine.connect() as connection:
        return connection.scalar(select(monitoring.c.data).where(monitoring.c.key == key))


def write(state, key, data):
    with state.work.write() as connection:
        insert_row = insert(monitoring).values(key=key, data=data)
        connection.execute(insert_row.on_conflict_do_update(index_elements=[monitoring.c.key], set_={"data": data}))


@router.get("/overview")
def overview(request: Request):
    state = request.app.state
    return {"cost": cost_report(state.work.engine, ZoneInfo(state.settings.active["default_timezone"])),
            "health": {"status": "healthy", "started_at": state.started_at, "recovered_jobs": state.recovered_jobs,
                       "recovery_ms": state.recovery_ms}}


@router.get("/run")
def lookup(request: Request, id: str = Query(pattern=RUN_ID), include_attempts: bool = True):
    return run_lookup(request.app.state, id.lower(), include_attempts)


@router.get("/run/attempts")
def lookup_attempts(request: Request, id: str = Query(pattern=RUN_ID), through: int = Query(ge=0, le=2**63 - 1),
                    offset: int = Query(0, ge=0, le=2_147_483_647), limit: int = Query(25, ge=1, le=100)):
    return run_attempt_page(request.app.state.work.engine, id.lower(), through, offset, limit)


@router.get("/crash")
def crash_preview(request: Request):
    state = request.app.state
    consent = read(state, "crash") or {}
    enabled = consent.get("enabled", False)
    since = consent.get("since", "")
    latest = state.observer.recent(lambda row: isinstance(row.get("status"), int) and row["status"] >= 500
                                  and isinstance(row.get("timestamp"), str) and row["timestamp"] >= since, 1) if enabled else []
    report = None
    if latest:
        row = latest[0]
        operation = row.get("operation", "")
        report = {"type": "server_error", "operation": operation if isinstance(operation, str) and OPERATION.fullmatch(operation) else "unknown",
                  "status": row["status"], "app_version": request.app.version, "system": platform.system()}
    return {"enabled": enabled, "report": report}


@router.patch("/crash")
def crash_consent(request: Request, body: Consent):
    state = request.app.state
    previous = read(state, "crash") or {}
    if previous.get("enabled") != body.enabled:
        write(state, "crash", {"enabled": body.enabled, "since": stamp()})
    return crash_preview(request)


@router.get("/quality")
def latest_quality(request: Request):
    return {"report": read(request.app.state, "quality")}


@router.get("/quality/cases")
def synthetic_cases(per_category: int = Query(2, ge=1, le=4)):
    return {"cases": cases(per_category)}


@router.post("/quality")
async def compare(request: Request, body: Comparison):
    state = request.app.state
    if body.baseline == body.candidate:
        raise RecordError(422, "Choose two different prompt versions.")
    lock: Lock = state.quality_lock
    if not lock.acquire(blocking=False):
        raise RecordError(409, "A comparison is already running.")
    try:
        report = await evaluate(state, body.baseline, body.candidate, body.per_category)
        write(state, "quality", report)
        return report
    finally:
        lock.release()
