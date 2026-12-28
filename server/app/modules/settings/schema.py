from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator


class RuntimeValues(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    request_timeout_seconds: int = Field(default=30, ge=1, le=120)
    log_level: Literal["debug", "info", "warning", "error"] = "info"
    daily_briefing_time: str = Field(default="07:30", pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")
    max_parallel_jobs: int = Field(default=2, ge=1, le=16)
    api_port: int = Field(default=8000, ge=1, le=65535)
    data_folder: str = Field(default="./data", min_length=1, max_length=512)
    trash_retention_days: int = Field(default=30, ge=1, le=3650)
    default_timezone: str = "Asia/Kolkata"
    default_currency: Literal["USD", "INR", "EUR", "GBP"] = "USD"
    dry_run_default: bool = False

    @field_validator("default_timezone")
    @classmethod
    def validate_timezone(cls, value):
        try:
            ZoneInfo(value)
        except (ValueError, ZoneInfoNotFoundError):
            raise ValueError("Use an IANA time zone such as Asia/Kolkata") from None
        return value

    @field_validator("data_folder")
    @classmethod
    def validate_folder(cls, value):
        if not value.strip() or any(ord(char) < 32 for char in value):
            raise ValueError("Enter a valid data folder")
        return value


class SettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    values: dict[str, str | int | bool | None]
