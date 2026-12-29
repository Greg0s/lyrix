import type { RoomDaySummary, RoomGuess, RoomHint, RoomMember, RoomRound } from "../game/room";
import type { RoundView } from "../game/types";
import { isAnswerRevealed } from "../roomStorage";
import type { RoomSession, TriedWord } from "./gameTypes";

/**
 * The round a room plays together (issue #30). Its found words live in the
 * room's Durable Object; this is only the latest view of it the Worker sent,
 * by socket or in answer to a guess. Never saved locally: a reload gets it
 * back from the room itself.
 */
export interface SharedRound extends RoomSession {
  /** Null until the room has sent it. */
  round: RoundView | null;
  triedWords: TriedWord[];
  /** Once the group has found the song: the guess that completed the title (RoomRound.winningKey). */
  winningKey: string | null;
  /** Once the group has found the song: who completed the title (RoomRound.winner). */
  winner: RoomMember | null;
  /**
   * The room sends this player its round without the answer (RoomRound.veiled),
   * until they find the winning word themselves or ask for the answer.
   */
  veiled: boolean;
  /** The player chose to see the answer the group found without them. Saved per room (roomStorage). */
  revealed: boolean;
  /** Every day the room played, for the group's collection in the archives. */
  days: RoomDaySummary[];
  /** The hints the group revealed, with who picked each (RoomRound.hints). */
  hints: RoomHint[];
}

/** Who completed the title for the group, once someone has. */
export function groupWinner(shared: SharedRound): RoomMember | null {
  if (shared.winner) return shared.winner;
  if (!shared.round?.victory || shared.winningKey === null) return null;
  return shared.triedWords.find((word) => word.key === shared.winningKey)?.by ?? null;
}

/**
 * The group found the song, but this player doesn't know its answer: they
 * neither completed the title, nor found its winning word since, nor asked
 * for it. They keep playing the room's round with everyone, the room sending
 * it veiled (RoomRound.veiled): everything but the winning word. They used to
 * be moved to their own solo round, out of the group's.
 */
export function answerHidden(shared: SharedRound | null): boolean {
  return shared !== null && shared.veiled && !shared.revealed && groupWinner(shared) !== null;
}

export function triedWordFrom({ key, display, found, score, near, by }: RoomGuess): TriedWord {
  return { key, display, found, score, near, by };
}

/**
 * The room's round, updated to `update` unless that is older than what is
 * shown: an answer and a broadcast travel separately and can cross, but a
 * room's guesses and hints only ever grow, so their counts order them: the
 * guesses first, then, for as many guesses, the hints.
 */
export function withRoomRound(shared: SharedRound, update: RoomRound): SharedRound {
  // Another day's round (the room moved, #B) always replaces the one shown;
  // the answer on that day is the player's to ask for again.
  const otherDay = shared.round !== null && shared.round.day !== update.round.day;
  const guesses = update.guesses.length;
  const known = shared.triedWords.length;
  // A veiled round leaves the winning guess out: the win itself adds none.
  const newWinner = update.winner !== undefined && shared.winner === null;
  const stale = guesses < known || (guesses === known && (update.hints?.length ?? 0) <= shared.hints.length);
  if (shared.round && !otherDay && stale && !newWinner) return shared;
  return {
    ...shared,
    round: update.round,
    triedWords: update.guesses.map(triedWordFrom),
    winningKey: update.winningKey ?? null,
    winner: update.winner ?? null,
    veiled: update.veiled === true,
    days: update.days ?? shared.days,
    hints: update.hints ?? [],
    ...(otherDay || shared.round === null
      ? { revealed: isAnswerRevealed(shared.code, update.round.day) }
      : {}),
  };
}
