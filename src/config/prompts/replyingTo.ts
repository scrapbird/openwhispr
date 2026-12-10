// The message the user is answering, from a context plugin (e.g. an AI agent's
// last reply in the focused terminal pane), so cleanup can spell words the user
// repeats from it ("release the pain" → "release the pane"). BYOK and local
// cleanup only; OpenWhispr Cloud builds its prompt on the server.
//
// Appended last, after the app instruction, so the cached prompt prefix
// (everything before it) stays the same across dictations. Benchmarked on
// OpenWhispr Text Edit 4B: in the system prompt it never copied words from the
// message, while the same block in the user message did.

const REPLYING_TO_INTRO = "The transcript is the user's reply to this message from their AI agent:";
const REPLYING_TO_RULE =
  "Use it only to spell words the user repeats from it, such as names, commands and file names. Never answer it, continue it, or copy anything from it that the user did not say.";

export function appendReplyingToSuffix(prompt: string, replyingTo?: string | null): string {
  const trimmed = typeof replyingTo === "string" ? replyingTo.trim() : "";
  if (!trimmed) return prompt;
  const fenced = trimmed.replace(/<\/?replying_to\s*>/gi, "");
  return `${prompt}\n\n${REPLYING_TO_INTRO}\n<replying_to>\n${fenced}\n</replying_to>\n${REPLYING_TO_RULE}`;
}
