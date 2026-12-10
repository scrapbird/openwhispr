const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { ContextPluginRunner, pluginEnv } = require("../../src/helpers/contextPluginRunner.js");

const POSIX = process.platform !== "win32";

function makeRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-context-plugins-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

// A plugin folder with a POSIX shell script as its executable.
function addPlugin(root, id, script, manifest = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "plugin.json"),
    JSON.stringify({ id, match: ["ghostty"], command: ["./run"], ...manifest })
  );
  if (script !== null) {
    fs.writeFileSync(path.join(dir, "run"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }
  return dir;
}

const ghostty = {
  appSignature: "Ghostty com.mitchellh.ghostty",
  app: { name: "Ghostty", id: "com.mitchellh.ghostty" },
  windowTitle: "proj [hd:shed:w8:p1]",
};

function runner(root, options = {}) {
  const logs = [];
  const instance = new ContextPluginRunner({
    rootDir: root,
    logger: { debug: (message, data) => logs.push({ message, data }) },
    timeoutMs: 1000,
    ...options,
  });
  return { instance, logs };
}

test("lists valid plugins and the error of broken ones", async (t) => {
  const root = makeRoot(t);
  addPlugin(root, "good", "true");
  addPlugin(root, "mismatched", "true", { id: "other" });
  fs.mkdirSync(path.join(root, "empty"));
  fs.mkdirSync(path.join(root, ".hidden"));
  const { instance } = runner(root);
  const list = await instance.list();
  assert.deepEqual(
    list.map((entry) => [entry.id, entry.plugin ? "ok" : entry.error.code]),
    [
      ["empty", "manifest_missing"],
      ["good", "ok"],
      ["mismatched", "manifest_bad_id"],
    ]
  );
  // A missing folder lists nothing rather than failing.
  assert.deepEqual(await runner(path.join(root, "absent")).instance.list(), []);
});

test(
  "runs enabled plugins that match the app and merges their words",
  { skip: !POSIX },
  async (t) => {
    const root = makeRoot(t);
    addPlugin(
      root,
      "a",
      `cat > input.json; echo '{"words":["useAudioRecording","shared"],"instruction":"Use code."}'`,
      {
        permissions: ["windowTitle"],
      }
    );
    addPlugin(root, "b", `echo '{"words":["Shared","feat/context-plugins"]}'`);
    addPlugin(root, "off", `echo '{"words":["never"]}'`);
    addPlugin(root, "konsole", `echo '{"words":["never"]}'`, { match: ["konsole"] });
    const { instance, logs } = runner(root);

    const result = await instance.run(["b", "a", "konsole"], ghostty, {
      getPid: async () => "4242",
      language: "en",
    });
    // Enabled order decides the merge order; "off" isn't enabled and "konsole"
    // doesn't name the app.
    assert.deepEqual(result, {
      words: ["Shared", "feat/context-plugins", "useAudioRecording"],
      instruction: "Use code.",
      replyingTo: null,
      ran: 2,
    });
    const input = JSON.parse(fs.readFileSync(path.join(root, "a", "input.json"), "utf8"));
    assert.deepEqual(input, {
      protocol: 1,
      app: { name: "Ghostty", id: "com.mitchellh.ghostty", pid: 4242 },
      platform: process.platform,
      language: "en",
      windowTitle: "proj [hd:shed:w8:p1]",
    });
    // Logs carry outcomes and counts only.
    const logged = JSON.stringify(logs);
    assert.equal(logged.includes("useAudioRecording"), false);
    assert.equal(logged.includes("hd:shed"), false);
    assert.deepEqual(
      logs.map((entry) => [entry.data.plugin, entry.data.outcome, entry.data.words]).sort(),
      [
        ["a", "ok", 2],
        ["b", "ok", 2],
      ]
    );
  }
);

test("a plugin that fails in any way adds nothing", { skip: !POSIX }, async (t) => {
  const root = makeRoot(t);
  addPlugin(root, "ok", `echo '{"words":["kept"]}'`);
  addPlugin(root, "crash", `echo '{"words":["lost"]}'; exit 3`);
  addPlugin(root, "junk", `echo 'not json'`);
  addPlugin(root, "flood", `yes '{"words":["x"]}' | head -c 200000`);
  addPlugin(root, "slow", `sleep 5; echo '{"words":["late"]}'`);
  addPlugin(root, "missing", null);
  const { instance } = runner(root);
  const started = Date.now();
  const ids = ["ok", "crash", "junk", "flood", "slow", "missing"];
  const result = await instance.run(ids, ghostty);
  assert.deepEqual(result.words, ["kept"]);
  assert.ok(Date.now() - started < 3000, "the slow plugin is killed at its deadline");
  const outcomes = Object.fromEntries((await instance.list()).map((e) => [e.id, e.lastOutcome]));
  assert.deepEqual(outcomes, {
    ok: "ok",
    crash: "exit_failed",
    junk: "output_invalid",
    flood: "output_too_large",
    slow: "timeout",
    missing: "command_missing",
  });
});

test("a timeout also ends what the plugin started", { skip: !POSIX }, async (t) => {
  const root = makeRoot(t);
  const marker = path.join(root, "child.pid");
  addPlugin(root, "spawner", `sleep 30 & echo $! > ${JSON.stringify(marker)}; wait`);
  const { instance } = runner(root, { timeoutMs: 300 });
  await instance.run(["spawner"], ghostty);
  const pid = Number(fs.readFileSync(marker, "utf8"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.throws(() => process.kill(pid, 0), "the plugin's child process is gone");
});

test(
  "a symlinked plugin folder is listed and runs from where it lives",
  { skip: !POSIX },
  async (t) => {
    const root = makeRoot(t);
    const elsewhere = makeRoot(t);
    addPlugin(elsewhere, "linked", `echo '{"words":["dotfiles"]}'`);
    fs.symlinkSync(path.join(elsewhere, "linked"), path.join(root, "linked"));
    fs.symlinkSync(path.join(elsewhere, "missing"), path.join(root, "dangling"));
    const { instance } = runner(root);
    assert.deepEqual(
      (await instance.list()).map((entry) => entry.id),
      ["linked"]
    );
    assert.deepEqual((await instance.run(["linked"], ghostty)).words, ["dotfiles"]);
  }
);

test("a command that resolves outside its folder is refused", { skip: !POSIX }, async (t) => {
  const root = makeRoot(t);
  const outside = path.join(root, "outside.sh");
  fs.writeFileSync(outside, `#!/bin/sh\necho '{"words":["escaped"]}'\n`, { mode: 0o755 });
  const dir = addPlugin(root, "linked", null);
  fs.symlinkSync(outside, path.join(dir, "run"));
  const { instance } = runner(root);
  const result = await instance.run(["linked"], ghostty);
  assert.deepEqual(result.words, []);
  assert.equal(
    (await instance.list()).find((e) => e.id === "linked").lastOutcome,
    "command_outside"
  );
});

test("plugins get a short environment without the app's secrets", { skip: !POSIX }, async (t) => {
  const root = makeRoot(t);
  addPlugin(root, "env", `env > env.txt; echo '{}'`);
  const { instance } = runner(root, {
    env: {
      PATH: process.env.PATH,
      HOME: "/home/u",
      SSH_AUTH_SOCK: "/tmp/agent",
      OPENAI_API_KEY: "sk-secret",
    },
  });
  await instance.run(["env"], ghostty);
  const env = fs.readFileSync(path.join(root, "env", "env.txt"), "utf8");
  assert.match(env, /SSH_AUTH_SOCK=\/tmp\/agent/);
  assert.match(env, /OPENWHISPR_CONTEXT_PLUGIN=/);
  assert.doesNotMatch(env, /sk-secret/);
  assert.deepEqual(Object.keys(pluginEnv({ ANTHROPIC_API_KEY: "x", HOME: "/h" })).sort(), [
    "HOME",
    "OPENWHISPR_CONTEXT_PLUGIN",
  ]);
});

test("nothing runs without enabled plugins or a target", async (t) => {
  const root = makeRoot(t);
  addPlugin(root, "a", `echo '{"words":["x"]}'`);
  const { instance } = runner(root);
  let pidRead = false;
  const getPid = async () => {
    pidRead = true;
    return 1;
  };
  assert.deepEqual(await instance.run([], ghostty, { getPid }), {
    words: [],
    instruction: null,
    replyingTo: null,
    ran: 0,
  });
  assert.deepEqual(await instance.run(["a"], null, { getPid }), {
    words: [],
    instruction: null,
    replyingTo: null,
    ran: 0,
  });
  assert.deepEqual(await instance.run(["a"], { appSignature: "Slack" }, { getPid }), {
    words: [],
    instruction: null,
    replyingTo: null,
    ran: 0,
  });
  assert.equal(pidRead, false, "the pid is read only when a plugin runs");
});
