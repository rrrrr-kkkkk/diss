from subprocess import SubprocessError, TimeoutExpired
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import ValidationError

from app.core.config import resolve_path
from app.core.security import authenticate
from app.modules.settings.folder_picker import choose_directory
from app.modules.settings.schema import SettingsUpdate

router = APIRouter(prefix="/api", dependencies=[Depends(authenticate)])


@router.get("/settings")
def get_settings(request: Request):
    return request.app.state.settings.fields()


@router.post("/settings/folder-picker")
def open_folder_picker(request: Request, purpose: Literal["data", "files"] = "data"):
    folder = request.app.state.settings.active["data_folder"]
    try:
        initial = resolve_path(folder)
        path = choose_directory(initial, for_files=True) if purpose == "files" else choose_directory(initial)
        return {"path": path}
    except BlockingIOError as error:
        raise HTTPException(409, str(error)) from None
    except TimeoutExpired:
        raise HTTPException(408, "Folder selection timed out. Try again or enter a path.") from None
    except (OSError, SubprocessError):
        raise HTTPException(503, "The local folder chooser could not open. Enter the path manually.") from None


@router.patch("/settings")
def update_settings(request: Request, update: SettingsUpdate):
    try:
        fields = request.app.state.settings.update(update.values)
    except ValidationError as error:
        detail = "; ".join(f"{'.'.join(map(str, item['loc']))}: {item['msg']}" for item in error.errors())
        raise HTTPException(422, detail) from None
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    except OSError:
        raise HTTPException(503, "Could not save settings. Check local folder permissions.") from None
    request.app.state.observer.logger.setLevel(request.app.state.settings.active["log_level"].upper())
    return fields
