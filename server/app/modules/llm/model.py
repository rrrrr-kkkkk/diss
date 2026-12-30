from sqlalchemy import Column, Integer, JSON, String, Table, Text

from app.modules.work.model import metadata

models = Table(
    "llm_models", metadata,
    Column("id", String(36), primary_key=True),
    Column("provider", String(24), nullable=False),
    Column("model", String(150), nullable=False),
    Column("label", String(100), nullable=False),
    Column("input_price", String(30), nullable=False),
    Column("output_price", String(30), nullable=False),
    Column("strength", Integer, nullable=False),
    Column("enabled", Integer, nullable=False),
    Column("version", Integer, nullable=False),
)
configuration = Table(
    "llm_configuration", metadata,
    Column("id", Integer, primary_key=True),
    Column("settings", JSON, nullable=False),
)
attempts = Table(
    "llm_attempts", metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("job_id", String(36), nullable=False, index=True),
    Column("generation", Integer, nullable=False),
    Column("provider", String(24), nullable=False),
    Column("model", String(150), nullable=False),
    Column("status", String(32), nullable=False),
    Column("input", Text, nullable=False),
    Column("output", Text),
    Column("input_tokens", Integer),
    Column("output_tokens", Integer),
    Column("cost", String(40)),
    Column("created_at", String(40), nullable=False, index=True),
)
replies = Table(
    "llm_replies", metadata,
    Column("job_id", String(36), primary_key=True),
    Column("generation", Integer, primary_key=True),
    Column("reply", JSON, nullable=False),
    Column("action_result", JSON),
)
