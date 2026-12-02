import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { createClient } from "@supabase/supabase-js";
import { LANGUAGE_NAMES } from "./config.js";
import { AiGenerationError } from "./generateDefinition.js";
import { persistGeneration } from "./persistGeneration.js";

const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const VOCABULARY_WORD_PATTERN =
  /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} '’.,/()-]{0,119}$/u;
const MAX_USAGE_LOG_ROWS = 4;

function createUserSupabase(config, accessToken) {
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  });
}

function createAuthMiddleware(supabase) {
  return async function requireAuth(req, res, next) {
    const match = (req.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({
        success: false,
        error: "AUTHENTICATION_REQUIRED",
      });
    }

    try {
      const { data, error } = await supabase.auth.getUser(match[1]);
      if (error || !data?.user) {
        return res.status(401).json({
          success: false,
          error: "INVALID_SESSION",
        });
      }
      req.authUser = data.user;
      req.accessToken = match[1];
      return next();
    } catch {
      return res.status(503).json({
        success: false,
        error: "AUTHENTICATION_UNAVAILABLE",
      });
    }
  };
}

function createAiUserLimiter(config) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: config.userRequestsPerMinute,
    keyGenerator: (req) => req.authUser.id,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) =>
      res.status(429).json({
        success: false,
        error: "AI_RATE_LIMIT_EXCEEDED",
        message: "Please wait before making another AI request.",
      }),
  });
}

function createAiDailyLimiter(config) {
  return rateLimit({
    windowMs: 24 * 60 * 60 * 1000,
    limit: config.userRequestsPerDay,
    keyGenerator: (req) => req.authUser.id,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) =>
      res.status(429).json({
        success: false,
        error: "AI_DAILY_LIMIT_EXCEEDED",
        message: "Your daily AI request limit has been reached.",
      }),
  });
}

function createAiIpLimiter(config) {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: config.ipRequestsPerMinute,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) =>
      res.status(429).json({
        success: false,
        error: "AI_IP_RATE_LIMIT_EXCEEDED",
      }),
  });
}

