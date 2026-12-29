/** What the round on screen tells the player: the words tried, the dock's feedback line, and notices. */
import type { RoomMember } from "../game/room";
import type { NearSlot } from "../game/types";

export interface TriedWord {
  key: string;
  display: string;
  found: boolean;
  /** Semantic proximity, 0-100; null when the word is unknown to the model or the song has no similarity table. */
  score: number | null;
  /** The hidden words this guess is close to, by position (see src/game/slots.ts); empty when it is close to none. */
  near: NearSlot[];
  /** In a room: the member who proposed it. Absent in solo play. */
  by?: RoomMember;
}

export interface Feedback {
  word: string;
  /** The guess's normalized key: what a revealed word is compared against to highlight the last one found. */
  key: string;
  found: boolean;
  /** True when the word had already been tried: nothing was sent, the player is just told so. */
  duplicate: boolean;
  /** True when the Worker doesn't know the word (src/game/unknownWord.ts): nothing was counted or kept. */
  unknown?: boolean;
  /** How many hidden words the guess is close to, so a hint shown far down the lyrics doesn't go unnoticed. */
  nearCount: number;
  /** Bumped on every new feedback, so the same message twice in a row still replays its animation. */
  seq: number;
  /** In a room: the local player, whose colour the line carries. */
  by?: RoomMember;
}

/**
 * Something that happened outside the round (a player joining the room) and
 * belongs in the feedback line. It shows until the outcome of the player's
 * next guess, which clears it; it never touches `feedback`, so the last found
 * word stays highlighted in the lyrics meanwhile.
 */
export interface Notice {
  text: string;
  /** Bumped on every notice, so the same message twice in a row still replays its animation. */
  seq: number;
  /** Set when the notice is another room member's guess: the line carries their colour. */
  by?: RoomMember;
  /** How that guess went; a notice about anything else is plain information. */
  outcome?: "found" | "missed";
  /** The key of the word that guess found, highlighted in the lyrics like the player's own. */
  foundKey?: string;
  /** A hint just became available: the dock offers to choose it. */
  hint?: boolean;
}

/** The room the player is in, as far as the round is concerned (see useRoom). */
export interface RoomSession {
  code: string;
  token: string;
  /** The local player's member id. */
  you: string;
}
