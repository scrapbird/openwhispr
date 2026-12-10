const test = require("node:test");
const assert = require("node:assert/strict");

const {
  CONTEXT_PLUGIN_LIMITS,
  parseContextPluginManifest,
  contextPluginMatches,
  buildContextPluginInput,
  parseContextPluginOutput,
  mergeContextPluginResults,
  normalizeEnabledContextPlugins,
} = require("../../src/utils/contextPlugins.js");

const manifest = (overrides = {}) =>
  JSON.stringify({
    id: "terminal",
    name: "Terminal context",
    match: ["ghostty", "com.mitchellh.ghostty"],
    command: ["./run"],
    permissions: ["windowTitle"],
    ...overrides,
  });

test("a valid manifest is read with its defaults filled in", () => {
  const parsed = parseContextPluginManifest(manifest({ name: undefined }), "terminal");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.plugin, {
    id: "terminal",
    name: "terminal",
    description: "",
    match: ["ghostty", "com.mitchellh.ghostty"],
    command: ["./run"],
    permissions: ["windowTitle"],
  });
  const bare = parseContextPluginManifest(manifest({ permissions: undefined }), "terminal");
  assert.deepEqual(bare.plugin.permissions, []);
});

test("a manifest is refused when its id, apps, command or permissions are wrong", () => {
  const code = (text, folder = "terminal") => parseContextPluginManifest(text, folder).error?.code;
  assert.equal(code("{not json"), "manifest_invalid_json");
  assert.equal(code("[]"), "manifest_invalid_json");
  assert.equal(code("x".repeat(CONTEXT_PLUGIN_LIMITS.manifestBytes + 1)), "manifest_too_large");
  // The id must be the folder's name, so one plugin can't pose as another.
  assert.equal(code(manifest(), "other"), "manifest_bad_id");
  assert.equal(code(manifest({ id: "../x" }), "../x"), "manifest_bad_id");
  assert.equal(code(manifest({ match: [] })), "manifest_bad_match");
  assert.equal(code(manifest({ match: "ghostty" })), "manifest_bad_match");
  assert.equal(code(manifest({ command: [] })), "manifest_bad_command");
  assert.equal(code(manifest({ command: "./run" })), "manifest_bad_command");
  assert.equal(code(manifest({ command: ["/usr/bin/env", "x"] })), "manifest_bad_command");
  assert.equal(code(manifest({ command: ["../elsewhere/run"] })), "manifest_bad_command");
  assert.equal(code(manifest({ command: ["bin/../../run"] })), "manifest_bad_command");
  assert.equal(code(manifest({ permissions: ["network"] })), "manifest_bad_permissions");
  // A bare program name is looked up on PATH, a relative path in the folder.
  assert.equal(
    parseContextPluginManifest(manifest({ command: ["node", "index.js"] }), "terminal").ok,
    true
  );
  assert.equal(parseContextPluginManifest(manifest({ command: ["bin/run"] }), "terminal").ok, true);
});

test("plugins match the app's identity like app instructions, never its title", () => {
  const plugin = parseContextPluginManifest(manifest(), "terminal").plugin;
  assert.equal(contextPluginMatches(plugin, { appSignature: "com.mitchellh.ghostty" }), true);
  assert.equal(
    contextPluginMatches(plugin, { appSignature: "Ghostty com.mitchellh.ghostty" }),
    true
  );
  assert.equal(
    contextPluginMatches(plugin, { appSignature: "org.kde.konsole", windowTitle: "ghostty" }),
    false
  );
  assert.equal(contextPluginMatches(plugin, null), false);
});

