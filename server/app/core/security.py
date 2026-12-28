from datetime import datetime, timedelta, timezone
from secrets import compare_digest

import jwt
from fastapi import HTTPException, Request, Security
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

login_bearer = HTTPBearer(auto_error=False, scheme_name="LocalAccessToken")
session_bearer = HTTPBearer(auto_error=False, bearerFormat="JWT", scheme_name="LumiSession")
ISSUER = "lumi-local"
AUDIENCE = "lumi-api"
SUBJECT = "local-profile"
ALGORITHM = "HS256"


def create_session(request: Request, credentials: HTTPAuthorizationCredentials | None = Security(login_bearer)):
    supplied = credentials.credentials if credentials else ""
    expected = request.app.state.token.get_secret_value()
    if not compare_digest(supplied.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(401, "Token rejected", headers={"WWW-Authenticate": "Bearer"})
    now = datetime.now(timezone.utc)
    return jwt.encode(
        {"iss": ISSUER, "aud": AUDIENCE, "sub": SUBJECT, "iat": now, "exp": now + timedelta(hours=8)},
        request.app.state.session_key,
        algorithm=ALGORITHM,
    )


def authenticate(request: Request, credentials: HTTPAuthorizationCredentials | None = Security(session_bearer)):
    try:
        jwt.decode(
            credentials.credentials if credentials else "",
            request.app.state.session_key,
            algorithms=[ALGORITHM],
            issuer=ISSUER,
            audience=AUDIENCE,
            subject=SUBJECT,
            options={"require": ["iss", "aud", "sub", "iat", "exp"]},
        )
    except jwt.InvalidTokenError:
        raise HTTPException(401, "Session expired or invalid", headers={"WWW-Authenticate": "Bearer"}) from None
