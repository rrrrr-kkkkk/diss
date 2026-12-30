from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, Field, StringConstraints, model_validator

from app.modules.work.schema import Assistant, Input

Message = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
Variable = Annotated[str, StringConstraints(pattern=r"^[A-Za-z_][A-Za-z0-9_]{0,39}$")]
Mailbox = Annotated[str, StringConstraints(max_length=254, pattern=r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$")]
Choice = Assistant | Literal["none"]


class RouteMessage(Input):
    message: Message


class Correction(RouteMessage):
    assistant: Choice


class Dispatch(RouteMessage):
    assistant: Assistant
    operation_id: UUID
    thread_id: UUID


class CustomAssistant(Input):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    instructions: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]
    keyword: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=80)]
    enabled: bool = True


class CustomDispatch(RouteMessage):
    operation_id: UUID
    thread_id: UUID


class Step(Input):
    id: UUID
    kind: Literal["set", "condition", "loop", "subworkflow", "assert", "approval", "create_task", "weekly_summary", "email_draft", "plugin"]
    variable: Variable = "value"
    value: str = Field("", max_length=1000)
    count: int = Field(1, ge=1, le=20)
    loop_steps: int = Field(0, ge=0, le=40)
    skip: int = Field(1, ge=1, le=40)
    workflow_id: UUID | None = None
    workflow_version: int | None = Field(None, ge=1)
    subject: str = Field("Weekly recap", max_length=160)
    approval_minutes: int | None = Field(None, ge=1, le=1440)
    recipient: Mailbox | None = None
    alternate_reviewer: Mailbox | None = None
    program: str = Field("", max_length=6000)


class Definition(Input):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    steps: list[Step] = Field(min_length=1, max_length=40)
    schedule_at: AwareDatetime | None = None
    repeat: Literal["once", "daily", "weekly"] = "once"
    timezone: str = Field("UTC", max_length=100)
    event: Literal["inbox", "calendar", "workflow_finished", "file_changed"] | None = None
    source_workflow: UUID | None = None
    folder_id: UUID | None = None

    @model_validator(mode="after")
    def check_trigger(self):
        if self.repeat != "once" and self.schedule_at is None:
            raise ValueError("Set a start date for a repeating schedule.")
        if (self.event == "workflow_finished") != (self.source_workflow is not None):
            raise ValueError("Select the source workflow for a completion trigger.")
        if (self.event == "file_changed") != (self.folder_id is not None):
            raise ValueError("Select an allowed folder for a file trigger.")
        if self.event is not None and self.schedule_at is not None:
            raise ValueError("Choose one trigger per version.")
        return self


class SaveWorkflow(Definition):
    version: int = Field(ge=0)


class Restore(Input):
    version: int = Field(ge=1)
    source: int = Field(ge=1)


class Run(Input):
    id: UUID
    version: int = Field(ge=1)
    mode: Literal["simulate", "run"]


class ReviewRun(Input):
    decision: Literal["approve", "deny"]


class AlternateAccess(Input):
    run_id: UUID
    code: str = Field(pattern=r"^[a-f0-9]{32}$")


class AlternateReview(AlternateAccess, ReviewRun):
    pass
