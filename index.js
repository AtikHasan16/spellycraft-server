import dotenv from "dotenv";
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { createClient } from "@supabase/supabase-js";
import { EdgeTTS } from "node-edge-tts";
import { createRequireSupabaseAuth } from "./middleware/requireSupabaseAuth.js";
import {
  AiServiceConfigurationError,
  createAiServiceApp,
} from "./ai-service/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Robustly resolve .env from server dir, current working dir, or project root
const envCandidates = [
  path.resolve(__dirname, ".env"),
  path.resolve(process.cwd(), ".env"),
  path.resolve(__dirname, "../.env"),
  path.resolve(__dirname, "../project-ilmaa/.env"),
];

for (const envPath of envCandidates) {
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath });
  }
}

const port = Number(process.env.PORT) || 5000;
const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const supabaseAnonKey =
  process.env.SUPABASE_ANON_KEY ||
  process.env.SUPABASE_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY;
const configuredOrigins =
  process.env.CORS_ORIGINS ||
  process.env.FRONTEND_URL ||
  process.env.VITE_FRONTEND_URL;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error("SUPABASE_URL and SUPABASE_ANON_KEY must be configured.");
}
if (process.env.NODE_ENV === "production" && !configuredOrigins) {
  throw new Error("CORS_ORIGINS must be configured in production.");
}

const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: { persistSession: false },
});
const requireSupabaseAuth = createRequireSupabaseAuth(supabase);
const allowedOrigins = new Set(
  (configuredOrigins || "http://localhost:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);
const supportedVoices = new Set([
  "en-US-ChristopherNeural",
  "en-US-AvaNeural",
  "en-US-AndrewNeural",
  "en-US-JennyNeural",
  "en-US-GuyNeural",
]);
const audioCacheDir = path.join(os.tmpdir(), "ilmaa_audio_cache");

fs.mkdirSync(audioCacheDir, { recursive: true });

const app = express();
app.set("trust proxy", 1);

// Security Headers Middleware
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

// Request Timeout Protection (Phase 3.3 Reliability - 10s max)
app.use((req, res, next) => {
  if (
    req.path.startsWith("/api/ai/") ||
    req.path === "/api/admin/ai-usage"
  ) {
    return next();
  }
  res.setTimeout(10000, () => {
    if (!res.headersSent) {
      res.status(504).json({
        success: false,
        error: "GATEWAY_TIMEOUT",
        message: "Server processing timed out after 10 seconds.",
      });
    }
  });
  next();
});

// Structured Server Logger & Request ID Middleware (Phase 3.1 Observability)
app.use((req, res, next) => {
  req.id = req.headers["x-request-id"] || crypto.randomUUID();
  res.setHeader("X-Request-Id", req.id);
  const start = Date.now();

  res.on("finish", () => {
    // Suppress noisy healthy heartbeats
    if (req.url === "/health" && res.statusCode === 200) return;

    const logRecord = {
      timestamp: new Date().toISOString(),
      requestId: req.id,
      method: req.method,
      url: req.originalUrl || req.url,
      status: res.statusCode,
      durationMs: Date.now() - start,
      userId: req.authUser?.id || null,
      ip: req.ip,
    };
    console.log(JSON.stringify(logRecord));
  });

  next();
});

app.use(
  cors({
    origin(origin, callback) {
      callback(null, !origin || allowedOrigins.has(origin));
    },
    credentials: false,
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Authorization", "Content-Type", "X-Request-Id"],
  }),
);

const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 200,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
app.use(generalLimiter);

const ttsIpLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, res) =>
    res.status(429).json({
      success: false,
      error: "RATE_LIMIT_EXCEEDED",
      message: "Too many speech requests. Please try again shortly.",
    }),
});

const ttsUserLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  keyGenerator: (req) => req.authUser.id,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, res) =>
    res.status(429).json({
      success: false,
      error: "USER_RATE_LIMIT_EXCEEDED",
      message: "Speech request limit reached. Please try again shortly.",
    }),
});

app.use("/api/tts", ttsIpLimiter);
app.use("/api/ai", express.json({ limit: "2kb", strict: true }));
app.use(express.json({ limit: "4kb" }));

