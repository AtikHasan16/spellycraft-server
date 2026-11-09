# SpellyCraft AI vocabulary service

The AI routes can run inside the main TTS Express process or as an optional
standalone process for local development. They accept a vocabulary row ID
and, for translation requests, the preferred meaning language. The service reads the word through the user's
Supabase/RLS session, calls the configured AI provider, and saves the result
using a signed Supabase RPC. It never uses a Supabase service-role key and
never accepts vocabulary text from the browser.

## Which file does what?

| File | Responsibility |
|---|---|
| `index.js` | Build the configured AI app; start a standalone listener only when run directly |
| `config.js` | Provider order, model IDs, prompt and request limits |
| `app.js` | Authenticated vocabulary, definition, and help-chat routes, validation, CORS, and rate limiting |
| `chatAssistant.js` | Server-side help scope validation, prompt constraints, and provider fallback for chat |
| `generateDefinition.js` | Meaning/definition provider fallback, JSON validation, output word limits, usage normalization |
| `persistGeneration.js` | Sign server results and call the narrow database RPC |
| `providers/openrouter.js` | OpenRouter API request |
| `providers/mistral.js` | Mistral API request |
| `providers/gemini.js` | Gemini API request |
| `providers/groq.js` | Groq API request |
| `providers/nvidiaNim.js` | NVIDIA NIM OpenAI-compatible chat completion request |
| `providers/providerHttp.js` | Shared provider HTTP and chat-response helpers |

All AI endpoints require Supabase authentication. Meaning and definition
generation retain their UUID-only input contract and persist to their
respective vocabulary fields; chat accepts a short, validated conversation and
never writes vocabulary or progress records. Chat is restricted server-side to
vocabulary, grammar, and platform guidance. Configured providers are tried in
`AI_PROVIDER_ORDER`; the default begins with Gemini and then NVIDIA NIM.
Provider model identifiers are provider-specific and must be available to the
matching key. A model identifier that works at one provider is not guaranteed
to exist at the other.

Meaning and definition requests share the configured per-user limits; chat has
separate per-user limits. Defaults are 30 requests per minute and 300 per day
for each group (the daily window is a rolling 24 hours). These process-local limits reset on restart and are not shared
between service instances; add a shared edge limiter for multi-instance
deployments.

`GET /api/admin/ai-usage` calls an admin-checked database RPC. It reports
provider-reported token usage and sanitized error codes only. Prompts, words,
definitions, user IDs, stack traces, and raw provider errors are not logged.
Rejected provider HTTP requests are classified by status (for example
`PROVIDER_HTTP_401` for credentials/access, `PROVIDER_HTTP_404` for a likely
model or endpoint issue, and `PROVIDER_HTTP_400` for an invalid request).
Provider response bodies are deliberately not stored.

When diagnosing a rejection, verify that the `*_MODEL` setting belongs to the
provider selected by the matching `*_API_KEY`, that the account can access the
model, and that Render has redeployed after environment changes. OpenRouter
model IDs use the provider's exact catalog ID; Mistral, Gemini, and Groq use
their own provider-specific model IDs. NVIDIA NIM uses the OpenAI-compatible
`https://integrate.api.nvidia.com/v1/chat/completions` endpoint; configure
`NVIDIA_NIM_API_KEY_PRIMARY`, optional `NVIDIA_NIM_API_KEY_BACKUP`, and an
available `NVIDIA_NIM_MODEL` in the server environment. If the primary key
fails or times out, the same provider/model is retried using the backup key
before the service advances to the next provider. The legacy
`NVIDIA_NIM_API_KEY` remains supported when no primary key is set. Apply
`20261108_add_nvidia_nim_ai_provider.sql` in Supabase after
the initial AI migration so analytics can store NIM usage. The admin page shows only sanitized
status codes, so use the provider dashboard to inspect account access/quota;
never paste API keys or raw provider responses into client logs.

The default NIM model is `nvidia/nemotron-3-ultra-550b-a55b`. Requests set
`chat_template_kwargs.enable_thinking` to false for these short translation
and definition tasks. NIM uses a separate bounded
`NVIDIA_NIM_MAX_OUTPUT_TOKENS` (default 8192) and `NVIDIA_NIM_TIMEOUT_MS`
(default 30000). Final persisted content is still strictly parsed and capped
by the AI service.

The built-in rate limiter is process-local. Configure a shared edge limiter if
you run multiple instances. See the parent server README for Supabase signing
key setup and environment configuration.
