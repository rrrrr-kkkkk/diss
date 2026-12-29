# Models and assistants plan

Implement the model gateway and first assistants from the backend brief, with Gallery pages 35–37 for streaming answers, action cards, model selection, pricing and attempt history. Use LangChain prompt templates and LangGraph orchestration. The existing local chat stays available until an enabled model is selected as the default.

Support OpenAI Chat Completions, Anthropic Messages, Gemini GenerateContent and configurable OpenAI-compatible endpoints. Provider credentials and custom endpoint URLs come from the backend environment. Model IDs, user-entered prices in USD per million tokens, capability ratings and the ordered fallback policy live in SQLite. Availability means that the provider accepts a model lookup using the configured credentials. Providers that do not expose model lookup require verification through a compatible endpoint before selection.

Risks include invalid model output, unintended writes, duplicated provider calls on worker recovery, inaccurate usage, and keys leaking through upstream errors. Treat model content as untrusted. Validate a versioned response schema, restrict available actions by assistant, and let the user approve proposed changes before applying them through Tasks or Calendar. Store captured input and output with redacted secrets. Keep exact decimal costs and mark missing usage explicitly. Bound retry counts and request time. Record each provider attempt separately, including failed ones.

Reuse the existing work queue and progress feed, read bounded conversation history and preserve production output as structured data. General and Personal assistants can converse. Personal preferences stay local. Calendar and Task assistants propose supported writes. The browser renders Markdown as text and safe formatting with links exposed as plain text. Use an explicit dry-run preview for workspace writes when dry run is enabled.

Verify provider contracts with offline fixtures, fallback, exhausted errors, redaction, model switch warnings, cost totals and safe writes after confirmation. Add Swagger examples and run the frontend against a mocked provider. Live provider calls require a configured account and are outside the offline verification.

## Set up a provider

1. Put your provider's key in the backend `.env` and restart it. The built-in providers use `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` (also accepts `GOOGLE_API_KEY`). For a compatible provider, set `LUMI_COMPATIBLE_BASE_URL` and `LUMI_COMPATIBLE_API_KEY`. An authenticated local connection is required for model and usage settings.
2. Open **Models → Add model**. Enter the exact provider model ID and a display name. For supported Gemini Flash-Lite IDs, choose the free or standard paid pricing preset for your Google AI project. You can edit the rates for any model. For a free local model, enter 0 for both rates. The form previews a sample cost, and usage estimates use token counts reported by the provider.
3. Choose **Set default**. Lumi verifies that the provider recognizes the model before saving. You can choose an override in Chat.
4. Pick **General**, **Personal**, **Calendar** or **Task** in Chat. Review proposed changes before confirming. Open **Usage & cost** for attempts and exact recorded totals.

Chat sends the message and bounded assistant-relevant context to the selected provider and any configured fallback used for the request. Lumi validates the complete structured response before revealing it in chunks. Local guidance works with no configured model.

Use **Search chats** to find saved user messages and assistant replies, including older conversations. Chat history reads from the local database separately from the recent jobs feed. **Stop** cancels the app's active provider connection and prevents local reply delivery or retries. The provider controls its own processing and billing for requests it already received.

See the [four Swagger examples](swagger/models-and-assistants/README.md). Provider protocol references include [OpenAI Chat Completions](https://developers.openai.com/api/reference/resources/chat), [Anthropic Messages](https://platform.claude.com/docs/en/api/messages/create) and [Gemini GenerateContent](https://ai.google.dev/api/generate-content).
