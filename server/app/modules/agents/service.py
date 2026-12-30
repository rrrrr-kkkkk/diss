from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
from hashlib import sha256
from html import escape
from uuid import NAMESPACE_URL, uuid4, uuid5

from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.modules.agents.model import commitments, memory, runs, steps
from app.modules.llm.model import attempts
from app.modules.records.model import records
from app.modules.records.repository import RecordError, now_utc
from app.modules.records.schema import CreateRecord, RecordFields
from app.modules.work.model import jobs

STEP_NAMES = ("evidence", "constraints", "draft", "critique", "revision")
LABELS = {"meeting": "Meeting notes", "presentation": "Presentation", "email": "Email draft"}


def normalized(value):
    return " ".join(value.casefold().split())


def final_result(items):
    values = {row["name"]: row["result"] for row in items if row["status"] == "finished"}
    return values.get("revision") or values.get("draft")


def meeting_key(run, action):
    fingerprint = sha256(normalized(run["input"]).encode()).hexdigest()
    return uuid5(NAMESPACE_URL, "\n".join([
        "lumi/commitment", fingerprint, normalized(action["title"]), normalized(action["owner"] or ""),
    ]))


class AgentService:
    def __init__(self, work, gateway):
        self.work = work
        self.gateway = gateway

    def queue(self, request, parent_id=None):
        if not parent_id and self.gateway.safety:
            self.gateway.safety.check_input(request.kind, request.input)
        run_id = str(request.operation_id)
        with self.work.write() as connection:
            parent = self.work.load(connection, runs, parent_id) if parent_id else None
            if parent:
                if self.work.load(connection, jobs, parent_id)["deleted_at"]:
                    raise RecordError(404, "Assistant run not found.")
                if request.action == "replay" and request.input is not None:
                    raise RecordError(422, "Use Branch to change the input.")
                values = {key: parent[key] for key in ("kind", "title", "input", "template")}
                if request.input is not None:
                    values["input"] = request.input
            else:
                values = request.model_dump(exclude={"operation_id"})
            relation = request.action if parent else None
            values.update(parent_id=parent_id, relation=relation)
            existing = connection.execute(select(runs).where(runs.c.id == run_id)).mappings().first()
            if existing:
                if any(existing[key] != value for key, value in values.items()):
                    raise RecordError(409, "This operation already belongs to another run.")
                return {"id": run_id}
            if connection.scalar(select(jobs.c.id).where(jobs.c.id == run_id)):
                raise RecordError(409, "This operation already belongs to another job.")
            model_id = self.gateway.catalog.choose(None)
            if not model_id:
                raise RecordError(422, "Choose a default model in Models before starting an assistant run.")
            job = self.work.insert_job(connection, "assistant", f"{LABELS[values['kind']]} · {values['title']}",
                                       {"model_id": model_id}, 2, run_id)
            connection.execute(insert(runs).values(id=run_id, created_at=now_utc(), **values))
            if parent and relation == "branch" and values["input"] == parent["input"]:
                prior = connection.execute(select(steps).where(
                    steps.c.run_id == parent_id, steps.c.name.in_(STEP_NAMES[:2]), steps.c.status == "finished",
                )).mappings()
                for row in prior:
                    connection.execute(insert(steps).values(**{**row, "run_id": run_id}))
            self.work.changed(connection)
        self.work.log(job, "queued")
        return {"id": run_id}

    def list(self):
        with self.work.engine.connect() as connection:
            result = connection.execute(select(
                runs.c.id, runs.c.kind, runs.c.title, runs.c.parent_id, runs.c.relation,
                runs.c.created_at, jobs.c.state, jobs.c.progress,
            ).join(jobs, jobs.c.id == runs.c.id).where(jobs.c.deleted_at.is_(None))
                .order_by(runs.c.created_at.desc()).limit(100)).mappings()
            return [dict(row) for row in result]

    def detail(self, run_id):
        with self.work.engine.connect() as connection:
            run = self.work.load(connection, runs, run_id)
            job = self.work.load(connection, jobs, run_id)
            if job["deleted_at"]:
                raise RecordError(404, "Assistant run not found.")
            parent_visible = bool(run["parent_id"] and connection.scalar(
                select(jobs.c.id).where(jobs.c.id == run["parent_id"], jobs.c.deleted_at.is_(None))
            ))
            items = self.checkpoints(connection, run_id)
            usage = connection.execute(select(attempts.c.model, attempts.c.cost)
                                       .where(attempts.c.job_id == run_id)).all()
            result = final_result(items)
            actions = []
            if run["kind"] == "meeting" and result:
                for item in result["commitments"]:
                    task = self.linked_task(connection, meeting_key(run, item))
                    active = task and task["id"] and not task["deleted_at"]
                    actions.append({**item, "task_id": task["id"] if active else None,
                                    "task_state": task["status"] if active else "trashed" if task and task["deleted_at"] else None})
        return {**run, "parent_visible": parent_visible, "job": job, "steps": items, "result": result,
                "commitments": actions, "metrics": {
            "seconds": max(0, (datetime.fromisoformat(job["updated_at"]) - datetime.fromisoformat(run["created_at"])).total_seconds()),
            "cost": str(sum((Decimal(row.cost) for row in usage if row.cost is not None), Decimal(0))),
            "unknown_cost": sum(row.cost is None for row in usage),
            "models": list(dict.fromkeys(row.model for row in usage)),
        }}

    @staticmethod
    def checkpoints(connection, run_id):
        rows = connection.execute(select(steps).where(steps.c.run_id == run_id)).mappings()
        return sorted(map(dict, rows), key=lambda row: STEP_NAMES.index(row["name"]))

    def checkpoint(self, job, name, status, result=None, error=None):
        values = {"status": status, "result": result, "error": error, "updated_at": now_utc()}
        with self.work.write() as connection:
            live = self.work.load(connection, jobs, job["id"])
            if live["run"] != job["run"] or live["state"] != "running":
                return False
            connection.execute(sqlite_insert(steps).values(run_id=job["id"], name=name, **values)
                               .on_conflict_do_update(index_elements=["run_id", "name"], set_=values))
            count = connection.scalar(select(func.count()).select_from(steps).where(
                steps.c.run_id == job["id"], steps.c.status == "finished"
            ))
            self.work.save(connection, jobs, live, progress=min(95, count * 20), updated_at=now_utc())
            self.work.changed(connection)
        return True

    @staticmethod
    def linked_task(connection, key):
        return connection.execute(select(commitments.c.task_id, records.c.id, records.c.status, records.c.deleted_at)
            .outerjoin(records, commitments.c.task_id == records.c.id)
            .where(commitments.c.id == str(key))).mappings().first()

    def add_task(self, run_id, index, *, preview=False, approval_id=None):
        run = self.detail(run_id)
        if run["kind"] != "meeting" or run["job"]["state"] != "finished" or index >= len(run["commitments"]):
            raise RecordError(409, "Choose a commitment from a completed meeting.")
        safety = self.gateway.safety
        if not safety and self.gateway.settings.active["dry_run_default"]:
            raise RecordError(409, "Dry run is enabled. No task was created.")
        action = run["commitments"][index]
        if action["task_id"]:
            return {"id": action["task_id"]}
        key = meeting_key(run, action)
        with self.work.engine.connect() as connection:
            previous = self.linked_task(connection, key)
        if previous and previous["id"] and not previous["deleted_at"]:
            return {"id": previous["id"]}
        previous_id = previous["task_id"] if previous else None
        operation = uuid5(key, f"replace/{previous_id}") if previous_id else key
        if safety:
            item = safety.prepare(
                f"meeting/{operation}", "meeting", "create_task",
                {field: action[field] for field in ("title", "owner", "due", "evidence")},
                {"kind": "meeting", "id": run_id, "index": index},
            )
            if preview:
                return safety.public_approval(item)
            if approval_id is not None and approval_id != item["id"]:
                raise RecordError(409, "The proposed task has changed. Review it again.")
            return safety.apply(item, lambda: self.save_task(run_id, index, run, action, key, operation, previous_id))
        return self.save_task(run_id, index, run, action, key, operation, previous_id)

    def save_task(self, run_id, index, run, action, key, operation, previous_id):
        owner = action["owner"]
        notes = f"Meeting: {run['title']}\n\nTranscript excerpt:\n{action['evidence']}"
        request = CreateRecord(kind="task", operation_id=operation, fields=RecordFields(
            title=action["title"], due=action["due"], body=notes,
            details={"meeting_task": {"owner": owner, "run_id": run_id}},
        ))

        def link(connection, task):
            current = self.linked_task(connection, key)
            if current and current["task_id"] == task["id"]:
                return
            if (current and (current["task_id"] != previous_id or current["id"] and not current["deleted_at"])
                    or not current and previous_id):
                raise RecordError(409, "The linked task changed. Refresh and try again.")
            if self.work.load(connection, jobs, run_id)["deleted_at"]:
                raise RecordError(404, "Assistant run not found.")
            insert_link = sqlite_insert(commitments).values(id=str(key), task_id=task["id"])
            connection.execute(insert_link.on_conflict_do_update(
                index_elements=["id"], set_={"task_id": insert_link.excluded.task_id},
            ))

        try:
            task = self.gateway.records.create(request, after_save=link)
        except RecordError as error:
            # A concurrent confirmation can win with a different proposed deadline.
            if error.status != 409:
                raise
            attached = self.detail(run_id)["commitments"][index]["task_id"]
            if not attached:
                raise
            return {"id": attached}
        return {"id": task["id"]}

    def trends(self):
        with self.work.engine.connect() as connection:
            rows = connection.execute(select(runs.c.input, steps.c.result).join(steps, steps.c.run_id == runs.c.id)
                .join(jobs, jobs.c.id == runs.c.id).where(
                    runs.c.kind == "meeting", jobs.c.state == "finished", jobs.c.deleted_at.is_(None),
                    steps.c.name == "revision", steps.c.status == "finished",
                ).order_by(runs.c.created_at.desc()).limit(50)).mappings()
            meetings = {}
            for row in rows:
                meetings.setdefault(normalized(row["input"]), row["result"]["commitments"])
        counts = Counter()
        for actions in meetings.values():
            counts.update({(normalized(item["title"]), normalized(item["owner"] or "")) for item in actions})
        return {"meetings": len(meetings), "recurring": [
            {"title": title, "owner": owner, "count": count}
            for (title, owner), count in counts.most_common(10) if count > 1
        ]}

    def memory_list(self):
        with self.work.engine.connect() as connection:
            items = [dict(row) for row in connection.execute(
                select(memory).order_by(memory.c.updated_at.desc())
            ).mappings()]
        groups = defaultdict(set)
        today = date.today().isoformat()
        for item in items:
            item["expired"] = bool(item["expires_on"] and item["expires_on"] < today)
            if not item["expired"]:
                groups[normalized(item["subject"])].add(normalized(item["value"]))
        for item in items:
            item["conflict"] = not item["expired"] and len(groups[normalized(item["subject"])]) > 1
        return items

    def active_memory(self):
        return [{key: item[key] for key in ("subject", "value")} for item in self.memory_list()
                if not item["expired"] and not item["conflict"]][:20]

    def save_memory(self, request, item_id=None):
        values = request.model_dump(mode="json")
        with self.work.write() as connection:
            if item_id:
                self.work.load(connection, memory, item_id)
            existing = connection.execute(select(memory)).mappings().all()
            matches = [item for item in existing if item["id"] != item_id
                       and normalized(item["subject"]) == normalized(values["subject"])
                       and normalized(item["value"]) == normalized(values["value"])]
            if matches:
                previous = matches[0]
                values["source"] = " · ".join(dict.fromkeys([*previous["source"].split(" · "), values["source"]]))[:1500]
                values["confidence"] = max(previous["confidence"], values["confidence"])
                current_merges = next((item["merged_count"] for item in existing if item["id"] == item_id), 0)
                values["merged_count"] = previous["merged_count"] + current_merges + 1
                if item_id:
                    connection.execute(delete(memory).where(memory.c.id == previous["id"]))
                else:
                    item_id = previous["id"]
            values["updated_at"] = now_utc()
            if item_id:
                connection.execute(update(memory).where(memory.c.id == item_id).values(**values))
            else:
                item_id = str(uuid4())
                connection.execute(insert(memory).values(id=item_id, **values))
        return next(item for item in self.memory_list() if item["id"] == item_id)

    def resolve_memory(self, item_id):
        with self.work.write() as connection:
            kept = self.work.load(connection, memory, item_id)
            today = date.today()
            if kept["expires_on"] and kept["expires_on"] < today.isoformat():
                raise RecordError(409, "Edit the expiry before keeping this fact.")
            subject = normalized(kept["subject"])
            alternatives = [row["id"] for row in connection.execute(select(memory).where(memory.c.id != item_id)).mappings()
                            if normalized(row["subject"]) == subject
                            and (not row["expires_on"] or row["expires_on"] >= today.isoformat())]
            if alternatives:
                connection.execute(update(memory).where(memory.c.id.in_(alternatives)).values(
                    expires_on=(today - timedelta(days=1)).isoformat(), updated_at=now_utc(),
                ))
        return {"resolved": len(alternatives)}

    def delete_memory(self, item_id):
        with self.work.write() as connection:
            connection.execute(delete(memory).where(memory.c.id == item_id))
        return {"deleted": True}

    def artifact(self, run_id):
        run = self.detail(run_id)
        if run["kind"] != "presentation" or run["job"]["state"] != "finished" or not run["result"]:
            raise RecordError(409, "Complete the presentation before downloading it.")
        result = run["result"]
        palette = "#143256" if run["template"] == "briefing" else "#11645a"
        slides = []
        for slide in result["slides"]:
            content = "".join(f"<li>{escape(point)}</li>" for point in slide["bullets"])
            chart = slide.get("chart", [])
            ceiling = max((item["value"] for item in chart), default=0) or 1
            bars = "".join(f"<li>{escape(item['label'])} <strong>{item['value']:g}</strong>"
                           f'<span style="width:{item["value"] / ceiling:.2%}"></span></li>' for item in chart)
            visual = f'<ul class="chart" aria-label="Bar chart">{bars}</ul>' if bars else ""
            slides.append(f"<section><h2>{escape(slide['title'])}</h2><ul>{content}</ul>{visual}</section>")
        return (
            '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
            '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">'
            f"<title>{escape(result['title'])}</title><style>"
            f":root{{--brand:{palette}}}body{{margin:0;font:1.2rem system-ui;color:#17262b;background:#edf2f3}}"
            "main{max-width:66rem;margin:auto;padding:2rem}h1,h2{color:var(--brand)}"
            "section{background:white;border-top:.45rem solid var(--brand);padding:2rem;margin:2rem 0;"
            "min-height:18rem;break-after:page}li{margin:.65rem 0}.chart{list-style:none;padding:0}"
            ".chart span{display:block;height:.6rem;background:var(--brand)}@media print{section{margin:0}}</style>"
            f"<main><h1>{escape(result['title'])}</h1>{''.join(slides)}</main></html>"
        )
