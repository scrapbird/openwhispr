const test = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeAppInstructions,
  activeAppInstructions,
  matchAppInstruction,
  describeAppForRule,
  APP_INSTRUCTION_LIMITS,
} = require("../../src/utils/appInstructions.js");

const rule = (overrides) => ({
  id: overrides.id ?? overrides.match?.[0] ?? "r",
  label: "",
  instruction: "Use lowercase.",
  enabled: true,
  ...overrides,
});

const match = (rules, appSignature) => matchAppInstruction(rules, { appSignature });

// Each signature is the shape one platform hands the matcher: macOS
// "<app name> <bundle id>", Windows "<exe> <window class> <app name>",
// Linux "<WM_CLASS>" or the AT-SPI process names.
test("rules match an app by name, bundle id, executable or window class", () => {
  const rules = [
    rule({ id: "term", match: ["com.mitchellh.ghostty"], instruction: "terminal" }),
    rule({ id: "slack", match: ["Slack"], instruction: "slack" }),
    rule({ id: "wt", match: ["WindowsTerminal"], instruction: "windows terminal" }),
    rule({ id: "konsole", match: ["org.kde.konsole"], instruction: "konsole" }),
  ];
  assert.equal(match(rules, "Ghostty com.mitchellh.ghostty"), "terminal");
  assert.equal(match(rules, "Slack com.tinyspeck.slackmacgap"), "slack");
  assert.equal(match(rules, "slack.exe Chrome_WidgetWin_1 Slack"), "slack");
  assert.equal(
    match(rules, "WindowsTerminal.exe CASCADIA_HOSTING_WINDOW_CLASS"),
    "windows terminal"
  );
  assert.equal(match(rules, "org.kde.konsole"), "konsole");
  assert.equal(match(rules, "Notes com.apple.Notes"), null);
});

test("matching ignores case and needs whole tokens or phrases", () => {
  const rules = [
    rule({ id: "code", match: ["code"], instruction: "code" }),
    rule({ id: "vsc", match: ["visual studio code"], instruction: "phrase" }),
  ];
  assert.equal(match(rules, "Code com.microsoft.VSCode"), "code");
  assert.equal(match(rules, "code.exe Chrome_WidgetWin_1"), "code");
  // Not a substring match: Xcode and VSCode are other tokens.
  assert.equal(match(rules, "Xcode com.apple.dt.Xcode"), null);
  assert.equal(match([rules[1]], "Visual Studio Code Code"), "phrase");
  assert.equal(match([rules[1]], "Visual Studio Codex"), null);
  // A bundle id term must match whole, not a longer id that starts with it.
  const bundle = [rule({ match: ["com.microsoft.VSCode"], instruction: "stable" })];
  assert.equal(match(bundle, "Code - Insiders com.microsoft.VSCodeInsiders"), null);
});

test("the Chromium window class never names an app", () => {
  const rules = [rule({ match: ["chrome_widgetwin_1"], instruction: "any electron app" })];
  assert.equal(match(rules, "slack.exe Chrome_WidgetWin_1"), null);
  const chrome = [rule({ match: ["chrome"], instruction: "chrome" })];
  assert.equal(match(chrome, "slack.exe Chrome_WidgetWin_1"), null);
  assert.equal(match(chrome, "chrome.exe Chrome_WidgetWin_1"), "chrome");
});

test("the first enabled rule wins, and disabled or empty rules are skipped", () => {
  const rules = [
    rule({ id: "off", match: ["slack"], instruction: "disabled", enabled: false }),
    rule({ id: "empty", match: ["slack"], instruction: "   " }),
    rule({ id: "first", match: ["slack"], instruction: "first" }),
    rule({ id: "second", match: ["slack"], instruction: "second" }),
  ];
  assert.equal(match(rules, "Slack"), "first");
});

test("no app, no rules or no match gives no instruction", () => {
  const rules = [rule({ match: ["slack"] })];
  assert.equal(matchAppInstruction(rules, null), null);
  assert.equal(matchAppInstruction(rules, {}), null);
  assert.equal(matchAppInstruction(rules, { appSignature: "  " }), null);
  assert.equal(matchAppInstruction([], { appSignature: "Slack" }), null);
  assert.equal(matchAppInstruction(undefined, { appSignature: "Slack" }), null);
});

test("the window title is never matched", () => {
  const rules = [rule({ match: ["slack"] })];
  assert.equal(
    matchAppInstruction(rules, { appSignature: "Firefox", windowTitle: "Slack - Firefox" }),
    null
  );
});

test("regex characters in a term are literal", () => {
  const rules = [rule({ match: ["c++ (ide)"], instruction: "literal" })];
  assert.equal(match(rules, "my c++ (ide) app"), "literal");
  assert.equal(match(rules, "c ide"), null);
});

test("normalizing drops malformed rules and trims fields to their limits", () => {
  const rules = normalizeAppInstructions([
    null,
    "nope",
    { match: ["slack"], instruction: "no id" },
    { id: "a", label: "  Slack  ", match: " slack , Slack,  ", instruction: "x", enabled: 1 },
    { id: "a", match: ["duplicate id"], instruction: "y" },
    { id: "b", match: "x".repeat(500), instruction: "i".repeat(5000), enabled: false },
  ]);
  assert.deepEqual(rules[0], {
    id: "a",
    label: "Slack",
    match: ["slack"],
    instruction: "x",
    enabled: true,
  });
  assert.equal(rules.length, 2);
  assert.equal(rules[1].match[0].length, APP_INSTRUCTION_LIMITS.matchTermLength);
  assert.equal(rules[1].instruction.length, APP_INSTRUCTION_LIMITS.instructionLength);
  assert.equal(rules[1].enabled, false);
});

test("normalizing reads stored JSON and caps the rule count", () => {
  const stored = JSON.stringify([{ id: "a", match: ["slack"], instruction: "x" }]);
  assert.equal(normalizeAppInstructions(stored).length, 1);
  assert.deepEqual(normalizeAppInstructions("{not json"), []);
  assert.deepEqual(normalizeAppInstructions({ id: "a" }), []);
  const many = Array.from({ length: 80 }, (_, i) => ({
    id: `r${i}`,
    match: ["a"],
    instruction: "x",
  }));
  assert.equal(normalizeAppInstructions(many).length, APP_INSTRUCTION_LIMITS.rules);
});

test("active rules need a match term and an instruction", () => {
  const active = activeAppInstructions([
    { id: "a", match: [], instruction: "x" },
    { id: "b", match: ["slack"], instruction: "" },
    { id: "c", match: ["slack"], instruction: "x", enabled: false },
    { id: "d", match: ["slack"], instruction: "x" },
  ]);
  assert.deepEqual(
    active.map((entry) => entry.id),
    ["d"]
  );
});

test("the Add app suggestion prefers the app's id over its display name", () => {
  assert.deepEqual(describeAppForRule({ name: "Ghostty", id: "com.mitchellh.ghostty" }), {
    label: "Ghostty",
    match: ["com.mitchellh.ghostty"],
  });
  assert.deepEqual(describeAppForRule({ name: "Slack", id: "slack.exe" }), {
    label: "Slack",
    match: ["slack"],
  });
  assert.deepEqual(describeAppForRule({ name: "Slack", id: "Chrome_WidgetWin_1" }), {
    label: "Slack",
    match: ["Slack"],
  });
  assert.deepEqual(describeAppForRule({ id: "org.kde.konsole" }), {
    label: "org.kde.konsole",
    match: ["org.kde.konsole"],
  });
  assert.equal(describeAppForRule(null), null);
  assert.equal(describeAppForRule({ name: " ", id: "" }), null);
});
