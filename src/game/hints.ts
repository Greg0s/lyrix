import type { HintChoice, HintId, RoundHints } from "./types";

/**
 * A song's hints (decided with the developer): the same three every day, of
 * comparable strength, so which to take depends on what the lyrics already
 * gave away. One more may be revealed at each threshold of guesses, and the
 * player picks which among those left; unlocking one never reveals it. Their
 * text lives on the Worker alone (worker/src/songFacts.ts). Shared by both
 * sides: the Worker checks a reveal against these rules, the card words them.
 */

/** In the order the card shows them. */
export const HINT_IDS: readonly HintId[] = ["era", "artistType", "style"];

export const HINT_LABELS: Readonly<Record<HintId, string>> = {
  era: "Époque",
  artistType: "Type d'artiste",
  style: "Style",
};

/** Guesses at which one more hint may be revealed: the first, the second, the third. */
export const HINT_THRESHOLDS: readonly number[] = [50, 100, 150];

/**
 * The fourth hint, a last resort (decided with the developer): a few seconds
 * of the song itself, far stronger than the others and of no use to a player
 * without sound, so it is no part of their choice. It unlocks on its own, at
 * AUDIO_HINT_THRESHOLD guesses, whichever hints were taken; the Worker cuts
 * those seconds from the start of Deezer's extract (worker/src/hintAudio.ts).
 */
export const AUDIO_HINT = "audio";
export const AUDIO_HINT_LABEL = "Extrait";
export const AUDIO_HINT_THRESHOLD = 250;
/** How much of the song the extract hint plays, in seconds. */
export const AUDIO_HINT_SECONDS = 5;
/** A reveal of the extract refused because Deezer has none of the song: the 404's `code`, nothing spent. */
export const NO_HINT_AUDIO = "NO_HINT_AUDIO";
export const NO_HINT_AUDIO_MESSAGE = "Pas d'extrait pour cette chanson.";
/** Every hint a song has, the extract included. */
export const TOTAL_HINTS = HINT_IDS.length + 1;

/**
 * What becomes of the extract hint on this screen: "offered", "missing" for a
 * song Deezer has none of (its row says so), or "hidden" in the Android app,
 * which shows nothing of Deezer's (src/androidApp.ts): as if there were only
 * three hints, a teammate's reveal of the extract included.
 */
export type ExtractHint = "offered" | "missing" | "hidden";

/** What the card counts hints out of. */
export function totalHints(extract: ExtractHint = "offered"): number {
  return extract === "hidden" ? HINT_IDS.length : TOTAL_HINTS;
}

export function isHintId(value: unknown): value is HintId {
  return typeof value === "string" && (HINT_IDS as readonly string[]).includes(value);
}

export function isHintChoice(value: unknown): value is HintChoice {
  return value === AUDIO_HINT || isHintId(value);
}

/** What the card and the dock call a hint. */
export function hintLabel(id: HintChoice): string {
  return id === AUDIO_HINT ? AUDIO_HINT_LABEL : HINT_LABELS[id];
}

/** Whether the extract hint may be revealed now: its threshold reached, not yet revealed. */
export function canRevealAudio({ tried, audio }: { tried: number; audio: boolean }): boolean {
  return !audio && tried >= AUDIO_HINT_THRESHOLD;
}

/** How many hints a round has revealed, the extract included unless it is hidden. */
export function revealedHintCount(hints: RoundHints, extract: ExtractHint = "offered"): number {
  return hints.used.length + (hints.audio !== undefined && extract !== "hidden" ? 1 : 0);
}

/** How many hints wait to be picked right now: the three's and the extract (only while it is `offered`). */
export function waitingHints(hints: RoundHints, extract: ExtractHint = "offered"): number {
  const audio = extract === "offered" && canRevealAudio({ tried: hints.tried, audio: hints.audio !== undefined });
  return availableHints(hints) + (audio ? 1 : 0);
}

/** How many hints `tried` guesses allow revealed in all. */
export function unlockedHints(tried: number): number {
  return HINT_THRESHOLDS.filter((threshold) => tried >= threshold).length;
}

