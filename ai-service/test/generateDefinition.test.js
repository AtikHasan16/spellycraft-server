import assert from "node:assert/strict";
import test from "node:test";
import { createAiConfig } from "../config.js";
import {
  AiGenerationError,
  createGenerationService,
} from "../generateDefinition.js";
import {
  ProviderRequestError,
  providerHttpErrorCode,
} from "../providers/providerHttp.js";

function configFor(overrides = {}) {
  return createAiConfig({
    NVIDIA_NIM_API_KEY_PRIMARY: "test-nvidia-nim",
    OPENROUTER_API_KEY: "test-openrouter",
    MISTRAL_API_KEY: "test-mistral",
    AI_MAX_DEFINITION_WORDS: "30",
    ...overrides,
  });
}

test("NVIDIA NIM can be selected as the primary configured provider", async () => {
  const config = configFor({
    AI_PROVIDER_ORDER: "nvidia_nim,openrouter",
  });
  let openRouterCalled = false;
  const generate = createGenerationService(config, {
    nvidia_nim: async ({ apiKey, model }) => {
      assert.equal(apiKey, "test-nvidia-nim");
      assert.equal(model, "nvidia/nemotron-3-ultra-550b-a55b");
      return {
        text: '{"meaning":"सफल"}',
        usage: { inputTokens: 10, outputTokens: 3 },
      };
    },
    openrouter: async () => {
      openRouterCalled = true;
      throw new Error("NVIDIA NIM should have succeeded first.");
    },
  });

  const result = await generate("successful", "meaning", "hi");
  assert.equal(result.provider, "nvidia_nim");
  assert.equal(result.meaning, "सफल");
  assert.equal(openRouterCalled, false);
});

test("NVIDIA primary key falls back to backup key using the same model", async () => {
  const config = configFor({
    AI_PROVIDER_ORDER: "nvidia_nim,openrouter",
    NVIDIA_NIM_API_KEY_PRIMARY: "primary-key",
    NVIDIA_NIM_API_KEY_BACKUP: "backup-key",
  });
  const receivedKeys = [];
  const generate = createGenerationService(config, {
    nvidia_nim: async ({ apiKey, model }) => {
      receivedKeys.push(apiKey);
      assert.equal(model, "nvidia/nemotron-3-ultra-550b-a55b");
      if (apiKey === "primary-key") {
        throw new ProviderRequestError("PROVIDER_TIMEOUT");
      }
      return { text: '{"meaning":"सफल"}', usage: {} };
    },
  });

  const result = await generate("successful", "meaning", "hi");
  assert.deepEqual(receivedKeys, ["primary-key", "backup-key"]);
  assert.equal(result.meaning, "सफल");
  assert.deepEqual(
    result.attempts.map(({ provider, status, error_code }) => ({
      provider,
      status,
      error_code,
    })),
    [
      { provider: "nvidia_nim", status: "error", error_code: "PROVIDER_TIMEOUT" },
      { provider: "nvidia_nim", status: "success", error_code: null },
    ],
  );
});

test("AI request defaults are 30 per minute and 300 per day", () => {
  const config = createAiConfig({});
  assert.equal(config.userRequestsPerMinute, 30);
  assert.equal(config.userRequestsPerDay, 300);
  assert.deepEqual(config.providerOrder.slice(0, 2), ["gemini", "nvidia_nim"]);
});

test("NVIDIA NIM gets a bounded completion budget and timeout", async () => {
  const config = configFor({ AI_PROVIDER_ORDER: "nvidia_nim" });
  let received;
  const generate = createGenerationService(config, {
    nvidia_nim: async (request) => {
      received = request;
      return {
        text: '{"definition":"A concise explanation of a word."}',
        usage: {},
      };
    },
  });

  await generate("word", "definition", "en");
  assert.equal(received.maxOutputTokens, 8192);
  assert.equal(received.timeoutMs, 30000);
});

