from decimal import Decimal

from sqlalchemy import insert, select, update

from app.modules.llm.model import configuration, models
from app.modules.llm.providers import ProviderFailure
from app.modules.llm.schema import Policy
from app.modules.records.repository import RecordError
from app.modules.work.model import jobs
from app.modules.work.service import WAITING


def public_model(row, providers):
    return {**dict(row), "enabled": bool(row["enabled"]), "configured": providers.details(row["provider"])[3]}


def changed_cost(old, new):
    if not old:
        return False
    return new["strength"] > old["strength"] or any(
        Decimal(new[side]) > Decimal(old[side]) and Decimal(new[side]) >= 2 * Decimal(old[side])
        for side in ("input_price", "output_price")
    )


class Catalog:
    def __init__(self, work, providers, settings, redact):
        self.work = work
        self.providers = providers
        self.settings = settings
        self.redact = redact

    @staticmethod
    def get_config(connection):
        return dict(connection.scalar(select(configuration.c.settings).where(configuration.c.id == 1)) or {})

    @staticmethod
    def save_config(connection, settings):
        connection.execute(update(configuration).where(configuration.c.id == 1).values(settings=settings))

    def list(self):
        with self.work.engine.connect() as connection:
            config = self.get_config(connection)
            rows = connection.execute(select(models).order_by(models.c.provider, models.c.label)).mappings().all()
        deleted = set(config.get("deleted_models", []))
        return {"providers": self.providers.catalog(), "models": [public_model(row, self.providers) for row in rows if row["id"] not in deleted],
                "default_model_id": config.get("default_model_id"),
                "policy": Policy.model_validate(config.get("policy", {})).model_dump(mode="json")}

    def timeout(self):
        return self.settings.active["request_timeout_seconds"]

    def check(self, model):
        if not model["enabled"]:
            raise RecordError(422, "Enable the model before selecting it.")
        try:
            self.providers.probe(model["provider"], model["model"], min(12, self.timeout()))
        except ProviderFailure as error:
            raise RecordError(422, str(error)) from None

    def save(self, request, model_id=None):
        values = request.model_dump(mode="json", exclude={"operation_id", "version", "confirm"})
        values["enabled"] = int(values["enabled"])
        if any(self.redact(value) != value for value in (values["label"], values["model"])):
            raise RecordError(422, "Model identifiers and labels cannot contain a provider credential.")
        editing = model_id is not None
        key = model_id if editing else str(request.operation_id)
        if editing:
            with self.work.engine.connect() as connection:
                previous = self.work.load(connection, models, key)
                is_default = self.get_config(connection).get("default_model_id") == key
            if previous["version"] != request.version:
                raise RecordError(409, "This model changed. Refresh before editing.")
            if is_default:
                self.check(values)
                if changed_cost(previous, values) and not request.confirm:
                    raise RecordError(409, "The new default is stronger or notably more expensive. Confirm to apply.")
        with self.work.write() as connection:
            if key in self.get_config(connection).get("deleted_models", []):
                raise RecordError(404, "This model was deleted. Add it again to use it.")
            if editing:
                current = self.work.load(connection, models, key)
                if current["version"] != request.version or is_default != (self.get_config(connection).get("default_model_id") == key):
                    raise RecordError(409, "This model changed. Refresh before editing.")
                result = self.work.save(connection, models, current, **values, version=request.version + 1)
            else:
                existing = connection.execute(select(models).where(models.c.id == key)).mappings().first()
                if existing:
                    if any(existing[name] != value for name, value in values.items()):
                        raise RecordError(409, "This operation ID already belongs to a different model.")
                    return public_model(existing, self.providers)
                result = {"id": key, "version": 1, **values}
                connection.execute(insert(models).values(**result))
        return public_model(result, self.providers)

    def remove(self, model_id, version):
        with self.work.write() as connection:
            config = self.get_config(connection)
            deleted = config.get("deleted_models", [])
            if model_id in deleted:
                return {"deleted": True}
            model = self.work.load(connection, models, model_id)
            if model["version"] != version:
                raise RecordError(409, "This model changed. Refresh before deleting.")
            policy = Policy.model_validate(config.get("policy", {})).model_dump(mode="json")
            active_model = jobs.c.payload["model_id"].as_string()
            affected = active_model.is_not(None) if model_id in policy["fallbacks"] else active_model == model_id
            if connection.scalar(select(jobs.c.id).where(jobs.c.kind == "chat", jobs.c.state.in_((*WAITING, "running")), affected).limit(1)):
                raise RecordError(409, "Wait for active replies using this model to finish or stop them before deleting it.")
            self.work.save(connection, models, model, enabled=0, version=version + 1)
            policy["fallbacks"] = [key for key in policy["fallbacks"] if key != model_id]
            current = config.get("default_model_id")
            self.save_config(connection, {**config, "deleted_models": [*deleted, model_id], "policy": policy,
                                          "default_model_id": None if current == model_id else current})
        return {"deleted": True}

    def set_default(self, request):
        next_id = str(request.model_id) if request.model_id else None
        with self.work.engine.connect() as connection:
            config = self.get_config(connection)
            previous_id = config.get("default_model_id")
            previous = self.work.load(connection, models, previous_id) if previous_id else None
            candidate = self.work.load(connection, models, next_id) if next_id else None
        if candidate:
            self.check(candidate)
            if changed_cost(previous, candidate) and not request.confirm:
                raise RecordError(409, "This model is stronger or notably more expensive. Confirm to continue.")
        with self.work.write() as connection:
            current = self.get_config(connection)
            if current.get("default_model_id") != previous_id or candidate and self.work.load(connection, models, next_id)["version"] != candidate["version"]:
                raise RecordError(409, "Model settings changed. Refresh and try again.")
            self.save_config(connection, {**current, "default_model_id": next_id})
        return self.list()

    def set_policy(self, policy):
        with self.work.write() as connection:
            current = self.get_config(connection)
            keys = [str(id_) for id_ in policy.fallbacks]
            if len(set(keys)) != len(keys):
                raise RecordError(422, "Each fallback model must appear once.")
            for key in keys:
                row = self.work.load(connection, models, key)
                if not row["enabled"] or not self.providers.details(row["provider"])[3]:
                    raise RecordError(422, "Fallbacks must be enabled and have provider credentials.")
            self.save_config(connection, {**current, "policy": policy.model_dump(mode="json")})
        return self.list()

    def choose(self, override):
        with self.work.engine.connect() as connection:
            model_id = str(override) if override else self.get_config(connection).get("default_model_id")
            if model_id is None:
                return None
            model = self.work.load(connection, models, model_id)
            if not model["enabled"]:
                raise RecordError(422, "Choose an enabled model.")
            if override and not self.providers.details(model["provider"])[3]:
                raise RecordError(422, "This model has no configured provider credentials.")
            return model_id

    def candidates(self, model_id):
        with self.work.engine.connect() as connection:
            policy = Policy.model_validate(self.get_config(connection).get("policy", {}))
            keys = list(dict.fromkeys([model_id, *(str(id_) for id_ in policy.fallbacks)]))
            return [self.work.load(connection, models, key) for key in keys], policy
