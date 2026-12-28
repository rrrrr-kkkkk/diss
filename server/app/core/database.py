from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, event
from sqlalchemy.engine import make_url

from app.core.config import ROOT, environment, resolve_path
from app.modules.settings.service import SettingsService


def data_path(folder, relative_path):
    root = resolve_path(folder).resolve()
    path = (root / relative_path).resolve()
    if not path.is_relative_to(root) or path == root:
        raise ValueError("Local data paths must be inside the configured Data folder")
    return path


def database_url(env=None, folder=None):
    env = environment() if env is None else env
    url = make_url(env.get("DATABASE_URL") or "sqlite:///lumi.db")
    if url.drivername != "sqlite" or not url.database or url.database == ":memory:" or url.query:
        raise ValueError("DATABASE_URL must point to a SQLite file inside the Data folder")
    if folder is None:
        folder = SettingsService(resolve_path(env.get("SETTINGS_FILE") or "data/settings.json"), env).active["data_folder"]
    path = data_path(folder, Path(url.database))
    path.parent.mkdir(parents=True, exist_ok=True)
    return url.set(database=str(path))


def make_engine(env=None, folder=None):
    engine = create_engine(database_url(env, folder))

    @event.listens_for(engine, "connect")
    def configure_sqlite(connection, _):
        connection.execute("PRAGMA foreign_keys = ON")

    return engine


def initialize_database(engine):
    config = Config(str(ROOT / "server/alembic.ini"))
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")
