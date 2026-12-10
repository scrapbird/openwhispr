const test = require("node:test");
const assert = require("node:assert/strict");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const RAW = "open use audio recording dot js";
const CLEANED = "Open useAudioRecording.js";
const WORDS = ["useAudioRecording", "feat/context-plugins"];

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

// Context plugins run in main from the dictation-start read of the target app;
// the renderer collects their words in the background and every step of the
// dictation reads the words that have arrived by then, without waiting.
test("context plugin words reach this dictation's hints and cleanup", async (t) => {
  const { window } = installBrowserGlobals(t, { window: { dispatchEvent() {} } });
  Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  t.after(() => delete navigator.onLine);
  const vite = await createRendererServer(t, {
    cachePrefix: "openwhispr-audio-context-plugins-",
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
  const byok = {
    isSignedIn: true,
    useCleanupModel: true,
    // processTranscription hands cleanup to processWithReasoningModel (stubbed
    // here) on any route; Cloud mode needs no API key to be reachable.
    cleanupMode: "openwhispr",
    cleanupCloudMode: "openwhispr",
    useDictationAgent: false,
    customPrompts: { cleanup: "" },
    preferredLanguage: "en",
    dataRetentionEnabled: true,
    toneStyleEnabled: false,
    appInstructions: [],
    customDictionary: ["OpenWhispr"],
    contextPlugins: ["terminal"],
    contextPluginsCloud: true,
    useLocalWhisper: false,
    cloudTranscriptionMode: "byok",
  };
  useSettingsStore.setState(byok);

  const captureCalls = [];
  let contextAnswer;
  window.electronAPI.captureDictationAppContext = async (rules, options) => {
    captureCalls.push({ rules, options });
    return { category: "other", instruction: null, contextToken: "ctx-1" };
  };
  window.electronAPI.awaitDictationContext = async (token) => {
    assert.equal(token, "ctx-1");
    return contextAnswer;
  };
  window.electronAPI.captureDictationAppCategory = async () => "other";
  window.electronAPI.cloudTranscribe = async () => ({ success: true, text: RAW });
  const reasonRequests = [];
  window.electronAPI.cloudReason = async (_text, options) => {
    reasonRequests.push(options);
    return { success: true, text: CLEANED };
  };

  const configs = [];
  const createManager = () =>
    Object.assign(Object.create(AudioManager.prototype), {
      voiceAgentRequested: false,
      translationRequested: false,
      pendingCleanupFailure: null,
      dictationContext: { words: [], instruction: null },
      getEffectiveSttLanguage: () => "en",
      getWhisperPrompt: () => null,
      isDictionaryEcho: () => false,
      isReasoningAvailable: async () => true,
      finalizeChineseScript: async (text) => text,
      processWithReasoningModel: async (_text, _model, _agentName, config) => {
        configs.push(config);
        return CLEANED;
      },
    });

  await t.test("enabled plugins go to main with the capture", async () => {
    contextAnswer = { words: WORDS, instruction: null };
    const manager = createManager();
    manager.beginToneStyleCapture();
    await flush();
    assert.deepEqual(captureCalls.at(-1), {
      rules: [],
      options: { contextPlugins: ["terminal"], language: "en" },
    });
  });

  await t.test("cleanup gets the words, and a plugin's instruction joins the app's", async () => {
    contextAnswer = { words: WORDS, instruction: "Format paths as code." };
    useSettingsStore.setState({
      appInstructions: [
        { id: "t", label: "", match: ["ghostty"], instruction: "Be terse.", enabled: true },
      ],
    });
    window.electronAPI.captureDictationAppContext = async (rules, options) => {
      captureCalls.push({ rules, options });
      return { category: "other", instruction: "Be terse.", contextToken: "ctx-1" };
    };
    const manager = createManager();
    manager.beginToneStyleCapture();
    await flush();
    await manager.processTranscription(RAW, "local");
    useSettingsStore.setState({ appInstructions: [] });
    assert.deepEqual(configs.at(-1).contextWords, WORDS);
    assert.equal(configs.at(-1).appInstruction, "Be terse.\n\nFormat paths as code.");
  });

  await t.test("cleanup gets the message the user is replying to", async () => {
    contextAnswer = { words: WORDS, instruction: null, replyingTo: "Shall I release the pane?" };
    const manager = createManager();
    manager.beginToneStyleCapture();
    await flush();
    await manager.processTranscription(RAW, "local");
    assert.equal(configs.at(-1).replyingTo, "Shall I release the pane?");
  });

  await t.test("nothing waits for words that haven't arrived", async () => {
    let release;
    contextAnswer = new Promise((resolve) => (release = resolve));
    const manager = createManager();
    manager.beginToneStyleCapture();
    await manager.processTranscription(RAW, "local");
    assert.deepEqual(configs.at(-1).contextWords, []);
    // Words that land later reach whatever of this dictation still reads them.
    release({ words: WORDS, instruction: null });
    await flush();
    assert.deepEqual(manager.dictationContextWords(), WORDS);
  });

  await t.test("transcription hints carry the words after the user's own", async () => {
    contextAnswer = { words: WORDS, instruction: null };
    const manager = createManager();
    manager.beginToneStyleCapture();
    await flush();
    assert.deepEqual(manager.getKeyterms(), ["OpenWhispr", ...WORDS]);
    assert.equal(
      manager.getCustomDictionaryPrompt(Infinity),
      // Lowest tier first: Whisper decoders keep the prompt's tail.
      "useAudioRecording, feat/context-plugins, OpenWhispr"
    );
  });

  await t.test("the Cloud switch keeps words off Cloud transcription only", async () => {
    contextAnswer = { words: WORDS, instruction: null };
    useSettingsStore.setState({ contextPluginsCloud: false, cloudTranscriptionMode: "openwhispr" });
    const manager = createManager();
    manager.beginToneStyleCapture();
    await flush();
    assert.deepEqual(manager.getKeyterms(), ["OpenWhispr"]);
    useSettingsStore.setState({ cloudTranscriptionMode: "byok" });
    assert.deepEqual(manager.getKeyterms(), ["OpenWhispr", ...WORDS]);
    useSettingsStore.setState({ contextPluginsCloud: true });
  });

  await t.test("Cloud cleanup quotes the words as data, unless switched off", async () => {
    contextAnswer = {
      words: WORDS,
      instruction: "Never sent to Cloud.",
      replyingTo: "Agent message never sent to Cloud.",
    };
    useSettingsStore.setState({
      cleanupMode: "openwhispr",
      cleanupCloudMode: "openwhispr",
      toneStyleEnabled: true,
      toneStyles: { personal: "casual", work: "casual", email: "casual", other: "formal" },
    });
    const run = async () => {
      const manager = createManager();
      manager.beginToneStyleCapture();
      await flush();
      await manager.processWithOpenWhisprCloud(new Blob(["synthetic audio"]));
      return reasonRequests.at(-1);
    };
    const on = await run();
    assert.deepEqual(on.customDictionary, ["OpenWhispr"]);
    assert.deepEqual(on.sharedDictionary, WORDS);
    assert.equal(JSON.stringify(on).includes("Never sent to Cloud."), false);
    assert.equal(JSON.stringify(on).includes("Agent message"), false);

    useSettingsStore.setState({ contextPluginsCloud: false });
    const off = await run();
    assert.equal(JSON.stringify(off).includes("useAudioRecording"), false);
    useSettingsStore.setState({ ...byok });
  });

  await t.test("a new recording drops the previous recording's words", async () => {
    contextAnswer = { words: WORDS, instruction: null };
    const manager = createManager();
    manager.beginToneStyleCapture();
    await flush();
    manager.setVoiceAgentRequested(false);
    assert.deepEqual(manager.dictationContextWords(), []);
  });

  // Local cleanup on a CPU spends seconds evaluating the take's words and app
  // instruction; the take's prompt is pre-warmed while the user speaks, and it
  // must be exactly the prompt cleanup then sends, or the cache misses.
  await t.test("local cleanup pre-warms the exact prompt it sends", async (st) => {
    contextAnswer = { words: WORDS, instruction: "Format paths as code." };
    useSettingsStore.setState({
      cleanupMode: "local",
      cleanupProvider: "gemma",
      cleanupModel: "gemma-4-e4b-it-qat-q4_0",
      appInstructions: [
        { id: "t", label: "", match: ["ghostty"], instruction: "Be terse.", enabled: true },
      ],
    });
    window.electronAPI.captureDictationAppContext = async () => ({
      category: "other",
      instruction: "Be terse.",
      contextToken: "ctx-1",
    });
    st.after(() => useSettingsStore.setState({ ...byok }));
    const warmed = [];
    window.electronAPI.prewarmDictationCleanupPrompt = (prompt) => warmed.push(prompt);
    const sent = [];
    window.electronAPI.processLocalReasoning = async (_text, _model, _agent, options) => {
      sent.push(options.systemPrompt);
      return { success: true, text: CLEANED };
    };
    st.after(() => {
      delete window.electronAPI.prewarmDictationCleanupPrompt;
      delete window.electronAPI.processLocalReasoning;
    });

    const manager = createManager();
    manager.beginToneStyleCapture();
    await flush();
    assert.equal(warmed.length, 1);
    assert.ok(warmed[0].includes(JSON.stringify(WORDS)));
    assert.ok(warmed[0].includes("Be terse.\n\nFormat paths as code."));

    // The real cleanup call, as processTranscription makes it.
    const { getAgentName } = await vite.ssrLoadModule("/utils/agentName.ts");
    await AudioManager.prototype.processWithReasoningModel.call(
      manager,
      RAW,
      "gemma-4-e4b-it-qat-q4_0",
      getAgentName(),
      {
        language: "en",
        inferenceScope: "dictationCleanup",
        temperature: 0,
        requireCompleteOutput: true,
        ...(await manager.consumeAppStyle()),
      }
    );
    assert.equal(sent.at(-1), warmed[0]);

    // A take that has moved on never warms the previous take's prompt.
    const stale = createManager();
    stale.beginToneStyleCapture();
    stale.dictationContext = { words: [], instruction: null };
    await flush();
    assert.equal(warmed.length, 1);
  });

  await t.test("with no plugin on and nothing else to capture, nothing is asked", async () => {
    useSettingsStore.setState({ contextPlugins: [] });
    const before = captureCalls.length;
    const manager = createManager();
    manager.beginToneStyleCapture();
    await flush();
    assert.equal(captureCalls.length, before);
    assert.deepEqual(manager.dictationContextWords(), []);
    useSettingsStore.setState({ contextPlugins: ["terminal"] });
  });
});