test("meaning generation falls back and keeps the translation to one word", async () => {
  const config = configFor();
  const generate = createGenerationService(config, {
    openrouter: async () => {
      throw new ProviderRequestError("PROVIDER_RATE_LIMITED");
    },
    mistral: async () => ({
      text: JSON.stringify({
        meaning: "berhasil mencapai tujuan",
      }),
      usage: { inputTokens: 18, outputTokens: 22, totalTokens: 40 },
    }),
  });

  const result = await generate("achieve", "meaning", "id");
  assert.equal(result.provider, "mistral");
  assert.equal(result.meaning, "berhasil");
  assert.equal(result.definition, null);
  assert.equal(result.usage.totalTokens, 40);
  assert.deepEqual(
    result.attempts.map(({ provider, status, error_code }) => ({
      provider,
      status,
      error_code,
    })),
    [
      {
        provider: "openrouter",
        status: "error",
        error_code: "PROVIDER_RATE_LIMITED",
      },
      { provider: "mistral", status: "success", error_code: null },
    ],
  );
});

test("limits returned English definitions to the configured maximum word count", async () => {
  const config = configFor({
    AI_MAX_DEFINITION_WORDS: "5",
    AI_PROVIDER_ORDER: "openrouter",
  });
  const generate = createGenerationService(config, {
    openrouter: async ({ prompt }) => {
      assert.match(prompt, /no more than 5 words/);
      return {
        text: JSON.stringify({
          definition: "A long definition containing more than five total words.",
        }),
        usage: {},
      };
    },
  });

  const result = await generate("word", "definition", "en");
  assert.equal(result.meaning, null);
  assert.equal(result.definition, "A long definition containing more");
  assert.equal(result.usage.totalTokens, null);
});

test("uses a fallback provider when model output is malformed", async () => {
  const config = configFor();
  const generate = createGenerationService(config, {
    openrouter: async () => ({
      text: "not JSON",
      usage: { inputTokens: 4, outputTokens: 3 },
    }),
    mistral: async () => ({
      text: '{"meaning":"meaning","definition":"A concise explanation of this vocabulary word."}',
      usage: { inputTokens: 5, outputTokens: 8 },
    }),
  });

  const result = await generate("example", "definition", "en");
  assert.equal(result.provider, "mistral");
  assert.equal(result.attempts[0].error_code, "INVALID_MODEL_OUTPUT");
  assert.equal(result.attempts[0].total_tokens, 7);
});

test("fails explicitly when no provider is configured", async () => {
  const config = configFor({
    OPENROUTER_API_KEY: "",
    MISTRAL_API_KEY: "",
    AI_PROVIDER_ORDER: "openrouter,mistral",
  });
  const generate = createGenerationService(config, {});

  await assert.rejects(
    generate("word", "definition", "en"),
    (error) =>
      error instanceof AiGenerationError &&
      error.code === "NO_PROVIDER_CONFIGURED" &&
      error.attempts.length === 0,
  );
});

test("rejects malformed generation output and falls back without exposing provider details", async () => {
  const config = configFor({ AI_PROVIDER_ORDER: "openrouter" });
  const generate = createGenerationService(config, {
    openrouter: async () => ({
      text: '{"meaning":"","definition":""}',
      usage: {},
    }),
  });

  await assert.rejects(
    generate("word", "definition", "en"),
    (error) =>
      error instanceof AiGenerationError &&
      error.code === "ALL_PROVIDERS_FAILED" &&
      error.attempts[0].error_code === "INVALID_MODEL_OUTPUT",
  );
});

test("classifies rejected provider HTTP responses without retaining response details", () => {
  assert.equal(providerHttpErrorCode(400), "PROVIDER_HTTP_400");
  assert.equal(providerHttpErrorCode(401), "PROVIDER_HTTP_401");
  assert.equal(providerHttpErrorCode(403), "PROVIDER_HTTP_403");
  assert.equal(providerHttpErrorCode(404), "PROVIDER_HTTP_404");
  assert.equal(providerHttpErrorCode(429), "PROVIDER_RATE_LIMITED");
  assert.equal(providerHttpErrorCode(503), "PROVIDER_UNAVAILABLE");
});
