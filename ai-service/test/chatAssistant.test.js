import assert from "node:assert/strict";
import test from "node:test";
import { createAiConfig } from "../config.js";
import { createChatAssistant } from "../chatAssistant.js";
import { ProviderRequestError } from "../providers/providerHttp.js";

test("chat falls back from the primary provider to NVIDIA NIM", async () => {
  const config = createAiConfig({
    GEMINI_API_KEY_PRIMARY: "test-google-key",
    NVIDIA_NIM_API_KEY_PRIMARY: "test-nvidia-key",
    AI_PROVIDER_ORDER: "gemini,nvidia_nim",
  });
  let nimRequest;
  const answer = createChatAssistant(config, {
    gemini: async () => {
      throw new ProviderRequestError("PROVIDER_TIMEOUT");
    },
    nvidia_nim: async (request) => {
      nimRequest = request;
      return { text: "A collocation is a natural pairing of words." };
    },
  });

  const result = await answer([
    { role: "user", content: "What is an academic collocation?" },
  ]);
  assert.equal(result.answer, "A collocation is a natural pairing of words.");
  assert.equal(result.provider, "nvidia_nim");
  assert.equal(nimRequest.apiKey, "test-nvidia-key");
  assert.equal(nimRequest.model, config.providers.nvidia_nim.model);
  assert.match(nimRequest.systemPrompt, /SpellyCraft English Assistant/);
});

test("chat retries NVIDIA with its backup key before the next provider", async () => {
  const config = createAiConfig({
    NVIDIA_NIM_API_KEY_PRIMARY: "primary-key",
    NVIDIA_NIM_API_KEY_BACKUP: "backup-key",
    OPENROUTER_API_KEY: "test-openrouter",
    AI_PROVIDER_ORDER: "nvidia_nim,openrouter",
  });
  const received = [];
  const answer = createChatAssistant(config, {
    nvidia_nim: async ({ apiKey, model }) => {
      received.push({ apiKey, model });
      if (apiKey === "primary-key") throw new ProviderRequestError("PROVIDER_TIMEOUT");
      return { text: "A verb describes an action or state." };
    },
    openrouter: async () => {
      throw new Error("OpenRouter must not be used when the backup key succeeds.");
    },
  });

  const result = await answer([
    { role: "user", content: "Explain a verb in grammar." },
  ]);
  assert.deepEqual(received, [
    { apiKey: "primary-key", model: config.providers.nvidia_nim.model },
    { apiKey: "backup-key", model: config.providers.nvidia_nim.model },
  ]);
  assert.equal(result.provider, "nvidia_nim");
});

test("chat rejects out-of-scope requests before calling a provider", async () => {
  const config = createAiConfig({
    GEMINI_API_KEY: "test-google-key",
    AI_PROVIDER_ORDER: "gemini",
  });
  let providerCalled = false;
  const answer = createChatAssistant(config, {
    gemini: async () => {
      providerCalled = true;
      return { text: "not expected" };
    },
  });

  await assert.rejects(
    answer([{ role: "user", content: "Write a travel itinerary." }]),
    (error) => error.code === "CHAT_TOPIC_NOT_SUPPORTED",
  );
  assert.equal(providerCalled, false);
});

test("chat accepts a short follow-up only when prior user context is in scope", async () => {
  const config = createAiConfig({
    GEMINI_API_KEY_PRIMARY: "test-google-key",
    AI_PROVIDER_ORDER: "gemini",
  });
  const answer = createChatAssistant(config, {
    gemini: async () => ({ text: "For example, 'make a decision' is a common collocation." }),
  });

  const supported = await answer([
    { role: "user", content: "What is a collocation?" },
    { role: "assistant", content: "A natural pairing of words." },
    { role: "user", content: "Can you give an example?" },
  ]);
  assert.match(supported.answer, /common collocation/);
  await assert.rejects(
    answer([{ role: "user", content: "Can you give an example?" }]),
    (error) => error.code === "CHAT_TOPIC_NOT_SUPPORTED",
  );
});

test("chat validates message roles, sizes, and the final user turn", async () => {
  const config = createAiConfig({
    GEMINI_API_KEY: "test-google-key",
    AI_PROVIDER_ORDER: "gemini",
  });
  const answer = createChatAssistant(config, {
    gemini: async () => ({ text: "An answer." }),
  });

  await assert.rejects(
    answer([{ role: "assistant", content: "Explain grammar." }]),
    (error) => error.code === "INVALID_CHAT_REQUEST",
  );
  await assert.rejects(
    answer([{ role: "user", content: "g".repeat(501) }]),
    (error) => error.code === "INVALID_CHAT_REQUEST",
  );
});

test("chat supports native-language translation and IELTS reading passage context requests", async () => {
  const config = createAiConfig({
    GEMINI_API_KEY_PRIMARY: "test-google-key",
    AI_PROVIDER_ORDER: "gemini",
  });
  let receivedSystemPrompt = "";
  const answer = createChatAssistant(config, {
    gemini: async ({ systemPrompt }) => {
      receivedSystemPrompt = systemPrompt;
      return { text: "Translation: অন্তর্নিহিত\n---\nMeaning: Suggested though not directly expressed.\n---\nExample: Implicit memory guides daily habits." };
    },
  });

  const result = await answer([
    {
      role: "user",
      content:
        'Translate the English vocabulary word "implicit" into Bangla (context: "In psychology and neuroscience, implicit memory is long-term.").',
    },
  ]);
  assert.match(result.answer, /অন্তর্নিহিত/);
  assert.match(receivedSystemPrompt, /Translation:/);

  const ieltsResult = await answer([
    { role: "user", content: "How can I improve my IELTS reading speed in Skills Lab?" },
  ]);
  assert.ok(ieltsResult.answer.length > 0);
});
