from sqlalchemy import Column, ForeignKey, Integer, JSON, LargeBinary, String, Table, Text

from app.modules.files.model import metadata

jobs = Table(
    "work_jobs", metadata,
    Column("id", String(36), primary_key=True),
    Column("kind", String(12), nullable=False),
    Column("title", String(200), nullable=False),
    Column("state", String(12), nullable=False, index=True),
    Column("priority", Integer, nullable=False),
    Column("attempts", Integer, nullable=False),
    Column("available_at", String(40), nullable=False),
    Column("created_at", String(40), nullable=False),
    Column("updated_at", String(40), nullable=False),
    Column("progress", Integer, nullable=False),
    Column("error", Text),
    Column("output", Text, nullable=False),
    Column("payload", JSON, nullable=False),
    Column("run", Integer, nullable=False),
    Column("deleted_at", String(40)),
)
schedules = Table(
    "work_schedules", metadata,
    Column("id", String(36), primary_key=True),
    Column("kind", String(12), nullable=False),
    Column("title", String(200), nullable=False),
    Column("timezone", String(80), nullable=False),
    Column("start_local", String(32), nullable=False),
    Column("repeat", String(12), nullable=False),
    Column("enabled", Integer, nullable=False),
    Column("version", Integer, nullable=False),
    Column("next_local", String(32)),
    Column("next_at", String(40), index=True),
    Column("deleted_at", String(40)),
)
uploads = Table(
    "work_uploads", metadata,
    Column("id", String(36), primary_key=True),
    Column("name", String(200), nullable=False),
    Column("size", Integer, nullable=False),
    Column("digest", String(64), nullable=False),
    Column("offset", Integer, nullable=False),
    Column("state", String(12), nullable=False),
    Column("created_at", String(40), nullable=False),
    Column("job_id", ForeignKey("work_jobs.id")),
)
chunks = Table(
    "work_upload_chunks", metadata,
    Column("upload_id", ForeignKey("work_uploads.id", ondelete="CASCADE"), primary_key=True),
    Column("offset", Integer, primary_key=True),
    Column("data", LargeBinary, nullable=False),
)
revision = Table(
    "work_revision", metadata,
    Column("id", Integer, primary_key=True),
    Column("value", Integer, nullable=False),
    Column("paused", Integer, nullable=False, server_default="0"),
)
