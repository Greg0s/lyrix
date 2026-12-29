/** useGame's state, and the pure questions it asks of it: which round is on screen, and merging word lists. */
import { utcDay } from "../game/daily";
import type { RoomDaySummary, RoomHint } from "../game/room";
import type { RoundView } from "../game/types";
import { loadSavedRound } from "../roundStorage";
import type { Feedback, Notice, TriedWord } from "./gameTypes";
import type { SharedRound } from "./sharedRound";

export interface GameState {
  /** Which solo round is played: null for today's song, or a day of the archives (YYYY-MM-DD). */
  day: string | null;
  /** The solo round: the player's own, saved locally. */
  round: RoundView | null;
  triedWords: TriedWord[];
  /** While in a room, the room's round, shown in place of the solo one; null otherwise. */
  shared: SharedRound | null;
  inputValue: string;
  feedback: Feedback | null;
  notice: Notice | null;
  loading: boolean;
  submitting: boolean;
  error: string | null;
  /** The round couldn't load because its song couldn't be had right now: it is tried again by itself. */
  songUnavailable: boolean;
  /** A hint is being revealed: nothing else is sent until it is, a guess included. */
  revealingHint: boolean;
  /** The days (RoundView.day) whose song has no extract to give as a hint: the Worker said so (NO_HINT_AUDIO). */
  noHintAudio: readonly string[];
  /**
   * Bumped when a guess of the player's own completes the title of the round
   * on screen, so the win is celebrated (TitleGuess, #42); never by a round
   * that comes back already won, from storage or from a room. Back to 0
   * whenever the player's room changes or the group's answer is shown, so a
   * celebration never plays over a round the player didn't just win.
   */
  celebration: number;
  /**
   * The rooms the player left are joining their own rounds (see useGame's
   * merge effect): the solo round on screen is about to be replaced, so no
   * guess or hint is sent on it meanwhile.
   */
  merging: boolean;
}

export const initialState: GameState = {
  day: null,
  round: null,
  triedWords: [],
  shared: null,
  inputValue: "",
  feedback: null,
  notice: null,
  loading: true,
  submitting: false,
  error: null,
  songUnavailable: false,
  revealingHint: false,
  noHintAudio: [],
  celebration: 0,
  merging: false,
};

/** Today's round straight from storage, when its view was saved: no network, no loading screen. */
export function hydratedState(day: string | null): GameState | null {
  if (day !== null) return null;
  const saved = loadSavedRound();
  if (!saved) return null;
  return { ...initialState, round: saved.round, triedWords: saved.triedWords, loading: false };
}

export const NO_ROOM_DAYS: RoomDaySummary[] = [];
export const NO_ROOM_HINTS: RoomHint[] = [];

/** Every word either list tried, each once: `own` first, as it was. */
export function withOtherTabWords(own: readonly TriedWord[], other: readonly TriedWord[]): TriedWord[] {
  const keys = new Set(own.map((word) => word.key));
  return [...own, ...other.filter((word) => !keys.has(word.key))];
}

/** Whether `a` holds a word or a hint `b` doesn't. */
export function holdsMore(
  a: { words: readonly TriedWord[]; hints: readonly string[] },
  b: { words: readonly TriedWord[]; hints: readonly string[] }
): boolean {
  const keys = new Set(b.words.map((word) => word.key));
  return a.words.some((word) => !keys.has(word.key)) || a.hints.some((hint) => !b.hints.includes(hint));
}

/**
 * The player's own words, then the room's words they hadn't listed: what a
 * round merged with a room's lists. Without who proposed them: the solo list
 * is kept for 30 days, a teammate's pseudo only as long as the room.
 */
export function withRoomWords(own: readonly TriedWord[], room: readonly TriedWord[]): TriedWord[] {
  const keys = new Set(own.map((word) => word.key));
  const added: TriedWord[] = [];
  for (const { key, display, found, score, near } of room) {
    if (keys.has(key)) continue;
    keys.add(key);
    added.push({ key, display, found, score, near });
  }
  return [...own, ...added];
}

/**
 * A solo round is about to replace the one on screen (a room left joining
 * the player's own round): nothing is sent on the one shown until it has.
 */
export function syncing(state: GameState): boolean {
  return state.merging;
}

/**
 * The room's round is the one on screen on the room's day, the group's win
 * included: one round for everyone all along (decided with the developer).
 * Unless the player already found that day's song on their own: their won
 * round stays theirs, as the archives show it (decided with the developer),
 * and the room plays on without spoiling it for the others.
 */
export function roomShown(state: GameState): boolean {
  return state.shared !== null && onRoomDay(state) && !wonAlone(state);
}

/** The solo round on screen is the day's, and won. */
export function wonAlone(state: GameState): boolean {
  return state.round?.victory === true && state.round.day === (state.day ?? utcDay());
}

/**
 * The day on screen is the one the room plays (#B): the room's round takes
 * its place. Until the room has sent its round, it is taken to play today's.
 */
export function onRoomDay(state: GameState): boolean {
  if (!state.shared) return false;
  const roomDay = state.shared.round?.day;
  return roomDay === undefined ? state.day === null : (state.day ?? utcDay()) === roomDay;
}

/** The solo round is the one on screen: out of a room, on a day won alone in one, or on a day of the archives. */
export function showsSoloRound(state: GameState): boolean {
  return !roomShown(state);
}
