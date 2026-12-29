# Models and assistants Swagger examples

Start the current backend and open [Swagger](http://127.0.0.1:8000/docs). Authorize **LocalAccessToken**, run `POST /api/session`, then authorize the returned JWT under **LumiSession**.

These examples assume a configured OpenAI-compatible endpoint with an installed model. In sample 01, replace `local-model` with the exact ID returned by that endpoint's model list. For an OpenAI, Anthropic or Gemini model, use the corresponding provider and current input/output prices in USD per million tokens. Keep credentials in the backend environment.

| Body | Endpoint | Result |
| --- | --- | --- |
| [Register a model](01-add-model.json) | `POST /api/v1/llm/models` | `201` and a saved catalog entry. |
| [Select the default](02-select-default.json) | `POST /api/v1/llm/default` | `200` after a provider availability check. |
| [Set retry policy](03-retry-policy.json) | `PATCH /api/v1/llm/policy` | `200`. Add registered model IDs to `fallbacks` in the intended order. |
| [Ask the Task assistant](04-task-assistant-chat.json) | `POST /api/v1/work/chat` | `201` and a job ID. The assistant can propose a structured task action. |

Check job state in `GET /api/v1/work`. After the reply finishes, use `GET /api/v1/llm/replies/{job_id}` for the proposed action and attempt costs. Use `POST /api/v1/llm/replies/{job_id}/confirm` only when you want the proposal applied. `GET /api/v1/llm/usage` returns cost totals and attempts. Set `include_content=true` to include recorded prompts and responses on your authenticated local API.

An unavailable model is rejected. When a confirmed default is significantly stronger or more expensive, review the warning and resubmit with `confirm: true` to proceed. Use a fresh operation ID for a different write. The four JSON files are exercised by backend tests using a mocked provider.
