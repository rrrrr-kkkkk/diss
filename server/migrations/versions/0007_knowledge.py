"""Add the local document index and retrieval evaluation history."""
from alembic import op
import sqlalchemy as sa

revision = "0007_knowledge"
down_revision = "0006_models_and_assistants"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "knowledge_documents",
        sa.Column("folder_id", sa.String(36), sa.ForeignKey("allowed_folders.id"), primary_key=True),
        sa.Column("path", sa.Text(), primary_key=True),
        sa.Column("signature", sa.String(200), nullable=False),
        sa.Column("passages", sa.JSON(), nullable=False),
        sa.Column("issue", sa.Text()),
    )
    op.create_table(
        "knowledge_evaluations",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.String(40), nullable=False),
        sa.Column("score", sa.Integer(), nullable=False),
        sa.Column("total", sa.Integer(), nullable=False),
    )


def downgrade():
    op.drop_table("knowledge_evaluations")
    op.drop_table("knowledge_documents")
