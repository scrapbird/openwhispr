// Per-app cleanup instructions: the user's own text added to the cleanup
// prompt while dictating into a matching app. ESM like scribeSilence.js:
// imported by the renderer (settings) and loaded by the main process through
// require(esm), which matches the dictation target. Pure on purpose (no
// electron, no logger), so both sides read the rules the same way.
//
// Matching runs in the main process only, so the app's identity and window
// title never reach the renderer during dictation; only the matched
// instruction text does.

export const APP_INSTRUCTION_LIMITS = Object.freeze({
  rules: 50,
  matchTerms: 10,
  matchTermLength: 120,
  labelLength: 80,
  instructionLength: 2000,
});

const text = (value, maxLength) =>
  typeof value === "string" ? value.trim().slice(0, maxLength) : "";

function normalizeMatch(value) {
  const terms = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const seen = new Set();
  const result = [];
  for (const term of terms) {
    const cleaned = text(term, APP_INSTRUCTION_LIMITS.matchTermLength);
    const key = cleaned.toLowerCase();
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= APP_INSTRUCTION_LIMITS.matchTerms) break;
  }
  return result;
}

/**
 * Reads a stored rule list (an array, or its JSON), dropping malformed entries.
 * Rules with no match terms or no instruction are kept so a half-written rule
 * survives a reload; they simply never match.
 * @returns {{ id: string, label: string, match: string[], instruction: string, enabled: boolean }[]}
 */
export function normalizeAppInstructions(value) {
  let list = value;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const ids = new Set();
  const rules = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const id = text(entry.id, 64);
    if (!id || ids.has(id)) continue;
    ids.add(id);
    rules.push({
      id,
      label: text(entry.label, APP_INSTRUCTION_LIMITS.labelLength),
      match: normalizeMatch(entry.match),
      instruction:
        typeof entry.instruction === "string"
          ? entry.instruction.slice(0, APP_INSTRUCTION_LIMITS.instructionLength)
          : "",
      enabled: entry.enabled !== false,
    });
    if (rules.length >= APP_INSTRUCTION_LIMITS.rules) break;
  }
  return rules;
}

/** The rules that can match: switched on, with a match term and an instruction. */
export function activeAppInstructions(value) {
  return normalizeAppInstructions(value).filter(
    (rule) => rule.enabled && rule.match.length > 0 && rule.instruction.trim().length > 0
  );
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A term matches as a whole token or phrase of the app's identity, so "code"
// matches "Code" and "code.exe" but not "Xcode", and a bundle id must match whole.
const termPattern = (term) =>
  new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(term.toLowerCase())}(?:$|[^\\p{L}\\p{N}])`, "u");

// Every Chromium and Electron window on Windows has this class, so it says
// nothing about the app (same rule as the Tone & Style classifier).
const CHROMIUM_WINDOW_CLASS = /chrome_widgetwin_\d+/g;

/**
 * The first active rule whose match terms name the app, by its identity
 * (app name, bundle id, executable or window class), never its window title.
 * @param {unknown} rules
 * @param {{ appSignature?: string } | null | undefined} context
 * @returns {string | null} the rule's instruction
 */
export function matchAppInstruction(rules, context) {
  for (const rule of activeAppInstructions(rules)) {
    if (appMatches(rule.match, context)) return rule.instruction.trim();
  }
  return null;
}

/**
 * Whether any term names the app, as a whole token or phrase of its identity
 * (app name, bundle id, executable or window class), never its window title.
 * Shared with the context plugins' `match`.
 * @param {string[]} terms
 * @param {{ appSignature?: string } | null | undefined} context
 */
export function appMatches(terms, context) {
  const signature = String(context?.appSignature || "")
    .toLowerCase()
    .replace(CHROMIUM_WINDOW_CLASS, " ")
    .trim();
  if (!signature || !Array.isArray(terms)) return false;
  return terms.some(
    (term) => typeof term === "string" && term.trim() && termPattern(term.trim()).test(signature)
  );
}

/**
 * What the "Add app" button offers for a dictation target's identity: a label
 * to show and the most specific term to match it by.
 * @param {{ name?: string | null, id?: string | null } | null | undefined} app
 * @returns {{ label: string, match: string[] } | null}
 */
export function describeAppForRule(app) {
  const name = text(app?.name, APP_INSTRUCTION_LIMITS.labelLength);
  const id = text(app?.id, APP_INSTRUCTION_LIMITS.matchTermLength).replace(/\.exe$/i, "");
  const usableId = /^chrome_widgetwin_\d+$/i.test(id) ? "" : id;
  const term = usableId || name;
  if (!term) return null;
  return { label: name || term, match: [term] };
}
