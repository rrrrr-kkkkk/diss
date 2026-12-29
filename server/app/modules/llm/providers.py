from dataclasses import dataclass
from urllib.parse import quote, urlsplit

import httpx

PROVIDERS = {
    "openai": ("OpenAI", "https://api.openai.com/v1", ("OPENAI_API_KEY",)),
    "anthropic": ("Anthropic", "https://api.anthropic.com/v1", ("ANTHROPIC_API_KEY",)),
    "gemini": ("Google Gemini", "https://generativelanguage.googleapis.com/v1beta", ("GEMINI_API_KEY", "GOOGLE_API_KEY")),
    "compatible": ("OpenAI-compatible", "", ("LUMI_COMPATIBLE_API_KEY",)),
}
ERRORS = {
    "cancelled": "Lumi stopped waiting for the provider.",
    "timeout": "The provider timed out.",
    "network": "The provider could not be reached.",
    "rate_limit": "The provider rate limit was reached.",
    "auth": "The provider rejected the configured credentials or account.",
    "unavailable": "The model is unavailable for this provider.",
    "provider_error": "The provider returned an error.",
    "invalid_output": "The model did not return the required response format.",
}


class ProviderFailure(Exception):
    def __init__(self, reason):
        super().__init__(ERRORS[reason])
        self.reason = reason


@dataclass(frozen=True)
class ModelOutput:
    text: str
    input_tokens: int | None
    output_tokens: int | None


def token_count(value):
    return value if type(value) is int and 0 <= value <= 2_000_000_000 else None


def compatible_url(value):
    try:
        url = urlsplit(value)
        if url.hostname and not (url.username or url.password or url.query or url.fragment):
            if url.scheme == "https" or (url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"}):
                return value.rstrip("/")
    except ValueError:
        pass
    return ""


class ProviderClient:
    def __init__(self, env, transport=None):
        self.env = env
        self.transport = transport

    def details(self, provider):
        label, url, names = PROVIDERS[provider]
        key = next((self.env.get(name, "").strip() for name in names if self.env.get(name)), "")
        if provider == "compatible":
            url = compatible_url(self.env.get("LUMI_COMPATIBLE_BASE_URL") or "")
        configured = bool(url and (key or (provider == "compatible" and urlsplit(url).hostname in {"localhost", "127.0.0.1", "::1"})))
        return label, url, key, configured

    def catalog(self):
        return [{"id": id_, "label": settings[0], "configured": self.details(id_)[3]} for id_, settings in PROVIDERS.items()]

    def target(self, provider, suffix):
        _, url, key, configured = self.details(provider)
        if not configured:
            raise ProviderFailure("auth")
        if provider == "anthropic":
            headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
        elif provider == "gemini":
            headers = {"x-goog-api-key": key}
        else:
            headers = {"Authorization": "Bearer " + key} if key else {}
        return url + suffix, headers

    def request(self, provider, suffix, timeout):
        url, headers = self.target(provider, suffix)
        try:
            with httpx.Client(timeout=timeout, follow_redirects=False, trust_env=False, transport=self.transport) as client:
                response = client.get(url, headers=headers)
        except httpx.TimeoutException:
            raise ProviderFailure("timeout") from None
        except (httpx.RequestError, ValueError):
            raise ProviderFailure("network") from None
        return self.decode(response)

    @staticmethod
    def decode(response):
        status = response.status_code
        if not response.is_success:
            reason = {401: "auth", 402: "auth", 403: "auth", 404: "unavailable", 405: "unavailable",
                      408: "timeout", 429: "rate_limit", 504: "timeout"}.get(status, "provider_error")
            raise ProviderFailure(reason)
        try:
            return response.json()
        except ValueError:
            raise ProviderFailure("invalid_output") from None

    def probe(self, provider, model, timeout):
        identifier = model.removeprefix("models/") if provider == "gemini" else model
        try:
            data = self.request(provider, "/models/" + quote(identifier, safe=""), timeout)
            key = "name" if provider == "gemini" else "id"
            returned_id = data.get(key) if isinstance(data, dict) else None
            if returned_id not in (identifier, "models/" + identifier):
                raise ProviderFailure("unavailable")
        except ProviderFailure as error:
            if provider != "compatible" or error.reason != "unavailable":
                raise
            data = self.request(provider, "/models", timeout)
            entries = data.get("data") if isinstance(data, dict) else None
            if not isinstance(entries, list) or not any(isinstance(item, dict) and item.get("id") == model for item in entries):
                raise error

    async def generate(self, provider, model, system, user, timeout):
        if provider == "anthropic":
            suffix = "/messages"
            body = {"model": model, "system": system, "max_tokens": 2000, "messages": [{"role": "user", "content": user}]}
        elif provider == "gemini":
            suffix = "/models/" + quote(model.removeprefix("models/"), safe="") + ":generateContent"
            body = {"systemInstruction": {"parts": [{"text": system}]}, "contents": [{"role": "user", "parts": [{"text": user}]}],
                    "generationConfig": {"maxOutputTokens": 3000, "responseMimeType": "application/json"}}
        else:
            suffix = "/chat/completions"
            token_limit = "max_completion_tokens" if provider == "openai" else "max_tokens"
            body = {"model": model, token_limit: 2400,
                    "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
        url, headers = self.target(provider, suffix)
        try:
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=False, trust_env=False, transport=self.transport) as client:
                response = await client.post(url, headers=headers, json=body)
        except httpx.TimeoutException:
            raise ProviderFailure("timeout") from None
        except (httpx.RequestError, ValueError):
            raise ProviderFailure("network") from None
        data = self.decode(response)
        try:
            if provider == "anthropic":
                body = "".join(item.get("text", "") for item in data["content"] if item["type"] == "text")
                usage = data.get("usage") or {}
                return ModelOutput(body, token_count(usage.get("input_tokens")), token_count(usage.get("output_tokens")))
            if provider == "gemini":
                body = "".join(part.get("text", "") for part in data["candidates"][0]["content"]["parts"] if not part.get("thought"))
                usage = data.get("usageMetadata") or {}
                generated = token_count(usage.get("candidatesTokenCount"))
                thought = token_count(usage.get("thoughtsTokenCount"))
                return ModelOutput(body, token_count(usage.get("promptTokenCount")), generated + (thought or 0) if generated is not None else None)
            body = data["choices"][0]["message"]["content"]
            if not isinstance(body, str):
                raise ValueError
            usage = data.get("usage") or {}
            return ModelOutput(body, token_count(usage.get("prompt_tokens")), token_count(usage.get("completion_tokens")))
        except (AttributeError, KeyError, IndexError, TypeError, ValueError):
            raise ProviderFailure("invalid_output") from None
