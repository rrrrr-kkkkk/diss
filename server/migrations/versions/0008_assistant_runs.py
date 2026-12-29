"""Persist assistant runs, step checkpoints and long-term memory."""
from alembic import op
import sqlalchemy as sa

revision = "0008_assistant_runs"
down_revision = "0007_knowledge"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "assistant_runs",
        sa.Column("id", sa.String(36), sa.ForeignKey("work_jobs.id"), primary_key=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("title", sa.String(120), nullable=False),
        sa.Column("input", sa.Text(), nullable=False),
        sa.Column("template", sa.String(20), nullable=False),
        sa.Column("parent_id", sa.String(36)),
        sa.Column("relation", sa.String(12)),
        sa.Column("created_at", sa.String(40), nullable=False),
    )
    op.create_table(
        "assistant_steps",
        sa.Column("run_id", sa.String(36), sa.ForeignKey("assistant_runs.id"), primary_key=True),
        sa.Column("name", sa.String(20), primary_key=True),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("result", sa.JSON()),
        sa.Column("error", sa.Text()),
        sa.Column("updated_at", sa.String(40), nullable=False),
    )
    op.create_table(
        "assistant_memory",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("subject", sa.String(100), nullable=False),
        sa.Column("value", sa.Text(), nullable=False),
        sa.Column("source", sa.Text(), nullable=False),
        sa.Column("confidence", sa.Integer(), nullable=False),
        sa.Column("merged_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("expires_on", sa.String(10)),
        sa.Column("updated_at", sa.String(40), nullable=False),
    )
    op.create_table(
        "assistant_commitments",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("task_id", sa.String(36), nullable=False),
    )


def downgrade():
    for table in ("assistant_commitments", "assistant_memory", "assistant_steps", "assistant_runs"):
        op.drop_table(table)
