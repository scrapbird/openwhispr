// Dictionary words reach sherpa-onnx transducers as hotwords: during
// modified_beam_search every token that continues a dictionary word earns a
// bonus (#3117). The bonus is measured per model, on speech with and without
// dictionary words: past it the decoder writes dictionary words into speech
// that has none. Orukeet fixed names at 2-3 on a short list, cut sentences at
// 4, and inserted names at 3 once the list reached ~270 words. Other models
// decode without the dictionary until measured (Parakeet Unified ignored a
// bonus of 3 and collapsed at 8).
//
// Ribbon 1 (measured on 12 English dictation takes, 40 jargon terms): with no
// hotwords 41% of terms came out spelled exactly; at a bonus of 2 that rose to
// 56% on 60- and 300-word lists and 54% on 600, with no dictionary word
// inserted into speech that had none. A bonus of 3 read 59% on short lists but
// cost more on plain speech at 600 words, so 2 holds across list sizes.
const HOTWORDS_SCORES = { "orukeet-v0.1.0": 2, "openwhispr-ribbon-1": 2 };

// Every extra word is one more chance to resemble ordinary speech. At a bonus
// of 2, Ribbon and Orukeet matched their short-list accuracy at 300 words and
// made one slip on plain speech at 600; past that is unmeasured.
export const MAX_SHERPA_HOTWORDS = 600;

export function getSherpaHotwordsScore(modelName) {
  return Object.hasOwn(HOTWORDS_SCORES, modelName) ? HOTWORDS_SCORES[modelName] : null;
}

// One hotword per line, highest priority first. sherpa reads a word starting
// with ":" as that line's own score, and aborts at startup when it is not a
// number ("smile :)"), so such words are dropped.
export function buildSherpaHotwords(dictionary) {
  const seen = new Set();
  const hotwords = [];
  for (const entry of dictionary) {
    for (const term of entry.split(/[,\r\n]+/)) {
      const hotword = term
        .split(/\s+/)
        .filter((word) => word && !word.startsWith(":"))
        .join(" ");
      const key = hotword.toLowerCase();
      if (!hotword || seen.has(key)) continue;
      seen.add(key);
      hotwords.push(hotword);
      if (hotwords.length === MAX_SHERPA_HOTWORDS) return hotwords;
    }
  }
  return hotwords;
}
