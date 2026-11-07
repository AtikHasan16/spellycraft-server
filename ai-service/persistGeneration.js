import { createHmac } from "node:crypto";

export async function persistGeneration(supabase, signingSecret, payload) {
  const serializedPayload = JSON.stringify(payload);
  const signature = createHmac("sha256", Buffer.from(signingSecret, "hex"))
    .update(serializedPayload, "utf8")
    .digest("hex");
  const { data, error } = await supabase.rpc(
    "persist_ai_vocabulary_generation",
    {
      p_payload: serializedPayload,
      p_signature: signature,
    },
  );
  if (error) {
    const persistenceError = new Error("AI generation could not be saved.");
    persistenceError.code = "AI_PERSISTENCE_FAILED";
    throw persistenceError;
  }
  return data;
}
