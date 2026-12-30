from sqlalchemy import Column, JSON, String, Table

from app.modules.records.model import metadata

monitoring = Table("monitoring_state", metadata,
                   Column("key", String(40), primary_key=True), Column("data", JSON, nullable=False))
