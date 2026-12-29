from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

Provider = Literal["openai", "anthropic", "gemini", "compatible"]
Assistant = Literal["general", "personal", "calendar", "task"]
Failure = Literal["timeout", "network", "rate_limit", "auth", "unavailable", "provider_error", "invalid_output"]
Short = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
Price = Annotated[Decimal, Field(ge=0, le=100000, max_digits=13, decimal_places=6, allow_inf_nan=False)]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class ModelFields(Strict):
    provider: Provider
    model: str = Field(min_length=1, max_length=150, pattern=r"^@?[A-Za-z0-9._:-]+(?:/[A-Za-z0-9._:-]+)*$")
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    input_price: Price = Decimal("0")
    output_price: Price = Decimal("0")
    strength: int = Field(default=1, ge=1, le=5)
    enabled: bool = True

    @field_validator("model")
    @classmethod
    def model_segments(cls, value):
        if any(segment in {".", ".."} for segment in value.removeprefix("@").split("/")):
            raise ValueError("Enter a provider model identifier.")
        return value


class AddModel(ModelFields):
    operation_id: UUID


class EditModel(ModelFields):
    version: int = Field(ge=1)
    confirm: bool = False


class DefaultModel(Strict):
    model_id: UUID | None
    confirm: bool = False


class DeleteModel(Strict):
    version: int = Field(ge=1)


class Policy(Strict):
    retries: int = Field(default=1, ge=0, le=3)
    delay_ms: int = Field(default=350, ge=0, le=5000)
    retry_on: list[Failure] = Field(default_factory=lambda: ["timeout", "network", "rate_limit", "provider_error"], max_length=7)
    fallback_on: list[Failure] = Field(default_factory=lambda: [
        "timeout", "network", "rate_limit", "auth", "provider_error", "unavailable", "invalid_output",
    ], max_length=7)
    fallbacks: list[UUID] = Field(default_factory=list, max_length=5)


class CreateTaskAction(Strict):
    type: Literal["create_task"]
    title: Short
    due: date | None = None
    body: str = Field(default="", max_length=1000)


class CompleteTaskAction(Strict):
    type: Literal["complete_task"]
    record_id: UUID
    version: int = Field(ge=1)


class CreateEventAction(Strict):
    type: Literal["create_event"]
    title: Short
    start_local: datetime
    end_local: datetime
    timezone: str = Field(min_length=1, max_length=80)


class MoveEventAction(Strict):
    type: Literal["move_event"]
    record_id: UUID
    version: int = Field(ge=1)
    occurrence: date
    scope: Literal["this", "following", "all"]
    start_local: datetime
    end_local: datetime


class PreferenceAction(Strict):
    type: Literal["remember_preference"]
    preference: Short


Action = Annotated[CreateTaskAction | CompleteTaskAction | CreateEventAction | MoveEventAction | PreferenceAction,
                   Field(discriminator="type")]


class Reply(Strict):
    answer: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=6000)]
    action: Action | None = None
    clarification: str | None = Field(default=None, max_length=400)

    @model_validator(mode="after")
    def clarify_before_action(self):
        if self.clarification and self.action:
            raise ValueError("Ask for clarification before proposing a change.")
        return self
