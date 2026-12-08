import type { InferenceProvider, ProviderCallParams } from "./types";
import { INFERENCE_SCOPES } from "../../../config/inferenceScopes";
import { withSessionRefresh } from "../../../lib/auth";
import { getSettings } from "../../../stores/settingsStore";
import logger from "../../../utils/logger";
import { toCloudDictionaryFields, withContextWords } from "../../../utils/snippets";

// Context plugin words reach OpenWhispr Cloud only while its switch is on;
// they ride as quoted spelling hints beside the teammates' words.
function cloudDictionaryFields(
  config: ProviderCallParams["config"],
  ctx: ProviderCallParams["ctx"]
) {
  const settings = getSettings();
  const contextConfig = settings.contextPluginsCloud ? config : { ...config, contextWords: null };
  return toCloudDictionaryFields(
    ctx.getCustomDictionary(contextConfig),
    withContextWords(settings, contextConfig.contextWords)
  );
}

export const openwhisprProvider: InferenceProvider = {
  id: "openwhispr",
  supportsImages: true,
  async call({ text, model, agentName, config, ctx, onManagedCleanupApplied }) {
    logger.logReasoning("OPENWHISPR_START", {
      model,
      agentName,
      hasScreenContext: !!config.screenContext,
    });

    const customPrompt = config.systemPrompt
      ? undefined
      : getSettings().customPrompts.cleanup || undefined;

    // "agent" only rides with a screenshot (which already requires the new
    // API) — older servers reject unknown promptMode values, so plain agent
    // requests omit it. Explicit "cleanup" stops the server flipping to the
    // action prompt on an agent-name mention. Distinct from requestPurpose
    // (org-policy enforcement) and purpose (the server's model chain).
    const promptMode = config.systemPrompt
      ? config.screenContext
        ? "agent"
        : undefined
      : "cleanup";

    const result = await withSessionRefresh(async () => {
      const res = await window.electronAPI?.cloudReason?.(text, {
        agentName,
        ...cloudDictionaryFields(config, ctx),
        customPrompt,
        systemPrompt: config.systemPrompt,
        requestPurpose: config.requiresAgent ? "agent" : undefined,
        promptMode,
        purpose: config.inferenceScope
          ? INFERENCE_SCOPES[config.inferenceScope].cloudPurpose
          : undefined,
        screenContext: config.screenContext,
        ...config.toneStyle,
        language: config.language || ctx.getPreferredLanguage(),
        cleanupScript: config.cleanupScript,
        locale: ctx.getUiLanguage(),
      });

      if (!res?.success) {
        const err: Error & { code?: string } = new Error(
          res?.error || "OpenWhispr cloud reasoning failed"
        );
        err.code = res?.code;
        throw err;
      }

      return res;
    });

    logger.logReasoning("OPENWHISPR_SUCCESS", {
      model: result.model,
      provider: result.provider,
      resultLength: result.text.length,
      promptMode: result.promptMode,
      matchType: result.matchType,
      screenContextApplied: result.screenContextApplied,
    });

    if (result.cleanupApplied === true) onManagedCleanupApplied?.();
    return result.text;
  },
};
