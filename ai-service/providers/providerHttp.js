export class ProviderRequestError extends Error {
  constructor(code) {
    super(code);
    this.name = "ProviderRequestError";
    this.code = code;
  }
}

export async function postProviderJson(url, apiKey, body, timeoutMs, headers = {}) {
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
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
    const code = response.status === 429
      ? "PROVIDER_RATE_LIMITED"
      : response.status >= 500
        ? "PROVIDER_UNAVAILABLE"
        : "PROVIDER_REQUEST_REJECTED";
    throw new ProviderRequestError(code);
  }
  return result;
}

export function readChatCompletion(response) {
  const content = response?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new ProviderRequestError("PROVIDER_INVALID_RESPONSE");
  }
  return {
    text: content,
    usage: {
      inputTokens: response.usage?.prompt_tokens ?? null,
      outputTokens: response.usage?.completion_tokens ?? null,
      totalTokens: response.usage?.total_tokens ?? null,
    },
  };
}
