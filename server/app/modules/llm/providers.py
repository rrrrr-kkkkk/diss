import asyncio
from dataclasses import dataclass
import socket
import ssl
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
    def __init__(self, reason, detail=None):
        super().__init__(detail or ERRORS[reason])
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


def connection_failure(error):
    pending = [error]
    visited = set()
    while pending:
        cause = pending.pop()
        if id(cause) in visited:
            continue
        visited.add(id(cause))
        if isinstance(cause, ssl.SSLCertVerificationError):
            return ProviderFailure("network", "TLS certificate verification failed. Use the approved certificate settings from the terminal where the SDK sample works.")
        if isinstance(cause, FileNotFoundError):
            return ProviderFailure("network", "A configured certificate file could not be opened. Check its path in the backend terminal.")
        if isinstance(cause, socket.gaierror):
            return ProviderFailure("network", "The backend could not resolve the gateway or proxy hostname. Check the Base URL and company network or VPN.")
        if isinstance(cause, httpx.ProxyError):
            return ProviderFailure("network", "The backend's proxy could not connect to the provider. Start Lumi from the terminal where the SDK sample works.")
        if isinstance(cause, ConnectionRefusedError):
            return ProviderFailure("network", "The gateway or proxy refused the connection. Check the Base URL and whether the service is reachable from this terminal.")
        if isinstance(cause, ConnectionResetError):
            return ProviderFailure("network", "The gateway or proxy closed the connection before replying.")
        pending.extend(link for link in (cause.__cause__, cause.__context__) if link is not None)
    return ProviderFailure("network")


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

    def tls_verification(self, provider):
        if provider != "compatible" or (self.env.get("LUMI_COMPATIBLE_SYSTEM_CA") or "").strip().lower() != "true":
            return True
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_default_certs()
        return context

    def use_environment(self, provider):
        if provider != "compatible":
            return False
        override = (self.env.get("LUMI_COMPATIBLE_TRUST_ENV") or "").strip().lower()
        if override:
            return override == "true"
        return urlsplit(self.details(provider)[1]).scheme == "https"

    def target(self, provider, suffix):
        _, url, key, configured = self.details(provider)
        if not configured:
            detail = "Set ANTHROPIC_API_KEY in Lumi's .env and restart the backend." if provider == "anthropic" else None
            raise ProviderFailure("auth", detail)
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
            with httpx.Client(timeout=timeout, follow_redirects=False, trust_env=self.use_environment(provider), transport=self.transport,
                              verify=self.tls_verification(provider)) as client:
                response = client.get(url, headers=headers)
        except httpx.TimeoutException:
            raise ProviderFailure("timeout") from None
        except (httpx.RequestError, OSError, ValueError) as error:
            raise connection_failure(error) from None
        return self.decode(response, provider)

    @staticmethod
    def decode(response, provider):
        status = response.status_code
        if not response.is_success:
            reason = {401: "auth", 402: "auth", 403: "auth", 404: "unavailable", 405: "unavailable",
                      408: "timeout", 429: "rate_limit", 504: "timeout"}.get(status, "provider_error")
            detail = None
            if provider == "anthropic":
                detail = {
                    401: "Anthropic rejected the API key (401). Check ANTHROPIC_API_KEY in Lumi's .env and restart the backend.",
                    402: "Anthropic reported a billing issue (402). Check API billing and credits in Claude Console.",
                    403: "Anthropic denied access (403). Check that the key's Claude Console workspace can use this model.",
                    404: "Anthropic could not find this model (404). Check its exact API model ID in Claude Console.",
                }.get(status)
            elif provider == "compatible":
                detail = {
                    401: "Compatible endpoint rejected the key (401). Check LUMI_COMPATIBLE_API_KEY in the project's .env.",
                    403: "Compatible endpoint denied access (403). Check the key's permissions for this model.",
                    404: "Compatible endpoint returned 404. Check the Base URL and exact model ID.",
                }.get(status)
            raise ProviderFailure(reason, detail)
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
        if provider == "compatible" and self.details(provider)[2]:
            worker = asyncio.create_task(asyncio.to_thread(self.compatible_completion, model, system, user, timeout))
            try:
                return await asyncio.shield(worker)
            except asyncio.CancelledError:
                # Keep the queue slot until the synchronous SDK request exits.
                await asyncio.gather(worker, return_exceptions=True)
                raise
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
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=False, trust_env=self.use_environment(provider), transport=self.transport,
                                         verify=self.tls_verification(provider)) as client:
                response = await client.post(url, headers=headers, json=body)
        except httpx.TimeoutException:
            raise ProviderFailure("timeout") from None
        except (httpx.RequestError, OSError, ValueError) as error:
            raise connection_failure(error) from None
        data = self.decode(response, provider)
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

    def compatible_completion(self, model, system, user, timeout):
        from openai import APIConnectionError, APIStatusError, APITimeoutError, OpenAI

        _, url, key, configured = self.details("compatible")
        if not configured or not key:
            raise ProviderFailure("auth")
        messages = [{"role": "system", "content": system}] if system else []
        messages.append({"role": "user", "content": user})
        try:
            with httpx.Client(timeout=timeout, follow_redirects=False, transport=self.transport,
                              trust_env=self.use_environment("compatible"), verify=self.tls_verification("compatible")) as client:
                sdk = OpenAI(api_key=key, base_url=url, timeout=timeout, max_retries=0, http_client=client)
                result = sdk.chat.completions.create(model=model, messages=messages)
        except APITimeoutError:
            raise ProviderFailure("timeout") from None
        except APIStatusError as error:
            self.decode(error.response, "compatible")
            raise ProviderFailure("provider_error") from None
        except (APIConnectionError, OSError, ValueError) as error:
            raise connection_failure(error) from None
        try:
            text = result.choices[0].message.content
            if not isinstance(text, str):
                raise ValueError
            usage = result.usage
            return ModelOutput(text, token_count(usage.prompt_tokens) if usage else None,
                               token_count(usage.completion_tokens) if usage else None)
        except (AttributeError, IndexError, TypeError, ValueError):
            raise ProviderFailure("invalid_output") from None
