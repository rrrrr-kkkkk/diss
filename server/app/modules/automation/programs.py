"""Bounded text programs for workflow plug-ins."""
import json
from typing import Literal

from pydantic import Field, ValidationError

from app.modules.work.schema import Input


class Instruction(Input):
    op: Literal["trim", "upper", "lower", "prefix", "suffix", "replace"]
    text: str = Field("", max_length=256)
    replacement: str = Field("", max_length=256)


class Program(Input):
    steps: list[Instruction] = Field(min_length=1, max_length=20)


def load_program(source):
    try:
        program = Program.model_validate(json.loads(source))
    except (ValidationError, ValueError, RecursionError):
        raise ValueError("Enter a JSON program with 1–20 supported text instructions.") from None
    if any(step.op == "replace" and not step.text for step in program.steps):
        raise ValueError("Replace requires nonempty text to match.")
    return program


def run_program(program, value):
    for step in program.steps:
        match step.op:
            case "trim":
                value = value.strip()
            case "upper":
                value = value.upper()
            case "lower":
                value = value.lower()
            case "prefix":
                value = step.text + value
            case "suffix":
                value += step.text
            case "replace":
                value = value.replace(step.text, step.replacement)
        if len(value) > 4000:
            raise ValueError("Plug-in output exceeds 4,000 characters.")
    return value
