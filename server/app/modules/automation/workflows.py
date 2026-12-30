import json
import re
import hmac
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import func, insert, select, update

from app.core.security import authenticate
from app.modules.automation.model import file_cursors, runs, versions
from app.modules.automation.mail import process_mail
from app.modules.automation.programs import load_program, run_program
from app.modules.automation.schema import AlternateAccess, AlternateReview, Definition, Restore, ReviewRun, Run, SaveWorkflow
from app.modules.automation.reviewer_page import reviewer_page
from app.modules.calendar.service import instant, zone
from app.modules.files.model import folders
from app.modules.records.model import records, versions as record_versions
from app.modules.records.repository import RecordError
from app.modules.records.schema import RecordFields
from app.modules.work.service import stamp

router = APIRouter(prefix="/api/v1/workflows", dependencies=[Depends(authenticate)], tags=["Workflows"])
review_router = APIRouter(tags=["Scoped workflow reviews"])
REFERENCE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]{0,39})\}")


def load(connection, key, version):
    result = connection.scalar(select(versions.c.definition).where(
        versions.c.id == key, versions.c.version == version))
    if result is None:
        raise RecordError(404, "Workflow version not found.")
    return Definition.model_validate(result)


def latest(connection, key):
    return connection.scalar(select(func.max(versions.c.version)).where(versions.c.id == key)) or 0


def validate(connection, key, definition):
    zone(definition.timezone)
    if definition.folder_id and not connection.scalar(select(folders.c.id).where(
        folders.c.id == str(definition.folder_id), folders.c.revoked_at.is_(None)
    )):
        raise RecordError(422, "Select an active allowed folder for this trigger.")
    source = definition.source_workflow
    ancestors = {key}
    while source:
        source_key = str(source)
        if source_key in ancestors:
            raise RecordError(422, "Workflow completion triggers cannot form a cycle.")
        ancestors.add(source_key)
        version = latest(connection, source_key)
        if not version:
            raise RecordError(422, "Select an existing source workflow.")
        source = load(connection, source_key, version).source_workflow
    seen = set()
    for index, step in enumerate(definition.steps):
        prefix = f"Step {index + 1} ({step.id})"
        if step.id in seen:
            raise RecordError(422, f"{prefix}: duplicate step ID.")
        seen.add(step.id)
        if step.kind == "condition" and index + step.skip >= len(definition.steps):
            raise RecordError(422, f"{prefix}: skip exceeds the remaining steps.")
        if step.kind == "loop" and index + step.loop_steps >= len(definition.steps):
            raise RecordError(422, f"{prefix}: loop body exceeds the remaining steps.")
        if step.kind == "plugin":
            try:
                load_program(step.program)
            except ValueError as problem:
                raise RecordError(422, f"{prefix}: {problem}") from problem
        if step.kind == "subworkflow":
            if not step.workflow_id or not step.workflow_version or str(step.workflow_id) == key:
                raise RecordError(422, f"{prefix}: select a saved version of a different workflow.")
            try:
                load(connection, str(step.workflow_id), step.workflow_version)
            except RecordError as problem:
                raise RecordError(422, f"{prefix}: sub-workflow version does not exist.") from problem


