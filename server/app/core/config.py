import json
import os
from pathlib import Path

from dotenv import dotenv_values
from pydantic import SecretStr

ROOT = Path(__file__).resolve().parents[3]


def environment():
    return {**dotenv_values(ROOT / ".env", encoding="utf-8-sig"), **os.environ}


def resolve_path(value):
    path = Path(value).expanduser()
    return path if path.is_absolute() else ROOT / path


def read_object(path):
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if isinstance(data, dict):
            return data
    except (ValueError, OSError):
        pass
    raise ValueError(f"Expected a readable JSON object in {path.name}")


def local_profile(env):
    profile_file = env.get("PROFILE_FILE")
    sample = read_object(resolve_path(profile_file)) if profile_file else {}
    name_override = (env.get("LOCAL_PROFILE_NAME") or "").strip()
    name = name_override or sample.get("name") or "Local user"
    display_override = (env.get("LOCAL_PROFILE_DISPLAY_NAME") or "").strip()
    return {
        "name": name,
        "display_name": display_override or (None if name_override else sample.get("display_name")) or name,
        "language": sample.get("language") or "en-IN",
    }


def access_token(env):
    token = env.get("LOCAL_API_TOKEN") or ""
    if len(token) < 24 or not token.isascii() or any(c.isspace() or not c.isprintable() for c in token):
        raise ValueError("Set LOCAL_API_TOKEN to at least 24 printable ASCII characters without spaces")
    return SecretStr(token)

