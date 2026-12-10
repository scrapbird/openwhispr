import { getCleanupSystemPrompt } from "../config/prompts";
import { getSettings } from "../stores/settingsStore";
import { resolveCleanupLanguage, type ChineseScriptTarget } from "../utils/chineseScript";
import { CLEANUP_SHARED_LIMITS, getLlmDictionaryWords, withContextWords } from "../utils/snippets";
import type { InferenceScope } from "../config/inferenceScopes";
import type { DictationToneStyle } from "../config/toneStyle";
import type { ScreenContextImage } from "../types/electron";

export interface ReasoningConfig {
  maxTokens?: number;
  temperature?: number;
  contextSize?: number;
  /** Local models: how long to wait for another model's answer before giving up. */
  busyWaitMs?: number;
  systemPrompt?: string;
  lanUrl?: string;
  baseUrl?: string;
  customApiKey?: string;
  provider?: string;
  disableThinking?: boolean;
  reasoningEffort?: string;
  /** Screenshot attached to voice-agent requests when screen context is on. */
  screenContext?: ScreenContextImage;
  /** Dictation cleanup only: the Tone & Style tone for the app being dictated into. */
  toneStyle?: DictationToneStyle | null;
  /**
   * Dictation cleanup only: the user's instruction for the app being dictated
   * into (BYOK and local cleanup; OpenWhispr Cloud ignores it).
   */
  appInstruction?: string | null;
  /**
   * Dictation cleanup only: this dictation's context plugin words, quoted as
   * spelling hints after the user's own and shared words. The caller leaves
   * them out where they may not go (OpenWhispr Cloud with its switch off).
   */
  contextWords?: string[] | null;
  /**
   * Dictation cleanup only: the message the user is replying to, from a
   * context plugin (BYOK and local cleanup; OpenWhispr Cloud ignores it).
   */
  replyingTo?: string | null;
  /** Suffix-free prompt used when a screenshot-carrying request is retried text-only. */
  textOnlySystemPrompt?: string;
  language?: string;
  cleanupScript?: ChineseScriptTarget;
  requireCompleteOutput?: boolean;
  /** Bundled local server only; callers must validate the decoded response. */
  responseFormat?: { type: "json_object"; schema: Record<string, unknown> };
  /**
   * Local models only: when the prompt leaves less than `maxTokens` of room and
   * the reply fills what is left, fail as CONTEXT_TOO_LARGE instead of
   * returning a reply the context window clipped. With `requireCompleteOutput`,
   * it still lets the allowance shrink to fit, where that flag alone refuses.
   */
  refuseClippedByWindow?: boolean;
  /**
   * Tags the request so a cancel can abort it: `cancelLocalReasoning` for local
   * models, `cancelRequest` (ai/requestCancellation) for the renderer's HTTP routes.
   */
  requestId?: string;
  requiresAgent?: boolean;
  inferenceScope?: InferenceScope;
}

export abstract class BaseReasoningService {
  protected isProcessing = false;

  // The settings a request's dictionary comes from: the store's, plus a
  // dictation's context plugin words.
  protected getDictionarySettings(config?: ReasoningConfig) {
    return withContextWords(getSettings(), config?.contextWords);
  }

  // Dictation cleanup takes the larger shared-word share (see
  // CLEANUP_SHARED_LIMITS); agent, translation and the rest keep the default.
  // OpenWhispr Cloud cleanup builds its dictionary elsewhere (openwhispr.ts).
  protected getCustomDictionary(config?: ReasoningConfig): string[] {
    return getLlmDictionaryWords(
      this.getDictionarySettings(config),
      { includeTriggers: true },
      config?.inferenceScope === "dictationCleanup" ? CLEANUP_SHARED_LIMITS : undefined
    );
  }

  // Auto must remain auto here: zh-CN/zh-TW instructions make cleanup write its
  // entire response in Chinese before the transcription language is known. See #975.
  protected getPreferredLanguage(): string {
    return resolveCleanupLanguage(getSettings().preferredLanguage);
  }

  protected getUiLanguage(): string {
    return getSettings().uiLanguage || "en";
  }

  protected getSystemPrompt(agentName: string | null, config: ReasoningConfig): string {
    return getCleanupSystemPrompt(
      agentName,
      this.getCustomDictionary(config),
      config.language ?? this.getPreferredLanguage(),
      this.getUiLanguage(),
      config.toneStyle,
      config.cleanupScript,
      config.appInstruction,
      this.getDictionarySettings(config),
      config.replyingTo
    );
  }

  protected calculateMaxTokens(
    textLength: number,
    minTokens = 100,
    maxTokens = 2048,
    multiplier = 2
  ): number {
    return Math.max(minTokens, Math.min(textLength * multiplier, maxTokens));
  }

  abstract isAvailable(): Promise<boolean>;

  abstract processText(
    text: string,
    modelId: string,
    agentName?: string | null,
    config?: ReasoningConfig,
    onScriptHandled?: () => void
  ): Promise<string>;
}
