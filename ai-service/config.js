const LANGUAGE_NAMES = Object.freeze({
  en: "English",
  bn: "Bangla",
  zh: "Mandarin Chinese",
  hi: "Hindi",
  es: "Spanish",
  ar: "Modern Standard Arabic",
  fr: "French",
  pt: "Portuguese",
  id: "Indonesian",
  ur: "Urdu",
});

const PROVIDER_NAMES = Object.freeze([
  "gemini",
  "nvidia_nim",
  "openrouter",
  "mistral",
  "groq",
]);

function positiveInteger(value, fallback, maximum) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, maximum);
}

function boundedNumber(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

export function createAiConfig(env = process.env) {
  const configuredOrder = (
    env.AI_PROVIDER_ORDER || "gemini,nvidia_nim,openrouter,mistral,groq"
  )
    .split(",")
    .map((provider) => provider.trim().toLowerCase())
    .filter(
      (provider, index, values) =>
        PROVIDER_NAMES.includes(provider) && values.indexOf(provider) === index,
    );
  const signingSecret = (env.AI_BACKEND_SIGNING_SECRET || "").trim();

  if (signingSecret && !/^[0-9a-f]{64}$/i.test(signingSecret)) {
    throw new Error("AI_BACKEND_SIGNING_SECRET must be a 32-byte hexadecimal secret.");
  }

  return {
    port: positiveInteger(env.AI_PORT, 5100, 65535),
    supabaseUrl: env.SUPABASE_URL || "",
    supabaseAnonKey: env.SUPABASE_ANON_KEY || env.SUPABASE_KEY || "",
    signingSecret,
    origins: (env.AI_CORS_ORIGINS || env.CORS_ORIGINS || "http://localhost:5173")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    providerOrder: configuredOrder,
    providers: {
      nvidia_nim: {
        apiKeys: [
          ...new Set(
            [
              env.NVIDIA_NIM_API_KEY_PRIMARY || "",
              env.NVIDIA_NIM_API_KEY_BACKUP || "",
            ].filter(Boolean),
          ),
        ],
        apiKey: env.NVIDIA_NIM_API_KEY_PRIMARY || env.NVIDIA_NIM_API_KEY_BACKUP || "",
        model: env.NVIDIA_NIM_MODEL || "nvidia/nemotron-3-ultra-550b-a55b",
      },
      openrouter: {
        apiKey: env.OPENROUTER_API_KEY || "",
        model: env.OPENROUTER_MODEL || "google/gemini-3.5-flash-lite",
      },
      mistral: {
        apiKey: env.MISTRAL_API_KEY || "",
        model: env.MISTRAL_MODEL || "mistral-small-latest",
      },
      gemini: {
        apiKey: env.GEMINI_API_KEY_PRIMARY || env.GEMINI_API_KEY_BACKUP || "",
        model: env.GEMINI_MODEL || "gemini-3.5-flash-lite",
      },
      groq: {
        apiKey: env.GROQ_API_KEY || "",
        model: env.GROQ_MODEL || "llama-3.3-70b-versatile",
      },
    },
    meaningPromptTemplate:
      env.AI_MEANING_PROMPT_TEMPLATE ||
      'Translate the English vocabulary word "{word}" into {language}. Return only a JSON object with one string field "meaning" containing a single-word translation. Do not add markdown.',
    definitionPromptTemplate:
      env.AI_DEFINITION_PROMPT_TEMPLATE ||
      'Write a concise, accurate English definition for the vocabulary word "{word}" in no more than {definitionMaxWords} words. Return only a JSON object with one string field "definition". Do not add markdown.',
    maxMeaningTokens: positiveInteger(env.AI_MEANING_MAX_OUTPUT_TOKENS, 32, 128),
    nvidiaNimMaxOutputTokens: positiveInteger(
      env.NVIDIA_NIM_MAX_OUTPUT_TOKENS,
      8192,
      8192,
    ),
    maxDefinitionTokens: positiveInteger(env.AI_DEFINITION_MAX_OUTPUT_TOKENS, 180, 1000),
    maxMeaningWords: 1,
    maxDefinitionWords: positiveInteger(env.AI_MAX_DEFINITION_WORDS, 30, 30),
    maxChatTokens: positiveInteger(env.AI_CHAT_MAX_OUTPUT_TOKENS, 600, 1000),
    timeoutMs: positiveInteger(env.AI_REQUEST_TIMEOUT_MS, 12000, 30000),
    nvidiaNimTimeoutMs: positiveInteger(env.NVIDIA_NIM_TIMEOUT_MS, 30000, 60000),
    temperature: boundedNumber(env.AI_TEMPERATURE, 0.2, 0, 2),
    userRequestsPerMinute: positiveInteger(env.AI_USER_REQUESTS_PER_MINUTE, 30, 60),
    userRequestsPerDay: positiveInteger(env.AI_USER_DAILY_REQUESTS, 300, 1000),
    ipRequestsPerMinute: positiveInteger(env.AI_IP_REQUESTS_PER_MINUTE, 30, 300),
  };
}

export { LANGUAGE_NAMES, PROVIDER_NAMES };