export function createAiApp({
  config,
  supabase,
  generateContent,
  answerHelpRequest,
  userSupabaseFactory = createUserSupabase,
}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    if (process.env.NODE_ENV === "production") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });
  app.use(
    cors({
      origin(origin, callback) {
        callback(null, !origin || config.origins.includes(origin));
      },
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Authorization", "Content-Type"],
      credentials: false,
    }),
  );
  app.use(express.json({ limit: "8kb", strict: true }));
  app.get("/health", (_req, res) =>
    res.json({ success: true, service: "ai", status: "healthy" }),
  );

  const requireAuth = createAuthMiddleware(supabase);
  const userLimiter = createAiUserLimiter(config);
  const dailyLimiter = createAiDailyLimiter(config);
  const chatUserLimiter = createAiUserLimiter(config);
  const chatDailyLimiter = createAiDailyLimiter(config);
  const ipLimiter = createAiIpLimiter(config);
  const chatIpLimiter = createAiIpLimiter(config);

  const meaningColumns = {
    zh: "chinese_meaning",
    hi: "hindi_meaning",
    es: "spanish_meaning",
    ar: "arabic_meaning",
    fr: "french_meaning",
    pt: "portuguese_meaning",
    id: "indonesian_meaning",
    ur: "urdu_meaning",
  };

  const handleGeneration = (generationType) => async (req, res) => {
    const vocabularyId =
      typeof req.body?.vocabularyId === "string" ? req.body.vocabularyId.trim() : "";
    const languageCode =
      generationType === "definition"
        ? "en"
        : typeof req.body?.languageCode === "string"
        ? req.body.languageCode.trim().toLowerCase()
        : "";
    const validLanguage =
      generationType === "definition" ||
      (Object.hasOwn(meaningColumns, languageCode) &&
        Object.hasOwn(LANGUAGE_NAMES, languageCode));
    if (!UUID_PATTERN.test(vocabularyId) || !validLanguage) {
      return res.status(400).json({
        success: false,
        error: "INVALID_GENERATION_REQUEST",
      });
    }

    const requestId = randomUUID();
    const userSupabase = userSupabaseFactory(config, req.accessToken);
    try {
      const { data: vocabulary, error: vocabularyError } = await userSupabase
        .from("vocabularies")
        .select(
          "id, word, definition, bangla_meaning, chinese_meaning, hindi_meaning, spanish_meaning, arabic_meaning, french_meaning, portuguese_meaning, indonesian_meaning, urdu_meaning",
        )
        .eq("id", vocabularyId)
        .maybeSingle();
      if (vocabularyError) {
        console.error(JSON.stringify({
          requestId,
          code: "VOCABULARY_LOOKUP_FAILED",
        }));
        return res.status(503).json({
          success: false,
          error: "VOCABULARY_LOOKUP_FAILED",
          requestId,
        });
      }
      if (!vocabulary) {
        return res.status(404).json({
          success: false,
          error: "VOCABULARY_NOT_FOUND",
          requestId,
        });
      }
      if (
        typeof vocabulary.word !== "string" ||
        !VOCABULARY_WORD_PATTERN.test(vocabulary.word.trim())
      ) {
        return res.status(422).json({
          success: false,
          error: "VOCABULARY_WORD_INVALID",
          requestId,
        });
      }

      const meaningColumn = meaningColumns[languageCode];
      const cachedValue = generationType === "definition"
        ? vocabulary.definition
        : vocabulary[meaningColumn];
      if (cachedValue) {
        return res.json({
          success: true,
          cached: true,
          languageCode,
          meaning: generationType === "meaning" ? cachedValue : null,
          definition: generationType === "definition" ? cachedValue : null,
        });
      }

      let generated;
      try {
        generated = await generateContent(
          vocabulary.word.trim(),
          generationType,
          languageCode,
        );
      } catch (error) {
        const attempts = error instanceof AiGenerationError ? error.attempts : [];
        await persistGeneration(userSupabase, config.signingSecret, {
          request_id: requestId,
          user_id: req.authUser.id,
          vocabulary_id: vocabulary.id,
          generation_type: generationType,
          language_code: languageCode,
          generated: false,
          attempts,
        });
        const safeCode = error instanceof AiGenerationError
          ? error.code
          : "AI_GENERATION_FAILED";
        return res.status(502).json({
          success: false,
          error: safeCode,
          requestId,
        });
      }

      const persisted = await persistGeneration(userSupabase, config.signingSecret, {
        request_id: requestId,
        user_id: req.authUser.id,
        vocabulary_id: vocabulary.id,
        generation_type: generationType,
        language_code: languageCode,
        meaning: generated.meaning,
        definition: generated.definition,
        generated: true,
        attempts: generated.attempts.slice(0, MAX_USAGE_LOG_ROWS),
      });
      if (!persisted) {
        return res.status(502).json({
          success: false,
          error: "AI_PERSISTENCE_FAILED",
          requestId,
        });
      }

      return res.json({
        success: true,
        cached: false,
        requestId,
        languageCode,
        meaning: generated.meaning,
        definition: generated.definition,
      });
    } catch (error) {
      console.error(JSON.stringify({
        requestId,
        code: error?.code === "AI_PERSISTENCE_FAILED"
          ? "AI_PERSISTENCE_FAILED"
          : "AI_REQUEST_FAILED",
      }));
      return res.status(503).json({
        success: false,
        error: error?.code === "AI_PERSISTENCE_FAILED"
          ? "AI_PERSISTENCE_FAILED"
          : "AI_REQUEST_FAILED",
        requestId,
      });
    }
  };

  app.post(
    "/api/ai/meaning",
    ipLimiter,
    requireAuth,
    userLimiter,
    dailyLimiter,
    handleGeneration("meaning"),
  );
  app.post(
    "/api/ai/definition",
    ipLimiter,
    requireAuth,
    userLimiter,
    dailyLimiter,
    handleGeneration("definition"),
  );

  app.post(
    "/api/ai/chat",
    chatIpLimiter,
    requireAuth,
    chatUserLimiter,
    chatDailyLimiter,
    async (req, res) => {
      if (typeof answerHelpRequest !== "function") {
        return res.status(503).json({
          success: false,
          error: "AI_CHAT_NOT_CONFIGURED",
        });
      }

      try {
        const result = await answerHelpRequest(req.body?.messages);
        return res.json({
          success: true,
          answer: result.answer,
        });
      } catch (error) {
        if (error?.code === "INVALID_CHAT_REQUEST") {
          return res.status(400).json({
            success: false,
            error: "INVALID_CHAT_REQUEST",
          });
        }
        if (error?.code === "CHAT_TOPIC_NOT_SUPPORTED") {
          return res.status(422).json({
            success: false,
            error: "CHAT_TOPIC_NOT_SUPPORTED",
            message:
              "Please ask an English vocabulary, translation, grammar, IELTS reading, or SpellyCraft question.",
          });
        }
        const requestId = randomUUID();
        console.error(JSON.stringify({
          requestId,
          code: error?.code === "NO_PROVIDER_CONFIGURED"
            ? "AI_CHAT_PROVIDER_NOT_CONFIGURED"
            : "AI_CHAT_GENERATION_FAILED",
        }));
        return res.status(502).json({
          success: false,
          error: error?.code === "NO_PROVIDER_CONFIGURED"
            ? "AI_CHAT_PROVIDER_NOT_CONFIGURED"
            : "AI_CHAT_GENERATION_FAILED",
          requestId,
        });
      }
    },
  );

  app.get(
    "/api/admin/ai-usage",
    (_req, res, next) => {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate");
      next();
    },
    requireAuth,
    async (req, res) => {
      try {
        const userSupabase = userSupabaseFactory(config, req.accessToken);
        const { data, error } = await userSupabase.rpc("get_ai_usage_summary");
        if (error) {
          const isForbidden = error.code === "42501";
          return res.status(isForbidden ? 403 : 503).json({
            success: false,
            error: isForbidden ? "ADMIN_ACCESS_REQUIRED" : "AI_ANALYTICS_UNAVAILABLE",
          });
        }
        return res.json({ success: true, data });
      } catch {
        console.error(JSON.stringify({ code: "AI_ANALYTICS_LOOKUP_FAILED" }));
        return res.status(503).json({
          success: false,
          error: "AI_ANALYTICS_UNAVAILABLE",
        });
      }
    },
  );

  app.use((error, _req, res, _next) => {
    if (error?.type === "entity.too.large" || error instanceof SyntaxError) {
      return res.status(400).json({
        success: false,
        error: "INVALID_REQUEST_BODY",
      });
    }
    console.error(JSON.stringify({ code: "AI_UNHANDLED_REQUEST_ERROR" }));
    return res.status(500).json({
      success: false,
      error: "AI_INTERNAL_ERROR",
    });
  });

  return app;
}
