import { analyzeSong } from "../../src/game/analyze";
import { HINT_IDS } from "../../src/game/hints";
import {
  buildSectionsView,
  buildTitleView,
  isVictory,
  revealedKeys,
  revealedPositions,
  songGuessKey,
  songWordKeys,
} from "../../src/game/mask";
import { baseKey } from "../../src/game/normalize";
import { MAX_PROXIMITY_SCORE } from "../../src/game/similarity";
import { wordPositions } from "../../src/game/slots";
import type { GuessDelta, HintId, NearSlot, RevealedSlot, RoundHints, RoundView, Song } from "../../src/game/types";
import { UNKNOWN_WORD, unknownWordMessage, type UnknownWordAnswer } from "../../src/game/unknownWord";
import type { EventsEnv } from "./events";
import { isKnownWord } from "./lexicon";
import { hintFromTable, readSimilarityTable, type SimilarityEnv } from "./similarity";
import { coverToken, hasCoverLookup } from "./covers";
import { hintValues, songYear } from "./songFacts";
import { hintAudioToken } from "./hintAudio";
import type { SongsEnv } from "./songs";
import { sealState, type HintProgress } from "./state";

/**
 * What a guess does to a round, wherever it is played: alone (POST /api/guess,
 * index.ts) or in a room (the Room Durable Object, room.ts). Only the found
 * words differ between the two - signed and echoed back by the client alone,
 * held by the room's object in a room - never how a guess is checked or what
 * the player gets to see.
 */

export interface RoundEnv extends SimilarityEnv, SongsEnv, EventsEnv {
  STATE_SECRET: string;
  /**
   * Dev/e2e only, never set in production: makes every still-hidden word's
   * real text ride along as `devHint`, so the game can be played and the
   * close-word mechanic debugged without guessing blind. See CLAUDE.md's
   * anti-cheat section and DisplayToken.devHint.
   */
  DEV_REVEAL_LYRICS?: string;
}

export const MAX_WORD_LENGTH = 64;

// Dev-only, once per isolate: a quiet flag would otherwise look like a CSS bug
// the first time someone notices faint lyrics behind the blanks.
let devRevealAnnounced = false;

function devRevealOn(env: RoundEnv): boolean {
  const on = env.DEV_REVEAL_LYRICS === "1";
  if (on && !devRevealAnnounced) {
    devRevealAnnounced = true;
    console.log(
      "round: DEV_REVEAL_LYRICS is on - every still-hidden word's real text is attached as devHint. " +
        "Dev/e2e only, never set in production."
    );
  }
  return on;
}

/** A guess as typed, trimmed; null when it is empty or too long to be a word. */
export function parseGuessWord(word: unknown): string | null {
  if (typeof word !== "string") return null;
  const trimmed = word.trim();
  return trimmed.length === 0 || trimmed.length > MAX_WORD_LENGTH ? null : trimmed;
}

/** A round nobody has guessed on yet. */
export const NO_HINT_PROGRESS: HintProgress = { tried: 0, used: [] };

/**
 * The round's hints as a view carries them: the guess count, the hints
 * revealed, and the text of those alone - of all of them once the round is
 * won, which the Worker decides from found words it sealed itself, like
 * `revealHint`. Undefined for a song with no hints (songFacts.ts).
 */
export async function roundHints(
  song: Song,
  progress: HintProgress,
  victory: boolean,
  env: Pick<RoundEnv, "STATE_SECRET">
): Promise<RoundHints | undefined> {
  const all = hintValues(song.id);
  if (!all) return undefined;
  const values: Partial<Record<HintId, string>> = {};
  for (const id of HINT_IDS) if (victory || progress.used.includes(id)) values[id] = all[id];
  // The extract's address, once revealed: only where to listen, never anything that names the song.
  const audio = progress.audio ? { audio: await hintAudioToken(song.id, env.STATE_SECRET) } : {};
  return { tried: progress.tried, used: [...progress.used], values, ...audio };
}

/** The round's state, sealed: its song, day, found words and hint progress. */
export function sealRound(
  song: Song,
  foundKeys: Iterable<string>,
  env: RoundEnv,
  day: string,
  progress: HintProgress
): Promise<string> {
  return sealState(
    {
      songId: song.id,
      foundKeys: [...new Set(foundKeys)],
      day,
      tried: progress.tried,
      ...(progress.used.length > 0 ? { hints: [...progress.used] } : {}),
      ...(progress.audio ? { audio: true as const } : {}),
      ...(progress.missed && progress.missed.length > 0 ? { missed: [...progress.missed] } : {}),
    },
    env.STATE_SECRET
  );
}

