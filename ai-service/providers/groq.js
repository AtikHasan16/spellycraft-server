import { postProviderJson, readChatCompletion } from "./providerHttp.js";

export async function generateWithGroq({
  apiKey,
  model,
  prompt,
  systemPrompt,
  maxOutputTokens,
  temperature,
  timeoutMs,
}) {
  const response = await postProviderJson(
    "https://api.groq.com/openai/v1/chat/completions",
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
  );
  return readChatCompletion(response);
}
