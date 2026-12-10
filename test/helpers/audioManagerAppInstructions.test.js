const test = require("node:test");
const assert = require("node:assert/strict");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const RAW = "run git status and then push";
const INSTRUCTION = "Format shell commands as code.";

// Per-app cleanup instructions are matched in the main process from the same
// read of the dictation target as Tone & Style, at recording start, and the
// matched text rides on the BYOK and local cleanup config.
test("dictation cleanup carries the instruction for the app it was captured in", async (t) => {
  const { window } = installBrowserGlobals(t, { window: { dispatchEvent() {} } });
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  t.after(() => delete navigator.onLine);
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-audio-app-instruction-",
    mockModules: {
      "/utils/logger":
        "export default { debug() {}, info() {}, warn() {}, error() {}, logReasoning() {} };",
    },
  });
  const AudioManager = (await vite.ssrLoadModule("/helpers/audioManager.js")).default;
  const service = (await vite.ssrLoadModule("/services/ReasoningService.ts")).default;
  t.after(() => service.destroy());
  const { useSettingsStore } = await vite.ssrLoadModule("/stores/settingsStore.ts");
  const { usePolicyStore } = await vite.ssrLoadModule("/stores/policyStore.ts");
  usePolicyStore.setState({ status: "unmanaged", policy: null });
  const rules = [
    { id: "off", label: "", match: ["ghostty"], instruction: "disabled", enabled: false },
    { id: "term", label: "Ghostty", match: ["ghostty"], instruction: INSTRUCTION, enabled: true },
  ];
  useSettingsStore.setState({
    isSignedIn: true,
    useCleanupModel: true,
    cleanupMode: "openwhispr",
    cleanupCloudMode: "openwhispr",
    useDictationAgent: false,
    customPrompts: { cleanup: "" },
    preferredLanguage: "en",
    dataRetentionEnabled: true,
    toneStyleEnabled: true,
    toneStyles: { personal: "very_casual", work: "casual", email: "excited", other: "formal" },
    appInstructions: rules,
  });

  let contextResult;
  const contextCalls = [];
  window.electronAPI.captureDictationAppContext = async (sentRules) => {
    contextCalls.push(sentRules);
    return contextResult;
  };
  let categoryCalls = 0;
  window.electronAPI.captureDictationAppCategory = async () => {
    categoryCalls++;
    return "work";
  };
  window.electronAPI.cloudTranscribe = async () => ({ success: true, text: RAW });
  const reasonRequests = [];
  window.electronAPI.cloudReason = async (_text, options) => {
    reasonRequests.push(options);
    return { success: true, text: "Run `git status` and then push." };
  };

  const configs = [];
  const createManager = () =>
    Object.assign(Object.create(AudioManager.prototype), {
      voiceAgentRequested: false,
      translationRequested: false,
      pendingCleanupFailure: null,
      getEffectiveSttLanguage: () => "en",
      getWhisperPrompt: () => null,
      isDictionaryEcho: () => false,
      isReasoningAvailable: async () => true,
      finalizeChineseScript: async (text) => text,
      processWithReasoningModel: async (_text, _model, _agentName, config) => {
        configs.push(config);
        return "Run `git status` and then push.";
      },
    });
  const lastConfig = () => configs[configs.length - 1];

  await t.test("only active rules go to main, which answers with the match", async () => {
    contextResult = { category: "work", instruction: INSTRUCTION };
    const manager = createManager();
    manager.beginToneStyleCapture();
    await manager.processTranscription(RAW, "local");
    assert.deepEqual(
      contextCalls.at(-1).map((rule) => rule.id),
      ["term"]
    );
    assert.equal(lastConfig().appInstruction, INSTRUCTION);
    assert.deepEqual(lastConfig().toneStyle, { appCategory: "work", tone: "casual" });
    assert.equal(lastConfig().inferenceScope, "dictationCleanup");
  });

  await t.test("the instruction applies with Tone & Style off", async () => {
    contextResult = { category: "work", instruction: INSTRUCTION };
    useSettingsStore.setState({ toneStyleEnabled: false });
    const manager = createManager();
    manager.beginToneStyleCapture();
    await manager.processTranscription(RAW, "local");
    useSettingsStore.setState({ toneStyleEnabled: true });
    assert.equal(lastConfig().appInstruction, INSTRUCTION);
    assert.equal(lastConfig().toneStyle, null);
  });

  await t.test("an unmatched app gets no instruction", async () => {
    contextResult = { category: "other", instruction: null };
    const manager = createManager();
    manager.beginToneStyleCapture();
    await manager.processTranscription(RAW, "local");
    assert.equal(lastConfig().appInstruction, null);
    assert.deepEqual(lastConfig().toneStyle, { appCategory: "other", tone: "formal" });
  });

  await t.test("without active rules, only the category is captured", async () => {
    useSettingsStore.setState({ appInstructions: [rules[0]] });
    const before = contextCalls.length;
    const manager = createManager();
    manager.beginToneStyleCapture();
    await manager.processTranscription(RAW, "local");
    useSettingsStore.setState({ appInstructions: rules });
    assert.equal(contextCalls.length, before);
    assert.ok(categoryCalls > 0);
    assert.equal(lastConfig().appInstruction, null);
    assert.deepEqual(lastConfig().toneStyle, { appCategory: "work", tone: "casual" });
  });

  await t.test("a capture that never answers costs one 1.5 s guard, not two", async (st) => {
    st.mock.timers.enable({ apis: ["setTimeout"] });
    contextResult = new Promise(() => {});
    const manager = createManager();
    manager.beginToneStyleCapture();
    const style = manager.consumeAppStyle();
    // Let both consumers reach their guard before time moves on.
    for (let i = 0; i < 5; i++) await Promise.resolve();
    st.mock.timers.tick(1500);
    assert.deepEqual(await style, {
      toneStyle: { appCategory: "other", tone: "formal" },
      appInstruction: null,
      contextWords: [],
      replyingTo: null,
    });
  });

  await t.test("a failed capture gives no instruction", async () => {
    window.electronAPI.captureDictationAppContext = async () => {
      throw new Error("ipc failed");
    };
    const manager = createManager();
    manager.beginToneStyleCapture();
    assert.equal(await manager.consumeAppInstruction(), null);
    window.electronAPI.captureDictationAppContext = async (sentRules) => {
      contextCalls.push(sentRules);
      return contextResult;
    };
  });

  await t.test("a new recording drops the previous recording's capture", async () => {
    contextResult = { category: "work", instruction: INSTRUCTION };
    const manager = createManager();
    manager.beginToneStyleCapture();
    manager.setVoiceAgentRequested(false);
    assert.equal(await manager.consumeAppInstruction(), null);
  });

  await t.test("Cloud batch cleanup never sends the instruction", async () => {
    contextResult = { category: "work", instruction: INSTRUCTION };
    const manager = createManager();
    manager.beginToneStyleCapture();
    await manager.processWithOpenWhisprCloud(new Blob(["synthetic audio"]));
    const request = reasonRequests.at(-1);
    assert.ok(request, "cleanup ran on Cloud");
    assert.equal(request.tone, "casual");
    assert.equal(JSON.stringify(request).includes(INSTRUCTION), false);
  });
});
