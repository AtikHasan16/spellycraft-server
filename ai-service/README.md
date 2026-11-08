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
| `app.js` | Authenticated routes, validation, CORS, and rate limiting |
| `generateDefinition.js` | Meaning/definition provider fallback, JSON validation, output word limits, usage normalization |
| `persistGeneration.js` | Sign server results and call the narrow database RPC |
| `providers/openrouter.js` | OpenRouter API request |
| `providers/mistral.js` | Mistral API request |
| `providers/gemini.js` | Gemini API request |
| `providers/groq.js` | Groq API request |
| `providers/nvidiaNim.js` | NVIDIA NIM OpenAI-compatible chat completion request |
| `providers/providerHttp.js` | Shared provider HTTP and chat-response helpers |

Both generation endpoints are authenticated and limited by IP and Supabase
user; they also share a configurable per-user daily cap. Only one provider is
used successfully; configured fallbacks are tried in order. Meaning generation
stores a one-word translation in the selected language column. Definition
generation stores an English definition capped at 30 words. Existing
`bangla_meaning` is never changed.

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
`NVIDIA_NIM_API_KEY` and an available `NVIDIA_NIM_MODEL` in the server
environment. Apply `20261108_add_nvidia_nim_ai_provider.sql` in Supabase after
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
