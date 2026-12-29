import argparse
import asyncio

import uvicorn

from app.core.config import environment, resolve_path
from app.main import create_app
from app.modules.llm.providers import ProviderClient, ProviderFailure
from app.modules.settings.service import SettingsService


def main():
    parser = argparse.ArgumentParser(description="Start Lumi on the local loopback interface")
    parser.add_argument("--port", type=int)
    parser.add_argument("--check-provider", metavar="MODEL", help="Send one synthetic prompt using Lumi's OpenAI-compatible configuration")
    args = parser.parse_args()
    cli = {"api_port": args.port} if args.port is not None else {}
    env = environment()
    if args.check_provider:
        provider = ProviderClient(env)
        _, _, key, configured = provider.details("compatible")
        if not configured or not key:
            parser.exit(1, "Set LUMI_COMPATIBLE_BASE_URL and LUMI_COMPATIBLE_API_KEY in the project's .env.\n")
        try:
            asyncio.run(provider.generate("compatible", args.check_provider, "Reply with a short greeting.", "Hello", 30))
        except ProviderFailure as error:
            parser.exit(1, f"Provider check failed: {error}\n")
        print("Provider check passed. Lumi received a reply using its configured SDK connection.")
        return
    settings_path = resolve_path(env.get("SETTINGS_FILE") or "data/settings.json")
    settings = SettingsService(settings_path, env, cli)
    uvicorn.run(create_app(env, settings_path, cli), host="127.0.0.1",
                port=settings.active["api_port"], access_log=False, timeout_graceful_shutdown=5)


if __name__ == "__main__":
    main()
