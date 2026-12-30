from base64 import b64decode
from binascii import Error as DecodeError
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from uuid import NAMESPACE_URL, uuid4, uuid5

from sqlalchemy import String, cast, delete, func, insert, or_, select, update

from app.modules.calendar.service import instant, zone
from app.modules.records.repository import RecordError
from app.modules.work.model import chunks, jobs, revision, schedules, uploads
from app.modules.work.schema import CHUNK_SIZE

UTC = timezone.utc
MAX_ATTEMPTS = 3
WAITING = ("waiting", "retrying")
REVIEW_KINDS = ("reminder", "briefing")
SNOOZE = timedelta(minutes=10)
chat_assistant = func.coalesce(jobs.c.payload["assistant"].as_string(), "general")


def stamp(value=None):
    return (value or datetime.now(UTC)).isoformat(timespec="microseconds")


def record_view(row):
    return dict(row)


def schedule_time(local, source):
    return stamp(instant(local, zone(source), True))


class WorkService:
    def __init__(self, engine, observer, capacity):
        self.engine = engine
        self.observer = observer
        self.capacity = capacity

    @contextmanager
    def write(self):
        with self.engine.begin() as connection:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
            yield connection

    @staticmethod
    def load(connection, table, row_id):
        row = connection.execute(select(table).where(table.c.id == row_id)).mappings().first()
        if row is None:
            raise RecordError(404, "Item not found.")
        return dict(row)

    @staticmethod
    def changed(connection):
        connection.execute(update(revision).where(revision.c.id == 1).values(value=revision.c.value + 1))

    @staticmethod
    def save(connection, table, row, **values):
        connection.execute(update(table).where(table.c.id == row["id"]).values(**values))
        return {**row, **values}

    def log(self, job, transition):
        self.observer.record_job(job["id"], transition, job["state"], job["attempts"], job["run"])

    def chat_history(self, thread_id=None, search="", offset=0, limit=30, assistant=None):
        thread = jobs.c.payload["thread_id"].as_string()
        conditions = (jobs.c.kind == "chat", jobs.c.deleted_at.is_(None), thread.is_not(None))
        if assistant is not None:
            conditions += (chat_assistant == assistant,)
        if search.strip():
            conditions += (or_(
                cast(jobs.c.payload["message"].as_string(), String).icontains(search.strip(), autoescape=True),
                jobs.c.output.icontains(search.strip(), autoescape=True),
            ),)
        if thread_id:
            query = select(jobs).where(*conditions, thread == thread_id)
        else:
            matching = select(jobs.c.id, func.row_number().over(
                partition_by=thread, order_by=(jobs.c.created_at.desc(), jobs.c.id.desc()),
            ).label("position")).where(*conditions)
            matches = matching.subquery()
            query = select(jobs).join(matches, matches.c.id == jobs.c.id).where(matches.c.position == 1)
        with self.engine.connect() as connection:
            rows = connection.execute(query.order_by(jobs.c.created_at.desc(), jobs.c.id.desc())
                                      .offset(offset).limit(limit + 1)).mappings().all()
        return {"items": [record_view(row) for row in rows[:limit]], "has_more": len(rows) > limit}

    def delete_chat(self, thread_id, assistant):
        with self.write() as connection:
            condition = (jobs.c.kind == "chat", jobs.c.deleted_at.is_(None),
                         jobs.c.payload["thread_id"].as_string() == thread_id, chat_assistant == assistant)
            rows = connection.execute(select(jobs).where(*condition)).mappings().all()
            if any(row["state"] in (*WAITING, "running") for row in rows):
                raise RecordError(409, "Stop the active reply before deleting this chat.")
            if rows:
                connection.execute(update(jobs).where(*condition).values(deleted_at=stamp()))
                self.changed(connection)
        for row in rows:
            self.log(row, "delete")
        return {"deleted": len(rows)}

    def snapshot(self, after=None):
        with self.engine.connect() as connection:
            connection.exec_driver_sql("BEGIN")
            queue = connection.execute(select(revision.c.value, revision.c.paused)).one()
            if after == queue.value:
                return None
            selected_jobs = connection.execute(
                select(jobs).where(jobs.c.deleted_at.is_(None), jobs.c.state.in_((*WAITING, "running", "stopped")))
                .order_by(jobs.c.created_at.desc()).limit(150)
            ).mappings().all()
            recent_jobs = connection.execute(
                select(jobs).where(jobs.c.deleted_at.is_(None), jobs.c.state.not_in((*WAITING, "running", "stopped")))
                .order_by(jobs.c.updated_at.desc()).limit(100)
            ).mappings().all()
            pending_reviews = connection.execute(
                select(jobs).where(jobs.c.deleted_at.is_(None), jobs.c.kind.in_(REVIEW_KINDS), jobs.c.state == "finished",
                                   jobs.c.payload["review_status"].as_string() == "pending")
                .order_by(jobs.c.updated_at).limit(100)
            ).mappings().all()
            deleted_jobs = connection.execute(select(jobs).where(jobs.c.deleted_at.is_not(None))
                                              .order_by(jobs.c.deleted_at.desc()).limit(100)).mappings().all()
            scheduled = connection.execute(select(schedules).where(schedules.c.deleted_at.is_(None))
                                            .order_by(schedules.c.title).limit(100)).mappings().all()
            deleted_schedules = connection.execute(select(schedules).where(schedules.c.deleted_at.is_not(None))
                                                    .order_by(schedules.c.deleted_at.desc()).limit(100)).mappings().all()
            uploaded = connection.execute(select(uploads).order_by(uploads.c.created_at.desc()).limit(100)).mappings().all()
        visible_jobs = {row["id"]: record_view(row) for row in (*selected_jobs, *recent_jobs, *pending_reviews, *deleted_jobs)}
        return {
            "sequence": queue.value, "capacity": self.capacity(), "paused": bool(queue.paused), "max_attempts": MAX_ATTEMPTS,
            "jobs": list(visible_jobs.values()),
            "schedules": [record_view(row) for row in (*scheduled, *deleted_schedules)], "uploads": [record_view(row) for row in uploaded],
        }

    @staticmethod
    def insert_job(connection, kind, title, payload, priority, job_id=None, state="waiting", output=""):
        now = stamp()
        row = {
            "id": job_id or str(uuid4()), "kind": kind, "title": title, "state": state,
            "priority": priority, "payload": payload, "attempts": 0, "available_at": now,
            "created_at": now, "updated_at": now, "progress": 0, "error": None, "output": output, "run": 0, "deleted_at": None,
        }
        connection.execute(insert(jobs).values(**row))
        return row

    def start_chat(self, request, choose_model=lambda: None):
        row_id = str(request.operation_id)
        payload = {"thread_id": str(request.thread_id), "message": request.message, "assistant": request.assistant,
                   "requested_model": str(request.model_id) if request.model_id else None}
        with self.write() as connection:
            existing = connection.execute(select(jobs).where(jobs.c.id == row_id)).mappings().first()
            if existing:
                previous = {"assistant": "general", "requested_model": None, **existing["payload"]}
                if existing["kind"] != "chat" or any(previous.get(key) != value for key, value in payload.items()):
                    raise RecordError(409, "This operation ID already belongs to a different request.")
                return dict(existing)
            active = connection.scalar(select(func.count()).select_from(jobs).where(jobs.c.kind == "chat",
                jobs.c.state.in_((*WAITING, "running")), jobs.c.payload["thread_id"].as_string() == payload["thread_id"],
                chat_assistant == request.assistant))
            if active:
                raise RecordError(409, "Wait for the current reply or stop it first.")
            selected_model = choose_model()
            job = self.insert_job(connection, "chat", request.message[:100],
                                  {**payload, "model_id": selected_model}, 3, row_id)
            self.changed(connection)
        self.log(job, "queued")
        return job

    @staticmethod
    def ensure_index_available(connection, folder_id):
        active = connection.scalar(select(jobs.c.id).where(
            jobs.c.kind == "knowledge", jobs.c.state.in_((*WAITING, "running")),
            jobs.c.payload["folder_id"].as_string() == folder_id,
        ).limit(1))
        if active:
            raise RecordError(409, "An indexing job is already active for this folder.")

    def action(self, job_id, request):
        if request.action in {"delete", "restore"}:
            return self.job_visibility(job_id, request)
        with self.write() as connection:
            job = self.load(connection, jobs, job_id)
            if job["deleted_at"]:
                raise RecordError(409, "Restore this job before running or cancelling it.")
            if job["run"] != request.version:
                raise RecordError(409, "This job changed. Refresh its status and try again.")
            action, state = request.action, job["state"]
            if action in {"stop", "cancel"}:
                target = "stopped" if action == "stop" and job["kind"] == "chat" else "cancelled"
                if state == target:
                    return job
                if state not in (*WAITING, "running", "stopped"):
                    raise RecordError(409, "This job has already ended.")
                job = self.save(connection, jobs, job, state=target, updated_at=stamp(), error=None)
                if job["kind"] == "import" and target == "cancelled":
                    upload = self.load(connection, uploads, job["payload"]["upload_id"])
                    self.save(connection, uploads, upload, state="cancelled")
                    connection.execute(delete(chunks).where(chunks.c.upload_id == upload["id"]))
            else:
                if state == "waiting":
                    return job
                if state not in {"failed", "stopped", "cancelled"} or (action == "continue" and job["kind"] != "chat"):
                    raise RecordError(409, "This job cannot use that action in its current state.")
                if job["payload"].get("schedule_id"):
                    schedule = self.load(connection, schedules, job["payload"]["schedule_id"])
                    if schedule["deleted_at"] or not schedule["enabled"]:
                        raise RecordError(409, "This schedule is stopped. Enable it before retrying the job.")
                if job["kind"] == "chat":
                    active = connection.scalar(select(func.count()).select_from(jobs).where(
                        jobs.c.id != job["id"], jobs.c.kind == "chat", jobs.c.state.in_((*WAITING, "running")),
                        jobs.c.payload["thread_id"].as_string() == job["payload"]["thread_id"],
                        chat_assistant == job["payload"].get("assistant", "general")))
                    if active:
                        raise RecordError(409, "Stop the current reply before resuming this one.")
                if job["kind"] == "import":
                    upload = self.load(connection, uploads, job["payload"]["upload_id"])
                    if upload["state"] == "cancelled":
                        raise RecordError(409, "The upload was cancelled. Select the file again.")
                    self.save(connection, uploads, upload, state="importing")
                if job["kind"] == "knowledge":
                    self.ensure_index_available(connection, job["payload"]["folder_id"])
                reset = {"progress": 0, "output": ""} if action == "retry" else {}
                if action == "retry" and job["kind"] == "chat" and job["payload"].get("model_id"):
                    reset["payload"] = {**job["payload"], "generation": job["payload"].get("generation", 0) + 1}
                job = self.save(connection, jobs, job, state="waiting", attempts=0, available_at=stamp(),
                                updated_at=stamp(), error=None, **reset)
            self.changed(connection)
        self.log(job, action)
        return job

    def job_visibility(self, job_id, request):
        with self.write() as connection:
            job = self.load(connection, jobs, job_id)
            deleting = request.action == "delete"
            if bool(job["deleted_at"]) == deleting:
                return job
            if job["run"] != request.version or deleting and job["state"] in (*WAITING, "running"):
                raise RecordError(409, "Refresh the job and cancel active work before deleting it.")
            job = self.save(connection, jobs, job, deleted_at=stamp() if deleting else None)
            self.changed(connection)
        self.log(job, request.action)
        return job

    def change_schedule(self, request, schedule_id=None):
        creating = schedule_id is None
        row_id = str(request.operation_id) if creating else schedule_id
        values = request.model_dump(mode="json", exclude={"operation_id", "version"})
        values["start_local"] = request.start_local.isoformat(timespec="seconds")
        values["enabled"] = int(request.enabled)
        instant(request.start_local, zone(request.timezone))
        with self.write() as connection:
            if creating:
                existing = connection.execute(select(schedules).where(schedules.c.id == row_id)).mappings().first()
                if existing:
                    if any(existing[key] != value for key, value in values.items()):
                        raise RecordError(409, "This operation ID already belongs to a different schedule.")
                    return dict(existing)
                row = {"id": row_id, **values, "version": 1, "deleted_at": None,
                       "next_local": values["start_local"],
                       "next_at": schedule_time(request.start_local, request.timezone) if request.enabled else None}
                connection.execute(insert(schedules).values(**row))
            else:
                previous = self.load(connection, schedules, row_id)
                if previous["deleted_at"]:
                    raise RecordError(409, "Restore this schedule before editing it.")
                if previous["version"] != request.version:
                    raise RecordError(409, "This schedule changed. Refresh and try again.")
                timing = (previous["start_local"], previous["timezone"], previous["repeat"])
                unchanged = timing == (values["start_local"], values["timezone"], values["repeat"])
                upcoming = previous["next_local"] if unchanged else values["start_local"]
                row = self.save(connection, schedules, previous, **values, version=request.version + 1,
                                next_local=upcoming, next_at=schedule_time(datetime.fromisoformat(upcoming), request.timezone) if upcoming and request.enabled else None)
                if previous["enabled"] and not request.enabled:
                    self.cancel_schedule_occurrences(connection, row_id)
            self.changed(connection)
            return row

    def cancel_schedule_occurrences(self, connection, schedule_id):
        related = jobs.c.payload["schedule_id"].as_string() == schedule_id
        rows = connection.execute(select(jobs).where(related, jobs.c.deleted_at.is_(None),
                                                      jobs.c.state.in_((*WAITING, "running")))).mappings().all()
        for row in rows:
            result = self.save(connection, jobs, row, state="cancelled", updated_at=stamp(), error="Schedule stopped.")
            self.log(result, "cancel")
        review_status = jobs.c.payload["review_status"].as_string()
        reviews = connection.execute(select(jobs).where(
            related, jobs.c.state == "finished", or_(review_status.is_(None), review_status == "pending")
        )).mappings().all()
        for row in reviews:
            self.save(connection, jobs, row, payload={**row["payload"], "review_status": "cancelled", "review_after": None})

    def schedule_action(self, schedule_id, request):
        with self.write() as connection:
            schedule = self.load(connection, schedules, schedule_id)
            action = request.action
            if action == "restore" and not schedule["deleted_at"] or action == "delete" and schedule["deleted_at"]:
                return schedule
            if schedule["version"] != request.version:
                raise RecordError(409, "This schedule changed. Refresh and try again.")
            if action == "stop" and schedule["deleted_at"]:
                raise RecordError(409, "Restore the schedule first.")
            if action != "restore":
                self.cancel_schedule_occurrences(connection, schedule_id)
            schedule = self.save(connection, schedules, schedule, enabled=0, next_at=None,
                                 deleted_at=stamp() if action == "delete" else None, version=schedule["version"] + 1)
            self.changed(connection)
            return schedule

    def schedule_due(self, now=None):
        now = now or datetime.now(UTC)
        with self.engine.connect() as connection:
            pending = connection.scalar(select(schedules.c.id).where(schedules.c.next_at <= stamp(now)).limit(1))
        if pending is None:
            return
        created = []
        with self.write() as connection:
            due = connection.execute(select(schedules).where(schedules.c.next_at <= stamp(now))
                                     .order_by(schedules.c.next_at).limit(30)).mappings().all()
            for row in due:
                first = datetime.fromisoformat(row["next_local"])
                source = zone(row["timezone"])
                cadence = {"none": 0, "daily": 1, "weekly": 7}[row["repeat"]]
                latest, count, upcoming = first, 1, None
                if cadence:
                    local_now = now.astimezone(source).replace(tzinfo=None)
                    passed = max(0, (local_now.date() - first.date()).days // cadence)
                    latest = first + timedelta(days=passed * cadence)
                    if latest > first and instant(latest, source, True) > now:
                        passed -= 1
                        latest -= timedelta(days=cadence)
                    count += passed
                    upcoming = latest + timedelta(days=cadence)
                late = now - instant(latest, source, True) >= timedelta(minutes=1)
                payload = {"schedule_id": row["id"], "scheduled_at": schedule_time(latest, row["timezone"]),
                           "timezone": row["timezone"], "late": late, "missed_count": count - 1}
                job_id = str(uuid5(NAMESPACE_URL, "lumi:" + row["id"] + ":" + str(row["version"]) + ":" + latest.isoformat()))
                if count > 1 and row["kind"] == "reminder":
                    created.append(self.insert_job(connection, "reminder", row["title"], payload, 2,
                                                   state="missed", output=f"{count - 1} older reminder occurrences were skipped."))
                created.append(self.insert_job(connection, row["kind"], row["title"], payload,
                                               2 if row["kind"] == "reminder" else 1, job_id=job_id))
                self.save(connection, schedules, row, next_local=upcoming.isoformat(timespec="seconds") if upcoming else None,
                          next_at=schedule_time(upcoming, row["timezone"]) if upcoming else None)
                self.changed(connection)
        for job in created:
            self.log(job, "missed" if job["state"] == "missed" else "scheduled")

    def begin_upload(self, request):
        row_id = str(request.operation_id)
        values = request.model_dump(exclude={"operation_id"})
        with self.write() as connection:
            existing = connection.execute(select(uploads).where(uploads.c.id == row_id)).mappings().first()
            if existing:
                if any(existing[key] != value for key, value in values.items()):
                    raise RecordError(409, "This operation ID already belongs to a different file.")
                return dict(existing)
            row = {**values, "id": row_id, "state": "uploading", "offset": 0, "created_at": stamp(), "job_id": None}
            connection.execute(insert(uploads).values(**row))
            self.changed(connection)
            return row

    def add_chunk(self, upload_id, request):
        try:
            data = b64decode(request.data, validate=True)
        except (DecodeError, ValueError):
            raise RecordError(422, "The chunk is not valid base64.") from None
        if not data or len(data) > CHUNK_SIZE or b"\x00" in data:
            raise RecordError(422, "Use a text chunk from 1 to 262144 bytes.")
        with self.write() as connection:
            row = self.load(connection, uploads, upload_id)
            if request.offset < row["offset"]:
                saved = connection.scalar(select(chunks.c.data).where(chunks.c.upload_id == upload_id, chunks.c.offset == request.offset))
                if saved == data:
                    return row
                raise RecordError(409, "This offset already contains different data.")
            if row["state"] != "uploading":
                raise RecordError(409, "Resume this upload before sending more data.")
            if request.offset != row["offset"] or row["offset"] + len(data) > row["size"]:
                raise RecordError(409, f"Send the next chunk starting at byte {row['offset']}.")
            if len(data) != min(CHUNK_SIZE, row["size"] - row["offset"]):
                raise RecordError(422, "Send a complete chunk or the remaining final bytes.")
            connection.execute(insert(chunks).values(upload_id=upload_id, offset=request.offset, data=data))
            row = self.save(connection, uploads, row, offset=row["offset"] + len(data))
            self.changed(connection)
            return row

    def upload_action(self, upload_id, action):
        queued = None
        with self.write() as connection:
            row = self.load(connection, uploads, upload_id)
            state = row["state"]
            if action == "import":
                if row["job_id"]:
                    return row
                if state not in {"uploading", "paused"} or row["offset"] != row["size"]:
                    raise RecordError(409, "Finish uploading the file before importing.")
                queued = self.insert_job(connection, "import", row["name"], {"upload_id": upload_id}, 1)
                row = self.save(connection, uploads, row, state="importing", job_id=queued["id"])
            else:
                target = {"pause": "paused", "resume": "uploading", "cancel": "cancelled"}[action]
                if state == target:
                    return row
                allowed = {"pause": {"uploading"}, "resume": {"paused"},
                           "cancel": {"uploading", "paused", "importing", "failed"}}
                if state not in allowed[action]:
                    raise RecordError(409, "This upload cannot use that action in its current state.")
                if target == "cancelled":
                    connection.execute(delete(chunks).where(chunks.c.upload_id == upload_id))
                    if row["job_id"]:
                        job = self.load(connection, jobs, row["job_id"])
                        cancelled = self.save(connection, jobs, job, state="cancelled", updated_at=stamp(), error=None)
                        self.log(cancelled, "cancelled")
                row = self.save(connection, uploads, row, state=target)
            self.changed(connection)
        if queued:
            self.log(queued, "queued")
        return row

    def claim(self, identifiers):
        now = stamp()
        with self.engine.connect() as connection:
            if connection.scalar(select(revision.c.paused)):
                return None
            waiting = connection.scalar(select(jobs.c.id).where(jobs.c.state.in_(WAITING), jobs.c.available_at <= now).limit(1))
        if waiting is None:
            return None
        with self.write() as connection:
            if connection.scalar(select(revision.c.paused)):
                return None
            if connection.scalar(select(func.count()).select_from(jobs).where(jobs.c.state == "running")) >= self.capacity():
                return None
            query = select(jobs).where(jobs.c.state.in_(WAITING), jobs.c.available_at <= now)
            if identifiers:
                query = query.where(jobs.c.id.not_in(identifiers))
            row = connection.execute(query.order_by(jobs.c.priority.desc(), jobs.c.available_at, jobs.c.created_at).limit(1)).mappings().first()
            if row is None:
                return None
            job = self.save(connection, jobs, row, state="running", run=row["run"] + 1, attempts=row["attempts"] + 1, updated_at=now)
            self.changed(connection)
        self.log(job, "started")
        return job

    def set_queue_paused(self, paused):
        with self.write() as connection:
            previous = connection.scalar(select(revision.c.paused))
            if bool(previous) == paused:
                return {"paused": paused}
            connection.execute(update(revision).where(revision.c.id == 1).values(paused=int(paused)))
            self.changed(connection)
        self.observer.record_job("queue", "queue_paused" if paused else "queue_resumed", "paused" if paused else "running", 0, 0)
        return {"paused": paused}

    def recover_interrupted(self):
        with self.write() as connection:
            rows = connection.execute(select(jobs).where(jobs.c.state == "running")).mappings().all()
            for row in rows:
                keep = row["kind"] == "chat"
                job = self.save(connection, jobs, row, state="stopped" if keep else "waiting",
                                attempts=max(0, row["attempts"] - 1), run=row["run"] + 1, available_at=stamp(),
                                updated_at=stamp(), error="Interrupted by a backend restart." if keep else None)
                self.log(job, "interrupted")
                self.changed(connection)
            return len(rows)

    def advance(self, initial, **values):
        with self.write() as connection:
            row = self.load(connection, jobs, initial["id"])
            if row["state"] != "running" or row["run"] != initial["run"]:
                return False
            if values.get("state") == "finished" and row["kind"] in REVIEW_KINDS:
                values["payload"] = {**row["payload"], "review_status": "pending", "review_after": None}
            job = self.save(connection, jobs, row, **values, updated_at=stamp())
            if row["kind"] == "import" and values.get("state") in {"finished", "failed"}:
                upload = self.load(connection, uploads, row["payload"]["upload_id"])
                self.save(connection, uploads, upload, state=values["state"])
            self.changed(connection)
        if "state" in values:
            self.log(job, "retry_scheduled" if job["state"] == "retrying" else job["state"])
        return True

    def review(self, job_id, action):
        with self.write() as connection:
            job = self.load(connection, jobs, job_id)
            if job["deleted_at"] or job["kind"] not in REVIEW_KINDS or job["state"] != "finished":
                raise RecordError(409, "This item is not ready for review.")
            payload = job["payload"]
            if payload.get("review_status") in {"done", "cancelled"} and action != "reopen":
                return job
            if action == "reopen":
                if payload.get("review_status") not in {"done", "cancelled"}:
                    return job
                schedule = self.load(connection, schedules, payload["schedule_id"])
                if schedule["deleted_at"]:
                    raise RecordError(409, "Restore the schedule before reopening this reminder.")
            now = datetime.now(UTC)
            if action == "snooze" and payload.get("review_after") and payload["review_after"] > stamp(now):
                return job
            status = {"done": "done", "cancel": "cancelled", "snooze": "pending", "reopen": "pending"}[action]
            values = {**payload, "review_status": status, "review_after": stamp(now + SNOOZE) if action == "snooze" else None,
                      "review_cycle": payload.get("review_cycle", 0) + int(action == "reopen")}
            job = self.save(connection, jobs, job, payload=values)
            self.changed(connection)
        self.log(job, "review_" + action)
        return job

    def fail(self, job, reason, retryable):
        if retryable and job["attempts"] < MAX_ATTEMPTS:
            delay = 2 ** job["attempts"]
            self.advance(job, state="retrying", error=reason, available_at=stamp(datetime.now(UTC) + timedelta(seconds=delay)))
        else:
            self.advance(job, state="failed", error=reason)
