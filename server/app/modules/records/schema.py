import json
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, JsonValue, StringConstraints, model_validator

Kind = Literal["task", "note", "event", "conversation", "message", "workflow", "memory"]
Status = Literal["open", "done"]
Priority = Literal["low", "medium", "high"]
View = Literal["active", "archived", "trash"]
Sort = Literal["updated", "title", "due", "priority"]
Action = Literal["archive", "unarchive", "trash", "recover", "restore"]


class RecordFields(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]
    body: str = Field(default="", max_length=50_000)
    project: Annotated[str, StringConstraints(strip_whitespace=True, max_length=80)] = ""
    status: Status = "open"
    priority: Priority = "medium"
    due: date | None = None
    pinned: bool = False
    details: dict[str, JsonValue] = Field(default_factory=dict)

    @model_validator(mode="after")
    def limit_details(self):
        if len(json.dumps(self.details, ensure_ascii=False)) > 50_000:
            raise ValueError("Record details are limited to 50000 characters")
        return self


class WriteRecord(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    fields: RecordFields


class CreateRecord(WriteRecord):
    kind: Kind
    parent_id: UUID | None = None


class EditRecord(WriteRecord):
    version: int = Field(ge=1)


class RecordAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    operation_id: UUID
    version: int = Field(ge=1)
    action: Action
    restore_version: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def validate_restore(self):
        if (self.action == "restore") != (self.restore_version is not None):
            raise ValueError("A version is required only when restoring history")
        return self


class RecordView(RecordFields):
    id: UUID
    kind: Kind
    parent_id: UUID | None
    version: int
    created_at: str
    updated_at: str
    archived_at: str | None
    deleted_at: str | None


class RecordPage(BaseModel):
    today: date
    items: list[RecordView]
    total: int
    projects: list[str]


class HistoryEntry(BaseModel):
    operation: str
    snapshot: RecordView


class RetentionResult(BaseModel):
    eligible: int
    removed: int
    days: int
