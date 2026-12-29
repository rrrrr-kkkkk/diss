from fastapi import APIRouter, Depends, Request, Response

from app.core.security import authenticate, create_session

router = APIRouter(prefix="/api")


@router.post("/session")
def login(response: Response, session: str = Depends(create_session)):
    response.headers["Cache-Control"] = "no-store"
    return {"token": session}


@router.get("/health", dependencies=[Depends(authenticate)])
def health(request: Request):
    state = request.app.state
    return {
        "service": "lumi",
        "status": "connected",
        "profile": state.profile,
        "llm_key_configured": state.llm_key_configured,
        "today_cost_usd": float(state.gateway.usage(limit=0)["today_usd"]),
        "dry_run": state.settings.active["dry_run_default"],
    }
