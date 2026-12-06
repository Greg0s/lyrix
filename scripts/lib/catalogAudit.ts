import { tokenize } from "../../src/game/tokenize";
import type { Song } from "../../src/game/types";
import { months, type CatalogEntry } from "../../worker/src/catalog";
import { LrclibUnavailableError } from "../../worker/src/lrclib";
import { resolveFromLrclib } from "../../worker/src/resolveSong";

/**
 * What one catalog entry looks like once LRCLIB has been asked for it. The
 * catalog is hand-written, LRCLIB is crowd-sourced, and nothing in the test
 * suite can tell you whether the two still agree — that needs the network.
 * check-catalog.ts drives the asking (auditEntry); everything else here is
 * pure, so the reporting itself stays unit-tested.
 */
export interface CatalogAudit {
  id: string;
  label: string;
  resolved: boolean;
  /** Why LRCLIB couldn't be asked about it at all, when it couldn't: says nothing about the entry. */
  unavailable?: string;
  sections: number;
  words: number;
  warnings: string[];
  /** Resolved, but below SHORT_SONG_WORDS and not one of the songs chosen before that became a minimum: fails the check. */
  tooShort?: true;
}

/** Formatting the Worker's cleanup is meant to have removed. Anything left is a new LRCLIB quirk worth a look — see worker/src/lyrics.ts. */
const LEFTOVERS: { pattern: RegExp; note: string }[] = [
  { pattern: /\[[^\]]*\]/, note: "bracketed annotation" },
  { pattern: /[♪♫♬]/, note: "musical-note filler" },
  { pattern: /\d{1,2}:\d{2}/, note: "what looks like a timestamp" },
];

/**
 * The fewest words a song may have to be added to the catalog (#87): below it
 * there is too little to work from for a real puzzle, and LRCLIB is probably
 * serving an excerpt anyway. Above resolveSong.ts's hard floor, which stays
 * where it is: the Worker never judges length, so no day already played can
 * change song over it.
 */
export const SHORT_SONG_WORDS = 60;

/**
 * The months whose songs were chosen before SHORT_SONG_WORDS became a
 * minimum. Their entries, and the spares of that time, are only warned
 * about: a song already scheduled is never swapped for its length (decided
 * with the developer). Every month after this one is held to it.
 */
export const LAST_MONTH_BEFORE_MINIMUM = "2027-01";

const SPARES_BEFORE_MINIMUM = ["tous-les-cris-les-sos", "le-temps-de-lamour", "la-seine"];

/** Ids exempt from the minimum: scheduled up to LAST_MONTH_BEFORE_MINIMUM, or a spare of that time. */
export const CHOSEN_BEFORE_MINIMUM: ReadonlySet<string> = new Set([
  ...Object.entries(months)
    .filter(([month]) => month <= LAST_MONTH_BEFORE_MINIMUM)
    .flatMap(([, entries]) => entries.map((entry) => entry.id)),
  ...SPARES_BEFORE_MINIMUM,
]);

function wordCount(lines: string[]): number {
  return lines.reduce((total, line) => total + tokenize(line).filter((token) => token.isWord).length, 0);
}

/** `unavailable`: LRCLIB couldn't be asked (see LrclibUnavailableError), so there is no song to audit. */
export function auditSong(entry: CatalogEntry, song: Song | null, unavailable?: string): CatalogAudit {
  const label = `${entry.artist} - ${entry.title}`;
  if (!song) {
    return {
      id: entry.id,
      label,
      resolved: false,
      ...(unavailable !== undefined ? { unavailable } : {}),
      sections: 0,
      words: 0,
      warnings: [],
    };
  }

  const lines = song.sections.flatMap((section) => section.lines);
  const words = wordCount(lines);
  const warnings: string[] = [];

  for (const { pattern, note } of LEFTOVERS) {
    const offending = lines.find((line) => pattern.test(line));
    if (offending !== undefined) warnings.push(`${note} survived the cleanup: ${JSON.stringify(offending)}`);
  }
  const tooShort = words < SHORT_SONG_WORDS && !CHOSEN_BEFORE_MINIMUM.has(entry.id);
  if (tooShort) {
    warnings.push(`only ${words} words, under the ${SHORT_SONG_WORDS} a new catalog song needs — replace it`);
  } else if (words < SHORT_SONG_WORDS) {
    warnings.push(`only ${words} words — LRCLIB may be serving an excerpt for this entry`);
  }

  return {
    id: entry.id,
    label,
    resolved: true,
    sections: song.sections.length,
    words,
    warnings,
    ...(tooShort ? { tooShort: true as const } : {}),
  };
}

