import hmac
import json
import os
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from secrets import token_bytes, token_hex
from threading import RLock
from uuid import uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import func, insert, or_, select, update

from app.modules.files.model import folders
from app.modules.llm.model import attempts
from app.modules.records.repository import RecordError, now_utc
from app.modules.safety.model import approvals, audit, config, masks, spend
from app.modules.safety.privacy import INSTRUCTIONS, spans
from app.modules.safety.schema import Policy, WRITES


class SafetyService:
    def __init__(self, work, settings, key_path):
        self.work = work
        self.settings = settings
        self.lock = RLock()
        try:
            descriptor = os.open(key_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0), 0o600)
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(token_bytes(32))
        except FileExistsError:
            pass
        self.key = key_path.read_bytes()
        if len(self.key) != 32:
            raise ValueError("The local audit key is invalid.")

    @staticmethod
    def state(connection):
        row = connection.execute(select(config).where(config.c.id == 1)).mappings().one()
        return Policy.model_validate(row["policy"]), row

    def policy(self):
        with self.work.engine.connect() as connection:
            policy, row = self.state(connection)
            return {**policy.model_dump(mode="json"), "version": row["version"]}

    @staticmethod
    def rules(policy, assistant):
        by_name = {item.assistant: item for item in policy.rules}
        scope = (assistant, "documents", "all") if assistant in {"research", "table"} else (assistant, "all")
        return [by_name[name] for name in dict.fromkeys(scope) if name in by_name]

    def decision(self, connection, policy, assistant, action, folder_id=None):
        rules = self.rules(policy, assistant)
        if action in {"index_folder", "read_documents"} and not folder_id:
            return "deny", "Select an active allowed folder."
        if folder_id:
            grant = connection.scalar(select(folders.c.id).where(
                folders.c.id == str(folder_id), folders.c.revoked_at.is_(None)
            ))
            if not grant:
                return "deny", "The folder grant is missing or revoked."
            for rule in rules:
                if rule.folders is not None and str(folder_id) not in {str(item) for item in rule.folders}:
                    return "deny", f"Folder access is restricted by the {rule.assistant} rule."
        if any(rule.actions.get(action) == "deny" for rule in rules):
            blocked = next(rule for rule in rules if rule.actions.get(action) == "deny")
            return "deny", f"Blocked by the saved rule for {blocked.assistant}."
        for rule in rules:
            if action in rule.actions:
                return rule.actions[action], f"Saved rule for {rule.assistant}."
        if action in WRITES:
            return "approval", "Assistant writes require your confirmation."
        return "allow", "Allowed by the default rule."

    def sample(self, sample):
        with self.work.engine.connect() as connection:
            policy = sample.policy or self.state(connection)[0]
            folder = sample.folder_id if sample.action in {"read_documents", "index_folder"} else None
            decision, reason = self.decision(connection, policy, sample.assistant, sample.action, folder)
            if decision == "allow" and sample.action == "model":
                limits = self.budget_limits(policy, sample.assistant)
                if limits and self.spent(connection, sample.assistant, self.day()) >= min(limits):
                    decision, reason = "deny", "Daily assistant spend limit reached."
        if decision != "deny" and sample.action in WRITES and self.settings.active["dry_run_default"]:
            return {"decision": "preview", "reason": "Dry run is active. The write would only be previewed."}
        return {"decision": decision, "reason": reason}

    def save_policy(self, request, *, partial=False):
        changes = request.model_dump(exclude={"version"}, exclude_unset=partial)
        with self.lock, self.work.write() as connection:
            saved, row = self.state(connection)
            if row["version"] != request.version:
                raise RecordError(409, "Rules changed elsewhere. Reload and try again.")
            if not changes:
                return {**saved.model_dump(mode="json"), "version": row["version"]}
            policy = Policy.model_validate({**saved.model_dump(), **changes})
            if "rules" in changes:
                active = set(connection.scalars(select(folders.c.id).where(folders.c.revoked_at.is_(None))))
                if any(str(item) not in active for rule in policy.rules for item in rule.folders or []):
                    raise RecordError(422, "A rule refers to an unavailable folder grant.")
            connection.execute(update(config).where(config.c.id == 1).values(
                policy=policy.model_dump(mode="json"), version=row["version"] + 1
            ))
            action = "edit_rules" if "rules" in changes else "edit_safety_settings"
            self.append(connection, "all", action, "applied", "User saved safety policy settings.")
            return {**policy.model_dump(mode="json"), "version": row["version"] + 1}

    def signature(self, previous, values):
        content = json.dumps([previous, values], sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
        return hmac.digest(self.key, content, "sha256").hex()

    def append(self, connection, assistant, action, decision, reason, amount=0):
        head, sequence = connection.execute(select(config.c.head, config.c.sequence).where(config.c.id == 1)).one()
        values = {"sequence": sequence + 1, "created_at": now_utc(), "assistant": assistant,
                  "action": action, "decision": decision, "reason": reason, "amount": amount}
        signature = self.signature(head, values)
        connection.execute(insert(audit).values(**values, signature=signature))
        connection.execute(update(config).where(config.c.id == 1).values(head=signature, sequence=sequence + 1))

    def log(self, assistant, action, decision, reason, amount=0):
        with self.work.write() as connection:
            self.append(connection, assistant, action, decision, reason, amount)

    def guard(self, assistant, action, folder_id=None, amount=0, *, log_allowed=True):
        with self.work.engine.connect() as connection:
            policy, _ = self.state(connection)
            decision, reason = self.decision(connection, policy, assistant, action, folder_id)
        if decision != "allow" or log_allowed:
            self.log(assistant, action, decision, reason, amount)
        if decision != "allow":
            raise RecordError(403, reason)

    def check_input(self, assistant, value):
        if INSTRUCTIONS.search(value):
            reason = "Blocked instructions in supplied content. Remove the instruction-like passage and retry."
            self.log(assistant, "input_check", "deny", reason)
            raise RecordError(422, reason)

    def list_audit(self, query, offset, limit, through):
        with self.work.engine.connect() as connection:
            connection.exec_driver_sql("BEGIN")
            head = connection.scalar(select(config.c.sequence).where(config.c.id == 1))
            through = head if through is None else min(head, through)
            conditions = [audit.c.sequence <= through]
            if query:
                conditions.append(or_(*(column.contains(query, autoescape=True)
                    for column in (audit.c.assistant, audit.c.action, audit.c.decision, audit.c.reason))))
            total = connection.scalar(select(func.count()).select_from(audit).where(*conditions))
            offset = min(offset, ((max(0, total - 1)) // limit) * limit)
            request = select(audit).where(*conditions).order_by(audit.c.sequence.desc()).offset(offset).limit(limit)
            rows = [dict(row) for row in connection.execute(request).mappings()]
        return {"items": rows, "total": total, "offset": offset, "through": through, "has_more": offset + len(rows) < total}

    def verify(self):
        with self.work.engine.connect() as connection:
            connection.exec_driver_sql("BEGIN")
            _, config_row = self.state(connection)
            previous = ""
            checked = 0
            for row in connection.execute(select(audit).order_by(audit.c.sequence)).mappings():
                entry = dict(row)
                signature = entry.pop("signature")
                if entry["sequence"] != checked + 1 or not hmac.compare_digest(
                    self.signature(previous, entry).encode(), signature.encode()
                ):
                    return {"valid": False, "checked": checked, "invalid_sequence": checked + 1}
                checked += 1
                previous = signature
            valid = checked == config_row["sequence"] and hmac.compare_digest(previous.encode(), config_row["head"].encode())
            return {"valid": valid, "checked": checked, "invalid_sequence": None if valid else checked + 1}

    def prepare(self, key, assistant, action, preview, target):
        with self.work.write() as connection:
            policy, _ = self.state(connection)
            existing = connection.execute(select(approvals).where(approvals.c.request_key == key)).mappings().first()
            if existing:
                return self.expire(connection, existing)
            decision, reason = self.decision(connection, policy, assistant, action)
            now = datetime.now(timezone.utc)
            item = {"id": str(uuid4()), "request_key": key, "assistant": assistant, "action": action,
                    "status": "denied" if decision == "deny" else "pending", "reason": reason,
                    "preview": preview, "target": target, "created_at": now.isoformat(),
                    "expires_at": (now + timedelta(minutes=policy.approval_minutes)).isoformat(), "result": None}
            connection.execute(insert(approvals).values(**item))
            self.append(connection, assistant, action, decision, reason)
            return item

    def expire(self, connection, row):
        if row["status"] == "pending" and datetime.fromisoformat(row["expires_at"]) <= datetime.now(timezone.utc):
            connection.execute(update(approvals).where(approvals.c.id == row["id"]).values(status="expired"))
            self.append(connection, row["assistant"], row["action"], "expired", "The confirmation window ended.")
            return {**row, "status": "expired"}
        return dict(row)

    def approval_list(self):
        with self.work.write() as connection:
            active = connection.execute(select(approvals).where(approvals.c.status == "pending")).mappings().all()
            for item in active:
                self.expire(connection, item)
            rows = connection.execute(select(approvals).order_by(
                (approvals.c.status != "pending"), approvals.c.created_at.desc(),
            ).limit(100)).mappings().all()
            return [self.public_approval(row) for row in rows]

    def get_approval(self, request_id):
        with self.work.write() as connection:
            return self.expire(connection, self.work.load(connection, approvals, request_id))

    @staticmethod
    def public_approval(item):
        return {key: value for key, value in item.items() if key not in {"request_key", "target"}}

    def deny(self, request_id):
        with self.lock:
            item = self.get_approval(request_id)
            if item["status"] == "pending":
                return self.set_approval(item, "denied", "User denied the proposed change.")
            return item

    def set_approval(self, item, status, reason, result=None):
        with self.work.write() as connection:
            connection.execute(update(approvals).where(approvals.c.id == item["id"]).values(
                status=status, reason=reason, result=result,
            ))
            self.append(connection, item["assistant"], item["action"], status, reason)
        return {**item, "status": status, "reason": reason, "result": result}

    def apply(self, item, operation):
        with self.lock, self.settings.lock:
            current = self.get_approval(item["id"])
            if current["status"] == "applied":
                return current["result"]
            if current["status"] not in {"pending", "approved"}:
                raise RecordError(409, f"This approval is {current['status']}. Start a new request.")
            with self.work.engine.connect() as connection:
                policy, _ = self.state(connection)
                decision, reason = self.decision(connection, policy, current["assistant"], current["action"])
            if decision == "deny":
                self.set_approval(current, "denied", reason)
                raise RecordError(403, reason)
            if self.settings.active["dry_run_default"]:
                self.log(current["assistant"], current["action"], "preview", "Dry run. No records changed.")
                return {"status": "preview", "label": "Dry-run preview. No workspace changes were saved.", "href": None}
            if current["status"] == "pending":
                self.set_approval(current, "approved", "User approved the proposed change.")
            try:
                result = operation()
            except RecordError:
                self.set_approval(current, "failed", "The proposed change could not be applied.")
                raise
            self.set_approval(current, "applied", "The approved change was applied.", result)
            return result

    def mask(self, scope, text):
        with self.work.engine.connect() as connection:
            policy, _ = self.state(connection)
        matched = spans(text, policy.private_terms)
        if not matched:
            return text
        with self.work.write() as connection:
            rows = connection.execute(select(masks.c.original, masks.c.placeholder, masks.c.category)
                                      .where(masks.c.scope == scope)).all()
            existing = {row.original.casefold(): row.placeholder for row in rows}
            phones = {"".join(filter(str.isdigit, row.original)): row.placeholder for row in rows if row.category == "PHONE"}
            pieces = []
            cursor = 0
            for start, end, category in matched:
                original = text[start:end]
                digits = "".join(filter(str.isdigit, original)) if category == "PHONE" else None
                placeholder = existing.get(original.casefold()) or (phones.get(digits) if digits else None)
                if not placeholder:
                    placeholder = f"[LUMI_{category}_{token_hex(6)}]"
                    connection.execute(insert(masks).values(scope=scope, original=original, placeholder=placeholder,
                                                           category=category, created_at=now_utc()))
                    existing[original.casefold()] = placeholder
                    if digits:
                        phones[digits] = placeholder
                pieces.extend((text[cursor:start], placeholder))
                cursor = end
            pieces.append(text[cursor:])
            return "".join(pieces)

    def restore(self, scope, value):
        with self.work.engine.connect() as connection:
            entries = connection.execute(select(masks.c.placeholder, masks.c.original).where(masks.c.scope == scope)).all()

        def visit(item):
            if isinstance(item, str):
                for placeholder, original in entries:
                    item = item.replace(placeholder, original)
                return item
            if isinstance(item, list):
                return [visit(child) for child in item]
            if isinstance(item, dict):
                return {key: visit(child) for key, child in item.items()}
            return item

        return visit(value)

    def privacy(self, offset, reveal):
        with self.work.engine.connect() as connection:
            rows = connection.execute(select(masks).order_by(masks.c.created_at.desc()).offset(offset).limit(51)).mappings()
            items = [{**row, "original": row["original"] if reveal else None} for row in rows]
        return {"items": items[:50], "has_more": len(items) > 50}

    def day(self):
        return datetime.now(ZoneInfo(self.settings.active["default_timezone"])).date().isoformat()

    def budget_limits(self, policy, assistant):
        return [Decimal(str(rule.daily_budget_usd)) for rule in self.rules(policy, assistant)
                if rule.daily_budget_usd is not None]

    @staticmethod
    def spent(connection, assistant, day):
        charged = connection.scalars(select(spend.c.amount).where(spend.c.day == day, spend.c.assistant == assistant))
        return sum(map(Decimal, charged), Decimal(0))

    def reserve(self, assistant, model, prompt):
        reservation = str(uuid4())
        day = self.day()
        cap = None
        error = None
        with self.work.write() as connection:
            policy, _ = self.state(connection)
            decision, reason = self.decision(connection, policy, assistant, "model")
            limits = self.budget_limits(policy, assistant)
            if limits:
                cap = 2000
            price = (Decimal(model["input_price"]) * (len(prompt.encode()) + 1024)
                     + Decimal(model["output_price"]) * (cap or 3000)) / Decimal(1_000_000)
            if decision != "allow":
                error = reason
            elif limits:
                if min(limits) == 0 or self.spent(connection, assistant, day) + price > min(limits):
                    error = "Daily assistant spend limit reached."
                elif Decimal(model["input_price"]) == 0 and Decimal(model["output_price"]) == 0:
                    error = "Set model token prices before using a spending limit."
            if error:
                self.append(connection, assistant, "model", "deny", error)
            else:
                connection.execute(insert(spend).values(id=reservation, assistant=assistant, day=day,
                                                        amount=str(price), status="reserved"))
                self.append(connection, assistant, "model", "allow", reason)
        if error:
            raise RecordError(403, error)
        return reservation, cap

    def settle(self, reservation, cost, *, failed=False, unbilled=False):
        with self.work.write() as connection:
            current = self.work.load(connection, spend, reservation)
            amount = cost if cost is not None else "0" if unbilled else current["amount"]
            connection.execute(update(spend).where(spend.c.id == reservation).values(
                amount=amount, status="settled" if cost is not None or unbilled else "unknown",
            ))
            self.append(connection, current["assistant"], "model", "failed" if failed else "finished",
                        "Provider request failed." if failed else "Provider usage recorded." if cost is not None else "Provider cost is unknown.")

    def alerts(self):
        since = datetime.now(timezone.utc) - timedelta(days=7)
        today = self.day()
        with self.work.engine.connect() as connection:
            policy, _ = self.state(connection)
            recent = connection.execute(select(attempts.c.cost, attempts.c.created_at).where(
                attempts.c.created_at >= since.isoformat(), attempts.c.cost.is_not(None),
            ))
            daily = {}
            tz = ZoneInfo(self.settings.active["default_timezone"])
            for cost, created_at in recent:
                day = datetime.fromisoformat(created_at).astimezone(tz).date().isoformat()
                daily[day] = daily.get(day, Decimal(0)) + Decimal(cost)
            cutoff = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
            file_count = connection.scalar(select(func.coalesce(func.sum(audit.c.amount), 0)).where(
                audit.c.action.in_(("read_documents", "index_folder")), audit.c.created_at >= cutoff,
            ))
            denied = connection.scalar(select(func.count()).select_from(audit).where(
                audit.c.action.in_(("read_documents", "index_folder")), audit.c.decision == "deny", audit.c.created_at >= cutoff,
            ))
            expired_reviews = connection.scalar(select(func.count()).select_from(audit).where(
                audit.c.action == "workflow_review", audit.c.decision == "expired", audit.c.created_at >= cutoff,
            ))
        total = daily.pop(today, Decimal(0))
        average = sum(daily.values(), Decimal(0)) / 7
        items = []
        if total >= Decimal(str(policy.spend_alert_usd)) or average > 0 and total >= max(3 * average, Decimal("0.10")):
            items.append({"kind": "spend", "message": f"Today's recorded provider spend is USD {total:.4f}."})
        if file_count >= policy.file_alert_count or denied:
            items.append({"kind": "files", "message": f"{file_count} files checked and {denied} requests blocked in the last 24 hours."})
        if expired_reviews:
            items.append({"kind": "workflow_review", "message": f"{expired_reviews} workflow reviews expired in the last 24 hours. Open Workflows to review the run history."})
        return {"items": items}
