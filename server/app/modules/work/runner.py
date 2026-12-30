import asyncio
import codecs
from datetime import datetime, timedelta
from functools import lru_cache
from hashlib import sha256
from time import monotonic

from sqlalchemy import func, select

from app.modules.calendar.service import CalendarService, zone
from app.modules.llm.gateway import Exhausted
from app.modules.records.model import records
from app.modules.records.repository import RecordError, RecordRepository
from app.modules.work.model import chunks, uploads


class InvalidImport(Exception):
    pass


@lru_cache(maxsize=64)
def local_reply(message):
    first = message[:320] + ("…" if len(message) > 320 else "")
    lower = message.casefold()
    if "remind" in lower:
        body = ("Open Jobs, then Reminders & uploads. Choose New reminder, enter a title and local start time, "
                "and select the time zone in which the reminder should run. Use Daily or Weekly if it should repeat.")
    elif "upload" in lower or "import" in lower:
        body = ("Open Reminders & uploads and choose a UTF-8 text file. You can pause or cancel an upload. "
                "To resume after reloading, choose the same file again. The Jobs page shows the import result.")
    elif "task" in lower or "week" in lower:
        body = ("Open Tasks to check open and overdue items. Choose one specific next step for each item and set its due date. "
                "Then open Calendar in Week view to check for clashes before blocking time for that work.")
    else:
        body = ("Write down the outcome you want and the next action you can take. Use Tasks for the action, "
                "Notes for context, and Calendar when it needs a specific date or time.")
    return f"Local workspace reply\n\nYou asked: {first}\n\n{body}\n\nYou can stop or continue this reply while it streams."


