import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createAiApp } from "../app.js";
import { createAiConfig } from "../config.js";

const USER_ID = "c871891d-47f3-4f4a-ae80-5a0d396c7c40";
const VOCABULARY_ID = "b3f3268b-f4c4-47b2-98ea-94c9b963b808";

function createTestApp({
  vocabulary,
  generateContent,
  answerHelpRequest,
  rpcResult = true,
  dailyLimit = 30,
}) {
  const rpcCalls = [];
  const supabase = {
    auth: {
      async getUser(token) {
        return token === "valid-token"
          ? { data: { user: { id: USER_ID } }, error: null }
          : { data: { user: null }, error: new Error("invalid token") };
      },
    },
  };
  const userSupabaseFactory = () => ({
    from() {
      const query = {
        select() { return query; },
        eq() { return query; },
        async maybeSingle() { return { data: vocabulary, error: null }; },
      };
      return query;
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      return { data: rpcResult, error: null };
    },
  });
  const config = createAiConfig({
    AI_BACKEND_SIGNING_SECRET: "a".repeat(64),
    AI_USER_REQUESTS_PER_MINUTE: "5",
    AI_USER_DAILY_REQUESTS: String(dailyLimit),
  });

  return {
    app: createAiApp({
      config,
      supabase,
      generateContent,
      answerHelpRequest,
      userSupabaseFactory,
    }),
    rpcCalls,
  };
}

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

test("meaning endpoint requires a valid Supabase bearer token", async () => {
  const { app } = createTestApp({ vocabulary: null, generateContent: async () => null });
  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ai/meaning`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vocabularyId: VOCABULARY_ID, languageCode: "hi" }),
    });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, "AUTHENTICATION_REQUIRED");
  });
});

test("chat endpoint requires authentication and responds to supported help questions", async () => {
  let receivedMessages;
  const { app } = createTestApp({
    vocabulary: null,
    generateContent: async () => null,
    answerHelpRequest: async (messages) => {
      receivedMessages = messages;
      return { answer: "A verb describes an action or state." };
    },
  });
  await withServer(app, async (baseUrl) => {
    const unauthorized = await fetch(`${baseUrl}/api/ai/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: "Explain verbs in grammar." }],
      }),
    });
    assert.equal(unauthorized.status, 401);

    const response = await fetch(`${baseUrl}/api/ai/chat`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [{ role: "user", content: "Explain verbs in grammar." }],
      }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      success: true,
      answer: "A verb describes an action or state.",
    });
    assert.equal(receivedMessages[0].role, "user");
  });
});

