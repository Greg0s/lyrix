/** The dock's feedback line: what it says about a teammate's guess, a hint unlocked or revealed. */
import { AUDIO_HINT, hintLabel, waitingHints, type ExtractHint } from "../game/hints";
import { memberName, type RoomGuess, type RoomMember } from "../game/room";
import type { HintChoice, RoundHints } from "../game/types";
import type { Feedback, Notice } from "./gameTypes";

export function nextSeq(previous: Feedback | null): number {
  return (previous?.seq ?? 0) + 1;
}

/** Another member's guess, as the dock's feedback line tells it. The winning word is never named: it would give the answer away. */
export function teammateNotice(guess: RoomGuess, you: string, seq: number, winning: boolean): Notice {
  const name = memberName(guess.by, you);
  if (winning) return { text: `${name} a trouvé la chanson !`, seq, by: guess.by, outcome: "found" };
  return guess.found
    ? { text: `${name} a trouvé « ${guess.display} » !`, seq, by: guess.by, outcome: "found", foundKey: guess.key }
    : { text: `${name} a proposé « ${guess.display} », sans succès.`, seq, by: guess.by, outcome: "missed" };
}

/** Whether `after` makes a hint available that `before` didn't: the one moment the dock says so. */
export function hintUnlocked(
  before: RoundHints | undefined,
  after: RoundHints | undefined,
  extract: ExtractHint = "offered"
): boolean {
  return after !== undefined && waitingHints(after, extract) > 0 && (before === undefined || waitingHints(before, extract) === 0);
}

/** A guess made a hint available. The word it found, if any, stays highlighted in the lyrics. */
export function unlockNotice(seq: number, group: boolean, foundKey?: string): Notice {
  const text = group ? "Un indice est débloqué pour le groupe." : "Un indice est débloqué.";
  return { text, seq, hint: true, ...(foundKey !== undefined ? { foundKey } : {}) };
}

/** A hint just revealed, as the dock tells it: by the player ("Époque : Années 90") or by a teammate. */
export function revealNotice(id: HintChoice, hints: RoundHints | undefined, seq: number, by?: RoomMember, you?: string): Notice {
  const label = hintLabel(id);
  if (id === AUDIO_HINT) {
    // Nothing to read out: the card holds the player.
    if (by && you !== undefined) {
      return { text: `${memberName(by, you)} a révélé l'extrait de la chanson : à écouter dans les indices.`, seq, by };
    }
    return { text: "L'extrait de la chanson est à écouter dans les indices.", seq };
  }
  const value = hints?.values[id];
  if (by && you !== undefined) {
    const name = memberName(by, you);
    return { text: value ? `${name} a révélé l'indice ${label} : ${value}.` : `${name} a révélé l'indice ${label}.`, seq, by };
  }
  return { text: value ? `${label} : ${value}.` : `Indice ${label} révélé.`, seq };
}
