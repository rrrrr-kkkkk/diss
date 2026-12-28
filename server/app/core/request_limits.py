from threading import Lock
from time import monotonic

from starlette.responses import JSONResponse


class RequestLimits:
    def __init__(self, app, max_body=1_048_576, per_minute=360):
        self.app = app
        self.max_body = max_body
        self.per_minute = per_minute
        self.lock = Lock()
        self.window = 0
        self.count = 0

    def allow(self):
        window = int(monotonic() // 60)
        with self.lock:
            if self.window != window:
                self.window, self.count = window, 0
            self.count += 1
            return self.count <= self.per_minute

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            await self.app(scope, receive, send)
            return
        if not self.allow():
            response = JSONResponse({"detail": "Too many requests. Try again shortly."}, 429, {"Retry-After": "60"})
            await response(scope, receive, send)
            return

        if scope["method"] in {"POST", "PATCH", "PUT", "DELETE"}:
            chunks = bytearray()
            while True:
                part = await receive()
                if part["type"] == "http.disconnect":
                    return
                body = part.get("body", b"")
                if len(chunks) + len(body) > self.max_body:
                    response = JSONResponse({"detail": "Request size exceeds 1 MB."}, 413)
                    await response(scope, receive, send)
                    return
                chunks.extend(body)
                if not part.get("more_body"):
                    break

            sent = False

            async def replay():
                nonlocal sent
                if sent:
                    return await receive()
                sent = True
                return {"type": "http.request", "body": bytes(chunks), "more_body": False}

            await self.app(scope, replay, send)
        else:
            await self.app(scope, receive, send)
