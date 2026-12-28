"""Add folder grants and the local record change feed."""

import sqlalchemy as sa
from alembic import op

revision = "0003_m3"
down_revision = "0002_m2"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "allowed_folders",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("path", sa.Text(), nullable=False),
        sa.Column("path_key", sa.Text(), nullable=False),
        sa.Column("label", sa.String(120), nullable=False),
        sa.Column("mode", sa.String(12), nullable=False),
        sa.Column("created_at", sa.String(40), nullable=False),
        sa.Column("revoked_at", sa.String(40)),
    )
    op.create_index("ix_allowed_folders_path_active", "allowed_folders", ["path_key"], unique=True,
                    sqlite_where=sa.text("revoked_at IS NULL"))
    op.create_table(
        "record_changes",
        sa.Column("sequence", sa.Integer(), primary_key=True),
        sa.Column("record_id", sa.String(36), nullable=False),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("operation", sa.String(20), nullable=False),
        sa.Column("timestamp", sa.String(40), nullable=False),
        sqlite_autoincrement=True,
    )
    op.execute("""
        CREATE TRIGGER record_changes_insert AFTER INSERT ON record_versions
        WHEN json_extract(new.snapshot, '$.kind') IN ('task', 'event')
        BEGIN
            INSERT INTO record_changes(record_id, kind, version, operation, timestamp)
            VALUES (new.record_id, json_extract(new.snapshot, '$.kind'), new.version, new.operation,
                    json_extract(new.snapshot, '$.updated_at'));
        END
    """)


def downgrade():
    op.execute("DROP TRIGGER record_changes_insert")
    op.drop_table("record_changes")
    op.drop_table("allowed_folders")
