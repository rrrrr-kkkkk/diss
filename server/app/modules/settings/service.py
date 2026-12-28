import json
import os
from tempfile import NamedTemporaryFile
from threading import RLock

from app.core.config import read_object
from app.modules.settings.schema import RuntimeValues

RESTART = {"api_port", "data_folder", "max_parallel_jobs"}


class SettingsService:
    def __init__(self, path, env, cli=None):
        self.path = path
        self.env = {key: env[key.upper()] for key in RuntimeValues.model_fields if env.get(key.upper()) is not None}
        self.cli = cli or {}
        self.lock = RLock()
        self.saved = read_object(path)
        self.effective = self.resolve(self.saved)
        self.active = self.effective

    def resolve(self, saved):
        return RuntimeValues.model_validate({**saved, **self.env, **self.cli}).model_dump()

    def fields(self):
        with self.lock:
            return [
                {
                    "key": key, "value": value, "active_value": self.active[key],
                    "default_value": RuntimeValues.model_fields[key].default,
                    "source": "cli" if key in self.cli else "env" if key in self.env else "file" if key in self.saved else "default",
                    "restart": key in RESTART, "pending": value != self.active[key],
                }
                for key, value in self.effective.items()
            ]

    def update(self, changes):
        with self.lock:
            blocked = changes.keys() & (self.env.keys() | self.cli.keys())
            if blocked:
                raise ValueError("Change overridden settings at their configured source")
            saved = self.saved.copy()
            for key, value in changes.items():
                default = RuntimeValues.model_fields.get(key)
                if default is None or (value is not None and type(value) is not type(default.default)):
                    raise ValueError(f"Invalid type or unsupported setting: {key}")
                if value is None:
                    saved.pop(key, None)
                else:
                    saved[key] = value
            effective = self.resolve(saved)
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(mode="w", dir=self.path.parent, encoding="utf-8", delete=False) as stream:
                temporary = stream.name
            try:
                with open(temporary, "w", encoding="utf-8") as stream:
                    json.dump(saved, stream, indent=2)
                os.replace(temporary, self.path)
            finally:
                if os.path.exists(temporary):
                    os.unlink(temporary)
            self.saved = saved
            self.effective = effective
            self.active = {
                key: self.active[key] if key in RESTART else value
                for key, value in effective.items()
            }
            return self.fields()
