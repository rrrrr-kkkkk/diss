from base64 import b64encode
from datetime import datetime, timezone

from sqlalchemy import delete, func, insert, select, update

from app.modules.llm.model import configuration
from app.modules.records.model import metadata, records
from app.modules.safety.model import config
from app.modules.work.model import revision


def encode_value(value):
    if isinstance(value, bytes):
        return {"encoding": "base64", "value": b64encode(value).decode("ascii")}
    return value


def export_workspace(engine):
    with engine.connect() as connection:
        connection.exec_driver_sql("BEGIN")
        tables = {
            table.name: [{key: encode_value(value) for key, value in row.items()}
                         for row in connection.execute(select(table)).mappings()]
            for table in metadata.sorted_tables
        }
        schema = connection.exec_driver_sql("SELECT version_num FROM alembic_version").scalar()
    return {"format": "lumi-workspace-v1", "schema": schema, "created_at": datetime.now(timezone.utc).isoformat(),
            "includes_private_mappings": True, "tables": tables}


def erase_workspace(engine, observer):
    tables = list(reversed(metadata.sorted_tables))
    with engine.connect() as connection:
        connection.exec_driver_sql("PRAGMA secure_delete = ON")
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        connection.execute(update(records).where(records.c.parent_id.is_not(None)).values(parent_id=None))
        for table in tables:
            connection.execute(delete(table))
        # FTS shadow data is compacted with the rest of the database below.
        connection.exec_driver_sql("INSERT INTO record_search(record_search) VALUES ('optimize')")
        connection.execute(insert(revision).values(id=1, value=0, paused=0))
        connection.execute(insert(configuration).values(id=1, settings={}))
        connection.execute(insert(config).values(id=1, version=1, policy={}, head="", sequence=0))
        connection.commit()
        connection.exec_driver_sql("VACUUM")
        mode = connection.exec_driver_sql("PRAGMA journal_mode").scalar()
        if mode == "wal":
            checkpoint = connection.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)").one()
            if checkpoint[0]:
                raise RuntimeError("The local write-ahead log is still in use.")
        empty = all(connection.scalar(select(func.count()).select_from(table)) == 0
                    for table in tables if table not in (config, configuration, revision))
        empty = empty and connection.exec_driver_sql("SELECT count(*) FROM record_search").scalar() == 0
    observer.erase_logs()
    return {"verified": empty, "tables_checked": len(tables)}