class WorkRunner:
    def __init__(self, service, gateway=None, knowledge=None, assistants=None, workflow_schedule=None):
        self.service = service
        self.gateway = gateway
        self.knowledge = knowledge
        self.assistants = assistants
        self.workflow_schedule = workflow_schedule
        self.running = {}

    async def run(self, closing):
        next_workflow_check = 0
        while not closing.is_set():
            try:
                await asyncio.to_thread(self.service.schedule_due)
                if self.workflow_schedule and monotonic() >= next_workflow_check:
                    next_workflow_check = monotonic() + 2
                    await asyncio.to_thread(self.workflow_schedule)
                self.running = {key: task for key, task in self.running.items() if not task.done()}
                while len(self.running) < self.service.capacity() and not closing.is_set():
                    job = await asyncio.to_thread(self.service.claim, tuple(self.running))
                    if not job:
                        break
                    self.running[job["id"]] = asyncio.create_task(self.execute(job, closing))
            except Exception:
                self.service.observer.record_job("scheduler", "loop_error", "retrying", 0, 0)
            try:
                await asyncio.wait_for(closing.wait(), timeout=0.25)
            except TimeoutError:
                pass
        await asyncio.gather(*self.running.values(), return_exceptions=True)

    async def execute(self, job, closing):
        try:
            if job["kind"] == "chat":
                await self.chat(job, closing)
            elif job["kind"] == "import":
                await self.import_file(job, closing)
            elif job["kind"] == "knowledge" and self.knowledge is not None:
                await asyncio.to_thread(self.knowledge.index, job, closing)
            elif job["kind"] == "assistant" and self.assistants is not None:
                await self.assistants.execute(job, closing)
            elif not closing.is_set():
                result = job["title"] if job["kind"] == "reminder" else await asyncio.to_thread(self.briefing, job)
                if job["payload"].get("late"):
                    result += "\nRan after its scheduled time."
                await asyncio.to_thread(self.service.advance, job, state="finished", progress=100, output=result, error=None)
        except (InvalidImport, RecordError) as error:
            await asyncio.to_thread(self.service.fail, job, str(error), False)
        except Exhausted as error:
            await asyncio.to_thread(self.service.fail, job, str(error), False)
        except Exception:
            try:
                await asyncio.to_thread(self.service.fail, job, "Local work failed. Check local storage and try again.", True)
            except Exception:
                self.service.observer.record_job(job["id"], "update_error", "running", job["attempts"], job["run"])

    async def chat(self, job, closing):
        if job["payload"].get("model_id"):
            generation = asyncio.create_task(self.gateway.generate(job))
            try:
                while not generation.done():
                    await asyncio.wait({generation}, timeout=0.20)
                    if closing.is_set() or not await asyncio.to_thread(self.gateway.run_active, job):
                        return
                reply = await generation
            finally:
                if not generation.done():
                    generation.cancel()
                await asyncio.gather(generation, return_exceptions=True)
            if not reply:
                return
            response = reply["answer"] + ("\n\n" + reply["clarification"] if reply.get("clarification") else "")
            step = max(48, len(response) // 24)
            interval = 0.10
        else:
            response = local_reply(job["payload"]["message"])
            step, interval = 24, 0.18
        position = len(job["output"])
        while not closing.is_set() and position < len(response):
            await asyncio.sleep(interval)
            if closing.is_set():
                return
            position = min(position + step, len(response))
            done = position == len(response)
            if not await asyncio.to_thread(self.service.advance, job, output=response[:position],
                                           progress=position * 100 // len(response),
                                           **({"state": "finished", "error": None} if done else {})):
                return

    def briefing(self, job):
        timezone = job["payload"].get("timezone", "UTC")
        today = datetime.now(zone(timezone)).date()
        with self.service.engine.connect() as connection:
            active_tasks = select(func.count()).select_from(records).where(
                records.c.kind == "task", records.c.status == "open", records.c.deleted_at.is_(None),
                records.c.archived_at.is_(None))
            open_tasks = connection.scalar(active_tasks)
            overdue = connection.scalar(active_tasks.where(records.c.due < today.isoformat()))
            notes = connection.scalar(select(func.count()).select_from(records).where(
                records.c.kind == "note", records.c.deleted_at.is_(None), records.c.archived_at.is_(None)))
        calendar = CalendarService(RecordRepository(self.service.engine))
        events = calendar.list(today, today + timedelta(days=1), timezone)
        scheduled = sum(item["exception"] != "skipped" for item in events)
        count = job["payload"].get("missed_count", 0)
        merged = f"\nMerged {count} earlier briefing occurrences into this briefing." if count else ""
        return (f"{job['title']}\nOpen tasks: {open_tasks} ({overdue} overdue)\n"
                f"Calendar events today: {scheduled}\nActive notes: {notes}{merged}")

    def upload_row(self, upload_id):
        with self.service.engine.connect() as connection:
            return self.service.load(connection, uploads, upload_id)

    def read_chunk(self, upload_id, offset):
        with self.service.engine.connect() as connection:
            return connection.scalar(select(chunks.c.data).where(chunks.c.upload_id == upload_id, chunks.c.offset == offset))

    async def import_file(self, job, closing):
        upload_id = job["payload"]["upload_id"]
        row = await asyncio.to_thread(self.upload_row, upload_id)
        offset = characters = lines = 0
        digest = sha256()
        decoder = codecs.getincrementaldecoder("utf-8")(errors="strict")
        while offset < row["size"] and not closing.is_set():
            data = await asyncio.to_thread(self.read_chunk, upload_id, offset)
            if not data:
                raise InvalidImport("An upload chunk is missing. Select the file again.")
            await asyncio.sleep(0.09)
            digest.update(data)
            offset += len(data)
            try:
                text = decoder.decode(data, final=offset == row["size"])
            except UnicodeDecodeError:
                raise InvalidImport("The file is not valid UTF-8 text.") from None
            if any(ord(char) < 32 and char not in "\n\r\t" for char in text):
                raise InvalidImport("The file contains unsupported control characters.")
            characters += len(text)
            lines += text.count("\n")
            if not await asyncio.to_thread(self.service.advance, job, progress=min(99, offset * 100 // row["size"])):
                return
        if closing.is_set():
            return
        if digest.hexdigest() != row["digest"]:
            raise InvalidImport("The file did not match the original upload. Select the file again.")
        await asyncio.to_thread(self.service.advance, job, state="finished", progress=100, error=None,
                                output=f"Imported {row['name']}: {characters} characters and {lines} newline characters.")
