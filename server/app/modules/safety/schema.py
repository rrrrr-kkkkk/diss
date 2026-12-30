from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

Assistant = Literal["all", "general", "personal", "task", "calendar", "documents", "research", "table",
                    "meeting", "presentation", "email"]
Action = Literal["model", "read_documents", "index_folder", "create_task", "complete_task",
                 "create_event", "move_event", "remember_preference", "external_tool", "send_email", "run_plugin"]
Decision = Literal["allow", "approval", "deny"]
WRITES = {"create_task", "complete_task", "create_event", "move_event", "remember_preference", "send_email"}


def document_assistant(mode):
    return mode if mode in {"research", "table"} else "documents"


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class Rule(Strict):
    assistant: Assistant
    actions: dict[Action, Decision] = Field(default_factory=dict)
    folders: list[UUID] | None = Field(default=None, max_length=100)
    daily_budget_usd: float | None = Field(default=None, ge=0, le=10000, allow_inf_nan=False)

    @field_validator("actions")
    @classmethod
    def supported_approvals(cls, actions):
        if any(value == "approval" and key not in WRITES for key, value in actions.items()):
            raise ValueError("Approval rules apply to assistant writes. Reads and model calls can be allowed or blocked.")
        return actions


class WorkspaceSettings(Strict):
    approval_minutes: int = Field(default=15, ge=1, le=1440)
    spend_alert_usd: float = Field(default=5, ge=0.01, le=10000, allow_inf_nan=False)
    file_alert_count: int = Field(default=100, ge=1, le=100000)
    private_terms: list[str] = Field(default_factory=list, max_length=100)

    @field_validator("private_terms")
    @classmethod
    def private_values(cls, terms):
        cleaned = list(dict.fromkeys(value.strip() for value in terms if value.strip()))
        if any(len(value) < 2 or len(value) > 150 for value in cleaned):
            raise ValueError("Private terms must be between 2 and 150 characters.")
        return cleaned


class PermissionSettings(Strict):
    rules: list[Rule] = Field(default_factory=list, max_length=11)

    @field_validator("rules")
    @classmethod
    def unique_assistants(cls, rules):
        if len({rule.assistant for rule in rules}) != len(rules):
            raise ValueError("Save at most one rule per assistant.")
        return rules


class Policy(WorkspaceSettings, PermissionSettings):
    pass


class SavePolicy(Policy):
    version: int = Field(ge=1)


class SavePermissions(PermissionSettings):
    rules: list[Rule] = Field(max_length=11)
    version: int = Field(ge=1)


class SaveWorkspaceSettings(WorkspaceSettings):
    version: int = Field(ge=1)


class Sample(Strict):
    assistant: Assistant
    action: Action
    folder_id: UUID | None = None
    policy: Policy | None = None


class ApprovalDecision(Strict):
    decision: Literal["approve", "deny"]


class Erase(Strict):
    confirmation: Literal["ERASE EVERYTHING"]
