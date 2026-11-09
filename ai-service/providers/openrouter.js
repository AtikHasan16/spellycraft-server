import { postProviderJson, readChatCompletion } from "./providerHttp.js";

export async function generateWithOpenRouter({
  apiKey,
  model,
  prompt,
  systemPrompt,
  maxOutputTokens,
  temperature,
  timeoutMs,
}) {
  const response = await postProviderJson(
    "https://openrouter.ai/api/v1/chat/completions",
    apiKey,
    {
      model,
      messages: [
        ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
        { role: "user", content: prompt },
      ],
      max_tokens: maxOutputTokens,
      temperature,
    },
    timeoutMs,
    { "X-Title": "SpellyCraft" },
  );
  return readChatCompletion(response);
}