def execute(connection, key, definition, *, calendar=None, now=None, plugin_allowed=True):
    trace, variables = [], {}
    tasks, emails = [], []
    now = now or datetime.now(timezone.utc)

    def expand(value):
        def substitute(match):
            variable = match[1]
            if variable not in variables:
                raise ValueError(f"Variable {variable} has no value.")
            return variables[variable]
        result = REFERENCE.sub(substitute, value)
        if len(result) > 4000:
            raise ValueError("Expanded value is too long.")
        return result

    def walk(workflow_id, workflow, ancestors, start=0, stop=None, depth=0):
        if depth >= 8:
            raise ValueError("Workflow loop nesting limit reached.")
        index = start
        end = len(workflow.steps) if stop is None else stop
        while index < end:
            step = workflow.steps[index]
            row = {"step_id": str(step.id), "workflow_id": workflow_id, "kind": step.kind, "status": "finished", "detail": ""}
            if len(trace) >= 160:
                raise ValueError("Workflow exceeded the step limit.")
            trace.append(row)
            try:
                if step.kind == "subworkflow":
                    nested = str(step.workflow_id)
                    if nested in ancestors or len(ancestors) >= 6:
                        raise ValueError("Sub-workflow cycle or nesting limit reached.")
                    walk(nested, load(connection, nested, step.workflow_version), (*ancestors, nested))
                elif step.kind == "approval":
                    row["detail"] = "Human review required."
                    row["approval_minutes"] = step.approval_minutes
                    row["alternate_reviewer"] = step.alternate_reviewer
                elif step.kind == "plugin":
                    if not plugin_allowed:
                        raise ValueError("Blocked by the M8 plug-in rule.")
                    variables[step.variable] = run_program(load_program(step.program), expand(step.value))
                    row["detail"] = f"Plug-in saved its output to {step.variable}."
                elif step.kind == "weekly_summary":
                    if calendar is None:
                        raise ValueError("Calendar is unavailable.")
                    today = now.astimezone(zone(definition.timezone)).date()
                    week_start, week_end = today - timedelta(days=6), today + timedelta(days=1)
                    events = [event for event in calendar.list(week_start, week_end, definition.timezone)
                              if event["exception"] != "skipped"]
                    task_rows = connection.execute(select(records.c.title, records.c.status).where(
                        records.c.kind == "task", records.c.deleted_at.is_(None), records.c.archived_at.is_(None),
                        records.c.updated_at >= datetime.combine(week_start, datetime.min.time(), zone(definition.timezone))
                        .astimezone(timezone.utc).isoformat(),
                    ).order_by(records.c.updated_at.desc()).limit(15)).all()
                    lines = [f"Weekly recap: {week_start} to {today}", "", "Calendar"]
                    lines += [event["event"]["title"][:120] for event in events[:15]] or ["No calendar events."]
                    lines += ["", "Recently updated tasks"]
                    lines += [f"{task.status}: {task.title[:120]}" for task in task_rows] or ["No updated tasks."]
                    variables[step.variable] = "\n".join(lines)
                    row["detail"] = f"Saved the local recap to {step.variable}."
                elif step.kind == "email_draft":
                    subject = expand(step.subject).strip()
                    body = expand(step.value).strip()
                    if not subject or not body or len(subject) > 160 or "\n" in subject or "\r" in subject:
                        raise ValueError("Enter an email subject on one line and a draft body.")
                    emails.append({"subject": subject, "body": body, "recipient": step.recipient})
                    row["detail"] = "Email draft staged for review."
                elif step.kind == "create_task":
                    title = expand(step.value).strip()
                    if not 1 <= len(title) <= 240:
                        raise ValueError("Task title must contain 1–240 characters.")
                    tasks.append(title)
                    row["detail"] = "Task staged for review."
                elif step.kind == "set":
                    variables[step.variable] = expand(step.value)
                    row["detail"] = f"Set {step.variable}."
                elif step.kind == "loop":
                    loop_end = index + step.loop_steps + 1
                    if loop_end > end:
                        raise ValueError("Loop body crosses the enclosing loop boundary.")
                    previous_iteration = variables.get("iteration")
                    try:
                        for iteration in range(1, step.count + 1):
                            variables["iteration"] = str(iteration)
                            variables[step.variable] = expand(step.value)
                            if step.loop_steps:
                                walk(workflow_id, workflow, ancestors, index + 1, loop_end, depth + 1)
                    finally:
                        if previous_iteration is not None:
                            variables["iteration"] = previous_iteration
                    index += step.loop_steps
                    row["detail"] = f"Completed {step.count} iterations."
                else:
                    matches = variables.get(step.variable) == expand(step.value)
                    if not matches and step.kind == "assert":
                        raise ValueError(f"Expected value for {step.variable} did not match.")
                    if not matches:
                        index += step.skip
                    row["detail"] = "Matched." if matches else f"Skipped {step.skip} steps."
            except ValueError as problem:
                row.update(status="failed", detail=str(problem))
                raise
            index += 1

    try:
        walk(key, definition, (key,))
    except ValueError as problem:
        for row in trace:
            if row["status"] == "finished" and row["kind"] in {"set", "loop", "create_task", "weekly_summary", "email_draft", "plugin"}:
                row["status"] = "undone"
        return {"status": "failed", "steps": trace, "variables": {}, "error": str(problem), "tasks": []}
    return {"status": "finished", "steps": trace, "variables": variables, "error": None, "tasks": tasks, "emails": emails}


