import { songNumberKeys } from "../../src/game/mask";
import { clampScore, NEAR_SCORE, numberProximityScore } from "../../src/game/similarity";
import { wordPositions } from "../../src/game/slots";
import { isNumberWord } from "../../src/game/tokenize";
import type { NearSlot, Song } from "../../src/game/types";
import { SAMPLE_SIMILARITY_SCORES, sampleNearTable } from "./sampleSimilarity";

/**
 * Precomputed per-song similarity tables, read from Workers KV.
 *
 * Nothing is computed here: the whole point of the design is that the
 * embedding maths happens offline (scripts/build-similarity-table.ts) and the
 * request path is a single KV read plus a couple of lookups in its text. See
 * CLAUDE.md ("Semantic proximity scoring") for the pipeline. The one thing
 * worked out per guess is how close a guessed number is to the song's own
 * numbers, which is arithmetic, not embeddings (see numberHint).
 */

/** Bump whenever the stored shape, or what its scores mean, changes, so stale tables are ignored rather than misread. */
export const SIMILARITY_TABLE_VERSION = 3;

/** The slice of a Workers `KVNamespace` we use — narrow on purpose, so tests can pass a plain fake. */
export interface SimilarityKv {
  get(key: string, options?: { cacheTtl?: number }): Promise<string | null>;
}

export interface SimilarityEnv {
  /** Optional: when the namespace isn't bound, guesses simply come back without a score. */
  SIMILARITY?: SimilarityKv;
  /** Dev/e2e only — see sampleSimilarity.ts. Never set in production. */
  SIMILARITY_SAMPLE?: string;
}

/** A table as it is built and stored, in JSON. The Worker never holds one: it reads the stored text in place (TableReader). */
export interface SimilarityTable {
  version: number;
  songId: string;
  /** Identifier of the embedding model the table was built from, for traceability. */
  model: string;
  /** Normalized word -> 0-100 score. Tens of thousands of entries in production. */
  scores: Record<string, number>;
  /** The song words `near` points at, by index: each one is written once, however many words are close to it. */
  targets: string[];
  /**
   * Normalized word -> the song words it is close to, as flat
   * [targetIndex, score, targetIndex, score, …] pairs, closest first, each
   * score at least NEAR_SCORE. A word close to no song word has no entry, and
   * neither do the song's own words (guessing one reveals it) nor function
   * words (see src/game/functionWords.ts).
   */
  near: Record<string, number[]>;
}

/**
 * What a guess asks of a table, however the table is held: the stored text
 * itself (openStoredTable), or an object already parsed (tableReader).
 */
export interface TableReader {
  readonly songId: string;
  readonly model: string;
  /** See SimilarityTable. */
  readonly targets: readonly string[];
  /** What the table holds as `key`'s score, as stored: undefined for a word it doesn't cover. */
  score(key: string): unknown;
  /** What it holds as `key`'s placements, as stored: undefined for a word close to no song word. */
  near(key: string): unknown;
}

/** What a missed guess is told: how close it is overall, and which hidden words it is close to. */
export interface ProximityHint {
  score: number | null;
  near: NearSlot[];
}