test("a plugin sees the window title only with its permission", () => {
  const withTitle = parseContextPluginManifest(manifest(), "terminal").plugin;
  const without = parseContextPluginManifest(manifest({ permissions: [] }), "terminal").plugin;
  const context = {
    appSignature: "ghostty",
    app: { name: "Ghostty", id: "com.mitchellh.ghostty" },
    windowTitle: "proj [hd:shed:w8:p1]",
    pid: "4242",
    urlHost: "example.com",
  };
  const env = { platform: "linux", language: "en" };
  assert.deepEqual(buildContextPluginInput(withTitle, context, env), {
    protocol: 1,
    app: { name: "Ghostty", id: "com.mitchellh.ghostty", pid: 4242 },
    platform: "linux",
    language: "en",
    windowTitle: "proj [hd:shed:w8:p1]",
  });
  const input = buildContextPluginInput(without, { ...context, pid: "nope" }, env);
  assert.equal("windowTitle" in input, false);
  assert.equal(input.app.pid, null);
  assert.equal(JSON.stringify(input).includes("example.com"), false);
});

test("plugin output is one JSON object; anything else is no result", () => {
  assert.equal(parseContextPluginOutput(""), null);
  assert.equal(parseContextPluginOutput("words: a, b"), null);
  assert.equal(parseContextPluginOutput('["a"]'), null);
  assert.deepEqual(parseContextPluginOutput('{"instruction":"  Use code.  "}'), {
    words: [],
    instruction: "Use code.",
    replyingTo: null,
  });
  const parsed = parseContextPluginOutput(
    JSON.stringify({
      words: [
        " useAudioRecording ",
        "two\tspaced  words",
        "",
        42,
        "x".repeat(CONTEXT_PLUGIN_LIMITS.wordLength + 1),
        "hidden​word",
        "bell\u0007",
      ],
    })
  );
  assert.deepEqual(parsed, {
    words: ["useAudioRecording", "two spaced words"],
    instruction: null,
    replyingTo: null,
  });
});

test("results merge in plugin order, deduped and capped", () => {
  const many = Array.from({ length: 80 }, (_, index) => `word${index}`);
  const merged = mergeContextPluginResults([
    { words: ["Alpha", "beta"], instruction: "First." },
    null,
    { words: ["alpha", "Gamma", ...many], instruction: "Second." },
  ]);
  assert.equal(merged.words.length, CONTEXT_PLUGIN_LIMITS.wordsPerDictation);
  assert.deepEqual(merged.words.slice(0, 3), ["Alpha", "beta", "Gamma"]);
  assert.equal(merged.instruction, "First.\n\nSecond.");
  assert.deepEqual(mergeContextPluginResults([]), {
    words: [],
    instruction: null,
    replyingTo: null,
  });
  const long = mergeContextPluginResults([{ words: [], instruction: "i".repeat(5000) }]);
  assert.equal(long.instruction.length, CONTEXT_PLUGIN_LIMITS.instructionLength);
});

test("replyingTo keeps text and line breaks, drops hidden characters and keeps the end", () => {
  const parsed = parseContextPluginOutput(
    JSON.stringify({ replyingTo: "  Done.\n\nShall I release the\u200b herdr pane?\u0007 " })
  );
  assert.equal(parsed.replyingTo, "Done.\n\nShall I release the herdr pane?");
  assert.equal(parseContextPluginOutput('{"replyingTo":42}').replyingTo, null);
  const long = parseContextPluginOutput(
    JSON.stringify({ replyingTo: `${"x".repeat(5000)} Shall I push?` })
  ).replyingTo;
  assert.equal(long.length, CONTEXT_PLUGIN_LIMITS.replyingToLength);
  assert.ok(long.startsWith("…") && long.endsWith("Shall I push?"));
});

test("the first plugin with a replyingTo wins", () => {
  const merged = mergeContextPluginResults([
    { words: [], instruction: null },
    { words: [], instruction: null, replyingTo: "First?" },
    { words: [], instruction: null, replyingTo: "Second?" },
  ]);
  assert.equal(merged.replyingTo, "First?");
});

test("the enabled plugin list keeps valid, unique ids", () => {
  assert.deepEqual(
    normalizeEnabledContextPlugins('["terminal","git-branch","terminal","../x",3]'),
    ["terminal", "git-branch"]
  );
  assert.deepEqual(normalizeEnabledContextPlugins("{nope"), []);
  assert.deepEqual(normalizeEnabledContextPlugins(null), []);
});
