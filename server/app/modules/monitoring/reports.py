from calendar import monthrange
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from random import Random
from statistics import mean
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import Numeric, cast, func, select

from app.modules.agents.model import runs as assistant_runs, steps as assistant_steps
from app.modules.automation.model import runs as workflow_runs
from app.modules.llm.model import attempts
from app.modules.records.repository import RecordError
from app.modules.work.model import jobs

TRACE_FIELDS = ("operation", "state", "status", "timestamp", "duration_ms", "attempts")
ASSISTANTS = {"general", "task", "calendar", "personal", "meeting", "presentation", "email", "documents", "research", "table"}


def cost_report(engine, zone):
    today = datetime.now(zone).date()
    start = today - timedelta(days=89)
    cutoff = datetime.combine(start, datetime.min.time(), zone).astimezone(timezone.utc).isoformat()
    days = {}
    with engine.connect() as connection:
        rows = connection.execute(select(attempts.c.created_at, attempts.c.cost)
                                  .where(attempts.c.created_at >= cutoff))
        for stamp, amount in rows:
            day = datetime.fromisoformat(stamp).astimezone(zone).date()
            if not start <= day <= today:
                continue
            values = days.setdefault(day, [Decimal(0), 0])
            if amount is None:
                values[1] += 1
            else:
                values[0] += Decimal(amount)
    if not days:
        return {"days": [], "month_to_date": 0, "unknown": 0, "training_days": 0, "month": [], "quarter": []}
    first = min(days)
    series = [(first + timedelta(days=offset)) for offset in range((today - first).days + 1)]
    month_total = sum((amount for day, (amount, _) in days.items() if day.month == today.month and day.year == today.year), Decimal(0))
    training = [float(days.get(day, [0, 0])[0]) for day in series if day < today and not days.get(day, [0, 0])[1]]
    rng = Random(today.toordinal())
    samples = sorted(mean(rng.choices(training, k=len(training))) for _ in range(200)) if len(training) >= 7 else []
    quarter_month = ((today.month - 1) // 3) * 3 + 4
    next_quarter = date(today.year + (quarter_month > 12), (quarter_month - 1) % 12 + 1, 1)
    quarter_end_month = next_quarter.month + 3
    quarter_end = date(next_quarter.year + (quarter_end_month > 12), (quarter_end_month - 1) % 12 + 1, 1)
    remaining = monthrange(today.year, today.month)[1] - today.day
    return {
        "days": [{"date": day.isoformat(), "cost": float(days.get(day, [0, 0])[0]), "unknown": days.get(day, [0, 0])[1]} for day in series[-30:]],
        "month_to_date": float(month_total), "unknown": sum(value[1] for value in days.values()), "training_days": len(training),
        "month": [round(float(month_total) + sample * remaining, 4) for sample in samples],
        "quarter": [round(sample * (quarter_end - next_quarter).days, 4) for sample in samples],
        "quarter_start": next_quarter.isoformat(),
    }


def run_lookup(state, key, include_attempts=True):
    logs = state.observer.matching(key)
    base, _, generation = key.partition(":")
    try:
        base = str(UUID(base))
    except ValueError:
        base = None
    attempts_found, trace, status, assistant, timestamps = [], [], None, None, (None, None)
    attempt_info = {"total": 0, "unknown": 0, "cost": 0, "through": 0}
    if base:
        with state.work.engine.connect() as connection:
            job = connection.execute(select(
                jobs.c.kind, jobs.c.state, jobs.c.created_at, jobs.c.updated_at, jobs.c.run,
                jobs.c.payload["assistant"].as_string().label("assistant"),
            ).where(jobs.c.id == base)).mappings().first()
            workflow = connection.execute(select(workflow_runs.c.result, workflow_runs.c.created_at)
                                          .where(workflow_runs.c.id == base)).mappings().first()
            if job and (not generation or str(job["run"]) == generation):
                label = connection.scalar(select(assistant_runs.c.kind).where(assistant_runs.c.id == base)) or job["assistant"]
                assistant = label if label in ASSISTANTS else job["kind"]
                status, timestamps = job["state"], (job["created_at"], job["updated_at"])
                trace = [dict(row) for row in connection.execute(select(
                    assistant_steps.c.name.label("operation"), assistant_steps.c.status.label("state"),
                    assistant_steps.c.updated_at.label("timestamp"),
                ).where(assistant_steps.c.run_id == base).order_by(assistant_steps.c.updated_at).limit(50)).mappings()]
            if workflow:
                assistant, status, timestamps = "workflow", workflow["result"]["status"], (workflow["created_at"], None)
                trace = [{"operation": step["kind"], "state": step["status"]}
                         for step in workflow["result"].get("steps", [])[:160]]
            constraints = attempt_filters(base, generation)
            count, priced, cost, through = connection.execute(select(
                func.count(), func.count(attempts.c.cost), func.sum(cast(attempts.c.cost, Numeric(24, 8))),
                func.max(attempts.c.id),
            ).where(*constraints)).one()
            attempt_info = {"total": count, "unknown": count - priced, "cost": float(cost or 0), "through": through or 0}
            if include_attempts and count:
                attempts_found = attempt_rows(connection, constraints, through, 0, 100)
    if not (status or logs or attempt_info["total"]):
        raise RecordError(404, "No matching run is available in local history.")
    return {"id": key, "assistant": assistant, "status": status,
            "started_at": timestamps[0], "updated_at": timestamps[1],
            "trace": [{field: item[field] for field in TRACE_FIELDS if field in item} for item in [*logs, *trace]],
            "attempts": attempts_found, "more_attempts": attempt_info["total"] > 100, "attempt_summary": attempt_info}


def attempt_filters(base, generation):
    filters = [attempts.c.job_id == base]
    if generation:
        filters.append(attempts.c.generation == int(generation))
    return filters


def attempt_rows(connection, filters, through, offset, limit):
    query = select(attempts.c.provider, attempts.c.status.label("state"), attempts.c.created_at.label("timestamp"),
                   attempts.c.cost, attempts.c.input_tokens, attempts.c.output_tokens)
    return [dict(row) for row in connection.execute(query.where(*filters, attempts.c.id <= through)
            .order_by(attempts.c.id).offset(offset).limit(limit)).mappings()]


def run_attempt_page(engine, key, through, offset, limit):
    base, _, generation = key.partition(":")
    try:
        base = str(UUID(base))
    except ValueError:
        raise RecordError(404, "No matching run is available in local history.") from None
    filters = attempt_filters(base, generation)
    with engine.connect() as connection:
        connection.exec_driver_sql("BEGIN")
        total = connection.scalar(select(func.count()).select_from(attempts).where(*filters, attempts.c.id <= through))
        if offset >= total:
            offset = max(0, (total - 1) // limit * limit)
        return {"items": attempt_rows(connection, filters, through, offset, limit), "total": total, "offset": offset}