/** A song word a table says a guess is close to. Worker and tooling only: `target` is exactly what the player is looking for. */
export interface NearTarget {
  target: string;
  score: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseSimilarityTable(value: unknown): SimilarityTable | null {
  if (!isRecord(value)) return null;
  if (value.version !== SIMILARITY_TABLE_VERSION) return null;
  if (typeof value.songId !== "string") return null;
  if (!isRecord(value.scores) || !isRecord(value.near)) return null;
  // A few hundred song words at most, so they are checked whole, unlike the maps.
  const targets: unknown = value.targets;
  if (!Array.isArray(targets) || !targets.every((target: unknown) => typeof target === "string")) return null;

  return {
    version: SIMILARITY_TABLE_VERSION,
    songId: value.songId,
    model: typeof value.model === "string" ? value.model : "unknown",
    // Entries are validated on lookup rather than up front: a table holds ~50k words.
    scores: value.scores as Record<string, number>,
    targets: targets as string[],
    near: value.near as Record<string, number[]>,
  };
}

function own(record: Readonly<Record<string, unknown>>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

/** A parsed table, read by key: the dev placeholder, the tooling, and a stored table laid out in an unexpected way. */
export function tableReader(table: SimilarityTable): TableReader {
  const { songId, model, targets, scores, near } = table;
  return { songId, model, targets, score: (key) => own(scores, key), near: (key) => own(near, key) };
}

// How `npm run similarity:build` lays a table out: JSON.stringify of a
// SimilarityTable, its properties in the order the interface gives them. No
// word can fake one of these: a quote inside a JSON string is escaped.
const STORED_HEAD = /^\{"version":(\d+),"songId":("(?:[^"\\]|\\.)*"),"model":("(?:[^"\\]|\\.)*"),"scores":\{/;
const TARGETS_MARK = '},"targets":[';
const NEAR_MARK = '],"near":{';
const STORED_TAIL = "}}";

/** Where `key`'s value starts in the inside of a flat JSON object, or -1. */
function valueStart(inside: string, key: string): number {
  const mark = `${JSON.stringify(key)}:`;
  const at = inside.indexOf(mark);
  return at === -1 ? -1 : at + mark.length;
}

/**
 * A stored table read where it lies, without parsing it. JSON.parse of a
 * production table (1.3 MB, ~50k words) built tens of thousands of strings
 * and arrays for the handful a day's guesses ask about: about 33 ms of CPU,
 * where the Workers Free plan allows a request 10, on the first missed guess
 * of every isolate and again each time the memo expired. Opening one is now
 * a few searches of its text, and a lookup one more, native and under half a
 * millisecond for a word it doesn't hold; words are stored most frequent
 * first, so the ones players type are found near its start.
 *
 * Null when the text isn't laid out as expected: readStoredTable parses it then.
 */
function openStoredTable(raw: string): TableReader | null {
  const head = STORED_HEAD.exec(raw);
  if (!head || Number(head[1]) !== SIMILARITY_TABLE_VERSION || !raw.endsWith(STORED_TAIL)) return null;
  const targetsAt = raw.indexOf(TARGETS_MARK, head[0].length);
  const nearAt = targetsAt === -1 ? -1 : raw.indexOf(NEAR_MARK, targetsAt);
  if (nearAt === -1) return null;

  // Views on `raw`, not copies: each search stays within its half of the table.
  const scores = raw.slice(head[0].length, targetsAt);
  const near = raw.slice(nearAt + NEAR_MARK.length, -STORED_TAIL.length);
  const targets: unknown = JSON.parse(raw.slice(targetsAt + TARGETS_MARK.length - 1, nearAt + 1));
  if (!Array.isArray(targets) || !targets.every((target: unknown) => typeof target === "string")) return null;

  // One guess asks for its score more than once: is the word known, then how close.
  let lastKey: string | null = null;
  let lastScore: unknown;
  return {
    songId: JSON.parse(head[2]) as string,
    model: JSON.parse(head[3]) as string,
    targets: targets as string[],
    score(key) {
      if (key === lastKey) return lastScore;
      const at = valueStart(scores, key);
      const end = at === -1 ? -1 : scores.indexOf(",", at);
      lastKey = key;
      lastScore = at === -1 ? undefined : Number(scores.slice(at, end === -1 ? undefined : end));
      return lastScore;
    },
    near(key) {
      const at = valueStart(near, key);
      if (at === -1) return undefined;
      try {
        return JSON.parse(near.slice(at, near.indexOf("]", at) + 1)) as unknown;
      } catch {
        // Not a list: no placement, never a failed guess.
        return undefined;
      }
    },
  };
}

/** The table a stored value holds, or null for one that isn't a readable table of this version. */
export function readStoredTable(raw: string): TableReader | null {
  try {
    const opened = openStoredTable(raw);
    if (opened) return opened;
    const parsed = parseSimilarityTable(JSON.parse(raw) as unknown);
    return parsed ? tableReader(parsed) : null;
  } catch {
    return null;
  }
}

// Dev-only, once per isolate: without this, the placeholder table's handful of
// scored words is only discoverable by reading sampleSimilarity.ts, and every
// other guess looks like the feature is broken rather than out of vocabulary.
let sampleModeAnnounced = false;

function announceSampleMode(): void {
  if (sampleModeAnnounced) return;
  sampleModeAnnounced = true;
  console.log(
    "similarity: SIMILARITY_SAMPLE is on — placeholder scores, not real embeddings. " +
      `Words that carry a score: ${Object.keys(SAMPLE_SIMILARITY_SCORES).join(", ")}. ` +
      `Those scoring ${NEAR_SCORE} or more also show up in place of a few hidden words, picked arbitrarily. ` +
      "A number is compared by value with the song's numbers, if it has any. " +
      "Anything else scores null, and a word that is in the lyrics is revealed instead."
  );
}

/**
 * A bound namespace with nothing usable in it for the song in play is the one
 * failure this feature cannot show: every guess simply comes back unscored,
 * exactly as if scoring were switched off. So it says so itself, once per song
 * per isolate, rather than leaving it to be guessed from silence.
 */
const announcedTables = new Set<string>();

function announceTableProblem(songId: string, problem: string): void {
  if (announcedTables.has(songId)) return;
  announcedTables.add(songId);
  console.warn(
    `similarity: ${problem} Guesses for it come back without a score. ` +
      "Locally, npm run dev:debug builds today's table and loads it; " +
      "for production, npm run similarity:build then wrangler kv bulk put --remote (see CLAUDE.md)."
  );
}

/**
 * How long KV may answer a read from the colo's cache instead of going to a
 * central store. Tables are rebuilt only when a song joins the catalog, so an
 * hour costs nothing and spares a cold isolate the slow path.
 */
const KV_CACHE_TTL_SECONDS = 3600;

/**
 * How long this isolate keeps a table it has read: over a megabyte out of KV,
 * the same for every player all day. No use reading it again sooner: the read
 * itself may be answered from the colo's cache for KV_CACHE_TTL_SECONDS (an
 * hour) anyway, and a table changes when a song joins the catalog, before
 * anyone plays it.
 */
export const TABLE_MEMO_TTL_MS = 30 * 60 * 1000;

/**
 * A miss is remembered too, so a song with no table doesn't pay a KV read per
 * guess — but only briefly, so a table uploaded mid-round shows up quickly.
 */
const MISS_MEMO_TTL_MS = 60 * 1000;

interface MemoizedTable {
  /**
   * What the entry was produced from. Deliberately *not* the binding object
   * itself: a Worker has one SIMILARITY namespace, so identity would add no
   * safety in production, and keying on it would silently disable the memo for
   * good if the runtime ever handed out a fresh binding object per request.
   * Tests get their isolation from resetSimilarityMemo() instead.
   */
  bound: boolean;
  sample: boolean;
  songId: string;
  table: TableReader | null;
  expiresAt: number;
}

/**
 * How many songs' tables an isolate keeps. Today's song is not the only one
 * in play: the archives let players spread over the last 30 days, and a
 * single slot would make two players on different days read a whole table
 * again on every guess of either. A table is over a megabyte of text, so the
 * least recently used goes past this many.
 */
const MAX_MEMOIZED_TABLES = 8;

/** By song id, least recently used first (a Map iterates in insertion order, and a hit is re-inserted). */
const memoized = new Map<string, MemoizedTable>();

/**
 * Tables being read right now, by song and configuration. Guesses arriving
 * together on a cold isolate (or just after a table's memo expired) used to
 * each read the whole table from KV, all for the same result. They now wait
 * for the first one's.
 */
const reading = new Map<string, Promise<TableReader | null | undefined>>();

/** Drops the isolate's tables, and what it has already said about them. For tests; production relies on the TTLs above. */
export function resetSimilarityMemo(): void {
  memoized.clear();
  reading.clear();
  announcedTables.clear();
}

function memoizedFor(env: SimilarityEnv, songId: string, now: number): MemoizedTable | null {
  const entry = memoized.get(songId);
  if (!entry || entry.expiresAt <= now) return null;
  if (entry.bound !== (env.SIMILARITY !== undefined)) return null;
  if (entry.sample !== (env.SIMILARITY_SAMPLE === "1")) return null;
  memoized.delete(songId);
  memoized.set(songId, entry);
  return entry;
}

function remember(entry: MemoizedTable): void {
  memoized.delete(entry.songId);
  memoized.set(entry.songId, entry);
  if (memoized.size > MAX_MEMOIZED_TABLES) {
    const oldest = memoized.keys().next();
    if (!oldest.done) memoized.delete(oldest.value);
  }
}

/**
 * A KV read that failed: no score for this guess, but nothing remembered
 * either - KV not answering is not "no table" (`docs/LEARNINGS.md`,
 * 2026-11-16), so the next guess asks again.
 */
const READ_FAILED = Symbol("similarity read failed");

/** The dev placeholder's table for `song` (sampleSimilarity.ts). */
function sampleTable(song: Song): TableReader {
  announceSampleMode();
  return tableReader({
    version: SIMILARITY_TABLE_VERSION,
    songId: song.id,
    model: "sample",
    scores: SAMPLE_SIMILARITY_SCORES,
    ...sampleNearTable(song),
  });
}

async function readTable(
  env: SimilarityEnv,
  songId: string,
  sample: () => TableReader | null
): Promise<TableReader | null | typeof READ_FAILED> {
  if (env.SIMILARITY) {
    let raw: string | null;
    try {
      raw = await env.SIMILARITY.get(songId, { cacheTtl: KV_CACHE_TTL_SECONDS });
    } catch (error) {
      console.warn(`similarity: reading the table of "${songId}" failed`, error);
      return READ_FAILED;
    }
    if (raw === null) {
      announceTableProblem(songId, `the SIMILARITY namespace holds no table for "${songId}".`);
    } else {
      const stored = readStoredTable(raw);
      if (stored) return stored;
      // A table that can't be read is not a reason to serve the placeholder in
      // its place: a wrong score is worse than none, and the log says which.
      announceTableProblem(
        songId,
        `the table stored for "${songId}" isn't a readable version ${SIMILARITY_TABLE_VERSION} table, so it is ignored.`
      );
      return null;
    }
  }

  return env.SIMILARITY_SAMPLE === "1" ? sample() : null;
}

function sharedTable(
  env: SimilarityEnv,
  songId: string,
  sampled: () => TableReader | null
): Promise<TableReader | null | undefined> {
  const now = Date.now();
  const hit = memoizedFor(env, songId, now);
  if (hit) return Promise.resolve(hit.table);

  const bound = env.SIMILARITY !== undefined;
  const sample = env.SIMILARITY_SAMPLE === "1";
  const readingKey = `${songId}|${bound}|${sample}`;
  const pending = reading.get(readingKey);
  if (pending) return pending;

  // readTable never throws, so neither does this.
  const read = readTable(env, songId, sampled).then((table) => {
    if (table === READ_FAILED) return undefined;
    remember({
      bound,
      sample,
      songId,
      table,
      expiresAt: now + (table ? TABLE_MEMO_TTL_MS : MISS_MEMO_TTL_MS),
    });
    return table;
  });
  const shared = read.finally(() => reading.delete(readingKey));
  reading.set(readingKey, shared);
  return shared;
}

/**
 * The song's table: null when there is none (unbound, never uploaded,
 * unreadable), undefined when KV didn't answer just now - nothing is
 * remembered then, and the next guess asks again. Never throws.
 */
export function readSimilarityTable(env: SimilarityEnv, song: Song): Promise<TableReader | null | undefined> {
  return sharedTable(env, song.id, () => sampleTable(song));
}

/**
 * Reads a song's table before a guess needs it, so the first missed guess of
 * a cold isolate doesn't wait for over a megabyte to come out of KV: while the
 * round is handed out, or while the guess's own song is being read. Nothing to
 * do for the dev placeholder, which is built from the song. Never throws.
 */
export async function warmSimilarityTable(env: SimilarityEnv, songId: string): Promise<void> {
  if (!env.SIMILARITY || env.SIMILARITY_SAMPLE === "1") return;
  await sharedTable(env, songId, () => null);
}

/** Never throws: a KV hiccup or a malformed table degrades to "no score", never to a failed guess. */
export async function loadSimilarityTable(env: SimilarityEnv, song: Song): Promise<TableReader | null> {
  return (await readSimilarityTable(env, song)) ?? null;
}

/** `null` for a word the table doesn't cover, so the UI can tell "far away" from "unknown word". */
export function scoreFromTable(table: TableReader | null, key: string): number | null {
  const raw = table?.score(key);
  return typeof raw === "number" && Number.isFinite(raw) ? clampScore(raw) : null;
}

/** The song words a table says `key` is close to, closest first, with any malformed pair dropped. */
export function nearTargetsFromTable(table: TableReader | null, key: string): NearTarget[] {
  const pairs = table?.near(key);
  if (!table || !Array.isArray(pairs)) return [];

  const targets: NearTarget[] = [];
  for (let i = 0; i + 1 < pairs.length; i += 2) {
    const index: unknown = pairs[i];
    const raw: unknown = pairs[i + 1];
    if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= table.targets.length) continue;
    if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
    targets.push({ target: table.targets[index], score: clampScore(raw) });
  }
  return targets;
}

/**
 * Where a missed guess shows up: every position of every still-hidden song
 * word the table says it is close to, in reading order. Only positions and
 * numbers come out — which word sits at a position is exactly what the player
 * is trying to find.
 */
export function nearSlotsFromTable(
  table: TableReader | null,
  key: string,
  song: Song,
  foundKeys: ReadonlySet<string>
): NearSlot[] {
  const targets = nearTargetsFromTable(table, key);
  if (targets.length === 0) return [];

  // Only built for a guess that has somewhere to go.
  const positions = wordPositions(song);
  const slots: NearSlot[] = [];
  for (const { target, score } of targets) {
    // Checked again here, not only at build time, so raising NEAR_SCORE needs no rebuild.
    if (score < NEAR_SCORE || foundKeys.has(target)) continue;
    // A target the song doesn't hold (its lyrics changed on LRCLIB since the
    // table was built) simply has no position to point at.
    for (const position of positions.get(target) ?? []) slots.push({ position, score });
  }
  return slots.sort((a, b) => a.position - b.position);
}

/**
 * The hint for a guessed number. The model behind the tables has no vector for
 * "2015", so a number is compared by value with the song's own numbers instead
 * (see numberProximityScore): a list worked out once per song, a handful of
 * entries at most, and plain arithmetic per guess. `null` when the song has no
 * number to compare with, like any word the table doesn't cover.
 */
export function numberHint(song: Song, key: string, foundKeys: ReadonlySet<string>): ProximityHint {
  const numbers = songNumberKeys(song);
  if (numbers.length === 0) return { score: null, near: [] };

  const positions = wordPositions(song);
  let score = 0;
  const near: NearSlot[] = [];
  for (const target of numbers) {
    const closeness = numberProximityScore(key, target);
    score = Math.max(score, closeness);
    if (closeness < NEAR_SCORE || foundKeys.has(target)) continue;
    for (const position of positions.get(target) ?? []) near.push({ position, score: closeness });
  }
  return { score, near: near.sort((a, b) => a.position - b.position) };
}

/** The hint for a missed guess, from the song's table (null: none, so no hint of any kind). */
export function hintFromTable(
  table: TableReader | null,
  song: Song,
  key: string,
  foundKeys: ReadonlySet<string>
): ProximityHint {
  // No table, no hint of any kind, numbers included: the feature is simply off.
  if (!table) return { score: null, near: [] };
  if (isNumberWord(key)) return numberHint(song, key, foundKeys);
  const score = scoreFromTable(table, key);
  // A word's score is its best against any song word: under NEAR_SCORE, it is close to none.
  return { score, near: score === null || score < NEAR_SCORE ? [] : nearSlotsFromTable(table, key, song, foundKeys) };
}

/** One KV read per guess, for both halves of the hint. */
export async function proximityHint(
  env: SimilarityEnv,
  song: Song,
  key: string,
  foundKeys: ReadonlySet<string>
): Promise<ProximityHint> {
  return hintFromTable(await loadSimilarityTable(env, song), song, key, foundKeys);
}
