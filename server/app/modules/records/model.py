from sqlalchemy import Column, ForeignKey, Index, Integer, JSON, MetaData, String, Table, Text

metadata = MetaData()

records = Table(
    "records", metadata,
    Column("id", String(36), primary_key=True),
    Column("kind", String(20), nullable=False),
    Column("parent_id", ForeignKey("records.id", ondelete="RESTRICT"), index=True),
    Column("title", String(240), nullable=False),
    Column("body", Text, nullable=False),
    Column("project", String(80), nullable=False),
    Column("status", String(12), nullable=False),
    Column("priority", String(12), nullable=False),
    Column("due", String(10)),
    Column("pinned", Integer, nullable=False),
    Column("details", JSON, nullable=False),
    Column("version", Integer, nullable=False),
    Column("created_at", String(40), nullable=False),
    Column("updated_at", String(40), nullable=False),
    Column("archived_at", String(40)),
    Column("deleted_at", String(40)),
)
Index("ix_records_kind_updated", records.c.kind, records.c.updated_at)
Index("ix_records_deleted", records.c.deleted_at)

versions = Table(
    "record_versions", metadata,
    Column("record_id", ForeignKey("records.id", ondelete="CASCADE"), primary_key=True),
    Column("version", Integer, primary_key=True),
    Column("operation", String(20), nullable=False),
    Column("snapshot", JSON, nullable=False),
)

receipts = Table(
    "record_receipts", metadata,
    Column("operation_id", String(36), primary_key=True),
    Column("signature", String(64), nullable=False),
    Column("record_id", String(36), nullable=False),
    Column("version", Integer, nullable=False),
)
