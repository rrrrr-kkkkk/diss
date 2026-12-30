from contextlib import contextmanager
import os
from pathlib import Path
import stat

from sqlalchemy import delete, func, insert, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import DatabaseError

from app.modules.files.model import folders
from app.modules.files.service import blocked, local_path, open_folder, safe_attributes, segments
from app.modules.knowledge.extract import MAX_BYTES, SUPPORTED, passages
from app.modules.knowledge.model import documents, evaluations
from app.modules.knowledge.retrieve import METHOD, contradictions, evaluate, rank
from app.modules.records.repository import RecordError, now_utc
from app.modules.safety.schema import document_assistant
from app.modules.work.model import jobs


@contextmanager
def entry(root, path):
    *parts, name = segments(path)
    with open_folder(root, parts) as parent:
        if isinstance(parent, Path):
            yield parent / name, {}
        else:
            yield name, {"dir_fd": parent}


def signature(info):
    if not safe_attributes(info) or not stat.S_ISREG(info.st_mode):
        raise blocked()
    return f"{info.st_dev}:{info.st_ino}:{info.st_size}:{info.st_mtime_ns}:{info.st_ctime_ns}"


def read_file(root, path, expected):
    with entry(root, path) as (target, options):
        descriptor = os.open(target, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
                             | getattr(os, "O_BINARY", 0), **options)
        with os.fdopen(descriptor, "rb") as stream:
            opened = signature(os.fstat(stream.fileno()))
            # Windows can report different creation timestamps through a handle and a path.
            if opened.rsplit(":", 1)[0] != expected.rsplit(":", 1)[0]:
                raise blocked()
            data = stream.read(MAX_BYTES + 1)
            if signature(os.stat(target, follow_symlinks=False, **options)) != expected:
                raise blocked()
    return data


