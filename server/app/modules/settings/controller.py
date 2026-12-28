from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import ValidationError

from app.core.security import authenticate
from app.modules.settings.schema import SettingsUpdate

router = APIRouter(prefix="/api", dependencies=[Depends(authenticate)])


@router.get("/settings")
def get_settings(request: Request):
    return request.app.state.settings.fields()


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
