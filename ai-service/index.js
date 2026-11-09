import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { createAiApp } from "./app.js";
import { createChatAssistant } from "./chatAssistant.js";
import { createAiConfig } from "./config.js";
import { createGenerationService } from "./generateDefinition.js";
import { generateWithGemini } from "./providers/gemini.js";
import { generateWithGroq } from "./providers/groq.js";
import { generateWithMistral } from "./providers/mistral.js";
import { generateWithNvidiaNim } from "./providers/nvidiaNim.js";
import { generateWithOpenRouter } from "./providers/openrouter.js";

dotenv.config();

export class AiServiceConfigurationError extends Error {
  constructor(missingSettings) {
    super(`AI service configuration is incomplete: ${missingSettings.join(", ")}.`);
    this.name = "AiServiceConfigurationError";
    this.missingSettings = missingSettings;
  }
}

export function createAiServiceApp({ env = process.env, clientFactory = createClient } = {}) {
  const missingSettings = [];
  const signingSecret = (env.AI_BACKEND_SIGNING_SECRET || "").trim();
  if (!env.SUPABASE_URL) missingSettings.push("SUPABASE_URL");
  if (!(env.SUPABASE_ANON_KEY || env.SUPABASE_KEY)) {
    missingSettings.push("SUPABASE_ANON_KEY");
  }
  if (!signingSecret) {
    missingSettings.push("AI_BACKEND_SIGNING_SECRET");
  } else if (!/^[0-9a-f]{64}$/i.test(signingSecret)) {
    missingSettings.push("AI_BACKEND_SIGNING_SECRET (must be 64 hexadecimal characters)");
  }

  const config = missingSettings.length === 0 ? createAiConfig(env) : null;
  const hasConfiguredProvider = config?.providerOrder.some(
    (provider) => Boolean(config.providers[provider]?.apiKey),
  );
  if (config && !hasConfiguredProvider) {
    missingSettings.push("an API key for a provider in AI_PROVIDER_ORDER");
  }
  if (missingSettings.length > 0) {
    throw new AiServiceConfigurationError(missingSettings);
  }

  const supabase = clientFactory(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const generateContent = createGenerationService(config, {
    nvidia_nim: generateWithNvidiaNim,
    openrouter: generateWithOpenRouter,
    mistral: generateWithMistral,
    gemini: generateWithGemini,
    groq: generateWithGroq,
  });
  const answerHelpRequest = createChatAssistant(config, {
    nvidia_nim: generateWithNvidiaNim,
    openrouter: generateWithOpenRouter,
    mistral: generateWithMistral,
    gemini: generateWithGemini,
    groq: generateWithGroq,
  });
  return createAiApp({ config, supabase, generateContent, answerHelpRequest });
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const config = createAiConfig();
  const app = createAiServiceApp();
  app.listen(config.port, () => {
    console.log(JSON.stringify({
      service: "ai",
      status: "listening",
      port: config.port,
    }));
  });
}