class KnowledgeService:
    def __init__(self, work):
        self.work = work
        self.safety = None

    @staticmethod
    def grant(connection, folder_id):
        row = connection.execute(select(folders).where(
            folders.c.id == folder_id, folders.c.revoked_at.is_(None)
        )).mappings().first()
        if not row:
            raise blocked()
        return row

    def queue(self, folder_id, repair):
        if self.safety:
            self.safety.guard("documents", "index_folder", folder_id)
        with self.work.write() as connection:
            folder = self.grant(connection, folder_id)
            self.work.ensure_index_available(connection, folder_id)
            job = self.work.insert_job(connection, "knowledge", f"Index {folder['label']}",
                                       {"folder_id": folder_id, "repair": repair}, 1)
            self.work.changed(connection)
        self.work.log(job, "queued")
        return job

    @staticmethod
    def scan(root):
        pending = [""]
        while pending:
            path = pending.pop()
            with open_folder(root, segments(path)) as handle, os.scandir(handle) as listing:
                for item in listing:
                    try:
                        info = (os.stat(item.path, follow_symlinks=False) if isinstance(handle, Path)
                                else item.stat(follow_symlinks=False))
                    except FileNotFoundError:
                        continue
                    if not safe_attributes(info):
                        continue
                    relative = f"{path}/{item.name}" if path else item.name
                    if stat.S_ISDIR(info.st_mode):
                        pending.append(relative)
                    elif stat.S_ISREG(info.st_mode) and Path(item.name).suffix.lower() in SUPPORTED:
                        yield relative, info

    def active(self, connection, job):
        return connection.scalar(select(jobs.c.id).where(
            jobs.c.id == job["id"], jobs.c.run == job["run"], jobs.c.state == "running"
        )) is not None

    def index(self, job, closing):
        folder_id = job["payload"]["folder_id"]
        if self.safety:
            self.safety.guard("documents", "index_folder", folder_id, log_allowed=False)
        condition = documents.c.folder_id == folder_id
        with self.work.engine.connect() as connection:
            root = local_path(self.grant(connection, folder_id)["path"])
            previous = dict(connection.execute(select(documents.c.path, documents.c.signature).where(condition)).all())
        files = {}
        for path, info in self.scan(root):
            if closing.is_set():
                return
            files[path] = info
        if self.safety:
            self.safety.log("documents", "index_folder", "checked", "Scanned files under the selected folder grant.", len(files))
        changed = skipped = 0
        for number, (path, info) in enumerate(files.items(), 1):
            if closing.is_set():
                return
            with self.work.engine.connect() as connection:
                self.grant(connection, folder_id)
                if not self.active(connection, job):
                    return
            stamp = signature(info)
            if previous.get(path) != stamp or job["payload"]["repair"]:
                if self.safety:
                    self.safety.guard("documents", "index_folder", folder_id, log_allowed=False)
                content = []
                issue = None
                if info.st_size > MAX_BYTES:
                    issue = "File exceeds the 10 MB indexing limit."
                else:
                    try:
                        data = read_file(root, path, stamp)
                        content = passages(Path(path).suffix.lower(), data)
                        if not content:
                            issue = "No searchable text found. Scanned PDFs need a text layer."
                    except (OSError, RecordError):
                        skipped += 1
                        continue
                    except Exception:
                        issue = "Could not extract text from this file."
                with self.work.write() as connection:
                    self.grant(connection, folder_id)
                    if not self.active(connection, job):
                        return
                    statement = sqlite_insert(documents).values(
                        folder_id=folder_id, path=path, signature=stamp, passages=content, issue=issue,
                    )
                    connection.execute(statement.on_conflict_do_update(
                        index_elements=["folder_id", "path"],
                        set_={key: statement.excluded[key] for key in ("signature", "passages", "issue")},
                    ))
                changed += 1
            if number % 10 == 0 or number == len(files):
                self.work.advance(job, progress=number * 99 // len(files))
        removed = previous.keys() - files.keys()
        with self.work.write() as connection:
            self.grant(connection, folder_id)
            if closing.is_set() or not self.active(connection, job):
                return
            if removed:
                connection.execute(delete(documents).where(condition, documents.c.path.in_(sorted(removed))))
        self.work.advance(job, state="finished", progress=100,
                          output=f"{changed} processed, {len(removed)} removed, "
                                 f"{len(files) - changed - skipped} unchanged, {skipped} changed during indexing.",
                          error=None)

    def status(self):
        with self.work.engine.connect() as connection:
            files = connection.execute(select(documents.c.folder_id, documents.c.path, documents.c.issue)
                .join(folders, documents.c.folder_id == folders.c.id).where(folders.c.revoked_at.is_(None))
                .order_by(documents.c.path)).mappings()
            history = connection.execute(select(evaluations).order_by(evaluations.c.id.desc()).limit(20)).mappings()
            return {"files": [dict(row) for row in files], "evaluations": [dict(row) for row in history]}

    @staticmethod
    def page(connection, query, order, offset, limit):
        total = connection.scalar(select(func.count()).select_from(query.subquery()))
        if offset >= total:
            offset = max(0, (total - 1) // limit * limit)
        rows = connection.execute(query.order_by(order).offset(offset).limit(limit)).mappings()
        return {"items": [dict(row) for row in rows], "total": total, "offset": offset}

    def file_page(self, folder_id, query, offset, limit):
        with self.work.engine.connect() as connection:
            connection.exec_driver_sql("BEGIN")
            self.grant(connection, folder_id)
            files = select(documents.c.folder_id, documents.c.path, documents.c.issue).where(documents.c.folder_id == folder_id)
            if query:
                files = files.where(documents.c.path.contains(query, autoescape=True))
            return self.page(connection, files, documents.c.path, offset, limit)

    def evaluation_page(self, offset, limit):
        with self.work.engine.connect() as connection:
            connection.exec_driver_sql("BEGIN")
            return self.page(connection, select(evaluations), evaluations.c.id.desc(), offset, limit)

    def ask(self, folder_id, question, mode):
        candidates = []
        checked = 0
        assistant = document_assistant(mode)
        if self.safety:
            self.safety.guard(assistant, "read_documents", folder_id)
        with self.work.engine.connect() as connection:
            root = local_path(self.grant(connection, folder_id)["path"])
            try:
                query = select(documents).where(
                    documents.c.folder_id == folder_id, documents.c.issue.is_(None)
                ).order_by(documents.c.path)
                with connection.execute(query) as result:
                    rows = result.mappings().all()
                for row in rows:
                    if mode == "table" and Path(row["path"]).suffix.lower() not in {".csv", ".xlsx"}:
                        continue
                    try:
                        with entry(root, row["path"]) as (target, options):
                            if signature(os.stat(target, follow_symlinks=False, **options)) != row["signature"]:
                                continue
                    except (OSError, RecordError):
                        continue
                    candidates.extend({**item, "path": row["path"], "folder_id": folder_id}
                                      for item in row["passages"])
                    checked += 1
            except (DatabaseError, ValueError, TypeError):
                raise RecordError(503, "The document index could not be read. Repair this folder’s index.") from None
        sources = rank(question, candidates, 8 if mode == "research" else 5)
        if self.safety:
            self.safety.guard(assistant, "read_documents", folder_id, checked)
            self.safety.check_input(assistant, "\n".join(source["text"] for source in sources))
        conflicts = contradictions(sources)
        self.check_access(folder_id)
        if conflicts:
            answer = "The sources disagree. Review the cited passages before relying on a value."
        elif sources:
            answer = "\n\n".join(f"[{number}] {source['text']}" for number, source in enumerate(sources[:3], 1))
        else:
            answer = "I couldn’t find enough evidence in the indexed documents to answer this question."
        return {"answer": answer, "sources": sources, "contradictions": conflicts, "method": METHOD}

    def check_access(self, folder_id):
        with self.work.engine.connect() as connection:
            self.grant(connection, folder_id)

    def run_evaluation(self):
        score, total = evaluate()
        result = {"created_at": now_utc(), "score": score, "total": total}
        with self.work.write() as connection:
            connection.execute(insert(evaluations).values(**result))
        return result
