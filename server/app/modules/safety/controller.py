import asyncio
from secrets import token_bytes
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse

from app.core.security import authenticate
from app.modules.records.repository import RecordError
from app.modules.safety.data import erase_workspace, export_workspace
from app.modules.safety.schema import ApprovalDecision, Erase, Sample, SavePermissions, SavePolicy, SaveWorkspaceSettings

router = APIRouter(prefix="/api/v1/safety", tags=["Safety and privacy"], dependencies=[Depends(authenticate)])


@router.get("/rules")
def rules(request: Request):
    return request.app.state.safety.policy()


@router.patch("/rules")
def save_rules(request: Request, body: SavePolicy):
    return request.app.state.safety.save_policy(body)


@router.patch("/rules/permissions")
def save_permissions(request: Request, body: SavePermissions):
    return request.app.state.safety.save_policy(body)


@router.patch("/rules/settings")
def save_workspace_settings(request: Request, body: SaveWorkspaceSettings):
    return request.app.state.safety.save_policy(body, partial=True)


@router.post("/rules/test")
def test_rule(request: Request, body: Sample):
    return request.app.state.safety.sample(body)


@router.get("/approvals")
def approvals(request: Request):
    return request.app.state.safety.approval_list()


@router.post("/approvals/{request_id}")
def decide(request: Request, request_id: UUID, body: ApprovalDecision):
    state = request.app.state
    safety = state.safety
    item = safety.get_approval(str(request_id))
    if body.decision == "deny":
        return {"approval": safety.public_approval(safety.deny(str(request_id))), "result": None}
    if item["status"] not in {"pending", "approved", "applied"}:
        raise RecordError(409, f"This approval is {item['status']}.")
    target = item["target"]
    if item["status"] == "applied":
        result = item["result"]
    elif target["kind"] == "chat":
        result = state.gateway.confirm(target["id"], approval_id=item["id"])
    else:
        result = state.agents.add_task(target["id"], target["index"], approval_id=item["id"])
    return {"approval": safety.public_approval(safety.get_approval(str(request_id))), "result": result}


@router.get("/audit")
def audit(request: Request, q: str = Query("", max_length=100), offset: int = Query(0, ge=0, le=2**63 - 1),
          limit: int = Query(50, ge=1, le=100), through: int | None = Query(None, ge=0, le=2**63 - 1)):
    return request.app.state.safety.list_audit(q.strip(), offset, limit, through)


@router.get("/audit/verify")
def verify(request: Request):
    return request.app.state.safety.verify()


@router.get("/privacy")
def privacy(request: Request, offset: int = Query(0, ge=0), reveal: bool = False):
    if reveal:
        request.app.state.safety.log("all", "view_private_data", "allow", "User chose to reveal local privacy mappings.")
    return request.app.state.safety.privacy(offset, reveal)


@router.get("/alerts")
def alerts(request: Request):
    return request.app.state.safety.alerts()


@router.get("/export")
def export(request: Request):
    state = request.app.state
    state.safety.log("all", "export", "allow", "User requested a local workspace export.")
    return JSONResponse(export_workspace(state.work.engine), headers={
        "Content-Disposition": 'attachment; filename="lumi-workspace.json"',
        "Cache-Control": "no-store",
    })


@router.post("/erase")
async def erase(request: Request, body: Erase):
    state = request.app.state
    if state.maintenance:
        raise RecordError(409, "Workspace maintenance is already running.")
    state.maintenance = True
    try:
        try:
            async with asyncio.timeout(5):
                while state.active_requests > 1:
                    await asyncio.sleep(0.05)
        except TimeoutError:
            raise RecordError(409, "An active request is still running. Wait for it to finish, then retry erasure.") from None
        operation = asyncio.create_task(erase_after_drain(state))
        try:
            return await asyncio.shield(operation)
        except asyncio.CancelledError:
            # A disconnected browser must not reopen the workspace before the wipe completes.
            await asyncio.gather(operation, return_exceptions=True)
            raise
    finally:
        state.maintenance = False


async def erase_after_drain(state):
    state.worker_closing.set()
    try:
        await state.worker
        state.session_key = token_bytes(32)
        return await asyncio.to_thread(erase_workspace, state.work.engine, state.observer)
    except (OSError, RuntimeError):
        raise RecordError(503, "Erasure could not be verified. Reconnect and retry after checking local storage.") from None
    finally:
        state.start_worker()