/** What a reveal is checked against: the guess count and the hints already taken. */
export interface HintCounts {
  tried: number;
  used: readonly HintId[];
}

/** How many hints may be revealed right now: unlocked, not yet taken. */
export function availableHints({ tried, used }: HintCounts): number {
  return Math.max(0, unlockedHints(tried) - used.length);
}

/** Whether `id` may be revealed now: not already, and a threshold reached that no hint has used up. */
export function canReveal(hints: HintCounts, id: HintId): boolean {
  return !hints.used.includes(id) && availableHints(hints) > 0;
}

/** Hints as a storage entry or a room message carries them: parsed, never trusted. */
export function parseRoundHints(value: unknown): RoundHints | null {
  if (typeof value !== "object" || value === null) return null;
  const { tried, used, values } = value as Record<string, unknown>;
  if (typeof tried !== "number" || !Number.isInteger(tried) || tried < 0) return null;
  if (!Array.isArray(used) || !used.every(isHintId) || new Set(used).size !== used.length) return null;
  if (typeof values !== "object" || values === null) return null;
  const texts: Partial<Record<HintId, string>> = {};
  for (const id of HINT_IDS) {
    const text = (values as Record<string, unknown>)[id];
    if (typeof text === "string") texts[id] = text;
  }
  const { audio } = value as Record<string, unknown>;
  return { tried, used, values: texts, ...(typeof audio === "string" ? { audio } : {}) };
}

/** "missing": the extract's row, for a song Deezer has none of. */
export type HintRowKind = "choice" | "revealed" | "locked" | "unused" | "missing";

export interface HintRow {
  id: HintChoice;
  label: string;
  /** A button while it can be picked; its value once revealed; locked until a threshold allows it; "unused" once won without it. */
  kind: HintRowKind;
  /** Only for a revealed or unused row of the three. */
  value?: string;
  /** Only for the extract's row once revealed: the token its seconds are asked for by. */
  audio?: string;
}

/** The extract's row, always last. */
function audioRow(hints: RoundHints, victory: boolean, extract: ExtractHint): HintRow {
  const base = { id: AUDIO_HINT, label: AUDIO_HINT_LABEL } as const;
  if (hints.audio !== undefined) return { ...base, kind: "revealed", audio: hints.audio };
  if (victory) return { ...base, kind: "unused" };
  if (hints.tried < AUDIO_HINT_THRESHOLD) return { ...base, kind: "locked" };
  return { ...base, kind: extract === "missing" ? "missing" : "choice" };
}

/** One row per hint, always in display order: a row never moves when its hint is revealed. */
export function hintRows(hints: RoundHints, victory: boolean, extract: ExtractHint = "offered"): HintRow[] {
  const available = availableHints(hints) > 0;
  const rows = HINT_IDS.map((id): HintRow => {
    const label = HINT_LABELS[id];
    const value = hints.values[id];
    const used = hints.used.includes(id);
    if (victory && value !== undefined) return { id, label, kind: used ? "revealed" : "unused", value };
    if (used && value !== undefined) return { id, label, kind: "revealed", value };
    return { id, label, kind: available && !used ? "choice" : "locked" };
  });
  return extract === "hidden" ? rows : [...rows, audioRow(hints, victory, extract)];
}

export interface HintMeter {
  label: string;
  /** The threshold the meter starts from (the previous one, or 0) and the one it runs to. */
  from: number;
  to: number;
  now: number;
}

/** What the card says around its rows, from its counts alone. */
export interface HintCardText {
  /** "1 à choisir" while a hint is waiting; null otherwise (the card shows the counter instead). */
  badge: string | null;
  /** "1 / 4": hints revealed out of all, the extract included. */
  counter: string;
  intro: string | null;
  meter: HintMeter | null;
  footer: string | null;
  /** The footer is a "found it without a hint" to be proud of. */
  proud: boolean;
}

/** "50", "50 et 100", "50, 100 et 150". */
function listThresholds(thresholds: readonly number[]): string {
  if (thresholds.length < 2) return thresholds.join("");
  return `${thresholds.slice(0, -1).join(", ")} et ${thresholds[thresholds.length - 1]}`;
}

