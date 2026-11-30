import { LEXICON } from "../../../worker/src/lexiconWords";

/**
 * Words the game knows that no test song holds, the dev stand-in song
 * included: a guess that is no word at all is refused rather than counted
 * (worker/src/lexicon.ts), so a test or an e2e spec that needs many misses
 * takes them from here. 565 of them: those starting "zo" first, then "zi"
 * (enough to reach the extract hint's AUDIO_HINT_THRESHOLD).
 */
const WORDS = LEXICON.split("\n");
export const KNOWN_MISSES: readonly string[] = [
  ...WORDS.filter((word) => word.startsWith("zo")),
  ...WORDS.filter((word) => word.startsWith("zi")),
];
