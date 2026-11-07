# SpellyCraft backend services

The TTS process handles authenticated text-to-speech only. A separate
`ai-service/` process handles authenticated, rate-limited vocabulary meaning
and definition generation. Neither process uses a Supabase service-role key.
Normal app data access remains Supabase PostgREST protected by RLS.

The frontend sends TTS requests to `POST /api/tts`. Supabase Auth verifies the
bearer token; requests are limited by client IP and signed-in user. Public
landing-page audio uses browser speech synthesis and does not call this
service.

## Separate AI service

The AI service is mounted into the existing Express backend when its required
environment variables are configured. On Render, it shares the existing web
service and Render-provided `PORT`; it does not need a second service or port.
If its settings are missing, TTS remains available and AI requests return
`503 AI_SERVICE_NOT_CONFIGURED`.

The AI routes are:

- `POST /api/ai/definition` — requires a Supabase bearer token; accepts only a
  vocabulary UUID. It generates only the English definition, then persists it
  through the signed database RPC.
- `POST /api/ai/meaning` — requires a Supabase bearer token; accepts a
  vocabulary UUID and preferred language. It generates only the one-word
  translation for that language and writes only its meaning column.
- `GET /api/admin/ai-usage` — returns aggregated provider token usage and
  sanitized provider error codes; the database RPC enforces administrator
  access.

For local development, set AI variables in the server `.env` and run the
backend normally with `npm run dev` or `npm start`; both TTS and AI routes then
share port `5000`. `npm run dev:ai` and `npm run start:ai` remain available for
running the AI process standalone during development. Set provider keys and
controls from `.env.example` in the server environment. `VITE_AI_BACKEND_URL`
is only the public service URL and contains no credentials.

The migration `database/migrations/20261108_ai_vocabulary_generation.sql`
creates the localized columns, usage table, and signed RPCs. Run it in
Supabase, then configure the one-time returned `secret_hex` as
`AI_BACKEND_SIGNING_SECRET`. Do not share or commit that value. This signing
key lets the AI service persist only validated generated content and usage
records without granting the browser vocabulary update privileges.

For the existing Render deployment, add the AI variables to that same
Render web service's Environment settings and redeploy. Keep
`VITE_BACKEND_URL` for TTS and set the frontend build variable
`VITE_AI_BACKEND_URL` to the same backend base URL (for example
`https://www.api.spellycraft.com`, with no `/api` suffix). Set
`AI_CORS_ORIGINS` and `CORS_ORIGINS` to the exact frontend origins. After
configuring the frontend variable, rebuild and redeploy the frontend.

Provider adapters are intentionally one file per provider under
`ai-service/providers/`; see [`ai-service/README.md`](./ai-service/README.md)
for the file map. The provider fallback order and model IDs are
environment-configurable. Rate limits are in-memory and reset on process
restart; use a shared edge limiter if running multiple AI service instances.

## Requirements

- Node.js
- Supabase project URL and anon key in `.env`, copied from `.env.example`
- The service does not need or use a Supabase service-role key

## Run locally

Run these commands from the `server` directory:

```bash
npm ci
npm run dev
```

The server listens on port `5000` by default. Set `PORT` to override it and
`CORS_ORIGINS` to a comma-separated list of exact frontend origins (include
the production site and any allowed preview origins).

## Deployment and security

Set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `CORS_ORIGINS` in the hosting
environment. TTS requests require a valid Supabase session. The service applies
in-memory limits of 120 requests per minute per IP and 30 per minute per user.
For multi-instance or serverless deployments, configure an additional shared
rate limit at the hosting edge; in-memory counters are not shared across
instances and reset on restart.

The Supabase schema and security migration are maintained in the frontend
repository's `database/` directory. Normal data access remains in the browser
using the anon key and RLS.

The generated-audio cache is temporary and may be cleared when the service
restarts.
