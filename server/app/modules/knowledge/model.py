from sqlalchemy import Column, ForeignKey, Integer, JSON, String, Table, Text

from app.modules.files.model import metadata

documents = Table(
    "knowledge_documents", metadata,
    Column("folder_id", ForeignKey("allowed_folders.id"), primary_key=True),
    Column("path", Text, primary_key=True),
    Column("signature", String(200), nullable=False),
    Column("passages", JSON, nullable=False),
    Column("issue", Text),
)

evaluations = Table(
    "knowledge_evaluations", metadata,
    Column("id", Integer, primary_key=True),
    Column("created_at", String(40), nullable=False),
    Column("score", Integer, nullable=False),
    Column("total", Integer, nullable=False),
)
