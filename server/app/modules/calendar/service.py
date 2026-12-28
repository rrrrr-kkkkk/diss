from datetime import date, datetime, time, timedelta, timezone
import re
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, Field, StringConstraints, ValidationError, model_validator
from sqlalchemy import select, insert

from app.modules.records.model import records, versions
from app.modules.records.repository import RecordError
from app.modules.records.schema import RecordFields

DAY = timedelta(days=1)
UTC = timezone.utc


def zone(name):
    try:
        return ZoneInfo(name)
    except (ValueError, ZoneInfoNotFoundError):
        raise RecordError(422, "Choose a valid IANA time zone.") from None


def instant(local, source, shift=False):
    options = sorted({local.replace(tzinfo=source, fold=fold).astimezone(UTC) for fold in (0, 1)})
    for value in options:
        if value.astimezone(source).replace(tzinfo=None) == local:
            return value
    if shift:
        return options[-1]
    raise RecordError(422, "This local time falls in a daylight saving gap. Choose a different time.")


class Event(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    start_local: datetime
    end_local: datetime
    timezone: str = Field(max_length=80)
    repeat: Literal["none", "daily", "weekly"] = "none"
    ends_on: date | None = None

    @model_validator(mode="after")
    def validate_times(self):
        if self.start_local.tzinfo or self.end_local.tzinfo:
            raise ValueError("Use local wall time.")
        if not 2 <= self.start_local.year <= 9998 or not timedelta(0) < self.end_local - self.start_local <= 14 * DAY:
            raise ValueError("Invalid event time range.")
        if self.ends_on and self.ends_on < self.start_local.date():
            raise ValueError("Invalid recurrence end.")
        return self


class CalendarData(BaseModel):
    event: Event
    exceptions: dict[date, Event | None]


def stored_calendar(record):
    try:
        return CalendarData.model_validate(record["details"].get("calendar"))
    except ValidationError:
        return None


class CreateEvent(BaseModel):
    operation_id: UUID
    event: Event


class EditEvent(CreateEvent):
    version: int = Field(ge=1)
    occurrence: date
    scope: Literal["this", "following", "all"]


class ExceptionEdit(BaseModel):
    operation_id: UUID
    version: int = Field(ge=1)
    occurrence: date
    action: Literal["skip", "undo"]


def payload(event, exceptions):
    return {"event": event.model_dump(mode="json"), "exceptions": exceptions}


def interval(event, anchor, shift=False):
    start = datetime.combine(anchor, event.start_local.time())
    end = start + (event.end_local - event.start_local)
    source = zone(event.timezone)
    first = instant(start, source, shift)
    if shift:
        start_adjustment = first.astimezone(source).replace(tzinfo=None) - start
        end += start_adjustment
    last = instant(end, source, shift)
    if last <= first:
        raise RecordError(422, "The end must be after the start in the event time zone.")
    return first, last


def valid_anchor(event, anchor):
    distance = (anchor - event.start_local.date()).days
    step = {"none": 0, "daily": 1, "weekly": 7}[event.repeat]
    return distance == 0 or (step and distance > 0 and distance % step == 0 and (event.ends_on is None or anchor <= event.ends_on))


class CalendarService:
    def __init__(self, repository):
        self.repository = repository

    def insert(self, connection, event, exceptions):
        fields = RecordFields(title=event.title, details={"calendar": payload(event, exceptions)})
        return self.repository.insert_record(connection, "event", fields)

    def create(self, request):
        event = request.event
        interval(event, event.start_local.date())
        return self.repository._write("create", request, lambda connection: self.insert(connection, event, {}))

    def mutate(self, record_id, request, operation):
        def apply(connection):
            record = self.repository._load(connection, record_id)
            calendar = stored_calendar(record)
            if not calendar or record["deleted_at"] or record["archived_at"]:
                raise RecordError(404, "Event not found.")
            self.repository._check_version(record, request.version)
            event = calendar.event
            exceptions = calendar.model_dump(mode="json")["exceptions"]
            anchor = request.occurrence
            key = anchor.isoformat()
            if not valid_anchor(event, anchor) and key not in exceptions:
                raise RecordError(422, "Choose an occurrence from this series.")

            def save(changed):
                details = {**record["details"], "calendar": payload(changed, exceptions)}
                try:
                    fields = RecordFields(title=changed.title, details=details)
                except ValidationError:
                    raise RecordError(422, "This series has reached its exception storage limit.") from None
                return self.repository._update(connection, record, {"title": fields.title, "details": fields.details})

            if isinstance(request, ExceptionEdit):
                if event.repeat == "none":
                    raise RecordError(422, "Exceptions require a recurring event.")
                if request.action == "skip":
                    exceptions[key] = None
                else:
                    exceptions.pop(key, None)
                return save(event)
            updated = request.event
            interval(updated, updated.start_local.date())
            if event.repeat == "none":
                return save(updated)
            if request.scope == "this":
                exceptions[key] = updated.model_copy(update={"repeat": "none", "ends_on": None}).model_dump(mode="json")
                return save(event)
            if request.scope == "following" and anchor > event.start_local.date():
                future = {day: item for day, item in exceptions.items() if day > key}
                for day in list(exceptions):
                    if day >= key:
                        del exceptions[day]
                previous = save(event.model_copy(update={"ends_on": anchor - DAY}))
                connection.execute(insert(versions).values(
                    record_id=record_id, version=previous["version"], operation="split", snapshot=previous,
                ))
                shift = updated.start_local.date() - anchor
                shifted = {str(date.fromisoformat(day) + shift): item for day, item in future.items()
                           if valid_anchor(updated, date.fromisoformat(day) + shift)}
                return self.insert(connection, updated, shifted)
            offset = anchor - event.start_local.date()
            if updated.repeat != "none":
                updated = updated.model_copy(update={"start_local": updated.start_local - offset, "end_local": updated.end_local - offset})
                shift = updated.start_local.date() - event.start_local.date()
                retained = {str(date.fromisoformat(day) + shift): item for day, item in exceptions.items()
                            if valid_anchor(updated, date.fromisoformat(day) + shift)}
                exceptions.clear()
                exceptions.update(retained)
            else:
                exceptions.clear()
            return save(updated)

        return self.repository._write(operation, request, apply, record_id)

    def preview(self, event, record_id, occurrence):
        first, last = interval(event, event.start_local.date())
        start_day = event.start_local.date()
        end_day = event.end_local.date() + DAY
        return [row["event"]["title"] for row in self.list(start_day, end_day, event.timezone)
                if row["exception"] != "skipped"
                and (row["id"] != record_id or row["occurrence"] != occurrence)
                and row["start"] < last.isoformat() and row["end"] > first.isoformat()]

    def list(self, start, end, timezone_name):
        if not 2 <= start.year <= end.year <= 9998 or not 0 < (end - start).days <= 62:
            raise RecordError(422, "Choose a calendar range of 1 to 62 days.")
        display_zone = zone(timezone_name)
        lower = instant(datetime.combine(start, time()), display_zone, True)
        upper = instant(datetime.combine(end, time()), display_zone, True)
        with self.repository.engine.connect() as connection:
            rows = connection.execute(select(records).where(
                records.c.kind == "event", records.c.deleted_at.is_(None), records.c.archived_at.is_(None),
            )).mappings().all()
        items = []
        for row in rows:
            calendar = stored_calendar(row)
            if not calendar:
                continue
            event = calendar.event
            source = zone(event.timezone)
            series_start = event.start_local.date()
            step = {"none": 0, "daily": 1, "weekly": 7}[event.repeat]
            exceptions = calendar.exceptions
            earliest = lower.astimezone(source).date() - 15 * DAY
            latest = upper.astimezone(source).date()
            if step:
                index = max(0, ((earliest - series_start).days + step - 1) // step)
                first_anchor = series_start + timedelta(days=index * step)
                until = min(latest, event.ends_on or latest)
                anchors = {first_anchor + timedelta(days=index * step)
                           for index in range(max(0, (until - first_anchor).days // step + 1))}
            else:
                anchors = {series_start}
            for anchor in anchors.union(exceptions):
                key = str(anchor)
                exceptional = anchor in exceptions
                replacement = exceptions.get(anchor)
                skipped = exceptional and replacement is None
                effective = replacement or event
                effective_anchor = effective.start_local.date() if effective is not event else anchor
                first, last = interval(effective, effective_anchor, True)
                if first >= upper or last <= lower:
                    continue
                effective_zone = zone(effective.timezone)
                source_start = first.astimezone(effective_zone)
                previous_offset = first.astimezone(source).utcoffset()
                if step and anchor > series_start and effective is event:
                    previous_offset = interval(event, anchor - timedelta(days=step), True)[0].astimezone(source).utcoffset()
                items.append({
                    "id": row["id"], "version": row["version"], "occurrence": key,
                    "event": effective.model_dump(mode="json"), "series": event.model_dump(mode="json"),
                    "start": first.isoformat(), "end": last.isoformat(),
                    "source_start": source_start.isoformat(), "source_end": last.astimezone(effective_zone).isoformat(),
                    "local_start": first.astimezone(display_zone).isoformat(), "local_end": last.astimezone(display_zone).isoformat(),
                    "exception": "skipped" if skipped else "changed" if exceptional else None,
                    "dst_change": previous_offset != source_start.utcoffset()
                    or source_start.utcoffset() != last.astimezone(effective_zone).utcoffset()
                    or source_start.replace(tzinfo=None).time() != effective.start_local.time(),
                    "clash": False,
                })
        active = None
        items.sort(key=lambda item: (item["start"], item["end"], item["id"], item["occurrence"]))
        for item in items:
            if item["exception"] == "skipped":
                continue
            if active and item["start"] < active["end"]:
                active["clash"] = item["clash"] = True
            if not active or item["end"] > active["end"]:
                active = item
        return items


def interpret(phrase, timezone_name, now=None):
    source = zone(timezone_name)
    local_now = (now or datetime.now(UTC)).astimezone(source).replace(tzinfo=None)
    today = local_now.date()
    phrase = phrase.strip().lower()
    match = re.fullmatch(r"(today|tomorrow|(?:(?:next|every) )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)) (?:at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?", phrase)
    if match:
        day, hour, minute, suffix = match.groups()
        hour, minute = int(hour), int(minute or 0)
        target = today
        if day == "tomorrow":
            target += DAY
        elif day != "today":
            weekday = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday").index(day.removeprefix("next ").removeprefix("every "))
            target += timedelta(days=(weekday - today.weekday()) % 7 or 7)
        try:
            if suffix:
                if not 1 <= hour <= 12:
                    raise ValueError
                hour = hour % 12 + (12 if suffix == "pm" else 0)
            local = datetime.combine(target, time(hour, minute))
            weekly = day.startswith("every ")
            if weekly and target - today == 7 * DAY and local - 7 * DAY > local_now:
                local -= 7 * DAY
            first = instant(local, source)
            return {"local": local.isoformat(timespec="minutes"), "timezone": timezone_name,
                    "instant": first.isoformat(), **({"repeat": "weekly"} if weekly else {})}
        except ValueError:
            pass
    raise RecordError(422, "Try a phrase like next Friday 5pm or tomorrow at 09:30.")
