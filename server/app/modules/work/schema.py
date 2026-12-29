from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

CHUNK_SIZE = 256 * 1024
UPLOAD_LIMIT = 8 * 1024 * 1024
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
Priority = Literal["low", "normal", "high"]
Assistant = Literal["general", "personal", "calendar", "task"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ChatInput(Input):
    operation_id: UUID
    thread_id: UUID
    message: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    assistant: Assistant = "general"
    model_id: UUID | None = None


class JobAction(Input):
    action: Literal["cancel", "stop", "retry", "continue", "delete", "restore"]
    version: int = Field(ge=0)


class ReviewAction(Input):
    action: Literal["done", "snooze", "reopen", "cancel"]


class ScheduleAction(Input):
    action: Literal["stop", "delete", "restore"]
    version: int = Field(ge=1)


class QueueState(Input):
    paused: bool


class ScheduleInput(Input):
    kind: Literal["reminder", "briefing"]
    title: Title
    timezone: str = Field(min_length=1, max_length=80)
    start_local: datetime
    repeat: Literal["none", "daily", "weekly"] = "none"
    enabled: bool = True

    @field_validator("title")
    @classmethod
    def single_line_title(cls, value):
        if any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError("Use a single line for the schedule title.")
        return value

    @model_validator(mode="after")
    def validate_schedule(self):
        if self.start_local.tzinfo is not None or not 1970 <= self.start_local.year <= 9997:
            raise ValueError("Use a local date and wall time.")
        if self.kind == "briefing" and self.repeat != "daily":
            raise ValueError("A daily briefing repeats daily.")
        return self


class CreateSchedule(ScheduleInput):
    operation_id: UUID


class EditSchedule(ScheduleInput):
    version: int = Field(ge=1)


class UploadInput(Input):
    operation_id: UUID
    name: str = Field(min_length=1, max_length=180)
    size: int = Field(ge=1, le=UPLOAD_LIMIT)
    digest: str = Field(pattern=r"^[a-f0-9]{64}$")

    @field_validator("name")
    @classmethod
    def text_only(cls, value):
        if any(ord(char) < 32 for char in value) or any(char in value for char in "/\\:"):
            raise ValueError("Use a file name only.")
        if not value.lower().endswith((".txt", ".md", ".csv", ".json", ".log")):
            raise ValueError("Use a UTF-8 text file.")
        return value


class ChunkInput(Input):
    offset: int = Field(ge=0, lt=UPLOAD_LIMIT)
    data: str = Field(min_length=4, max_length=((CHUNK_SIZE + 2) // 3) * 4)


class UploadAction(Input):
    action: Literal["pause", "resume", "cancel", "import"]
