import {
  dictionaryPromptLength,
  dictionaryPromptLimit,
  joinDictionaryPromptTiers,
  selectDictionaryPromptTiers,
  sharedDictionaryPromptChars,
  SELF_HOSTED_LONG_SHARED_WORDS,
} from "./dictionaryPromptCap.js";
import {
  getDictionaryHintTiers,
  MAX_SHARED_KEYTERMS,
  type DictionaryHintSettings,
} from "./snippets";

// The dictionary prompt a self-hosted Note Recording chunk sends: the same
// tiers and budgets as a dictation upload to that server (see
// AudioManager.buildBatchDictionaryPrompt), minus the per-dictation context
// plugin words and the Chinese script bias, which only dictation has.
export function buildSelfHostedDictionaryPrompt(
  settings: DictionaryHintSettings & { selfHostedLongDictionary?: boolean },
  { endpoint = "", model = "" }: { endpoint?: string | null; model?: string | null } = {}
): string | null {
  const longDictionary = settings?.selfHostedLongDictionary === true;
  const route = { provider: "self-hosted", endpoint: endpoint ?? "" };
  const maxLength = dictionaryPromptLimit({ ...route, model: model ?? "", longDictionary });
  const tiers = selectDictionaryPromptTiers(getDictionaryHintTiers(settings), maxLength, {
    sharedChars: sharedDictionaryPromptChars(maxLength),
    sharedWords: longDictionary ? SELF_HOSTED_LONG_SHARED_WORDS : MAX_SHARED_KEYTERMS,
    measure: dictionaryPromptLength(route),
  });
  return joinDictionaryPromptTiers(tiers) || null;
}
