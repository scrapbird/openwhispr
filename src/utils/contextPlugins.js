// Dictation context plugins: user-installed executables that, while the user
// dictates into an app they name, return words for this dictation's hints and
// an optional cleanup instruction. ESM like appInstructions.js: the main
// process (which runs plugins) loads it through require(esm) and the renderer
// imports the limits. Pure on purpose (no electron, no fs, no logger).
//
// The core knows apps, not terminals: a plugin gets the dictation target's app
// identity (and its window title only with the `windowTitle` permission) and
// all app-specific knowledge (multiplexers, remote hosts, agents) lives in it.

import { appMatches } from "./appInstructions.js";

export const CONTEXT_PLUGIN_PROTOCOL = 1;

export const CONTEXT_PLUGIN_LIMITS = Object.freeze({
  plugins: 20,
  manifestBytes: 16 * 1024,
  idLength: 64,
  nameLength: 80,
  descriptionLength: 300,
  matchTerms: 10,
  matchTermLength: 120,
  commandParts: 32,
  commandPartLength: 1024,
  stdoutBytes: 64 * 1024,
  // A plugin is killed this long after dictation start. Its words reach
  // whatever step of the dictation still reads them when they arrive.
  timeoutMs: 3000,
  wordsPerDictation: 50,
  wordLength: 50,
  instructionLength: 1000,
  // The message the user is answering (an AI agent's last reply), kept from
  // its end, where the question usually is.
  replyingToLength: 1500,
});

export const CONTEXT_PLUGIN_PERMISSIONS = Object.freeze(["windowTitle"]);

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;
// C0 and C1 controls, DEL, and characters that hide or reorder text.
// eslint-disable-next-line no-control-regex
const HIDDEN_CHARACTERS = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤﻿]/;

const isString = (value) => typeof value === "string";

function fail(code, detail) {
  return { ok: false, error: detail ? { code, detail } : { code } };
}

/**
 * Validates a plugin's `plugin.json` text. The id must equal the plugin's folder
 * name, so a plugin can't pose as another one.
 * @param {string} text the manifest's contents
 * @param {string} folderName
 * @returns {{ ok: true, plugin: ContextPlugin } | { ok: false, error: { code: string, detail?: string } }}
 *
 * @typedef {{ id: string, name: string, description: string, match: string[],
 *   command: string[], permissions: string[] }} ContextPlugin
 */
export function parseContextPluginManifest(text, folderName) {
  if (!isString(text) || text.length > CONTEXT_PLUGIN_LIMITS.manifestBytes) {
    return fail("manifest_too_large");
  }
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch {
    return fail("manifest_invalid_json");
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return fail("manifest_invalid_json");
  }

  const { id } = manifest;
  if (
    !isString(id) ||
    id.length > CONTEXT_PLUGIN_LIMITS.idLength ||
    !ID_PATTERN.test(id) ||
    id !== folderName
  ) {
    return fail("manifest_bad_id");
  }

  const name =
    isString(manifest.name) && manifest.name.trim()
      ? manifest.name.trim().slice(0, CONTEXT_PLUGIN_LIMITS.nameLength)
      : id;
  const description = isString(manifest.description)
    ? manifest.description.trim().slice(0, CONTEXT_PLUGIN_LIMITS.descriptionLength)
    : "";

  const match = Array.isArray(manifest.match)
    ? manifest.match
        .filter(isString)
        .map((term) => term.trim())
        .filter(Boolean)
    : [];
  if (
    match.length === 0 ||
    match.length > CONTEXT_PLUGIN_LIMITS.matchTerms ||
    match.some((term) => term.length > CONTEXT_PLUGIN_LIMITS.matchTermLength)
  ) {
    return fail("manifest_bad_match");
  }

  const command = manifest.command;
  if (
    !Array.isArray(command) ||
    command.length === 0 ||
    command.length > CONTEXT_PLUGIN_LIMITS.commandParts ||
    !command.every(
      (part) =>
        isString(part) &&
        part.length <= CONTEXT_PLUGIN_LIMITS.commandPartLength &&
        !part.includes("\0")
    ) ||
    !command[0].trim()
  ) {
    return fail("manifest_bad_command");
  }
  const program = command[0];
  // A path names a file inside the plugin's folder (the runner also checks
  // where it really resolves); a bare name ("node", "sh") comes from PATH.
  if (program.includes("/") || program.includes("\\")) {
    if (/^([/\\]|[a-z]:)/i.test(program) || program.split(/[/\\]/).includes("..")) {
      return fail("manifest_bad_command");
    }
  }

  const permissions = manifest.permissions === undefined ? [] : manifest.permissions;
  if (!Array.isArray(permissions) || !permissions.every(isString)) {
    return fail("manifest_bad_permissions");
  }
  const unknown = permissions.find((p) => !CONTEXT_PLUGIN_PERMISSIONS.includes(p));
  if (unknown) return fail("manifest_bad_permissions", unknown);

  return {
    ok: true,
    plugin: {
      id,
      name,
      description,
      match,
      command: [...command],
      permissions: [...new Set(permissions)],
    },
  };
}

