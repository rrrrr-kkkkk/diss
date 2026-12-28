"""Create versioned local records and the SQLite full-text index."""

import sqlalchemy as sa
from alembic import op

revision = "0002_m2"
down_revision = "0001_m1"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "records",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("parent_id", sa.String(36), sa.ForeignKey("records.id", ondelete="RESTRICT")),
        sa.Column("title", sa.String(240), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column("project", sa.String(80), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("priority", sa.String(12), nullable=False),
        sa.Column("due", sa.String(10)),
        sa.Column("pinned", sa.Integer(), nullable=False),
        sa.Column("details", sa.JSON(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.String(40), nullable=False),
        sa.Column("updated_at", sa.String(40), nullable=False),
        sa.Column("archived_at", sa.String(40)),
        sa.Column("deleted_at", sa.String(40)),
    )
    op.create_index("ix_records_parent_id", "records", ["parent_id"])
    op.create_index("ix_records_kind_updated", "records", ["kind", "updated_at"])
    op.create_index("ix_records_deleted", "records", ["deleted_at"])
    op.create_table(
        "record_versions",
        sa.Column("record_id", sa.String(36), sa.ForeignKey("records.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("version", sa.Integer(), primary_key=True),
        sa.Column("operation", sa.String(20), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
    )
    op.create_table(
        "record_receipts",
        sa.Column("operation_id", sa.String(36), primary_key=True),
        sa.Column("signature", sa.String(64), nullable=False),
        sa.Column("record_id", sa.String(36), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
    )
    op.execute("CREATE VIRTUAL TABLE record_search USING fts5(record_id UNINDEXED, title, body, tokenize='unicode61')")
    op.execute("""
        CREATE TRIGGER record_search_insert AFTER INSERT ON records
        WHEN new.kind IN ('task', 'note', 'message')
        BEGIN
            INSERT INTO record_search(rowid, record_id, title, body) VALUES (new.rowid, new.id, new.title, new.body);
        END
    """)
    op.execute("""
        CREATE TRIGGER record_search_update AFTER UPDATE ON records
        WHEN new.kind IN ('task', 'note', 'message')
        BEGIN
            DELETE FROM record_search WHERE rowid = old.rowid;
            INSERT INTO record_search(rowid, record_id, title, body) VALUES (new.rowid, new.id, new.title, new.body);
        END
    """)
    op.execute("""
        CREATE TRIGGER record_search_delete AFTER DELETE ON records
        WHEN old.kind IN ('task', 'note', 'message')
        BEGIN
            DELETE FROM record_search WHERE rowid = old.rowid;
        END
    """)


def downgrade():
    for trigger in ("insert", "update", "delete"):
        op.execute(f"DROP TRIGGER record_search_{trigger}")
    op.execute("DROP TABLE record_search")
    op.drop_table("record_receipts")
    op.drop_table("record_versions")
    op.drop_table("records")
