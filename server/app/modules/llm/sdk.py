"""Synchronous OpenAI SDK adapter for keyed Chat Completions gateways."""
from contextlib import ExitStack

import httpx
from openai import APIConnectionError, APIStatusError, APITimeoutError, OpenAI

from app.modules.llm.providers import ModelOutput, ProviderFailure, connection_failure, token_count


def chat_completion(provider, url, key, model, messages, timeout, output_limit=None):
    try:
        with ExitStack() as resources:
            options = {}
            verify = provider.tls_verification("compatible")
            trust_env = provider.use_environment("compatible")
            if provider.transport is not None or verify is not True or not trust_env:
                options["http_client"] = resources.enter_context(httpx.Client(
                    timeout=timeout, follow_redirects=False, transport=provider.transport,
                    trust_env=trust_env, verify=verify,
                ))
            # Use SDK defaults when no custom transport is requested, just like the quickstart.
            client = resources.enter_context(OpenAI(api_key=key, base_url=url, timeout=timeout, max_retries=0, **options))
            limits = {"max_tokens": output_limit} if output_limit is not None else {}
            result = client.chat.completions.create(model=model, messages=messages, **limits)
    except APITimeoutError:
        raise ProviderFailure("timeout") from None
    except APIStatusError as error:
        provider.decode(error.response, "compatible")
        raise ProviderFailure("provider_error") from None
    except (APIConnectionError, OSError, ValueError) as error:
        raise connection_failure(error) from None
    try:
        content = result.choices[0].message.content
        if not isinstance(content, str) or not content.strip():
            raise ValueError
        usage = result.usage
        return ModelOutput(content, token_count(usage.prompt_tokens) if usage else None,
                           token_count(usage.completion_tokens) if usage else None)
    except (AttributeError, IndexError, TypeError, ValueError):
        raise ProviderFailure("invalid_output") from None
