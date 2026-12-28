"""Create durable work, schedule, and upload storage."""
from alembic import op
import sqlalchemy as sa

revision = "0004_background_work"
down_revision = "0003_m3"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "work_jobs",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("kind", sa.String(12), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("state", sa.String(12), nullable=False),
        sa.Column("priority", sa.Integer(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("available_at", sa.String(40), nullable=False),
        sa.Column("created_at", sa.String(40), nullable=False),
        sa.Column("updated_at", sa.String(40), nullable=False),
        sa.Column("progress", sa.Integer(), nullable=False),
        sa.Column("error", sa.Text()),
        sa.Column("output", sa.Text(), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("run", sa.Integer(), nullable=False),
    )
    op.create_index("ix_work_jobs_state", "work_jobs", ["state"])
    op.create_table(
        "work_schedules",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("kind", sa.String(12), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("timezone", sa.String(80), nullable=False),
        sa.Column("start_local", sa.String(32), nullable=False),
        sa.Column("repeat", sa.String(12), nullable=False),
        sa.Column("enabled", sa.Integer(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("next_local", sa.String(32)),
        sa.Column("next_at", sa.String(40)),
    )
    op.create_index("ix_work_schedules_next_at", "work_schedules", ["next_at"])
    op.create_table(
        "work_uploads",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False),
        sa.Column("offset", sa.Integer(), nullable=False),
        sa.Column("state", sa.String(12), nullable=False),
        sa.Column("created_at", sa.String(40), nullable=False),
        sa.Column("job_id", sa.String(36), sa.ForeignKey("work_jobs.id")),
    )
    op.create_table(
        "work_upload_chunks",
        sa.Column("upload_id", sa.String(36), sa.ForeignKey("work_uploads.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("offset", sa.Integer(), primary_key=True),
        sa.Column("data", sa.LargeBinary(), nullable=False),
    )
    revision_table = op.create_table(
        "work_revision",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("value", sa.Integer(), nullable=False),
    )
    op.bulk_insert(revision_table, [{"id": 1, "value": 0}])


def downgrade():
    op.drop_table("work_revision")
    op.drop_table("work_upload_chunks")
    op.drop_table("work_uploads")
    op.drop_table("work_schedules")
    op.drop_table("work_jobs")
