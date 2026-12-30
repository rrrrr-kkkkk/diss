from sqlalchemy import Column, Integer, JSON, String, Table

from app.modules.records.model import metadata

feedback = Table(
    "routing_feedback", metadata,
    Column("fingerprint", String(64), primary_key=True),
    Column("assistant", String(20), nullable=False),
)
assistants = Table(
    "routing_assistants", metadata,
    Column("id", String(36), primary_key=True),
    Column("profile", JSON, nullable=False),
)
file_cursors = Table(
    "workflow_file_cursors", metadata,
    Column("id", String(36), primary_key=True),
    Column("version", Integer, primary_key=True),
    Column("sequence", Integer, nullable=False),
    Column("snapshot", String(64), nullable=False),
)
versions = Table(
    "workflow_versions", metadata,
    Column("id", String(36), primary_key=True),
    Column("version", Integer, primary_key=True),
    Column("definition", JSON, nullable=False),
    Column("created_at", String(40), nullable=False),
)
runs = Table(
    "workflow_runs", metadata,
    Column("id", String(36), primary_key=True),
    Column("workflow_id", String(36), nullable=False, index=True),
    Column("version", Integer, nullable=False),
    Column("mode", String(12), nullable=False),
    Column("result", JSON, nullable=False),
    Column("created_at", String(40), nullable=False),
)
