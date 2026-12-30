import json
import logging
from collections import deque
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path
from time import perf_counter
from uuid import uuid4


class Observability:
    def __init__(self, path, level):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        self.logger = logging.Logger("lumi", level.upper())
        self.logger.addHandler(RotatingFileHandler(path, maxBytes=2_000_000, backupCount=3, encoding="utf-8"))
        self.logger.addHandler(logging.StreamHandler())

    async def record_request(self, request, call_next):
        run_id = uuid4().hex
        started = perf_counter()
        status = 500
        try:
            response = await call_next(request)
            status = response.status_code
            response.headers["X-Run-ID"] = run_id
            return response
        finally:
            route = request.scope.get("route")
            self.logger.log(logging.ERROR if status >= 500 else logging.WARNING if status >= 400 else logging.INFO, json.dumps({
                "run_id": run_id,
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "operation": getattr(route, "name", "unmatched"),
                "status": status,
                "duration_ms": round((perf_counter() - started) * 1000, 2),
                "cost_usd": None,
            }))

    def record_job(self, job_id, operation, state, attempts, version):
        level = logging.ERROR if state == "failed" else logging.WARNING if state == "retrying" else logging.INFO
        self.logger.log(level, json.dumps({
            "run_id": f"{job_id}:{version}", "job_id": job_id,
            "timestamp": datetime.now(timezone.utc).isoformat(), "operation": operation,
            "state": state, "attempts": attempts,
        }))

    def matching(self, key):
        return self.recent(lambda row: row.get("run_id") == key or row.get("job_id") == key, 60)

    def recent(self, predicate, limit):
        rows = deque(maxlen=limit)
        for index in (3, 2, 1, 0):
            path = self.path.with_name(f"{self.path.name}.{index}") if index else self.path
            try:
                with path.open(encoding="utf-8", errors="replace") as stream:
                    for line in stream:
                        try:
                            row = json.loads(line)
                        except ValueError:
                            continue
                        if isinstance(row, dict) and predicate(row):
                            rows.append(row)
            except (FileNotFoundError, PermissionError):
                continue
        return list(rows)

    def close(self):
        for handler in self.logger.handlers:
            handler.close()

    def erase_logs(self):
        for handler in self.logger.handlers:
            if not isinstance(handler, RotatingFileHandler):
                continue
            with handler.lock:
                handler.close()
                base = Path(handler.baseFilename)
                for index in range(1, handler.backupCount + 1):
                    base.with_name(f"{base.name}.{index}").unlink(missing_ok=True)
                base.unlink(missing_ok=True)
