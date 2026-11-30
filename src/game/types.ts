export interface Section {
  label: string;
  lines: string[];
}

/** Secret, server-only shape. Never import this into frontend code. */
export interface Song {
  id: string;
  title: string;
  artist: string;
  sections: Section[];
}

export interface Token {
  text: string;
  isWord: boolean;
}

export interface DisplayToken {
  text: string;
  isWord: boolean;
  revealed: boolean;
  /**
   * The real word, sent only when the Worker's `DEV_REVEAL_LYRICS` flag is on
   * (dev/e2e only, never in production - see CLAUDE.md's anti-cheat section).
   * Set for a still-hidden word only; a revealed one already shows itself.
   */
  devHint?: string;
  /**
   * The real word for a still-hidden token, sent once `RoundView.victory` is
   * true, so the "show all lyrics" checkbox can display the full song after a
   * win. The Worker computes `victory` itself from sealed state, so this can
   * never reach a player who hasn't actually found the title. Set for a
   * still-hidden word only; a revealed one already shows itself.
   */
  revealHint?: string;
}

export interface DisplayLine {
  tokens: DisplayToken[];
}

export interface DisplaySection {
  label: string;
  lines: DisplayLine[];
}

/** Wire contract shared by the Worker (producer) and the frontend (consumer). */
export interface RoundView {
  /**
   * Opaque, encrypted round state (worker/src/state.ts): the client only echoes
   * it back. No field of a RoundView names the song, not even an id - catalog
   * ids are slugs of the title (#40).
   */
  state: string;
  /** The UTC day (YYYY-MM-DD) this round is the song of: today, or a day of the archives. */
  day: string;
  title: { tokens: DisplayToken[] };
  sections: DisplaySection[];
  victory: boolean;
  /** Only ever present once `victory` is true. */
  artist?: string;
  /** The song's release year: only ever present once `victory` is true, and only for a song with one (worker/src/songFacts.ts). */
  year?: number;
  /**
   * Where the song's album cover is asked for (`GET /api/cover/<cover>`,
   * worker/src/covers.ts): only ever present once `victory` is true, since a
   * cover names its song. Present doesn't mean there is one: a song Deezer
   * has none for answers 404, and the panel keeps its own sleeve.
   */
  cover?: string;
  /** The song's hints (src/game/hints.ts). Absent for a song without any, or from a Worker that predates them. */
  hints?: RoundHints;
}

/** The three hints every song has, in the order the card shows them (src/game/hints.ts). */
export type HintId = "era" | "artistType" | "style";

/**
 * Where a round stands with its hints. Sealed in the round state by the
 * Worker, which alone holds their text (worker/src/songFacts.ts): a value is
 * only ever sent once its hint was revealed, or once the round is won.
 */
export interface RoundHints {
  /** Guesses the Worker answered on this round, found or not (a room's: the group's): what unlocks a hint. */
  tried: number;
  /** The hints revealed, in the order they were chosen. */
  used: HintId[];
  /** The text of each hint revealed, and of every hint once the round is won. Nothing else. */
  values: Partial<Record<HintId, string>>;
  /**
   * Once the extract hint is revealed (src/game/hints.ts, AUDIO_HINT): the
   * token its few seconds are asked for by (`GET /api/hint-audio/<audio>`,
   * worker/src/hintAudio.ts). Absent until then, won or not: it is no
   * value of the song's, only where to listen.
   */
  audio?: string;
}

/** A hint the player may ask for: one of the three, or the song's extract (AUDIO_HINT). */
export type HintChoice = HintId | "audio";

/** What POST /api/round/hint answers: a hint changes no lyrics, only the state and the hints. */
export interface HintAnswer {
  state: string;
  hints: RoundHints;
}

/**
 * A hidden word a missed guess is semantically close to, so the frontend can
 * show the guess in its place. Addressed by position only, never by the word
 * it hides — see src/game/slots.ts for how positions are counted.
 */
export interface NearSlot {
  /** Index of the word among every word of the round: the title's first, then the lyrics' in reading order. */
  position: number;
  /** How close the guess is to the word hidden there, 0-100. */
  score: number;
}

export interface GuessResult extends RoundView {
  found: boolean;
  key: string;
  /**
   * Semantic proximity of the guess to the song, 0-100 (see src/game/similarity.ts).
   * `null` when the word is outside the reference vocabulary or no similarity
   * table is available for this song. Deliberately just a number: the closest
   * target word and its vector never leave the Worker.
   */
  score: number | null;
  /**
   * Every still-hidden word the guess is close to (at least NEAR_SCORE), one
   * entry per occurrence. Empty for a found word, an unscored one, or one that
   * is close to nothing. Positions and numbers only: the words stay on the Worker.
   */
  near: NearSlot[];
}

/**
 * One occurrence a found guess uncovered: where it is, and how the song writes
 * it there. Exactly what a full view would turn `revealed: true`, never more.
 */
export interface RevealedSlot {
  /** Same counting as NearSlot.position (see src/game/slots.ts). */
  position: number;
  text: string;
}

/**
 * What POST /api/guess answers a client that asked for it (`delta: true`),
 * short of a win: what the guess changed, instead of the whole round. Its size
 * doesn't depend on the song's length. A delta only ever reveals: anything
 * else (a win, another day) comes as a full view. Applied by src/game/delta.ts.
 */
export interface GuessDelta {
  kind: "delta";
  state: string;
  day: string;
  key: string;
  found: boolean;
  score: number | null;
  near: NearSlot[];
  /** Every occurrence of the word found; empty on a miss. */
  reveal: RevealedSlot[];
  /** Words revealed in the whole round after this guess: what the client checks its own view against. */
  revealed: number;
  /** The round's hints after this guess (one more guess counted); absent for a song without any. */
  hints?: RoundHints;
}

/** A full view (an older Worker, or a win) or a delta. */
export type GuessAnswer = GuessResult | GuessDelta;
