from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import MetaData, create_engine
from sqlalchemy.engine import make_url

from app.core.config import ROOT, environment, resolve_path
from app.modules.settings.service import SettingsService

metadata = MetaData()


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


def make_engine():
    return create_engine(database_url())


def initialize_database(env, folder):
    engine = create_engine(database_url(env, folder))
    config = Config(str(ROOT / "server/alembic.ini"))
    try:
        with engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
    finally:
        engine.dispose()
