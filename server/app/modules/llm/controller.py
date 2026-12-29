from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request

from app.core.security import authenticate
from app.modules.llm.schema import AddModel, DefaultModel, DeleteModel, EditModel, Policy

router = APIRouter(prefix="/api/v1/llm", tags=["Models and assistants"], dependencies=[Depends(authenticate)])


@router.get("/models")
def list_models(request: Request):
    return request.app.state.gateway.catalog.list()


@router.post("/models", status_code=201)
def add_model(request: Request, body: AddModel):
    return request.app.state.gateway.catalog.save(body)


@router.patch("/models/{model_id}")
def edit_model(request: Request, model_id: UUID, body: EditModel):
    return request.app.state.gateway.catalog.save(body, str(model_id))


@router.post("/models/{model_id}/delete")
def delete_model(request: Request, model_id: UUID, body: DeleteModel):
    return request.app.state.gateway.catalog.remove(str(model_id), body.version)


@router.post("/default")
def select_default(request: Request, body: DefaultModel):
    return request.app.state.gateway.catalog.set_default(body)


@router.patch("/policy")
def edit_policy(request: Request, body: Policy):
    return request.app.state.gateway.catalog.set_policy(body)


@router.get("/usage")
def usage(request: Request, limit: Annotated[int, Query(ge=1, le=100)] = 10, include_content: bool = False,
          offset: Annotated[int, Query(ge=0, le=2_147_483_647)] = 0):
    return request.app.state.gateway.usage(limit=limit, include_content=include_content, offset=offset)


@router.get("/replies/{job_id}")
def reply_details(request: Request, job_id: UUID):
    return request.app.state.gateway.chat_result(str(job_id))


@router.post("/replies/{job_id}/confirm")
def confirm_action(request: Request, job_id: UUID):
    return request.app.state.gateway.confirm(str(job_id))
