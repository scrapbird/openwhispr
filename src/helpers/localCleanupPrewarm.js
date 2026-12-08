const debugLogger = require("./debugLogger");
const { DICTATION_LIFECYCLE } = require("./dictationLifecycle");

// The renderer can prepare and cancel without opening a recording. Once confirmed,
// keep the take's model eligible through processing, including a slow transcription.
function createLocalCleanupPrewarm(modelManager) {
  let active = false;
  let modelId = null;
  let systemPrompt;
  // The take's own cleanup prompt (its app instruction, tone and context words),
  // sent once they are known; replaces the settings prompt until the take ends.
  // The last take's carries into the next start: warming the bare settings
  // prompt would cut llama-server's cache back to it, and the next take in the
  // same app usually shares most of the last one's words.
  let takePrompt;
  let lastTakePrompt;
  let controller = null;

  function update() {
    controller?.abort();
    controller = null;
    if (!active || !modelId) return;

    controller = new AbortController();
    const prompt = takePrompt ?? systemPrompt;
    const args =
      prompt !== undefined ? [modelId, controller.signal, prompt] : [modelId, controller.signal];
    modelManager.prewarmServer(...args).catch((error) => {
      debugLogger.debug("llama-server dictation pre-warm failed", { error: error.message });
    });
  }

  return {
    setModel(nextModel, nextPrompt) {
      const normalizedPrompt =
        nextModel && typeof nextPrompt === "string" && nextPrompt ? nextPrompt : undefined;
      if (modelId === nextModel && systemPrompt === normalizedPrompt) return;
      takePrompt = undefined;
      lastTakePrompt = undefined;
      modelId = nextModel;
      systemPrompt = normalizedPrompt;
      update();
    },
    setLifecycleState(state, voiceAgentRequested = false) {
      if (state !== DICTATION_LIFECYCLE.RECORDING && state !== DICTATION_LIFECYCLE.IDLE) return;
      // The onboarding assistant also records in the dictation window, but skips cleanup.
      const needsCleanup = state === DICTATION_LIFECYCLE.RECORDING && !voiceAgentRequested;
      if (active === needsCleanup) return;
      active = needsCleanup;
      if (active) {
        takePrompt = lastTakePrompt;
      } else {
        lastTakePrompt = takePrompt;
        takePrompt = undefined;
      }
      update();
    },
    // Ignored outside a take, so a late prompt never warms the next one's start.
    setTakePrompt(nextPrompt) {
      if (!active || !modelId || typeof nextPrompt !== "string" || !nextPrompt) return;
      if ((takePrompt ?? systemPrompt) === nextPrompt) return;
      takePrompt = nextPrompt;
      update();
    },
  };
}

module.exports = { createLocalCleanupPrewarm };
