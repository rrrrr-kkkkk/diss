from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Kind = Literal["meeting", "presentation", "email"]
Template = Literal["standard", "briefing"]
Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1500)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class RunInput(Strict):
    operation_id: UUID
    kind: Kind
    title: Short
    input: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=24000)]
    template: Template = "standard"


class Derive(Strict):
    operation_id: UUID
    action: Literal["replay", "branch"]
    input: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=24000)] | None = None


class MemoryInput(Strict):
    subject: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    value: Text
    source: Text
    confidence: int = Field(ge=0, le=100)
    expires_on: date | None = None


class Evidence(Strict):
    observations: list[Text] = Field(max_length=16)


class Commitment(Strict):
    title: Short
    owner: Short | None
    due: date | None
    evidence: Text


class Meeting(Strict):
    summary: Text
    statements: list[Text] = Field(max_length=16)
    commitments: list[Commitment] = Field(max_length=16)


class Slide(Strict):
    title: Short
    bullets: list[Text] = Field(min_length=1, max_length=6)
    chart: list["ChartPoint"] = Field(default_factory=list, max_length=8)


class ChartPoint(Strict):
    label: Short
    value: float = Field(ge=0, le=1_000_000_000, allow_inf_nan=False)


class Presentation(Strict):
    title: Short
    slides: list[Slide] = Field(min_length=1, max_length=12)


class Email(Strict):
    subject: Short
    body: Text


class Critique(Strict):
    issues: list[Text] = Field(max_length=10)


RESULTS = {"meeting": Meeting, "presentation": Presentation, "email": Email}


def step_schema(kind, step):
    if step in {"evidence", "constraints"}:
        return Evidence
    if step == "critique":
        return Critique
    return RESULTS[kind]
