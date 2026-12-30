"""Persist monitoring preferences and aggregate quality reports."""
from alembic import op
import sqlalchemy as sa

revision = "0011_monitoring"
down_revision = "0010_workflows"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("monitoring_state", sa.Column("key", sa.String(40), primary_key=True),
                    sa.Column("data", sa.JSON(), nullable=False))
    op.create_index("ix_llm_attempts_created_at", "llm_attempts", ["created_at"])


def downgrade():
    op.drop_index("ix_llm_attempts_created_at", "llm_attempts")
    op.drop_table("monitoring_state")
