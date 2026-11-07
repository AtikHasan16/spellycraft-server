import { ProviderRequestError } from "./providerHttp.js";

export async function generateWithGemini({
  apiKey,
  model,
  prompt,
  maxOutputTokens,
  temperature,
  timeoutMs,
}) {
  let response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens, temperature },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
  } catch (error) {
    throw new ProviderRequestError(
      error?.name === "TimeoutError" ? "PROVIDER_TIMEOUT" : "PROVIDER_UNAVAILABLE",
    );
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new ProviderRequestError("PROVIDER_INVALID_RESPONSE");
  }
  if (!response.ok) {
    throw new ProviderRequestError(
      response.status === 429
        ? "PROVIDER_RATE_LIMITED"
        : response.status >= 500
          ? "PROVIDER_UNAVAILABLE"
          : "PROVIDER_REQUEST_REJECTED",
    );
  }

  const text = result?.candidates?.[0]?.content?.parts
    ?.map((part) => part.text)
    .filter((part) => typeof part === "string")
    .join("");
  if (!text?.trim()) throw new ProviderRequestError("PROVIDER_INVALID_RESPONSE");

  return {
    text,
    usage: {
      inputTokens: result.usageMetadata?.promptTokenCount ?? null,
      outputTokens: result.usageMetadata?.candidatesTokenCount ?? null,
      totalTokens: result.usageMetadata?.totalTokenCount ?? null,
    },
  };
}
