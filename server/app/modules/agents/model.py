from sqlalchemy import Column, ForeignKey, Integer, JSON, String, Table, Text

from app.modules.work.model import metadata

runs = Table(
    "assistant_runs", metadata,
    Column("id", ForeignKey("work_jobs.id"), primary_key=True),
    Column("kind", String(20), nullable=False),
    Column("title", String(120), nullable=False),
    Column("input", Text, nullable=False),
    Column("template", String(20), nullable=False),
    Column("parent_id", String(36)),
    Column("relation", String(12)),
    Column("created_at", String(40), nullable=False),
)
steps = Table(
    "assistant_steps", metadata,
    Column("run_id", ForeignKey("assistant_runs.id"), primary_key=True),
    Column("name", String(20), primary_key=True),
    Column("status", String(16), nullable=False),
    Column("result", JSON),
    Column("error", Text),
    Column("updated_at", String(40), nullable=False),
)
memory = Table(
    "assistant_memory", metadata,
    Column("id", String(36), primary_key=True),
    Column("subject", String(100), nullable=False),
    Column("value", Text, nullable=False),
    Column("source", Text, nullable=False),
    Column("confidence", Integer, nullable=False),
    Column("merged_count", Integer, nullable=False, server_default="0"),
    Column("expires_on", String(10)),
    Column("updated_at", String(40), nullable=False),
)
commitments = Table(
    "assistant_commitments", metadata,
    Column("id", String(36), primary_key=True),
    Column("task_id", String(36), nullable=False),
)