/**
 * Asks LRCLIB about one entry, through the Worker's own path, and audits the
 * answer. A request LRCLIB didn't answer (a 503 under load, a timeout) is kept
 * apart from an answer with nothing usable: only the second says anything
 * about the entry. Any other error is a bug, and is thrown.
 */
export async function auditEntry(
  entry: CatalogEntry,
  resolve: (entry: CatalogEntry) => Promise<Song | null> = resolveFromLrclib
): Promise<CatalogAudit> {
  try {
    return auditSong(entry, await resolve(entry));
  } catch (error) {
    if (!(error instanceof LrclibUnavailableError)) throw error;
    return auditSong(entry, null, error.reason);
  }
}

const ID_COLUMN = 26;
const WARNING_INDENT = " ".repeat("  FAIL  ".length + ID_COLUMN);

export function formatAudit(audit: CatalogAudit): string {
  const id = audit.id.padEnd(ID_COLUMN);
  const head = audit.resolved
    ? `  ${audit.tooShort ? "SHORT" : "ok   "} ${id} ${audit.sections} sections, ${audit.words} words`
    : audit.unavailable !== undefined
      ? `  FAIL  ${id} LRCLIB didn't answer (${audit.unavailable}), retry later`
      : `  FAIL  ${id} no usable lyrics on LRCLIB`;
  return [head, ...audit.warnings.map((warning) => `${WARNING_INDENT} ! ${warning}`)].join("\n");
}

export function summarizeAudits(audits: CatalogAudit[]): {
  resolved: number;
  failed: number;
  warned: number;
  tooShort: number;
} {
  return {
    resolved: audits.filter((audit) => audit.resolved).length,
    failed: audits.filter((audit) => !audit.resolved).length,
    warned: audits.filter((audit) => audit.warnings.length > 0).length,
    tooShort: audits.filter((audit) => audit.tooShort).length,
  };
}

/** What to say about new songs under SHORT_SONG_WORDS, which fail the check: none when there are none. */
export function shortSongAdvice(audits: CatalogAudit[]): string | null {
  const short = audits.filter((audit) => audit.tooShort).map((audit) => audit.id);
  if (short.length === 0) return null;
  return (
    `${short.join(", ")} ${short.length === 1 ? "has" : "have"} fewer than ${SHORT_SONG_WORDS} words: too thin a ` +
    "puzzle for a new catalog song. Replace " + (short.length === 1 ? "it" : "them") + " in worker/src/catalog.ts " +
    "(an entry not yet played), or retry alone (--song <id>) if LRCLIB may have served an excerpt."
  );
}

/**
 * What to say about the entries that didn't resolve. An LRCLIB that didn't
 * answer is told apart from one with nothing usable, but a proxy answering in
 * its place, or an empty answer under load, can still make a blocked or down
 * LRCLIB look like a wrong artist/title — except that it takes the whole
 * catalog down with it, and one bad entry doesn't.
 */
export function failureAdvice(audits: CatalogAudit[]): string | null {
  const { resolved, failed } = summarizeAudits(audits);
  if (failed === 0) return null;
  const unanswered = audits.filter((audit) => audit.unavailable !== undefined).length;
  if (unanswered > 0) {
    return (
      `LRCLIB didn't answer for ${unanswered} ${unanswered === 1 ? "entry" : "entries"}, which says nothing ` +
      "about them: run those again alone (--song <id>) a little later before touching worker/src/catalog.ts."
    );
  }
  if (resolved === 0 && audits.length > 1) {
    return (
      "Every entry failed, which is far likelier to mean LRCLIB was unreachable (outage, rate limit, " +
      "a proxy in the way) than that the whole catalog is wrong. Confirm lrclib.net answers from this " +
      "machine before editing worker/src/catalog.ts."
    );
  }
  return (
    "An unresolved entry is not fatal: the day it comes up, the Worker falls through to the next catalog " +
    "song, and keeps it for that day. Fix it by correcting the artist/title in worker/src/catalog.ts to match LRCLIB's spelling, or " +
    "by replacing the entry."
  );
}

/** Catalog ids key the day's pick, the song cache and the KV similarity tables, so a duplicate silently makes two entries share one round. */
export function duplicateCatalogIds(entries: CatalogEntry[]): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) duplicates.add(entry.id);
    seen.add(entry.id);
  }
  return [...duplicates];
}
