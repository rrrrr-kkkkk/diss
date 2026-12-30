"""Store routing corrections, workflow versions and run history."""
from alembic import op
import sqlalchemy as sa

revision = "0010_workflows"
down_revision = "0009_safety_controls"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("routing_feedback",
                    sa.Column("fingerprint", sa.String(64), primary_key=True),
                    sa.Column("assistant", sa.String(20), nullable=False))
    op.create_table("routing_assistants",
                    sa.Column("id", sa.String(36), primary_key=True),
                    sa.Column("profile", sa.JSON(), nullable=False))
    op.create_table("workflow_file_cursors",
                    sa.Column("id", sa.String(36), primary_key=True),
                    sa.Column("version", sa.Integer(), primary_key=True),
                    sa.Column("sequence", sa.Integer(), nullable=False),
                    sa.Column("snapshot", sa.String(64), nullable=False))
    op.create_table("workflow_versions",
                    sa.Column("id", sa.String(36), primary_key=True),
                    sa.Column("version", sa.Integer(), primary_key=True),
                    sa.Column("definition", sa.JSON(), nullable=False),
                    sa.Column("created_at", sa.String(40), nullable=False))
    op.create_table("workflow_runs",
                    sa.Column("id", sa.String(36), primary_key=True),
                    sa.Column("workflow_id", sa.String(36), nullable=False),
                    sa.Column("version", sa.Integer(), nullable=False),
                    sa.Column("mode", sa.String(12), nullable=False),
                    sa.Column("result", sa.JSON(), nullable=False),
                    sa.Column("created_at", sa.String(40), nullable=False))
    op.create_index("ix_workflow_runs_workflow_id", "workflow_runs", ["workflow_id"])


def downgrade():
    op.drop_table("workflow_runs")
    op.drop_table("workflow_versions")
    op.drop_table("routing_assistants")
    op.drop_table("workflow_file_cursors")
    op.drop_table("routing_feedback")
