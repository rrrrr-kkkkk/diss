"""Persist the model catalog, usage attempts and validated replies."""
from alembic import op
import sqlalchemy as sa

revision = "0006_models_and_assistants"
down_revision = "0005_work_item_lifecycle"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "llm_models", sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("provider", sa.String(24), nullable=False), sa.Column("model", sa.String(150), nullable=False),
        sa.Column("label", sa.String(100), nullable=False), sa.Column("input_price", sa.String(30), nullable=False),
        sa.Column("output_price", sa.String(30), nullable=False), sa.Column("strength", sa.Integer(), nullable=False),
        sa.Column("enabled", sa.Integer(), nullable=False), sa.Column("version", sa.Integer(), nullable=False),
    )
    cfg = op.create_table("llm_configuration", sa.Column("id", sa.Integer(), primary_key=True), sa.Column("settings", sa.JSON(), nullable=False))
    op.bulk_insert(cfg, [{"id": 1, "settings": {}}])
    op.create_table(
        "llm_attempts", sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("job_id", sa.String(36), nullable=False), sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("provider", sa.String(24), nullable=False), sa.Column("model", sa.String(150), nullable=False),
        sa.Column("status", sa.String(32), nullable=False), sa.Column("input", sa.Text(), nullable=False),
        sa.Column("output", sa.Text()), sa.Column("input_tokens", sa.Integer()), sa.Column("output_tokens", sa.Integer()),
        sa.Column("cost", sa.String(40)), sa.Column("created_at", sa.String(40), nullable=False),
    )
    op.create_index("ix_llm_attempts_job_id", "llm_attempts", ["job_id"])
    op.create_table(
        "llm_replies", sa.Column("job_id", sa.String(36), primary_key=True),
        sa.Column("generation", sa.Integer(), primary_key=True), sa.Column("reply", sa.JSON(), nullable=False),
        sa.Column("action_result", sa.JSON()),
    )


def downgrade():
    for name in ("llm_replies", "llm_attempts", "llm_configuration", "llm_models"):
        op.drop_table(name)
