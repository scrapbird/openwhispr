import type { InferenceProvider } from "./types";
import { getCleanupPromptProfile, runProfiledCleanup } from "../../../config/cleanupPromptProfiles";
import { useSettingsStore } from "../../../stores/settingsStore";
import { buildLocalCleanupSystemPrompt } from "./local";
import { buildApiUrl } from "../../../config/constants";
import { getSettings } from "../../../stores/settingsStore";
import logger from "../../../utils/logger";
import { resolveSelfHostedOpenAIBase } from "../openaiBase";

export const lanProvider: InferenceProvider = {
  id: "lan",
  async call({ text, model, agentName, config, ctx }) {
    const isAgentCall = !!config.lanUrl;
    const settings = getSettings();
    const lanUrl = (config.lanUrl || settings.cleanupRemoteUrl).trim();
    logger.logReasoning("LAN_START", { url: lanUrl, agentName, model });

    try {
      const baseUrl = resolveSelfHostedOpenAIBase(lanUrl);
      const endpoint = buildApiUrl(baseUrl, "/chat/completions");
      // Ask for the cleanup key at call time: the store copy in the dictation
      // panel is only hydrated at startup, so a key saved in the control panel
      // later would not be sent.
      const apiKey =
        config.customApiKey?.trim() || (isAgentCall ? "" : await ctx.getApiKey("custom"));
      const resolvedModel = model?.trim() || "default";
      // A server running one of OpenWhispr's cleanup fine-tunes (e.g. stt-server's
      // cleanup container, model alias openwhispr-text-edit-4b-v1-q4_k_m) gets the
      // request shape the model was trained on, as local cleanup does; the shared
      // prompt and wrapper make those models worse. See cleanupPromptProfiles.ts.
      const profile = isAgentCall
        ? null
        : getCleanupPromptProfile(resolvedModel, {
            ...config,
            hasCustomCleanupPrompt: !!useSettingsStore.getState().customPrompts.cleanup,
          });
      if (profile) {
        const systemPrompt = buildLocalCleanupSystemPrompt(resolvedModel, agentName, config, ctx);
        const cleaned = await runProfiledCleanup(profile, text, (userContent) =>
          ctx.callChatCompletionsApi(
            endpoint,
            apiKey,
            resolvedModel,
            userContent,
            agentName,
            { ...config, systemPrompt, temperature: profile.temperature, disableThinking: true },
            "LAN"
          )
        );
        logger.logReasoning("LAN_SUCCESS", { model: resolvedModel, promptProfile: true });
        return cleaned;
      }
      return await ctx.callChatCompletionsApi(
        endpoint,
        apiKey,
        resolvedModel,
        text,
        agentName,
        config,
        "LAN"
      );
    } catch (error) {
      logger.logReasoning("LAN_ERROR", {
        url: lanUrl,
        error: (error as Error).message,
        errorType: (error as Error).name,
      });
      throw error;
    }
  },
};
