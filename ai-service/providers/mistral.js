import { postProviderJson, readChatCompletion } from "./providerHttp.js";

export async function generateWithMistral({
  apiKey,
  model,
  prompt,
  maxOutputTokens,
  temperature,
  timeoutMs,
}) {
  const response = await postProviderJson(
    "https://api.mistral.ai/v1/chat/completions",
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
