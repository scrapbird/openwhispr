const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/utils/selfHostedDictionaryPrompt.ts");
const words = (n, prefix) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

test("no dictionary sends no prompt", async () => {
  const { buildSelfHostedDictionaryPrompt } = await load();
  assert.equal(buildSelfHostedDictionaryPrompt({ customDictionary: [] }), null);
});

test("personal words and snippet triggers end the prompt", async () => {
  const { buildSelfHostedDictionaryPrompt } = await load();
  const prompt = buildSelfHostedDictionaryPrompt({
    customDictionary: ["Piha", "shed"],
    snippets: [{ trigger: "sigblock", body: "x" }],
  });
  assert.equal(prompt, "Piha, shed, sigblock");
});

test("Whisper budget without the long-dictionary setting, whole list with it", async () => {
  const { buildSelfHostedDictionaryPrompt } = await load();
  const customDictionary = words(400, "term");
  const short = buildSelfHostedDictionaryPrompt({ customDictionary });
  const long = buildSelfHostedDictionaryPrompt({
    customDictionary,
    selfHostedLongDictionary: true,
  });
  assert.ok(short.split(", ").length < 400);
  assert.equal(long.split(", ").length, 400);
});