// Takes the resolved Song rather than an id: every caller has already resolved
// it by the time it gets here, and looking it up again would repeat a Cache API
// read and a full JSON parse of the lyrics for nothing.
export async function buildRoundView(
  song: Song,
  foundKeys: Iterable<string>,
  env: RoundEnv,
  day: string,
  progress: HintProgress = NO_HINT_PROGRESS
): Promise<RoundView> {
  const foundSet = new Set(foundKeys);
  const devReveal = devRevealOn(env);
  const victory = isVictory(song, foundSet);
  const state = await sealRound(song, foundSet, env, day, progress);
  const hints = await roundHints(song, progress, victory, env);
  const year = victory ? songYear(song.id) : null;
  // A cover names its song: its address only ever rides along with a win.
  const cover = victory && hasCoverLookup(song.id) ? await coverToken(song.id, env.STATE_SECRET) : null;

  return {
    state,
    day,
    // Once the round is won, every still-hidden word's real text rides along
    // as `revealHint` (see DisplayToken and CLAUDE.md's anti-cheat section):
    // `victory` is recomputed here from server-held found words, so a player
    // can't reach this branch without the title actually having been found.
    title: { tokens: buildTitleView(song, foundSet, devReveal, victory) },
    sections: buildSectionsView(song, foundSet, devReveal, victory),
    victory,
    ...(victory ? { artist: song.artist } : {}),
    ...(year !== null ? { year } : {}),
    ...(cover !== null ? { cover } : {}),
    ...(hints ? { hints } : {}),
  };
}

export interface GuessOutcome {
  key: string;
  found: boolean;
  score: number | null;
  near: NearSlot[];
}

/** How many word occurrences `foundKeys` reveal: what a delta's `revealed` says, in O(found words). */
export function revealedCount(song: Song, foundKeys: Iterable<string>): number {
  const positions = wordPositions(song);
  const { elidedPositions } = analyzeSong(song);
  const keys = new Set(foundKeys);
  const revealed = revealedKeys(keys);
  let count = 0;
  // Every word revealed everywhere, once...
  for (const key of revealed) count += positions.get(key)?.length ?? 0;
  // ...and the elisions an elided key reveals, unless that elided word is found everywhere already.
  for (const key of keys) {
    const glued = elidedPositions.get(key);
    if (glued && !revealed.has(key.slice(0, key.indexOf("'")))) count += glued.length;
  }
  return count;
}

/**
 * What a guess changed, short of a win, for a client that asked for it
 * (GuessDelta): the sealed state, plus every occurrence of a found word.
 * Nothing in it scales with the song's length. A hidden word's text is only
 * read once its guess has been checked: `reveal` is empty on a miss.
 * `foundKeys` are the words found once the guess is counted, and `progress`
 * the hints' with it. Never a win's answer, so no hint the round hasn't
 * revealed rides along.
 */
export async function buildGuessDelta(
  song: Song,
  foundKeys: Iterable<string>,
  outcome: GuessOutcome,
  env: RoundEnv,
  day: string,
  progress: HintProgress = NO_HINT_PROGRESS
): Promise<GuessDelta> {
  const foundSet = new Set(foundKeys);
  const state = await sealRound(song, foundSet, env, day, progress);
  const hints = await roundHints(song, progress, false, env);
  const { wordTexts } = analyzeSong(song);
  const reveal: RevealedSlot[] = outcome.found
    ? revealedPositions(song, outcome.key).map((position) => ({ position, text: wordTexts[position] ?? "" }))
    : [];
  return {
    kind: "delta",
    state,
    day,
    ...outcome,
    reveal,
    revealed: revealedCount(song, foundSet),
    ...(hints ? { hints } : {}),
  };
}

/**
 * Checks one (already trimmed) guess against the song, given the words found
 * before it. Null for a word the game doesn't know (lexicon.ts): refused,
 * never counted as a try nor kept, wherever it was typed.
 */
export async function evaluateGuess(
  env: RoundEnv,
  song: Song,
  foundKeys: ReadonlySet<string>,
  word: string
): Promise<GuessOutcome | null> {
  const key = songGuessKey(song, word);
  const found = songWordKeys(song).has(baseKey(key));
  // A found word is its own closest match and reveals itself, so it needs no
  // table lookup. A missed one gets its score plus the positions of the hidden
  // words it is close to - never those words themselves, and never a vector.
  if (found) return { key, found, score: MAX_PROXIMITY_SCORE, near: [] };
  const table = await readSimilarityTable(env, song);
  if (!isKnownWord(baseKey(key), table)) return null;
  const hint = hintFromTable(table ?? null, song, key, foundKeys);
  return { key, found, score: hint.score, near: hint.near };
}

/** What the Worker answers a word it doesn't know with: 422, the player's message, and the guess's key. */
export function unknownWordBody(song: Song, word: string): UnknownWordAnswer {
  return { error: unknownWordMessage(word), code: UNKNOWN_WORD, key: songGuessKey(song, word) };
}
