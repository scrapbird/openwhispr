// One short WAV chunk to a self-hosted OpenAI-compatible speech server: the
// dictation live preview (1.5 s chunks) and Note Recording's self-hosted lane
// (5 s chunks per source). Main process only; the caller supplies the headers
// and redirect mode from selfHostedSttRequest, so custom headers and the
// refused-redirect rule match dictation's own upload.

const loadEcho = () => import("../utils/dictionaryEchoFilter.js");

// Orukeet's batch endpoint takes neither a language nor a prompt (see the
// dictation upload in audioManager).
const ORUKEET_MODEL = "orukeet-v0.1.0";

const failure = (error, code, extra = {}) => ({ success: false, error, code, ...extra });

// A chunk of silence or noise can make a Whisper-style server recite the prompt
// it was given: a chunk that is only the prompt (or a piece of it) reads as no
// text, and a recited tail after real speech is cut, as local Whisper's preview does.
async function withoutPromptEcho(text, prompt) {
  if (!prompt || !text) return text;
  const { matchesDictionaryPrompt, analyzeDictionaryPromptFragment, stripTrailingDictionaryEcho } =
    await loadEcho();
  if (
    matchesDictionaryPrompt(text, prompt) ||
    analyzeDictionaryPromptFragment(text, prompt).isPromptFragment
  )
    return "";
  return stripTrailingDictionaryEcho(text, prompt, prompt.split(/,\s*/)).trim();
}

/**
 * @param {Buffer|Uint8Array} wavBuffer
 * @param {{
 *   endpoint: string,
 *   model?: string | null,
 *   language?: string | null,
 *   prompt?: string | null,
 *   request?: { headers?: Record<string, string>, redirect?: "error" | "follow" },
 *   signal?: AbortSignal,
 *   fetchImpl?: typeof fetch,
 * }} options
 * @returns {Promise<{ success: true, text: string } | { success: false, error: string, code: string, status?: number }>}
 */
async function transcribeSelfHostedChunk(
  wavBuffer,
  { endpoint, model, language, prompt, request, signal, fetchImpl = globalThis.fetch } = {}
) {
  if (!endpoint) return failure("Self-hosted transcription URL is not configured", "NO_ENDPOINT");
  if (!wavBuffer?.length) return failure("No audio", "NO_AUDIO");

  const orukeet = model === ORUKEET_MODEL;
  const formData = new FormData();
  formData.append("file", new Blob([wavBuffer], { type: "audio/wav" }), "audio.wav");
  if (model) formData.append("model", model);
  if (language && language !== "auto" && !orukeet) formData.append("language", language);
  if (prompt && !orukeet) formData.append("prompt", prompt);
  formData.append("response_format", "json");

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: request?.headers ?? {},
      body: formData,
      redirect: request?.redirect ?? "follow",
      signal,
    });
  } catch (error) {
    if (signal?.aborted || error?.name === "AbortError") {
      return failure("Request aborted", "ABORTED");
    }
    if (error?.code === "DEVICE_POLICY_BLOCKED") {
      return failure(error.message, "DEVICE_POLICY_BLOCKED");
    }
    return failure(error?.message || "Network error", "NETWORK_ERROR");
  }

  if (!response.ok) {
    await response.text().catch(() => "");
    return failure(`Self-hosted server returned ${response.status}`, "HTTP_ERROR", {
      status: response.status,
    });
  }

  let data;
  try {
    const body = await response.text();
    data = body ? JSON.parse(body) : {};
  } catch {
    return failure("Self-hosted server returned an unreadable response", "BAD_RESPONSE");
  }
  const text = typeof data?.text === "string" ? data.text.trim() : "";
  return { success: true, text: await withoutPromptEcho(text, prompt) };
}

module.exports = { transcribeSelfHostedChunk };
