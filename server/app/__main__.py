import argparse

import uvicorn

from app.core.config import environment, resolve_path
from app.main import create_app
from app.modules.settings.service import SettingsService


def main():
    parser = argparse.ArgumentParser(description="Start Lumi on the local loopback interface")
    parser.add_argument("--port", type=int)
    args = parser.parse_args()
    cli = {"api_port": args.port} if args.port is not None else {}
    env = environment()
    settings_path = resolve_path(env.get("SETTINGS_FILE") or "data/settings.json")
    settings = SettingsService(settings_path, env, cli)
    uvicorn.run(create_app(env, settings_path, cli), host="127.0.0.1",
                port=settings.active["api_port"], access_log=False)


if __name__ == "__main__":
    main()
