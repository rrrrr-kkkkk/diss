from sqlalchemy import Column, Index, Integer, String, Table, Text, text

from app.modules.records.model import metadata

folders = Table(
    "allowed_folders", metadata,
    Column("id", String(36), primary_key=True),
    Column("path", Text, nullable=False),
    Column("path_key", Text, nullable=False),
    Column("label", String(120), nullable=False),
    Column("mode", String(12), nullable=False),
    Column("created_at", String(40), nullable=False),
    Column("revoked_at", String(40)),
)
Index("ix_allowed_folders_path_active", folders.c.path_key, unique=True, sqlite_where=text("revoked_at IS NULL"))

changes = Table(
    "record_changes", metadata,
    Column("sequence", Integer, primary_key=True),
    Column("record_id", String(36), nullable=False),
    Column("kind", String(20), nullable=False),
    Column("version", Integer, nullable=False),
    Column("operation", String(20), nullable=False),
    Column("timestamp", String(40), nullable=False),
    sqlite_autoincrement=True,
)