/** The thresholds still to come, the extract's included unless it is hidden, as the card's last line words them; null when none is. */
function laterText(later: readonly number[], tried: number, group: boolean, extract: ExtractHint): string | null {
  const suffix = group ? " du groupe" : "";
  const audio =
    extract !== "hidden" && tried < AUDIO_HINT_THRESHOLD ? `l'extrait à ${AUDIO_HINT_THRESHOLD} essais${suffix}` : null;
  if (later.length === 0) return audio ? `Puis ${audio}.` : null;
  const next =
    later.length === 1
      ? `Le suivant à ${later[0]} essais`
      : `Les suivants à ${later.slice(0, -1).join(", ")} puis ${later[later.length - 1]} essais`;
  return audio ? `${next}, ${audio}.` : `${next}${suffix}.`;
}

/**
 * The hints card's wording. `group`: the round is a room's, whose guesses all
 * count and whose hints anyone reveals for everyone.
 */
export function hintCardText(
  hints: RoundHints,
  { victory, group, extract = "offered" }: { victory: boolean; group: boolean; extract?: ExtractHint }
): HintCardText {
  const total = HINT_IDS.length;
  const used = hints.used.length;
  const revealed = revealedHintCount(hints, extract);
  const counter = `${revealed} / ${totalHints(extract)}`;
  if (victory) {
    const footer = revealed === 0 ? "Trouvée sans indice !" : `Trouvée avec ${revealed} indice${revealed > 1 ? "s" : ""}.`;
    return { badge: null, counter, intro: null, meter: null, footer, proud: revealed === 0 };
  }

  const unlocked = unlockedHints(hints.tried);
  const available = availableHints(hints);
  const waiting = waitingHints(hints, extract);
  const later = HINT_THRESHOLDS.slice(unlocked);
  if (available > 0) {
    let intro = "Choisis l'indice à révéler.";
    if (group) intro = "Pour tout le groupe : le premier qui choisit le révèle à tous.";
    else if (total - used === 1) intro = "Il reste un dernier indice à révéler.";
    else if (used > 0) intro = "Choisis le deuxième indice.";
    return { badge: `${waiting} à choisir`, counter, intro, meter: null, footer: laterText(later, hints.tried, group, extract), proud: false };
  }
  if (waiting > 0) {
    // The three taken: only the extract waits.
    const intro = group
      ? "Pour tout le groupe : l'extrait de la chanson, à écouter."
      : "Il reste l'extrait de la chanson, à écouter.";
    return { badge: `${waiting} à choisir`, counter, intro, meter: null, footer: null, proud: false };
  }
  if (revealed >= TOTAL_HINTS || (extract !== "offered" && used >= total)) {
    return { badge: null, counter, intro: null, meter: null, footer: "Tous les indices sont révélés.", proud: false };
  }
  if (used >= total) {
    // The three taken, the extract still to come.
    const meter: HintMeter = {
      label: "Extrait de la chanson",
      from: HINT_THRESHOLDS[total - 1] as number,
      to: AUDIO_HINT_THRESHOLD,
      now: hints.tried,
    };
    return { badge: null, counter, intro: null, meter, footer: null, proud: false };
  }

  const to = HINT_THRESHOLDS[unlocked] as number;
  const meter: HintMeter = {
    label: unlocked === 0 ? "Premier indice" : "Prochain indice",
    from: HINT_THRESHOLDS[unlocked - 1] ?? 0,
    to,
    now: hints.tried,
  };
  const footer =
    unlocked === 0
      ? `Un indice à ${listThresholds(HINT_THRESHOLDS)} essais${group ? " du groupe" : ""} : à chaque fois, ${group ? "le groupe choisit" : "tu choisis"} lequel.${extract === "hidden" ? "" : ` Puis l'extrait de la chanson à ${AUDIO_HINT_THRESHOLD}.`}`
      : null;
  return { badge: null, counter, intro: null, meter, footer, proud: false };
}
