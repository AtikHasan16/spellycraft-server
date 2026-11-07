import { postProviderJson, readChatCompletion } from "./providerHttp.js";

export async function generateWithGroq({
  apiKey,
  model,
  prompt,
  maxOutputTokens,
  temperature,
  timeoutMs,
}) {
  const response = await postProviderJson(
    "https://api.groq.com/openai/v1/chat/completions",
    apiKey,
    {
      model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: maxOutputTokens,
      temperature,
    },
    timeoutMs,
  );
  return readChatCompletion(response);
}
