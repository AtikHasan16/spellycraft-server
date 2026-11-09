import { postProviderJson, readChatCompletion } from "./providerHttp.js";

export async function generateWithNvidiaNim({
  apiKey,
  model,
  prompt,
  systemPrompt,
  maxOutputTokens,
  temperature,
  timeoutMs,
}) {
  const response = await postProviderJson(
    "https://integrate.api.nvidia.com/v1/chat/completions",
    apiKey,
    {
      model,
      messages: [
        ...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []),
        { role: "user", content: prompt },
      ],
      max_tokens: maxOutputTokens,
      temperature,
      top_p: 0.95,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    },
    timeoutMs,
  );
  return readChatCompletion(response);
}
