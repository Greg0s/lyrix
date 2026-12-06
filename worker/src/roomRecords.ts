import type { RoomDaySummary, RoomGuess, RoomHint, RoomMember } from "../../src/game/room";
import { utcDay } from "../../src/game/daily";
import { AUDIO_HINT } from "../../src/game/hints";
import { baseKey } from "../../src/game/normalize";
import type { HintId, RoundView } from "../../src/game/types";
import { mergedMissed, type HintProgress } from "./state";

/**
 * What a room (room.ts) keeps in its Durable Object's storage, and the pure
 * questions asked of it: who won a round, who may be sent its answer, what a
 * veiled summary shows, how far the group got towards its hints. Nothing here
 * reads storage or touches a socket, so it can be read, and tested, without
 * the object around it.
 */

/** A member as the room stores it: the public part, plus what never leaves in a snapshot. */
export interface MemberRecord extends RoomMember {
  /** Proves membership on (re)connection. Only ever sent to its own member. */
  token: string;
  /** Whether everyone has been told this member arrived: once, on their first connection. */
  announced: boolean;
}

export interface RoomRecord {
  code: string;
  expiresAt: number;
  hostId: string;
  nextNumber: number;
  /** In arrival order. */
  members: MemberRecord[];
  /** The day whose song the room plays. Missing from a room created before rooms played the archives: today's. */
  day?: string;
  /** Every day the room has a round for, in the order first played. */
  days?: string[];
}

/** The room's round, stored apart from its members: a guess never rewrites the member list. */
export interface RoundRecord {
  songId: string;
  /** The UTC day the song is the song of. Missing from a round pinned before the archives: always today's, as a room never outlives its day. */
  day?: string;
  /** Newest first. */
  guesses: RoomGuess[];
  /** The guess that completed the title, once one has. */
  winningKey?: string;
  /** What the group's collection shows of this day, written with each guess (never rebuilt per broadcast). */
  summary?: RoomDaySummary;
  /** The hints the group revealed, in the order chosen, and who picked each. */
  hints?: RoomHint[];
  /** Once won: the members (by id) who asked to see the answer (POST /answer). */
  answered?: string[];
  /** Once won: the members (by id) who found the winning word themselves after the group, on its veiled round. */
  solvers?: string[];
}

export function publicMember({ id, name, number }: MemberRecord): RoomMember {
  return { id, name, number };
}

export function roundDay(round: RoundRecord): string {
  return round.day ?? utcDay();
}

export function roomDay(room: RoomRecord): string {
  return room.day ?? utcDay();
}

export function tokensOnly(tokens: RoundView["title"]["tokens"]): RoundView["title"]["tokens"] {
  return tokens.map(({ text, isWord, revealed }) => ({ text, isWord, revealed }));
}

/** Who completed the title, once someone has. */
export function winnerOf(round: RoundRecord): RoomMember | undefined {
  if (round.winningKey === undefined) return undefined;
  return round.guesses.find((guess) => guess.key === round.winningKey)?.by;
}

/**
 * Whether a member may be sent the answer to a round: before the win anyone,
 * after it only the member who completed the title, those who found the
 * winning word themselves since, and those who asked for it. Anyone else is
 * sent the round veiled (RoomRound.veiled).
 */
export function knowsAnswer(round: RoundRecord, memberId: string | null): boolean {
  if (round.winningKey === undefined) return true;
  return (
    memberId !== null &&
    (winnerOf(round)?.id === memberId ||
      (round.answered ?? []).includes(memberId) ||
      (round.solvers ?? []).includes(memberId))
  );
}

/** A won day's summary as a member who doesn't know its answer sees it: the title before the winning word, no artist. */
export function veiledSummary(summary: RoomDaySummary): RoomDaySummary {
  // A day won before summaries kept their title before the win shows none of its title.
  const title =
    summary.titleBeforeWin ??
    summary.title.map((token) =>
      token.isWord && token.revealed ? { text: "_".repeat(token.text.length), isWord: true, revealed: false } : token
    );
  const veiled: RoomDaySummary = { ...summary, title, veiled: true };
  delete veiled.artist;
  return veiled;
}

/**
 * Whether a guess already in the room stands for `key`: the same key, or a
 * found "j'aime" for "aime", which it revealed everywhere already. "j'aime"
 * after "aime" is new: it reveals the elision.
 */
export function sameWord(guess: RoomGuess, key: string): boolean {
  return guess.key === key || (guess.found && baseKey(guess.key) === key);
}

export function foundKeys(round: RoundRecord): Set<string> {
  return new Set(round.guesses.filter((guess) => guess.found).map((guess) => guess.key));
}

/** The room's hint progress: every guess of the group counts, and a hint anyone revealed is everyone's. */
export function hintProgress(round: RoundRecord): HintProgress {
  const used: HintId[] = [];
  let audio = false;
  for (const { id } of round.hints ?? []) {
    if (id === AUDIO_HINT) audio = true;
    else used.push(id);
  }
  return { tried: round.guesses.length, used, ...(audio ? { audio } : {}) };
}

/** Both progresses at once: the larger guess count, and every hint either revealed. */
export function mergedProgress(a: HintProgress, b: HintProgress): HintProgress {
  const used: HintId[] = [...a.used];
  for (const id of b.used) if (!used.includes(id)) used.push(id);
  const tried = Math.max(a.tried, b.tried);
  const audio = a.audio || b.audio ? { audio: true } : {};
  return { tried, used, ...audio, ...mergedMissed(tried, a.missed, b.missed) };
}