test("chat endpoint returns a scope refusal for unsupported requests", async () => {
  const { app } = createTestApp({
    vocabulary: null,
    generateContent: async () => null,
    answerHelpRequest: async () => {
      const error = new Error("unsupported");
      error.code = "CHAT_TOPIC_NOT_SUPPORTED";
      throw error;
    },
  });
  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ai/chat`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [{ role: "user", content: "Write me a travel itinerary." }],
      }),
    });
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error, "CHAT_TOPIC_NOT_SUPPORTED");
  });
});

test("chat has its own daily request quota", async () => {
  let generationCount = 0;
  const { app } = createTestApp({
    vocabulary: null,
    generateContent: async () => null,
    dailyLimit: 1,
    answerHelpRequest: async () => {
      generationCount += 1;
      return { answer: "A noun names a person, place, thing, or idea." };
    },
  });
  await withServer(app, async (baseUrl) => {
    const request = () => fetch(`${baseUrl}/api/ai/chat`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [{ role: "user", content: "What is a noun in grammar?" }],
      }),
    });

    assert.equal((await request()).status, 200);
    const limited = await request();
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).error, "AI_DAILY_LIMIT_EXCEEDED");
    assert.equal(generationCount, 1);
  });
});

test("meaning endpoint validates identifiers and reuses a saved translation", async () => {
  const { app } = createTestApp({
    vocabulary: {
      id: VOCABULARY_ID,
      word: "abundant",
      definition: "Existing English definition.",
      hindi_meaning: "प्रचुर",
    },
    generateContent: async () => {
      throw new Error("Cached vocabulary should not invoke a provider.");
    },
  });
  await withServer(app, async (baseUrl) => {
    const invalid = await fetch(`${baseUrl}/api/ai/meaning`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ vocabularyId: "not-a-uuid", languageCode: "hi" }),
    });
    assert.equal(invalid.status, 400);

    const cached = await fetch(`${baseUrl}/api/ai/meaning`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ vocabularyId: VOCABULARY_ID, languageCode: "hi" }),
    });
    assert.equal(cached.status, 200);
    assert.deepEqual(await cached.json(), {
      success: true,
      cached: true,
      languageCode: "hi",
      meaning: "प्रचुर",
      definition: null,
    });
  });
});

test("meaning generation stores only the requested translation", async () => {
  const { app, rpcCalls } = createTestApp({
    vocabulary: {
      id: VOCABULARY_ID,
      word: "abundant",
      definition: null,
      bangla_meaning: "প্রচুর",
      hindi_meaning: null,
    },
    generateContent: async (word, generationType, languageCode) => {
      assert.equal(word, "abundant");
      assert.equal(generationType, "meaning");
      assert.equal(languageCode, "hi");
      return {
        meaning: "प्रचुर",
        definition: null,
        attempts: [{
          provider: "openrouter",
          model: "test-model",
          input_tokens: 10,
          output_tokens: 12,
          total_tokens: 22,
          status: "success",
          error_code: null,
        }],
      };
    },
  });
  await withServer(app, async (baseUrl) => {
    const request = () =>
      fetch(`${baseUrl}/api/ai/meaning`, {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ vocabularyId: VOCABULARY_ID, languageCode: "hi" }),
      });
    const response = await request();
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual({ ...body, requestId: undefined }, {
      success: true,
      cached: false,
      requestId: undefined,
      languageCode: "hi",
      meaning: "प्रचुर",
      definition: null,
    });
    assert.match(body.requestId, /^[\da-f-]{36}$/i);

    assert.equal(rpcCalls.length, 1);
    assert.equal(rpcCalls[0].name, "persist_ai_vocabulary_generation");
    const persisted = JSON.parse(rpcCalls[0].args.p_payload);
    assert.equal(persisted.user_id, USER_ID);
    assert.equal(persisted.vocabulary_id, VOCABULARY_ID);
    assert.equal(persisted.generation_type, "meaning");
    assert.equal(persisted.generated, true);
    assert.equal("word" in persisted, false);
    const expectedSignature = createHmac("sha256", Buffer.from("a".repeat(64), "hex"))
      .update(rpcCalls[0].args.p_payload, "utf8")
      .digest("hex");
    assert.equal(rpcCalls[0].args.p_signature, expectedSignature);
  });
});

test("definition generation stores only the English definition", async () => {
  const { app, rpcCalls } = createTestApp({
    vocabulary: {
      id: VOCABULARY_ID,
      word: "abundant",
      definition: null,
      hindi_meaning: "प्रचुर",
    },
    generateContent: async (word, generationType, languageCode) => {
      assert.equal(word, "abundant");
      assert.equal(generationType, "definition");
      assert.equal(languageCode, "en");
      return {
        meaning: null,
        definition: "Existing in large quantities and readily available for use.",
        attempts: [{
          provider: "openrouter",
          model: "test-model",
          input_tokens: 10,
          output_tokens: 12,
          total_tokens: 22,
          status: "success",
          error_code: null,
        }],
      };
    },
  });
  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/ai/definition`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ vocabularyId: VOCABULARY_ID }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.languageCode, "en");
    assert.equal(body.meaning, null);
    assert.match(body.definition, /large quantities/);

    const persisted = JSON.parse(rpcCalls[0].args.p_payload);
    assert.equal(persisted.generation_type, "definition");
    assert.equal(persisted.language_code, "en");
    assert.equal(persisted.meaning, null);
  });
});

test("definition endpoint enforces the configured daily user limit", async () => {
  const { app } = createTestApp({
    dailyLimit: 1,
    vocabulary: {
      id: VOCABULARY_ID,
      word: "abundant",
      definition: "Existing English definition.",
      hindi_meaning: "प्रचुर",
    },
    generateContent: async () => {
      throw new Error("The daily limit should block before generation.");
    },
  });
  await withServer(app, async (baseUrl) => {
    const request = () => fetch(`${baseUrl}/api/ai/definition`, {
      method: "POST",
      headers: {
        Authorization: "Bearer valid-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ vocabularyId: VOCABULARY_ID }),
    });
    assert.equal((await request()).status, 200);
    const response = await request();
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error, "AI_DAILY_LIMIT_EXCEEDED");
  });
});

test("AI usage analytics bypasses conditional caching and returns a fresh response", async () => {
  const { app } = createTestApp({
    vocabulary: null,
    generateContent: async () => null,
  });
  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/admin/ai-usage`, {
      headers: {
        Authorization: "Bearer valid-token",
        "If-None-Match": "*",
      },
    });

    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await response.json(), {
      success: true,
      data: true,
    });
  });
});
