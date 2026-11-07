import { postProviderJson, readChatCompletion } from "./providerHttp.js";

export async function generateWithNvidiaNim({
  apiKey,
  model,
  prompt,
  maxOutputTokens,
  temperature,
  timeoutMs,
}) {
  const response = await postProviderJson(
    "https://integrate.api.nvidia.com/v1/chat/completions",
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
