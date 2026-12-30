"""Persist safety rules, approvals, privacy mappings and the audit chain."""
from alembic import op
import sqlalchemy as sa

revision = "0009_safety_controls"
down_revision = "0008_assistant_runs"
branch_labels = None
depends_on = None


def upgrade():
    settings = op.create_table(
        "safety_config",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("policy", sa.JSON(), nullable=False),
        sa.Column("head", sa.String(64), nullable=False),
        sa.Column("sequence", sa.Integer(), nullable=False),
    )
    op.bulk_insert(settings, [{"id": 1, "version": 1, "policy": {}, "head": "", "sequence": 0}])
    op.create_table(
        "safety_audit", sa.Column("sequence", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.String(40), nullable=False), sa.Column("assistant", sa.String(24), nullable=False),
        sa.Column("action", sa.String(32), nullable=False), sa.Column("decision", sa.String(16), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False), sa.Column("amount", sa.Integer(), nullable=False),
        sa.Column("signature", sa.String(64), nullable=False),
    )
    op.create_table(
        "safety_approvals", sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("request_key", sa.String(200), unique=True, nullable=False),
        sa.Column("assistant", sa.String(24), nullable=False), sa.Column("action", sa.String(32), nullable=False),
        sa.Column("status", sa.String(16), nullable=False), sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("preview", sa.JSON(), nullable=False), sa.Column("target", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.String(40), nullable=False), sa.Column("expires_at", sa.String(40), nullable=False),
        sa.Column("result", sa.JSON()),
    )
    op.create_table(
        "safety_masks", sa.Column("scope", sa.String(80), primary_key=True), sa.Column("original", sa.Text(), primary_key=True),
        sa.Column("placeholder", sa.String(64), nullable=False), sa.Column("category", sa.String(16), nullable=False),
        sa.Column("created_at", sa.String(40), nullable=False),
    )
    op.create_table(
        "safety_spend", sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("assistant", sa.String(24), nullable=False), sa.Column("day", sa.String(10), nullable=False),
        sa.Column("amount", sa.String(40), nullable=False), sa.Column("status", sa.String(16), nullable=False),
    )
    op.create_index("ix_safety_spend_day", "safety_spend", ["day"])


def downgrade():
    for name in ("safety_spend", "safety_masks", "safety_approvals", "safety_audit", "safety_config"):
        op.drop_table(name)