// Basic liveness check
app.get("/health", (_req, res) => {
  res.json({
    success: true,
    status: "healthy",
    uptimeSeconds: Math.floor(process.uptime()),
  });
});

// Deep readiness check verifying Supabase database connectivity without leaking data (Phase 3.1)
app.get("/ready", async (_req, res) => {
  try {
    const { error } = await supabase.from("vocabularies").select("id").limit(1);
    if (error) throw error;
    res.status(200).json({
      success: true,
      status: "ready",
      database: "connected",
      uptimeSeconds: Math.floor(process.uptime()),
    });
  } catch (err) {
    console.error("[Readiness check failed]:", err.message);
    res.status(503).json({
      success: false,
      status: "unavailable",
      database: "unreachable",
    });
  }
});

// Server-side validation schema for TTS requests (Phase 3.2 Security Hardening)
function validateTtsInput(req, res, next) {
  const rawText =
    typeof req.body?.text === "string" ? req.body.text.trim() : "";
  const voice = req.body?.voice || "en-US-ChristopherNeural";

  if (!rawText) {
    return res.status(400).json({
      success: false,
      error: "VALIDATION_ERROR",
      message: "Field 'text' is required and cannot be empty.",
    });
  }
  if (rawText.length > 500) {
    return res.status(400).json({
      success: false,
      error: "VALIDATION_ERROR",
      message: "Field 'text' exceeds maximum length of 500 characters.",
    });
  }
  if (typeof voice !== "string" || !supportedVoices.has(voice)) {
    return res.status(400).json({
      success: false,
      error: "VALIDATION_ERROR",
      message: `Unsupported voice '${voice}'. Supported: ${Array.from(supportedVoices).join(", ")}.`,
    });
  }

  req.cleanTtsInput = { text: rawText, voice };
  next();
}

/**
 * Audio Synthesis Engine:
 * 1. Microsoft Edge Neural TTS (Christopher / Ava / Andrew / Jenny / Guy)
 * 2. Google Translate TTS Fallback
 */