@router.get("")
def workflows(request: Request):
    with request.app.state.work.engine.connect() as connection:
        heads = select(versions.c.id, func.max(versions.c.version).label("version")).group_by(versions.c.id).subquery()
        return [dict(row) for row in connection.execute(select(versions).join(heads,
            (versions.c.id == heads.c.id) & (versions.c.version == heads.c.version))
            .order_by(versions.c.id)).mappings()]


@router.get("/{workflow_id}/versions")
def history(request: Request, workflow_id: UUID):
    with request.app.state.work.engine.connect() as connection:
        return [dict(row) for row in connection.execute(select(versions).where(versions.c.id == str(workflow_id))
            .order_by(versions.c.version.desc())).mappings()]


def save(connection, key, base, definition):
    if latest(connection, key) != base:
        raise RecordError(409, "This workflow changed. Reload the latest version and try again.")
    validate(connection, key, definition)
    row = {"id": key, "version": base + 1, "definition": definition.model_dump(mode="json", exclude={"version"}),
           "created_at": stamp()}
    connection.execute(insert(versions).values(**row))
    return row


@router.post("/{workflow_id}/validate")
def check(request: Request, workflow_id: UUID, body: Definition):
    with request.app.state.work.engine.connect() as connection:
        validate(connection, str(workflow_id), body)
    return {"valid": True}


@router.patch("/{workflow_id}")
def save_version(request: Request, workflow_id: UUID, body: SaveWorkflow):
    with request.app.state.work.write() as connection:
        return save(connection, str(workflow_id), body.version, body)


@router.post("/{workflow_id}/restore")
def restore(request: Request, workflow_id: UUID, body: Restore):
    with request.app.state.work.write() as connection:
        key = str(workflow_id)
        return save(connection, key, body.version, load(connection, key, body.source))


@router.get("/{workflow_id}/runs")
def run_history(request: Request, workflow_id: UUID, offset: int = 0):
    with request.app.state.work.engine.connect() as connection:
        return [dict(row) for row in connection.execute(select(runs).where(runs.c.workflow_id == str(workflow_id))
            .order_by(runs.c.created_at.desc()).offset(max(0, min(offset, 2**31 - 1))).limit(30)).mappings()]


