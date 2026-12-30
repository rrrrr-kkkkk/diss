from sqlalchemy import Column, Integer, JSON, String, Table, Text

from app.modules.records.model import metadata

config = Table(
    "safety_config", metadata,
    Column("id", Integer, primary_key=True),
    Column("version", Integer, nullable=False),
    Column("policy", JSON, nullable=False),
    Column("head", String(64), nullable=False),
    Column("sequence", Integer, nullable=False),
)
audit = Table(
    "safety_audit", metadata,
    Column("sequence", Integer, primary_key=True),
    Column("created_at", String(40), nullable=False),
    Column("assistant", String(24), nullable=False),
    Column("action", String(32), nullable=False),
    Column("decision", String(16), nullable=False),
    Column("reason", Text, nullable=False),
    Column("amount", Integer, nullable=False),
    Column("signature", String(64), nullable=False),
)
approvals = Table(
    "safety_approvals", metadata,
    Column("id", String(36), primary_key=True),
    Column("request_key", String(200), unique=True, nullable=False),
    Column("assistant", String(24), nullable=False),
    Column("action", String(32), nullable=False),
    Column("status", String(16), nullable=False),
    Column("reason", Text, nullable=False),
    Column("preview", JSON, nullable=False),
    Column("target", JSON, nullable=False),
    Column("created_at", String(40), nullable=False),
    Column("expires_at", String(40), nullable=False),
    Column("result", JSON),
)
masks = Table(
    "safety_masks", metadata,
    Column("scope", String(80), primary_key=True),
    Column("original", Text, primary_key=True),
    Column("placeholder", String(64), nullable=False),
    Column("category", String(16), nullable=False),
    Column("created_at", String(40), nullable=False),
)
spend = Table(
    "safety_spend", metadata,
    Column("id", String(36), primary_key=True),
    Column("assistant", String(24), nullable=False),
    Column("day", String(10), nullable=False, index=True),
    Column("amount", String(40), nullable=False),
    Column("status", String(16), nullable=False),
)