/** Whether a plugin runs for this dictation target (its app identity only). */
export function contextPluginMatches(plugin, context) {
  return appMatches(plugin?.match, context);
}

/**
 * The one JSON object a plugin reads on stdin.
 * @param {ContextPlugin} plugin
 * @param {{ app?: { name?: string|null, id?: string|null } | null, pid?: number|string|null,
 *   windowTitle?: string|null }} context
 * @param {{ platform: string, language?: string|null }} env
 */
export function buildContextPluginInput(plugin, context, { platform, language }) {
  const pid = Number(context?.pid);
  const input = {
    protocol: CONTEXT_PLUGIN_PROTOCOL,
    app: {
      name: context?.app?.name || null,
      id: context?.app?.id || null,
      pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    },
    platform,
    language: language || null,
  };
  if (plugin.permissions.includes("windowTitle")) {
    input.windowTitle = isString(context?.windowTitle) ? context.windowTitle : null;
  }
  return input;
}

const cleanWord = (value) => {
  if (!isString(value)) return "";
  const word = value.trim().replace(/\s+/g, " ");
  if (!word || word.length > CONTEXT_PLUGIN_LIMITS.wordLength) return "";
  return HIDDEN_CHARACTERS.test(word) ? "" : word;
};

/**
 * Reads a plugin's stdout. Anything but one JSON object is no result.
 * @returns {{ words: string[], instruction: string | null, replyingTo: string | null } | null}
 */
export function parseContextPluginOutput(stdout) {
  if (!isString(stdout) || !stdout.trim()) return null;
  let output;
  try {
    output = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!output || typeof output !== "object" || Array.isArray(output)) return null;
  const words = Array.isArray(output.words) ? output.words.map(cleanWord).filter(Boolean) : [];
  const instruction = isString(output.instruction) ? output.instruction.trim() : "";
  return {
    words,
    instruction: instruction || null,
    replyingTo: cleanReplyingTo(output.replyingTo),
  };
}

// Text, so line breaks and tabs stay; other controls and characters that hide
// or reorder text are dropped. An over-long message keeps its end.
// eslint-disable-next-line no-control-regex
const REPLYING_TO_HIDDEN =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
function cleanReplyingTo(value) {
  if (!isString(value)) return null;
  const text = value.replace(REPLYING_TO_HIDDEN, "").trim();
  if (!text) return null;
  const max = CONTEXT_PLUGIN_LIMITS.replyingToLength;
  return text.length <= max ? text : `…${text.slice(-(max - 1)).trimStart()}`;
}

/**
 * Merges plugin results in the order given: words deduped ignoring case and
 * capped per dictation, instructions joined and capped, and the first plugin's
 * `replyingTo` (the user answers one message at a time).
 * @param {({ words: string[], instruction: string | null, replyingTo?: string | null } | null)[]} results
 * @returns {{ words: string[], instruction: string | null, replyingTo: string | null }}
 */
export function mergeContextPluginResults(results) {
  const seen = new Set();
  const words = [];
  const instructions = [];
  let replyingTo = null;
  for (const result of results) {
    if (!result) continue;
    if (!replyingTo) replyingTo = cleanReplyingTo(result.replyingTo);
    for (const word of result.words ?? []) {
      const cleaned = cleanWord(word);
      const key = cleaned.toLowerCase();
      if (!cleaned || seen.has(key)) continue;
      if (words.length >= CONTEXT_PLUGIN_LIMITS.wordsPerDictation) break;
      seen.add(key);
      words.push(cleaned);
    }
    if (isString(result.instruction) && result.instruction.trim()) {
      instructions.push(result.instruction.trim());
    }
  }
  const instruction = instructions.join("\n\n").slice(0, CONTEXT_PLUGIN_LIMITS.instructionLength);
  return { words, instruction: instruction.trim() || null, replyingTo };
}

/**
 * The plugin ids switched on in settings (an array, or its JSON).
 * @returns {string[]}
 */
export function normalizeEnabledContextPlugins(value) {
  let list = value;
  if (isString(list)) {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const ids = [];
  for (const id of list) {
    if (isString(id) && ID_PATTERN.test(id) && id.length <= CONTEXT_PLUGIN_LIMITS.idLength) {
      if (!ids.includes(id)) ids.push(id);
    }
    if (ids.length >= CONTEXT_PLUGIN_LIMITS.plugins) break;
  }
  return ids;
}
