import json
import re
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from uuid import uuid4

from sqlalchemy import JSON, String, Text, case, delete, exists, func, insert, literal, select, text, type_coerce, update

from app.modules.records.model import receipts, records, versions
from app.modules.records.schema import RecordFields

class RecordError(Exception):
    def __init__(self, status, message, current=None):
        super().__init__(message)
        self.status = status
        self.current = current


def now_utc():
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


class RecordRepository:
    def __init__(self, engine):
        self.engine = engine

    def list(self, *, kind, view, query, status, pinned, project, due, overdue_before, sort, page, limit, summary=False):
        conditions = []
        source = records
        preview = func.substr(records.c.body, 1, 320)
        if kind:
            conditions.append(records.c.kind == kind)
        if view == "trash":
            conditions.append(records.c.deleted_at.is_not(None))
        else:
            conditions.append(records.c.deleted_at.is_(None))
            conditions.append(records.c.archived_at.is_(None) if view == "active" else records.c.archived_at.is_not(None))
        project_options = select(records.c.project).where(*conditions, records.c.project != "").distinct().order_by(records.c.project)
        if query:
            terms = re.findall(r"[^\W_]+", query)[:12]
            match = " AND ".join(f'"{term}"*' for term in terms)
            if match:
                matches = text("""
                    SELECT record_id, snippet(record_search, 2, '', '', ' … ', 26) AS preview
                    FROM record_search WHERE record_search MATCH :match
                """).bindparams(match=match).columns(record_id=String(), preview=Text()).subquery()
                source = records.join(matches, records.c.id == matches.c.record_id)
                preview = func.coalesce(func.nullif(matches.c.preview, ""), preview)
            else:
                conditions.append(False)
        if status:
            conditions.append(records.c.status == status)
        if pinned is not None:
            conditions.append(records.c.pinned == int(pinned))
        if project:
            conditions.append(records.c.project == project)
        if due:
            conditions.append(records.c.due == due)
        if overdue_before:
            conditions.extend((
                records.c.kind == "task", records.c.status == "open", records.c.due < overdue_before,
                records.c.archived_at.is_(None), records.c.deleted_at.is_(None),
            ))
        ordering = {
            "updated": records.c.updated_at.desc(),
            "title": records.c.title.collate("NOCASE").asc(),
            "due": records.c.due.asc().nulls_last(),
            "priority": case({"high": 0, "medium": 1, "low": 2}, value=records.c.priority),
        }[sort]
        meeting = records.c.details["meeting_task"]
        compact = {
            "body": preview.label("body"),
            "details": type_coerce(case(
                (func.json_type(records.c.details, "$.meeting_task") == "object",
                 func.json_object("meeting_task", func.json_object("owner", meeting["owner"].as_string()))),
                else_=literal({}, type_=JSON),
            ), JSON).label("details"),
        }
        columns = [compact.get(column.name, column) for column in records.c] if summary else list(records.c)
        query_statement = select(*columns).select_from(source).where(*conditions).order_by(ordering, records.c.id)
        query_statement = query_statement.offset((page - 1) * limit).limit(limit)
        with self.engine.begin() as connection:
            connection.exec_driver_sql("BEGIN")
            return {
                "items": [dict(row) for row in connection.execute(query_statement).mappings()],
                "total": connection.scalar(select(func.count()).select_from(source).where(*conditions)),
                "projects": list(connection.scalars(project_options)),
            }

    @staticmethod
    def _load(connection, record_id):
        record = connection.execute(select(records).where(records.c.id == record_id)).mappings().first()
        if record is None:
            raise RecordError(404, "Record not found.")
        return dict(record)

    @staticmethod
    def _check_version(record, expected):
        if record["version"] != expected:
            raise RecordError(409, "This record changed elsewhere.", record)

    @staticmethod
    def _snapshot(connection, record_id, version):
        return connection.scalar(select(versions.c.snapshot).where(
            versions.c.record_id == record_id, versions.c.version == version,
        ))

    def _write(self, operation, request, apply, record_id=None, after_save=None):
        operation_id = str(request.operation_id)
        payload = request.model_dump(mode="json", exclude={"operation_id"})
        canonical = json.dumps([operation, record_id, payload], sort_keys=True, separators=(",", ":"))
        signature = sha256(canonical.encode("utf-8")).hexdigest()
        # Serialize writers before reading versions or idempotency receipts.
        with self.engine.begin() as connection:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
            receipt = connection.execute(select(receipts).where(receipts.c.operation_id == operation_id)).mappings().first()
            if receipt:
                if receipt["signature"] != signature:
                    raise RecordError(409, "This operation ID already belongs to a different change.")
                saved = self._snapshot(connection, receipt["record_id"], receipt["version"])
                if saved is None:
                    raise RecordError(410, "The saved record was removed by retention.")
                if after_save:
                    after_save(connection, saved)
                return saved

            record = apply(connection)
            connection.execute(insert(versions).values(
                record_id=record["id"], version=record["version"], operation=operation, snapshot=record,
            ))
            connection.execute(insert(receipts).values(
                operation_id=operation_id, signature=signature, record_id=record["id"], version=record["version"],
            ))
            if after_save:
                after_save(connection, record)
            return record

    @staticmethod
    def _fields(kind, fields):
        if kind == "task" and len(fields.body) > 2000:
            raise RecordError(422, "Task notes are limited to 2000 characters.")
        return fields.model_dump(mode="json")

    def create(self, request, *, after_save=None):
        def apply(connection):
            parent_id = str(request.parent_id) if request.parent_id else None
            parent = self._load(connection, parent_id) if parent_id else None
            if parent and parent["deleted_at"]:
                raise RecordError(422, "Restore the parent before adding a linked record.")
            if request.kind == "message" and (not parent or parent["kind"] != "conversation"):
                raise RecordError(422, "Messages must belong to a conversation.")
            if parent and parent["kind"] == "message":
                raise RecordError(422, "A message cannot be a parent.")
            return self.insert_record(connection, request.kind, request.fields, parent_id)

        return self._write("create", request, apply, after_save=after_save)

    def insert_record(self, connection, kind, fields, parent_id=None):
        stamp = now_utc()
        record = {
            **self._fields(kind, fields),
            "id": str(uuid4()), "parent_id": parent_id, "kind": kind, "version": 1,
            "created_at": stamp, "updated_at": stamp, "archived_at": None, "deleted_at": None,
        }
        connection.execute(insert(records).values(**record))
        return record

    def get(self, record_id):
        with self.engine.connect() as connection:
            return self._load(connection, record_id)

    def edit(self, record_id, request):
        def apply(connection):
            current = self._load(connection, record_id)
            self._check_version(current, request.version)
            if current["deleted_at"]:
                raise RecordError(409, "Restore this record before editing it.")
            if current["kind"] == "event" and ("calendar" in current["details"] or "calendar" in request.fields.details):
                raise RecordError(422, "Use the calendar endpoint to edit a scheduled event.")
            return self._update(connection, current, self._fields(current["kind"], request.fields))

        return self._write("edit", request, apply, record_id)

    @staticmethod
    def _update(connection, current, changes):
        changes = {**changes, "version": current["version"] + 1, "updated_at": now_utc()}
        connection.execute(update(records).where(records.c.id == current["id"]).values(**changes))
        return {**current, **changes}

    def act(self, record_id, request):
        def apply(connection):
            record = self._load(connection, record_id)
            self._check_version(record, request.version)
            if request.action == "recover":
                if not record["deleted_at"]:
                    raise RecordError(409, "Only items in Trash can be recovered.")
                changes = {"deleted_at": None}
            elif record["deleted_at"]:
                raise RecordError(409, "Recover this record from Trash first.")
            elif request.action == "restore":
                snapshot = self._snapshot(connection, record_id, request.restore_version)
                if snapshot is None:
                    raise RecordError(404, "Version not found.")
                changes = {key: snapshot[key] for key in RecordFields.model_fields}
            elif request.action == "trash":
                changes = {"deleted_at": now_utc()}
            else:
                changes = {"archived_at": now_utc() if request.action == "archive" else None}
            return self._update(connection, record, changes)

        return self._write(request.action, request, apply, record_id)

    def history(self, record_id, page, limit):
        with self.engine.connect() as connection:
            self._load(connection, record_id)
            return [dict(row) for row in connection.execute(
                select(versions.c.operation, versions.c.snapshot)
                .where(versions.c.record_id == record_id).order_by(versions.c.version.desc())
                .offset((page - 1) * limit).limit(limit),
            ).mappings()]

    def purge(self, confirmed, days):
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat(timespec="microseconds")
        child = records.alias("child")
        condition = records.c.deleted_at < cutoff
        condition &= ~exists(select(child.c.id).where(child.c.parent_id == records.c.id))
        with self.engine.begin() as connection:
            if confirmed:
                connection.exec_driver_sql("BEGIN IMMEDIATE")
            count = connection.scalar(select(func.count()).select_from(records).where(condition))
            removed = connection.execute(delete(records).where(condition)).rowcount if confirmed else 0
        return {"eligible": count, "removed": removed, "days": days}
