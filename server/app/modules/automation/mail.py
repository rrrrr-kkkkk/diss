"""Workflow mail transport and durable delivery claims."""
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import make_msgid

from sqlalchemy import func, select, update

from app.modules.automation.model import runs


class WorkflowMailer:
    def __init__(self, env):
        self.host = env.get("LUMI_SMTP_HOST")
        self.port = env.get("LUMI_SMTP_PORT", "465")
        self.sender = env.get("LUMI_SMTP_FROM")
        self.username = env.get("LUMI_SMTP_USER")
        self.password = env.get("LUMI_SMTP_PASSWORD")
        self.mode = env.get("LUMI_SMTP_MODE", "tls")

    @property
    def configured(self):
        return bool(self.host and self.sender)

    def send(self, recipient, subject, body):
        message = EmailMessage()
        message["From"], message["To"], message["Subject"] = self.sender, recipient, subject
        message["Message-ID"] = make_msgid()
        message.set_content(body)
        context = ssl.create_default_context()
        if self.mode == "starttls":
            with smtplib.SMTP(self.host, int(self.port), timeout=8) as connection:
                connection.starttls(context=context)
                self.transmit(connection, message)
        elif self.mode == "tls":
            with smtplib.SMTP_SSL(self.host, int(self.port), timeout=8, context=context) as connection:
                self.transmit(connection, message)
        else:
            raise ValueError("Select tls or starttls for SMTP.")

    def transmit(self, connection, message):
        if self.username:
            connection.login(self.username, self.password or "")
        connection.send_message(message)


def process_mail(state, review_message, *, recover=False):
    if not state.mailer.configured and not recover:
        return
    with state.safety.lock, state.settings.lock:
        if state.settings.active["dry_run_default"] and not recover:
            return
        deliveries = runs.c.result["deliveries"]
        wanted = "sending" if recover else "queued"
        with state.work.write() as connection:
            # JSON1 scans the small delivery array without assuming a fixed position.
            row = connection.execute(select(runs).where(
                _delivery_states(deliveries, wanted)
            ).order_by(runs.c.created_at).limit(1)).mappings().first()
            if not row:
                return
            result = row["result"]
            slot = next(item for item in result["deliveries"] if item["status"] == wanted)
            slot["status"] = "uncertain" if recover else "sending"
            if not recover:
                policy, _ = state.safety.state(connection)
                verdict, _ = state.safety.decision(connection, policy, "email", "send_email")
                if verdict == "deny" or (slot["kind"] == "review" and result["status"] != "escalated"):
                    slot["status"] = "blocked"
            connection.execute(update(runs).where(runs.c.id == row["id"]).values(result=result))
        if slot["status"] != "sending":
            return True
        try:
            body = review_message(state, row) if slot["kind"] == "review" else slot["body"]
            state.mailer.send(slot["recipient"], slot["subject"], body)
            status = "sent"
        except (OSError, smtplib.SMTPException, ValueError):
            status = "uncertain"
        with state.work.write() as connection:
            result = connection.scalar(select(runs.c.result).where(runs.c.id == row["id"]))
            next(item for item in result["deliveries"] if item["id"] == slot["id"])["status"] = status
            connection.execute(update(runs).where(runs.c.id == row["id"]).values(result=result))
            state.safety.append(connection, "email", "send_email", status, "Workflow mail delivery updated.")
        return True


def _delivery_states(deliveries, wanted):
    entries = func.json_each(deliveries).table_valued("value").alias("delivery")
    return select(1).select_from(entries).where(func.json_extract(entries.c.value, "$.status") == wanted).correlate(runs).exists()