async function synthesizeAudioBuffer(text, voice = "en-US-ChristopherNeural") {
  const cleanText = text.trim();

  // Tier 1: Microsoft Edge Neural TTS
  const tempPath = path.join(
    os.tmpdir(),
    `tts_${Date.now()}_${crypto.randomBytes(4).toString("hex")}.mp3`,
  );
  try {
    const tts = new EdgeTTS({
      voice,
      lang: "en-US",
      outputFormat: "audio-24khz-48kbitrate-mono-mp3",
      rate: "-5%",
      timeout: 5000,
    });
    await tts.ttsPromise(cleanText, tempPath);
    if (fs.existsSync(tempPath) && fs.statSync(tempPath).size > 100) {
      const buf = fs.readFileSync(tempPath);
      return {
        buffer: buf,
        provider: "edge-tts",
      };
    }
  } catch (edgeErr) {
    console.warn("[TTS: EdgeTTS unavailable; falling back]:", edgeErr.message);
  } finally {
    if (fs.existsSync(tempPath)) {
      fs.unlinkSync(tempPath);
    }
  }

  // Tier 2: Google Translate TTS Fallback
  const fallbackUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(cleanText)}&tl=en&client=tw-ob`;
  const fallbackBuffer = await new Promise((resolve, reject) => {
    const upstreamReq = https.get(fallbackUrl, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        return reject(new Error(`Fallback status ${response.statusCode}`));
      }
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve(Buffer.concat(chunks)));
    });
    upstreamReq.setTimeout(6000, () => upstreamReq.destroy(new Error("Fallback timeout")));
    upstreamReq.on("error", reject);
  });

  return {
    buffer: fallbackBuffer,
    provider: "google-fallback",
  };
}

async function handleTts(req, res) {
  const { text: rawText, voice } = req.cleanTtsInput;

  const cacheKey = crypto
    .createHash("sha256")
    .update(`${voice}:${rawText.toLowerCase()}`)
    .digest("hex");
  const cachePath = path.join(audioCacheDir, `${cacheKey}.mp3`);

  if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 100) {
    return res
      .status(200)
      .type("audio/mpeg")
      .set("Cache-Control", "no-store")
      .sendFile(cachePath);
  }

  try {
    const { buffer } = await synthesizeAudioBuffer(rawText, voice);
    fs.writeFileSync(cachePath, buffer);
    return res
      .status(200)
      .type("audio/mpeg")
      .set("Cache-Control", "no-store")
      .send(buffer);
  } catch (error) {
    console.error("[handleTts failed]:", error.message);
    return res.status(502).json({
      success: false,
      message: "Speech generation is temporarily unavailable.",
    });
  }
}

app.post(
  "/api/tts",
  requireSupabaseAuth,
  ttsUserLimiter,
  validateTtsInput,
  (req, res, next) => {
    handleTts(req, res).catch(next);
  },
);

// Audio Caching Controller: Checks DB/Storage, generates via EdgeTTS on miss,
// uploads to Supabase "spelling-audio" bucket, updates DB row, and returns public CDN URL.
async function handleAudioCache(req, res) {
  const paramWordId = req.params?.wordId ? String(req.params.wordId).trim() : null;
  const rawWord = typeof req.body?.word === "string" ? req.body.word.trim() : "";
  const rawVocabId = typeof req.body?.vocabId === "string" ? req.body.vocabId.trim() : "";
  const requestedVoice = req.body?.voice || "en-US-ChristopherNeural";
  const voice = supportedVoices.has(requestedVoice) ? requestedVoice : "en-US-ChristopherNeural";

  const isUuid = (val) =>
    typeof val === "string" &&
    /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(val);

  let targetVocabId = null;
  let wordText = rawWord;

  if (paramWordId) {
    if (isUuid(paramWordId)) {
      targetVocabId = paramWordId;
    } else {
      wordText = wordText || paramWordId;
    }
  }
  if (!targetVocabId && isUuid(rawVocabId)) {
    targetVocabId = rawVocabId;
  }

  // 1. If targetVocabId is provided, query Supabase DB for existing audio_url and word
  if (targetVocabId) {
    try {
      const { data: vocabRow } = await supabase
        .from("vocabularies")
        .select("id, word, audio_url")
        .eq("id", targetVocabId)
        .maybeSingle();

      if (vocabRow?.audio_url) {
        return res.status(200).json({
          success: true,
          audioUrl: vocabRow.audio_url,
          cached: true,
        });
      }
      if (vocabRow?.word && !wordText) {
        wordText = vocabRow.word;
      }
    } catch (err) {
      console.warn("[AudioCache: DB lookup by ID failed]:", err.message);
    }
  }

  // 2. If we have wordText, check if any matching vocabulary row already has a cached audio_url
  if (wordText) {
    try {
      const { data: existingRow } = await supabase
        .from("vocabularies")
        .select("id, audio_url")
        .ilike("word", wordText.toLowerCase())
        .not("audio_url", "is", null)
        .limit(1)
        .maybeSingle();

      if (existingRow?.audio_url) {
        return res.status(200).json({
          success: true,
          audioUrl: existingRow.audio_url,
          cached: true,
        });
      }
      if (!targetVocabId && existingRow?.id) {
        targetVocabId = existingRow.id;
      }
    } catch (err) {
      console.warn("[AudioCache: Word lookup check failed]:", err.message);
    }
  }

  if (!wordText) {
    return res.status(400).json({
      success: false,
      error: "VALIDATION_ERROR",
      message: "Word text or valid vocabulary ID is required.",
    });
  }

  const cleanWord = wordText.trim().toLowerCase();
  const safeName = targetVocabId
    ? `${targetVocabId}.mp3`
    : `${cleanWord.replace(/[^a-z0-9_-]/g, "_")}.mp3`;

  // 3. Synthesize Audio Buffer (Tier 1: EdgeTTS -> Tier 2: Google Fallback)
  let audioBuffer = null;
  let audioProvider = "edge-tts";

  try {
    const synthResult = await synthesizeAudioBuffer(cleanWord, voice);
    audioBuffer = synthResult.buffer;
    audioProvider = synthResult.provider;
  } catch (err) {
    console.error("[AudioCache: Synthesis failed]:", err.message);
    return res.status(502).json({
      success: false,
      message: "Speech synthesis is currently unavailable.",
    });
  }

  // 4. Upload buffer to Supabase Storage bucket "spelling-audio"
  const authHeader = req.get("authorization");
  const storageClient = authHeader
    ? createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: authHeader } },
        auth: { persistSession: false },
      })
    : supabase;

  let publicCdnUrl = null;
  try {
    const { error: uploadError } = await storageClient.storage
      .from("spelling-audio")
      .upload(safeName, audioBuffer, {
        contentType: "audio/mpeg",
        cacheControl: "31536000",
        upsert: true,
      });

    if (uploadError) {
      console.warn("[AudioCache: Storage upload error]:", uploadError.message);
    } else {
      const { data: urlData } = storageClient.storage
        .from("spelling-audio")
        .getPublicUrl(safeName);
      publicCdnUrl = urlData?.publicUrl || null;
    }
  } catch (storageErr) {
    console.warn("[AudioCache: Storage upload exception]:", storageErr.message);
  }

  // 5. Update database row with newly retrieved public URL
  if (targetVocabId && publicCdnUrl) {
    try {
      await storageClient.rpc("update_vocabulary_audio", {
        p_vocab_id: targetVocabId,
        p_audio_url: publicCdnUrl,
      });
    } catch (rpcErr) {
      try {
        await storageClient
          .from("vocabularies")
          .update({ audio_url: publicCdnUrl })
          .eq("id", targetVocabId);
      } catch (dbErr) {
        console.warn("[AudioCache: Audio URL DB update failed]:", dbErr.message);
      }
    }
  }

  // 6. Respond with public CDN URL
  if (publicCdnUrl) {
    return res.status(200).json({
      success: true,
      audioUrl: publicCdnUrl,
      provider: audioProvider,
      cached: false,
    });
  }

  // Fallback direct stream if storage upload was unreachable
  res
    .status(200)
    .type("audio/mpeg")
    .set("Cache-Control", "no-store")
    .send(audioBuffer);
}

// Caching Audio Lifecycle Endpoints
app.post(
  "/api/audio/synthesize",
  requireSupabaseAuth,
  ttsUserLimiter,
  (req, res, next) => {
    handleAudioCache(req, res).catch(next);
  },
);

app.get(
  "/api/audio/:wordId",
  requireSupabaseAuth,
  ttsUserLimiter,
  (req, res, next) => {
    handleAudioCache(req, res).catch(next);
  },
);

app.post(
  "/api/audio/:wordId",
  requireSupabaseAuth,
  ttsUserLimiter,
  (req, res, next) => {
    handleAudioCache(req, res).catch(next);
  },
);

try {
  app.use(createAiServiceApp());
  console.log(JSON.stringify({ service: "ai", status: "mounted" }));
} catch (error) {
  if (!(error instanceof AiServiceConfigurationError)) throw error;
  console.warn(JSON.stringify({
    service: "ai",
    status: "disabled",
    missingSettings: error.missingSettings,
  }));
  app.use(
    ["/api/ai", "/api/admin/ai-usage"],
    (_req, res) => res.status(503).json({
      success: false,
      error: "AI_SERVICE_NOT_CONFIGURED",
    }),
  );
}

app.use((_req, res) =>
  res.status(404).json({ success: false, message: "Not found." }),
);

app.use((error, _req, res, next) => {
  if (res.headersSent) return next(error);

  if (error.type === "entity.too.large") {
    return res.status(413).json({
      success: false,
      message: "Request body is too large.",
    });
  }
  if (error instanceof SyntaxError && "body" in error) {
    return res.status(400).json({
      success: false,
      message: "Request body must be valid JSON.",
    });
  }

  console.error("[TTS request failed]:", error.message);
  return res.status(500).json({
    success: false,
    message: "Speech generation is temporarily unavailable.",
  });
});

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const server = app.listen(port, () => {
    console.log(`[SpellyCraft TTS] Listening on port ${port}`);
  });

  const shutdown = (signal) => {
    console.log(`[SpellyCraft TTS] Received ${signal}. Shutting down gracefully...`);
    server.close(() => {
      console.log("[SpellyCraft TTS] HTTP server closed.");
      process.exit(0);
    });
    setTimeout(() => {
      console.error("[SpellyCraft TTS] Forced shutdown after timeout.");
      process.exit(1);
    }, 5000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

export default app;
