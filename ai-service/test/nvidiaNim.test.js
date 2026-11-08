import assert from "node:assert/strict";
import test from "node:test";
import { generateWithNvidiaNim } from "../providers/nvidiaNim.js";

test("NVIDIA NIM uses its OpenAI-compatible chat completion request", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl;
  let requestOptions;
  globalThis.fetch = async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return {
      ok: true,
      async json() {
        return {
          choices: [{
            message: {
              content: '{"meaning":"सफल"}',
              reasoning_content: "A brief internal reasoning trace.",
            },
          }],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 12,
            total_tokens: 22,
          },
        };
      },
    };
  };

  try {
    const result = await generateWithNvidiaNim({
      apiKey: "test-nvidia-key",
      model: "nvidia/nemotron-3-ultra-550b-a55b",
      prompt: 'Return JSON for the word "successful".',
      maxOutputTokens: 8192,
      temperature: 0.2,
      timeoutMs: 30000,
    });

    assert.equal(requestUrl, "https://integrate.api.nvidia.com/v1/chat/completions");
    assert.equal(requestOptions.headers.Authorization, "Bearer test-nvidia-key");
    assert.deepEqual(JSON.parse(requestOptions.body), {
      model: "nvidia/nemotron-3-ultra-550b-a55b",
      messages: [{
        role: "user",
        content: 'Return JSON for the word "successful".',
      }],
      max_tokens: 8192,
      temperature: 0.2,
      top_p: 0.95,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    });
    assert.equal(result.text, '{"meaning":"सफल"}');
    assert.deepEqual(result.usage, {
      inputTokens: 10,
      outputTokens: 12,
      totalTokens: 22,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
