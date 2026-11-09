import assert from "node:assert/strict";
import test from "node:test";
import {
  AiServiceConfigurationError,
  createAiServiceApp,
} from "../index.js";

const validEnvironment = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "public-anon-key",
  AI_BACKEND_SIGNING_SECRET: "a".repeat(64),
  NVIDIA_NIM_API_KEY_PRIMARY: "test-provider-key",
};

async function withServer(app, run) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

test("AI service reports required Render settings without exposing values", () => {
  assert.throws(
    () => createAiServiceApp({ env: {} }),
    (error) => {
      assert.ok(error instanceof AiServiceConfigurationError);
      assert.deepEqual(error.missingSettings, [
        "SUPABASE_URL",
        "SUPABASE_ANON_KEY",
        "AI_BACKEND_SIGNING_SECRET",
      ]);
      return true;
    },
  );
  assert.throws(
    () => createAiServiceApp({
      env: {
        SUPABASE_URL: validEnvironment.SUPABASE_URL,
        SUPABASE_ANON_KEY: validEnvironment.SUPABASE_ANON_KEY,
        AI_BACKEND_SIGNING_SECRET: validEnvironment.AI_BACKEND_SIGNING_SECRET,
      },
    }),
    (error) => {
      assert.deepEqual(error.missingSettings, [
        "an API key for a provider in AI_PROVIDER_ORDER",
      ]);
      return true;
    },
  );
});

test("configured AI service exposes its authenticated route", async () => {
  const app = createAiServiceApp({
    env: validEnvironment,
    clientFactory: () => ({
      auth: {
        async getUser() {
          return { data: { user: null }, error: new Error("invalid token") };
        },
      },
    }),
  });

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ai/meaning`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        vocabularyId: "b3f3268b-f4c4-47b2-98ea-94c9b963b808",
        languageCode: "hi",
      }),
    });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, "AUTHENTICATION_REQUIRED");
  });
});
