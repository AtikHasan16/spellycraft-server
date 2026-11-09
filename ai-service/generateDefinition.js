import { LANGUAGE_NAMES, PROVIDER_NAMES } from "./config.js";
import { ProviderRequestError } from "./providers/providerHttp.js";

export class AiGenerationError extends Error {
  constructor(code, attempts) {
    super(code);
    this.name = "AiGenerationError";
    this.code = code;
    this.attempts = attempts;
  }
}

function normalizeText(value, maxWords, maxLength) {
  if (typeof value !== "string") return "";
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return clean.split(" ").slice(0, maxWords).join(" ").slice(0, maxLength).trim();
}

function parseGeneratedText(text, config, generationType) {
  const withoutFence = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = withoutFence.indexOf("{");
  const end = withoutFence.lastIndexOf("}");
  if (start < 0 || end <= start) {
    throw new ProviderRequestError("INVALID_MODEL_OUTPUT");
  }

  let parsed;
  try {
    parsed = JSON.parse(withoutFence.slice(start, end + 1));
  } catch {
    throw new ProviderRequestError("INVALID_MODEL_OUTPUT");
  }

  const meaning = generationType === "meaning"
    ? normalizeText(parsed.meaning, config.maxMeaningWords, 300)
    : null;
  const definition = generationType === "definition"
    ? normalizeText(parsed.definition, config.maxDefinitionWords, 400)
    : null;
  if ((generationType === "meaning" && !meaning) ||
      (generationType === "definition" && !definition)) {
    throw new ProviderRequestError("INVALID_MODEL_OUTPUT");
  }
  return { meaning, definition };
}

function normalizeTokenCount(value) {
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function normalizeUsage(usage = {}) {
  const inputTokens = normalizeTokenCount(usage.inputTokens);
  const outputTokens = normalizeTokenCount(usage.outputTokens);
  const reportedTotal = normalizeTokenCount(usage.totalTokens);
  return {
    inputTokens,
    outputTokens,
    totalTokens:
      reportedTotal ??
      (inputTokens !== null && outputTokens !== null
        ? inputTokens + outputTokens
        : null),
  };
}

function makePrompt(config, word, generationType, languageCode) {
  const template = generationType === "meaning"
    ? config.meaningPromptTemplate
    : config.definitionPromptTemplate;
  return template
    .replaceAll("{word}", word)
    .replaceAll("{language}", LANGUAGE_NAMES[languageCode])
    .replaceAll("{definitionMaxWords}", String(config.maxDefinitionWords));
}

export function createGenerationService(config, providerClients) {
  return async function generateContent(word, generationType, languageCode) {
    if (!["meaning", "definition"].includes(generationType)) {
      throw new AiGenerationError("INVALID_GENERATION_TYPE", []);
    }
    const availableProviders = config.providerOrder.filter(
      (provider) =>
        PROVIDER_NAMES.includes(provider) &&
        config.providers[provider]?.apiKey &&
        typeof providerClients[provider] === "function",
    );
    if (availableProviders.length === 0) {
      throw new AiGenerationError("NO_PROVIDER_CONFIGURED", []);
    }

    const prompt = makePrompt(config, word, generationType, languageCode);
    const requestedOutputTokens = generationType === "meaning"
      ? config.maxMeaningTokens
      : config.maxDefinitionTokens;
    const attempts = [];

    for (const provider of availableProviders) {
      const { apiKey, apiKeys, model } = config.providers[provider];
      const providerKeys = apiKeys?.length ? apiKeys : [apiKey];
      for (const apiKey of providerKeys) {
        if (!apiKey) continue;
        const maxOutputTokens = provider === "nvidia_nim"
          ? config.nvidiaNimMaxOutputTokens
          : requestedOutputTokens;
        let response;
        try {
          response = await providerClients[provider]({
            apiKey,
            model,
            prompt,
            maxOutputTokens,
            temperature: config.temperature,
            timeoutMs: provider === "nvidia_nim"
              ? config.nvidiaNimTimeoutMs
              : config.timeoutMs,
          });
        } catch (error) {
          const code = error instanceof ProviderRequestError
            ? error.code
            : "PROVIDER_UNAVAILABLE";
          attempts.push({
            provider,
            model,
            input_tokens: null,
            output_tokens: null,
            total_tokens: null,
            status: "error",
            error_code: code,
          });
          continue;
        }

        const usage = normalizeUsage(response.usage);
        try {
          const generated = parseGeneratedText(response.text, config, generationType);
          attempts.push({
            provider,
            model,
            input_tokens: usage.inputTokens,
            output_tokens: usage.outputTokens,
            total_tokens: usage.totalTokens,
            status: "success",
            error_code: null,
          });
          return { ...generated, provider, model, usage, attempts };
        } catch (error) {
          const code = error instanceof ProviderRequestError
            ? error.code
            : "INVALID_MODEL_OUTPUT";
          attempts.push({
            provider,
            model,
            input_tokens: usage.inputTokens,
            output_tokens: usage.outputTokens,
            total_tokens: usage.totalTokens,
            status: "error",
            error_code: code,
          });
        }
      }
    }

    throw new AiGenerationError("ALL_PROVIDERS_FAILED", attempts);
  };
}