@router.get("/{workflow_id}/run-history")
def run_history_page(request: Request, workflow_id: UUID, offset: int = Query(0, ge=0, le=2_147_483_647),
                     limit: int = Query(10, ge=1, le=100)):
    with request.app.state.work.engine.connect() as connection:
        connection.exec_driver_sql("BEGIN")
        match = runs.c.workflow_id == str(workflow_id)
        total = connection.scalar(select(func.count()).select_from(runs).where(match))
        if offset >= total:
            offset = max(0, (total - 1) // limit * limit)
        rows = connection.execute(select(runs).where(match).order_by(runs.c.created_at.desc(), runs.c.id.desc())
                                  .offset(offset).limit(limit)).mappings()
        return {"items": [dict(row) for row in rows], "total": total, "offset": offset}


@router.post("/{workflow_id}/runs")
def start_run(request: Request, workflow_id: UUID, body: Run):
    return record_run(request.app.state, str(workflow_id), body)


def record_run(state, key, body, *, scheduled=False):
    mode = body.mode
    with state.safety.lock, state.settings.lock, state.work.write() as connection:
        previous = connection.execute(select(runs).where(runs.c.id == str(body.id))).mappings().first()
        if previous:
            if previous["workflow_id"] != key or previous["version"] != body.version:
                raise RecordError(409, "This run ID belongs to another workflow version.")
            return dict(previous)
        if scheduled and latest(connection, key) != body.version:
            return None
        definition = load(connection, key, body.version)
        if state.settings.active["dry_run_default"]:
            mode = "simulate"
        if mode == "run":
            simulations = connection.scalars(select(runs.c.result).where(
                runs.c.workflow_id == key, runs.c.version == body.version, runs.c.mode == "simulate"))
            if not any(result["status"] == "finished" for result in simulations):
                raise RecordError(409, "Complete a successful simulation of this version first.")
        policy, _ = state.safety.state(connection)
        plugin_allowed = state.safety.decision(connection, policy, "general", "run_plugin")[0] == "allow"
        result = execute(connection, key, definition, calendar=state.calendar, plugin_allowed=plugin_allowed)
        if mode == "run" and result["status"] == "finished" and (
            result["tasks"] or result.get("emails") or any(step["kind"] == "approval" for step in result["steps"])
        ):
            limits = [policy.approval_minutes, *(step["approval_minutes"] for step in result["steps"]
                                                if step.get("approval_minutes") is not None)]
            reviewers = {step["alternate_reviewer"] for step in result["steps"] if step.get("alternate_reviewer")}
            if len(reviewers) > 1:
                result.update(status="failed", error="Use a single alternate reviewer for this run.")
            else:
                result.update(status="pending", expires_at=stamp(datetime.now(timezone.utc) + timedelta(minutes=min(limits))),
                              alternate_reviewer=next(iter(reviewers), None), review_minutes=min(limits))
        row = {"id": str(body.id), "workflow_id": key, "version": body.version, "mode": mode,
               "result": result, "created_at": stamp()}
        connection.execute(insert(runs).values(**row))
        state.safety.append(connection, "all", "workflow_" + mode, result["status"], "Workflow execution ended.")
        return row


def start_due_workflows(state):
    with state.work.engine.connect() as connection:
        expired = connection.scalar(select(runs.c.id).where(
            runs.c.result["status"].as_string().in_(("pending", "escalated")),
            runs.c.result["expires_at"].as_string() <= stamp(),
        ).limit(1))
        heads = select(versions.c.id, func.max(versions.c.version).label("version")).group_by(versions.c.id).subquery()
        scheduled = connection.execute(select(versions).join(heads,
            (versions.c.id == heads.c.id) & (versions.c.version == heads.c.version))
            .where((versions.c.definition["schedule_at"].as_string().is_not(None)) |
                   (versions.c.definition["event"].as_string().is_not(None)))).mappings().all()
    if expired:
        expire_reviews(state)
    process_mail(state, review_message)
    now = datetime.now(timezone.utc)
    for row in scheduled:
        definition = Definition.model_validate(row["definition"])
        if definition.event == "file_changed":
            poll_folder(state, row, definition)
            continue
        if definition.schedule_at is not None:
            occurrence = scheduled_occurrence(definition, now)
            events = [occurrence] if occurrence else []
        else:
            with state.work.engine.connect() as connection:
                events = recent_events(connection, row, definition)
        for event in events:
            run_id = uuid5(NAMESPACE_URL, f"lumi:trigger:{row['id']}:{row['version']}:{event}")
            with state.work.engine.connect() as connection:
                if connection.scalar(select(runs.c.id).where(runs.c.id == str(run_id))):
                    continue
            try:
                record_run(state, row["id"], Run(id=run_id, version=row["version"], mode="run"), scheduled=True)
            except RecordError as problem:
                if problem.status != 409:
                    raise
                break


def scheduled_occurrence(definition, now):
    if definition.schedule_at > now:
        return None
    if definition.repeat == "once":
        return "schedule"
    source = zone(definition.timezone)
    anchor = definition.schedule_at.astimezone(source).replace(tzinfo=None)
    local = now.astimezone(source).replace(tzinfo=None)
    days = 7 if definition.repeat == "weekly" else 1
    intervals = (local.date() - anchor.date()).days // days
    occurrence = instant(anchor + timedelta(days=intervals * days), source, True)
    if occurrence > now:
        if intervals == 0:
            return None
        occurrence = instant(anchor + timedelta(days=(intervals - 1) * days), source, True)
    return stamp(occurrence)


def expire_reviews(state):
    with state.work.write() as connection:
        expired = connection.execute(select(runs.c.id, runs.c.result).where(
            runs.c.result["status"].as_string().in_(("pending", "escalated")),
            runs.c.result["expires_at"].as_string() <= stamp(),
        ).limit(30)).mappings().all()
        for row in expired:
            result = row["result"]
            expire_or_escalate(state, result)
            connection.execute(update(runs).where(runs.c.id == row["id"]).values(result=result))
            state.safety.append(connection, "all", "workflow_review", result["status"], "Workflow review reached its timeout.")


def delivery(kind, recipient, subject, body=""):
    return {"id": str(uuid4()), "kind": kind, "recipient": recipient, "subject": subject, "body": body, "status": "queued"}


def expire_or_escalate(state, result):
    if result["status"] == "pending" and result.get("alternate_reviewer") and state.mailer.configured:
        result.update(status="escalated", expires_at=stamp(
            datetime.now(timezone.utc) + timedelta(minutes=result["review_minutes"])
        ))
        result.setdefault("deliveries", []).append(delivery("review", result["alternate_reviewer"], "Lumi workflow review requested"))
    else:
        result.update(status="expired", error="Review expired.")


def review_code(state, run_id):
    return hmac.digest(state.safety.key, f"lumi-workflow-review:{run_id}".encode(), "sha256").hex()[:32]


def review_message(state, row):
    return (f"Review this Lumi workflow at {state.review_page_url}\n"
            f"Run ID: {row['id']}\nReview code: {review_code(state, row['id'])}\n"
            "The code is limited to this run and expires with its review window.")


def poll_folder(state, row, definition):
    grant = str(definition.folder_id)
    with state.work.engine.connect() as connection:
        policy, _ = state.safety.state(connection)
        decision, _ = state.safety.decision(connection, policy, "documents", "read_documents", grant)
    if decision != "allow":
        return
    try:
        listing = state.files.browse(grant, "", 0, 500)
    except (OSError, RecordError):
        return
    if listing["total"] > 500:
        return
    snapshot = sha256(json.dumps(listing["entries"], sort_keys=True).encode()).hexdigest()
    key, version = row["id"], row["version"]
    where = (file_cursors.c.id == key, file_cursors.c.version == version)
    with state.work.write() as connection:
        cursor = connection.execute(select(file_cursors).where(*where)).mappings().first()
        if cursor is None:
            connection.execute(insert(file_cursors).values(id=key, version=version, sequence=0, snapshot=snapshot))
            return
        if cursor["snapshot"] == snapshot:
            return
    sequence = cursor["sequence"] + 1
    run_id = uuid5(NAMESPACE_URL, f"lumi:folder:{key}:{version}:{sequence}")
    try:
        result = record_run(state, key, Run(id=run_id, version=version, mode="run"), scheduled=True)
    except RecordError as problem:
        if problem.status != 409:
            raise
        return
    if result:
        with state.work.write() as connection:
            connection.execute(update(file_cursors).where(*where, file_cursors.c.sequence == sequence - 1)
                               .values(sequence=sequence, snapshot=snapshot))


def recent_events(connection, row, definition):
    if definition.event == "workflow_finished":
        source = select(runs.c.id).where(
            runs.c.workflow_id == str(definition.source_workflow), runs.c.mode == "run",
            runs.c.created_at > row["created_at"], runs.c.result["status"].as_string().in_(("finished", "applied")))
        return connection.scalars(source.order_by(runs.c.created_at.desc()).limit(30)).all()
    kind = {"inbox": "message", "calendar": "event"}.get(definition.event)
    if kind is None:
        return []
    return connection.scalars(select(records.c.id).where(
        records.c.kind == kind, records.c.created_at > row["created_at"], records.c.deleted_at.is_(None))
        .order_by(records.c.created_at.desc()).limit(30)).all()


@router.post("/{workflow_id}/runs/{run_id}/review")
def review(request: Request, workflow_id: UUID, run_id: UUID, body: ReviewRun):
    return review_run(request.app.state, str(workflow_id), str(run_id), body.decision)


def review_run(state, workflow_id, run_id, choice, *, alternate=False):
    with state.safety.lock, state.settings.lock, state.work.write() as connection:
        row = connection.execute(select(runs).where(
            runs.c.id == str(run_id), runs.c.workflow_id == str(workflow_id))).mappings().first()
        if not row:
            raise RecordError(404, "Run not found.")
        result = dict(row["result"])
        if result["status"] != ("escalated" if alternate else "pending"):
            return dict(row)
        if stamp() >= result["expires_at"]:
            expire_or_escalate(state, result)
        elif choice == "deny":
            result.update(status="denied", error="The user declined this workflow run.")
        elif state.settings.active["dry_run_default"]:
            raise RecordError(409, "Dry run is on. Turn it off before applying the workflow.")
        else:
            policy, _ = state.safety.state(connection)
            decision, reason = state.safety.decision(connection, policy, "task", "create_task")
            messages = [draft for draft in result.get("emails", []) if draft.get("recipient")]
            email_decision, email_reason = state.safety.decision(connection, policy, "email", "send_email")
            if result["tasks"] and decision == "deny":
                result.update(status="denied", error=reason)
            elif messages and email_decision == "deny":
                result.update(status="denied", error=email_reason)
            else:
                if messages and not state.mailer.configured:
                    raise RecordError(409, "Configure SMTP before approving automatic email delivery.")
                created = [state.records.insert_record(connection, "task", RecordFields(title=title)) for title in result["tasks"]]
                for record in created:
                    connection.execute(insert(record_versions).values(
                        record_id=record["id"], version=record["version"], operation="create", snapshot=record))
                result["record_ids"] = [record["id"] for record in created]
                result.setdefault("deliveries", []).extend(delivery(
                    "email", draft["recipient"], draft["subject"], draft["body"]) for draft in messages)
                result["status"] = "applied"
        connection.execute(update(runs).where(runs.c.id == str(run_id)).values(result=result))
        state.safety.append(connection, "all", "workflow_review", result["status"], "User reviewed a workflow run.")
        return {**row, "result": result}


def scoped_run(state, body):
    key = str(body.run_id)
    if not hmac.compare_digest(body.code, review_code(state, key)):
        raise RecordError(404, "Review code is invalid or expired.")
    with state.work.engine.connect() as connection:
        row = connection.execute(select(runs).where(runs.c.id == key)).mappings().first()
    if not row or row["result"]["status"] != "escalated" or row["result"]["expires_at"] <= stamp():
        raise RecordError(404, "Review code is invalid or expired.")
    return row


review_router.get("/workflow-review")(reviewer_page)


@review_router.post("/api/v1/workflow-review/preview")
def alternate_preview(request: Request, body: AlternateAccess):
    review = scoped_run(request.app.state, body)["result"]
    return {key: review[key] for key in ("expires_at", "tasks", "emails") if key in review}


@review_router.post("/api/v1/workflow-review/decide")
def alternate_decide(request: Request, body: AlternateReview):
    state = request.app.state
    row = scoped_run(state, body)
    reviewed = review_run(state, row["workflow_id"], row["id"], body.decision, alternate=True)
    return {"status": reviewed["result"]["status"]}
