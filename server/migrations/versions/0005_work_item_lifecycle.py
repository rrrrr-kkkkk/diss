"""Allow jobs and schedules to be deleted and restored."""
from alembic import op
import sqlalchemy as sa

revision = "0005_work_item_lifecycle"
down_revision = "0004_background_work"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("work_jobs", sa.Column("deleted_at", sa.String(40)))
    op.add_column("work_schedules", sa.Column("deleted_at", sa.String(40)))
    op.add_column("work_revision", sa.Column("paused", sa.Integer(), nullable=False, server_default="0"))


def downgrade():
    op.drop_column("work_revision", "paused")
    op.drop_column("work_schedules", "deleted_at")
    op.drop_column("work_jobs", "deleted_at")
