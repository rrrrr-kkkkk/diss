from alembic import context

from app.core.database import database_url, make_engine
from app.modules.agents import model as agent_model  # noqa: F401
from app.modules.safety import model as safety_model  # noqa: F401
from app.modules.monitoring import model as monitoring_model  # noqa: F401
from app.modules.automation import model as automation_model  # noqa: F401
from app.modules.knowledge import model as knowledge_model  # noqa: F401
from app.modules.llm.model import metadata


def include_name(name, object_type, _):
    return object_type != "table" or not name.startswith("record_search")


def migrate_connection(connection):
    context.configure(connection=connection, target_metadata=metadata, render_as_batch=True, include_name=include_name, transactional_ddl=True)
    with context.begin_transaction():
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
        context.run_migrations()


def run():
    if context.is_offline_mode():
        context.configure(url=database_url(), target_metadata=metadata, literal_binds=True)
        with context.begin_transaction():
            context.run_migrations()
        return

    connection = context.config.attributes.get("connection")
    if connection is not None:
        migrate_connection(connection)
        return

    engine = make_engine()
    try:
        with engine.connect() as connection:
            migrate_connection(connection)
    finally:
        engine.dispose()


run()
