from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request

from app.core.security import authenticate
from app.modules.files.service import FolderGrant

router = APIRouter(prefix="/api/v1", tags=["Files and changes"], dependencies=[Depends(authenticate)])


@router.get("/files/folders")
def list_folders(request: Request):
    return request.app.state.files.list()


@router.post("/files/folders", status_code=201)
def allow_folder(request: Request, body: FolderGrant):
    return request.app.state.files.add(body)


@router.post("/files/folders/{folder_id}/revoke")
def revoke_folder(request: Request, folder_id: UUID):
    return request.app.state.files.revoke(str(folder_id))


@router.get("/files/folders/{folder_id}/entries")
def browse(request: Request, folder_id: UUID, path: str = Query("", max_length=1000),
           offset: int = Query(0, ge=0), limit: int = Query(100, ge=1, le=200)):
    return request.app.state.files.browse(str(folder_id), path, offset, limit)


@router.get("/changes")
def changes(request: Request, after: int = Query(0, ge=0, le=2**63 - 1), limit: int = Query(100, ge=1, le=200)):
    return request.app.state.files.changes(after, limit)
