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

The built-in rate limiter is process-local. Configure a shared edge limiter if
you run multiple instances. See the parent server README for Supabase signing
key setup and environment configuration.
