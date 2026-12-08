const test = require("node:test");
const assert = require("node:assert/strict");
const { createLocalCleanupPrewarm } = require("../../src/helpers/localCleanupPrewarm");

function setup() {
  const starts = [];
  const prewarm = createLocalCleanupPrewarm({
    prewarmServer: async (modelId, signal) => starts.push({ modelId, signal }),
  });
  return { prewarm, starts };
}

test("a cancelled preparation does not warm cleanup", () => {
  const { prewarm, starts } = setup();
  prewarm.setModel("cleanup");
  prewarm.setLifecycleState("preparing");
  prewarm.setLifecycleState("idle");
  assert.deepEqual(starts, []);
});

test("a confirmed recording holds the same warm-up through processing and releases on idle", () => {
  const { prewarm, starts } = setup();
  prewarm.setModel("cleanup");
  prewarm.setLifecycleState("recording");
  prewarm.setModel("cleanup");
  prewarm.setLifecycleState("recording");
  prewarm.setLifecycleState("processing");
  assert.deepEqual(
    starts.map(({ modelId }) => modelId),
    ["cleanup"]
  );
  assert.equal(starts[0].signal.aborted, false);
  prewarm.setLifecycleState("idle");
  assert.equal(starts[0].signal.aborted, true);
});

test("late settings warm an active take and changing route invalidates its previous warm-up", () => {
  const { prewarm, starts } = setup();
  prewarm.setLifecycleState("recording");
  assert.equal(starts.length, 0);
  prewarm.setModel("first");
  prewarm.setModel("second");
  prewarm.setModel("");
  prewarm.setLifecycleState("idle");
  prewarm.setLifecycleState("recording");
  assert.deepEqual(
    starts.map(({ modelId }) => modelId),
    ["first", "second"]
  );
  assert.ok(starts.every(({ signal }) => signal.aborted));
});

test("systemPrompt is forwarded to prewarmServer and dictionary updates re-warm", () => {
  const starts = [];
  const prewarm = createLocalCleanupPrewarm({
    prewarmServer: async (...args) => starts.push(args),
  });

  prewarm.setModel("cleanup", "Prompt with K8s");
  prewarm.setLifecycleState("recording");
  prewarm.setModel("cleanup", "Prompt with K8s");
  assert.equal(starts.length, 1);
  assert.equal(starts[0][0], "cleanup");
  assert.equal(starts[0][2], "Prompt with K8s");
  assert.equal(starts[0][1].aborted, false);

  prewarm.setModel("cleanup", "Prompt with K8s, OpenWhispr");
  assert.equal(starts.length, 2);
  assert.equal(starts[0][1].aborted, true);
  assert.equal(starts[1][2], "Prompt with K8s, OpenWhispr");

  prewarm.setModel("");
  assert.equal(starts[1][1].aborted, true);
});

test("a take's own prompt replaces the settings prompt while it records", () => {
  const starts = [];
  const prewarm = createLocalCleanupPrewarm({
    prewarmServer: async (...args) => starts.push(args),
  });
  prewarm.setModel("cleanup", "Base");
  prewarm.setTakePrompt("Ignored outside a take");
  assert.equal(starts.length, 0);

  prewarm.setLifecycleState("recording");
  prewarm.setTakePrompt("Base + words");
  prewarm.setTakePrompt("Base + words");
  assert.deepEqual(
    starts.map((args) => args[2]),
    ["Base", "Base + words"]
  );
  assert.equal(starts[0][1].aborted, true);
  assert.equal(starts[1][1].aborted, false);

  prewarm.setLifecycleState("idle");
  assert.equal(starts[1][1].aborted, true);
  prewarm.setTakePrompt("Late prompt");
  assert.equal(starts.length, 2);
});

test("the next take starts from the last take's prompt, so the cache keeps its words", () => {
  const starts = [];
  const prewarm = createLocalCleanupPrewarm({
    prewarmServer: async (...args) => starts.push(args),
  });
  prewarm.setModel("cleanup", "Base");
  prewarm.setLifecycleState("recording");
  prewarm.setTakePrompt("Base + words");
  prewarm.setLifecycleState("idle");

  prewarm.setLifecycleState("recording");
  assert.equal(starts.at(-1)[2], "Base + words");
  prewarm.setTakePrompt("Base + words");
  assert.equal(starts.length, 3);
  prewarm.setLifecycleState("idle");

  // A settings change drops the carried prompt: it was built from the old ones.
  prewarm.setModel("cleanup", "Base 2");
  prewarm.setLifecycleState("recording");
  assert.equal(starts.at(-1)[2], "Base 2");
});
