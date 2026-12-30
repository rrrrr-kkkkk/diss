import re
from hashlib import sha256
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.dialects.sqlite import insert

from app.core.security import authenticate
from app.modules.automation.model import assistants, feedback
from app.modules.automation.schema import Correction, CustomAssistant, CustomDispatch, Dispatch, RouteMessage
from app.modules.records.repository import RecordError
from app.modules.work.controller import start_chat
from app.modules.work.schema import ChatInput

router = APIRouter(prefix="/api/v1/ask", dependencies=[Depends(authenticate)], tags=["Routing"])

PATTERNS = {
    "calendar": r"\b(calendar|schedule|reschedule|appointment|events?)\b",
    "task": r"\b(tasks?|to-do|todo|checklist|mark .* complete)\b",
    "personal": r"\b(remember|my preference|i prefer)\b",
    "general": r"^(what|why|how|who|when|where|explain|summarize|draft|help|hi|hello)\b|\?$",
}
REASONS = {
    "calendar": "Your message mentions scheduling or events.",
    "task": "Your message mentions tasks or a checklist.",
    "personal": "Your message mentions remembering a preference.",
    "general": "Your message reads like a general question or request.",
}


def fingerprint(message):
    return sha256(" ".join(message.casefold().split()).encode()).hexdigest()


@router.post("/route")
def route(request: Request, body: RouteMessage):
    message = body.message.casefold()
    with request.app.state.work.engine.connect() as connection:
        choice = connection.scalar(select(feedback.c.assistant).where(feedback.c.fingerprint == fingerprint(body.message)))
        profiles = connection.execute(select(assistants).order_by(assistants.c.id)).mappings().all()
    if choice is not None:
        return {"matches": [] if choice == "none" else [{"assistant": choice, "reason": "You corrected this routing before."}]}
    custom = [{"assistant": "general", "reason": "Your request matches the profile's routing keyword.",
               "profile_id": row["id"], "name": row["profile"]["name"]} for row in profiles
              if row["profile"].get("enabled", True)
              and re.search(r"(?<!\w)" + re.escape(row["profile"]["keyword"].casefold()) + r"(?!\w)", message)]
    matches = [name for name in ("calendar", "task", "personal") if re.search(PATTERNS[name], message)]
    if not matches and not custom and re.search(PATTERNS["general"], message):
        matches = ["general"]
    return {"matches": [*custom[:5], *[{"assistant": name, "reason": REASONS[name]} for name in matches]]}


@router.post("/feedback")
def correct(request: Request, body: Correction):
    with request.app.state.work.write() as connection:
        statement = insert(feedback).values(fingerprint=fingerprint(body.message), assistant=body.assistant)
        connection.execute(statement.on_conflict_do_update(index_elements=[feedback.c.fingerprint],
                                                          set_={"assistant": body.assistant}))
    return {"saved": True}


@router.post("/dispatch")
def dispatch(request: Request, body: Dispatch):
    return start_chat(request, ChatInput.model_validate(body.model_dump()))


@router.get("/assistants")
def list_assistants(request: Request):
    with request.app.state.work.engine.connect() as connection:
        return [{"id": row["id"], **row["profile"]} for row in connection.execute(
            select(assistants).order_by(assistants.c.id)).mappings()]


@router.patch("/assistants/{profile_id}")
def save_assistant(request: Request, profile_id: UUID, body: CustomAssistant):
    key = str(profile_id)
    profile = body.model_dump()
    with request.app.state.work.write() as connection:
        if not connection.scalar(select(assistants.c.id).where(assistants.c.id == key)):
            if len(connection.scalars(select(assistants.c.id).limit(30)).all()) >= 30:
                raise RecordError(409, "The workspace supports up to 30 custom assistants.")
        statement = insert(assistants).values(id=key, profile=profile)
        connection.execute(statement.on_conflict_do_update(index_elements=[assistants.c.id], set_={"profile": profile}))
    return {"id": key, **profile}


@router.post("/assistants/{profile_id}/dispatch")
def dispatch_custom(request: Request, profile_id: UUID, body: CustomDispatch):
    with request.app.state.work.engine.connect() as connection:
        profile = connection.scalar(select(assistants.c.profile).where(assistants.c.id == str(profile_id)))
    if profile is None:
        raise RecordError(404, "Custom assistant not found.")
    if not profile.get("enabled", True):
        raise RecordError(409, "This custom assistant is turned off.")
    message = f"Custom assistant preferences:\n{profile['instructions']}\n\nUser request:\n{body.message}"
    if len(message) > 4000:
        raise RecordError(422, "Shorten the request for this custom assistant.")
    return start_chat(request, ChatInput(operation_id=body.operation_id, thread_id=body.thread_id, message=message))
