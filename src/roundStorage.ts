import type { TriedWord } from "./hooks/gameTypes";
import type { ArchiveEntry } from "./game/archive";
import { archiveDays, isDayKey, utcDay } from "./game/daily";
import { revealedWords, wordCount } from "./game/delta";
import { AUDIO_HINT, parseRoundHints } from "./game/hints";
import { parseNearSlots } from "./game/slots";
import type { DisplayToken, RoundHints, RoundView } from "./game/types";

/** Every hint a round revealed, the extract included (AUDIO_HINT): what tells two tabs' rounds apart. */
export function hintsTaken(hints: RoundHints): string[] {
  return hints.audio !== undefined ? [...hints.used, AUDIO_HINT] : [...hints.used];
}

export type { ArchiveEntry };

/**
 * One round per day, so the archives can resume any of the last ARCHIVE_DAYS:
 *
 * - `lyrix:day:<day>`: the sealed state and the words tried. A few kilobytes:
 *   the Worker rebuilds the view from the state (POST /api/round/resume).
 * - `lyrix:view:<day>`: the whole masked view, for today only, so a reload
 *   resumes today's round without waiting on the network. A view is tens of
 *   kilobytes (about 47 KB for a 450-word song), thirty of them would crowd
 *   localStorage's few megabytes. Written only when it changes, which a view
 *   only does by revealing words: a missed guess rewrites the day's state,
 *   never the view. So the view holds no state of its own, only how many
 *   words it shows revealed, which the day's entry must agree with. Nor
 *   does it hold the round's hints, which change with every guess: the
 *   day's entry keeps them, next to the state they were sealed in.
 * - `lyrix:archive`: a summary per day (title as left, share revealed, tries,
 *   won), all the archives screen reads.
 *
 * Days that left the window are deleted, and a past day's view with them.
 */
const DAY_PREFIX = "lyrix:day:";
const VIEW_PREFIX = "lyrix:view:";
const ARCHIVE_KEY = "lyrix:archive";
/** `lyrix:group:<day>:<room code>`: a room's progress, waiting to join the player's own (GroupSnapshot). */
const GROUP_PREFIX = "lyrix:group:";
/** Before the archives: one round, today's, forgotten at midnight. */
const LEGACY_KEY = "lyrix:round";

export interface SavedDay {
  state: string;
  triedWords: TriedWord[];
  /** Only for today's round: the view it can resume from without the network. */
  round?: RoundView;
  /** The hints revealed as of `state`, when the song has any. */
  hintsUsed?: readonly string[];
}

/** The day a storage key holds the round of, for a `storage` event from another tab; null for any other key. */
export function savedDayOfKey(key: string | null): string | null {
  if (key === null || !key.startsWith(DAY_PREFIX)) return null;
  const day = key.slice(DAY_PREFIX.length);
  return isDayKey(day) ? day : null;
}

// Parses rather than type-guards, so a round saved before proximity scoring
// existed (no `score` field), or before close words were shown in the lyrics
// (no `near` field), still loads instead of being thrown away, which would
// silently restart the player's puzzle.
function parseTriedWord(value: unknown): TriedWord | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.key !== "string" || typeof candidate.display !== "string") return null;
  if (typeof candidate.found !== "boolean") return null;
  const score = typeof candidate.score === "number" && Number.isFinite(candidate.score) ? candidate.score : null;
  return {
    key: candidate.key,
    display: candidate.display,
    found: candidate.found,
    score,
    near: parseNearSlots(candidate.near),
  };
}

function parseTriedWords(value: unknown): TriedWord[] | null {
  if (!Array.isArray(value)) return null;
  const triedWords: TriedWord[] = [];
  for (const entry of value) {
    const word = parseTriedWord(entry);
    if (!word) return null;
    triedWords.push(word);
  }
  return triedWords;
}

function isRoundView(value: unknown): value is RoundView {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.state === "string" &&
    typeof candidate.victory === "boolean" &&
    typeof candidate.title === "object" &&
    candidate.title !== null &&
    Array.isArray(candidate.sections)
  );
}

function isDisplayToken(value: unknown): value is DisplayToken {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.text === "string" && typeof candidate.isWord === "boolean" && typeof candidate.revealed === "boolean";
}

function parseArchiveEntry(value: unknown): ArchiveEntry | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (!Array.isArray(candidate.title) || !candidate.title.every(isDisplayToken)) return null;
  if (typeof candidate.percent !== "number" || typeof candidate.tries !== "number") return null;
  if (typeof candidate.victory !== "boolean") return null;
  return {
    title: candidate.title,
    percent: candidate.percent,
    victory: candidate.victory,
    tries: candidate.tries,
    ...(typeof candidate.artist === "string" ? { artist: candidate.artist } : {}),
  };
}

function readJson(storage: Storage, key: string): unknown {
  const raw = storage.getItem(key);
  return raw === null ? null : (JSON.parse(raw) as unknown);
}

interface DayEntry {
  state: string;
  triedWords: TriedWord[];
  /** Words the round showed revealed when saved; absent from an entry saved before views were written apart. */
  revealed?: number;
  /** The round's hints as of `state`; absent for a song without any, or from an entry saved before hints. */
  hints?: RoundHints;
}

function readDay(storage: Storage, day: string): DayEntry | null {
  const value = readJson(storage, DAY_PREFIX + day);
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  const triedWords = parseTriedWords(candidate.triedWords);
  if (typeof candidate.state !== "string" || !triedWords) return null;
  const hints = parseRoundHints(candidate.hints);
  return {
    state: candidate.state,
    triedWords,
    ...(typeof candidate.revealed === "number" ? { revealed: candidate.revealed } : {}),
    ...(hints ? { hints } : {}),
  };
}

/**
 * Today's saved view as the round to resume, when it stands for the state the
 * day carries on with: as many words revealed as the day's entry says, or, for
 * a view saved before views were written apart, the very same state.
 */
function resumableView(value: unknown, saved: DayEntry, today: string): RoundView | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  const { title, sections, victory, artist, year, cover, day } = candidate;
  if (typeof title !== "object" || title === null || !Array.isArray(sections) || typeof victory !== "boolean") {
    return null;
  }
  const current =
    typeof candidate.revealed === "number"
      ? candidate.revealed === saved.revealed
      : typeof candidate.state === "string" && candidate.state === saved.state;
  if (!current) return null;
  return {
    state: saved.state,
    // A view from before the archives has no day: it can only be today's.
    day: isDayKey(day) ? day : today,
    title: title as RoundView["title"],
    sections: sections as RoundView["sections"],
    victory,
    ...(typeof artist === "string" ? { artist } : {}),
    ...(typeof year === "number" ? { year } : {}),
    ...(typeof cover === "string" ? { cover } : {}),
    ...(saved.hints ? { hints: saved.hints } : {}),
  };
}

function readArchive(storage: Storage): Record<string, ArchiveEntry> {
  const value = readJson(storage, ARCHIVE_KEY);
  const archive: Record<string, ArchiveEntry> = {};
  if (typeof value !== "object" || value === null) return archive;
  for (const [day, raw] of Object.entries(value)) {
    const entry = parseArchiveEntry(raw);
    if (isDayKey(day) && entry) archive[day] = entry;
  }
  return archive;
}

/** What the archives keep of a round: never a hidden word's text, dev or post-victory hint included. */
function summarize(round: RoundView, triedWords: readonly TriedWord[]): ArchiveEntry {
  return {
    title: round.title.tokens.map(({ text, isWord, revealed }) => ({ text, isWord, revealed })),
    // Counted as revealedPercent() does, off the counts a guess keeps up to date (delta.ts) rather than a walk of the song.
    percent: wordCount(round) === 0 ? 0 : Math.floor((revealedWords(round) / wordCount(round)) * 100),
    victory: round.victory,
    tries: triedWords.length,
    ...(round.victory && round.artist !== undefined ? { artist: round.artist } : {}),
  };
}

/** The day a round is the song of; a view from before the archives (no `day`) is today's. */
function dayOf(round: RoundView, now: Date): string {
  return isDayKey(round.day) ? round.day : utcDay(now);
}

function storageKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key !== null) keys.push(key);
  }
  return keys;
}

/**
 * Brings storage in line with `now`: the round saved before the archives
 * becomes its day's entry (yesterday's included, which used to be lost at
 * midnight), days that left the window go, and so does any view but today's.
 */
function tidy(storage: Storage, now: Date): void {
  const today = utcDay(now);
  const window = new Set(archiveDays(now));

  const legacy = readJson(storage, LEGACY_KEY);
  if (legacy !== null) {
    storage.removeItem(LEGACY_KEY);
    const candidate = legacy as Record<string, unknown>;
    const triedWords = parseTriedWords(candidate.triedWords);
    if (typeof candidate.date === "string" && window.has(candidate.date) && isRoundView(candidate.round) && triedWords) {
      const round: RoundView = { ...candidate.round, day: candidate.date };
      write(storage, round, triedWords, today);
    }
  }

  const archive = readArchive(storage);
  let archiveChanged = false;
  for (const key of storageKeys(storage)) {
    if (key.startsWith(DAY_PREFIX) && !window.has(key.slice(DAY_PREFIX.length))) storage.removeItem(key);
    if (key.startsWith(GROUP_PREFIX) && !window.has(key.slice(GROUP_PREFIX.length, GROUP_PREFIX.length + 10))) {
      storage.removeItem(key);
    }
    if (key.startsWith(VIEW_PREFIX) && key.slice(VIEW_PREFIX.length) !== today) storage.removeItem(key);
  }
  for (const day of Object.keys(archive)) {
    if (window.has(day)) continue;
    delete archive[day];
    archiveChanged = true;
  }
  if (archiveChanged) storage.setItem(ARCHIVE_KEY, JSON.stringify(archive));
}

// Tidied once per storage per page: a day rolling over while the page stays
// open is caught by the next save.
const tidiedOn = new WeakMap<Storage, string>();

function tidyOnce(storage: Storage, now: Date): void {
  const today = utcDay(now);
  if (tidiedOn.get(storage) === today) return;
  tidiedOn.set(storage, today);
  tidy(storage, now);
}

function write(storage: Storage, round: RoundView, triedWords: TriedWord[], today: string): void {
  const day = isDayKey(round.day) ? round.day : today;
  const revealed = revealedWords(round);
  // What the view saved last showed: the same count, the same view, and a
  // missed guess doesn't serialize the whole song again.
  const before = day === today ? readDay(storage, day)?.revealed : undefined;
  const entry: DayEntry = { state: round.state, triedWords, revealed, ...(round.hints ? { hints: round.hints } : {}) };
  storage.setItem(DAY_PREFIX + day, JSON.stringify(entry));
  const archive = readArchive(storage);
  archive[day] = summarize(round, triedWords);
  storage.setItem(ARCHIVE_KEY, JSON.stringify(archive));
  // Last: the largest write, and the only one a full storage may refuse
  // without costing the day its progress.
  if (day === today && before !== revealed) {
    const { day: viewDay, title, sections, victory, artist, year, cover } = round;
    const view = {
      day: viewDay,
      title,
      sections,
      victory,
      ...(artist !== undefined ? { artist } : {}),
      ...(year !== undefined ? { year } : {}),
      ...(cover !== undefined ? { cover } : {}),
      revealed,
    };
    storage.setItem(VIEW_PREFIX + day, JSON.stringify(view));
  }
}

/** Today's round, ready to show without the network: only when its view was saved with it. */
export function loadSavedRound(
  storage: Storage | undefined = globalThis.localStorage,
  now: Date = new Date()
): { round: RoundView; triedWords: TriedWord[] } | null {
  const saved = loadSavedDay(utcDay(now), storage, now);
  return saved?.round ? { round: saved.round, triedWords: saved.triedWords } : null;
}

/** What is saved of a day's round: its state and tried words, plus its view when it is today's. */
export function loadSavedDay(
  day: string,
  storage: Storage | undefined = globalThis.localStorage,
  now: Date = new Date()
): SavedDay | null {
  if (!storage) return null;
  try {
    tidyOnce(storage, now);
    const saved = readDay(storage, day);
    if (!saved) return null;
    const { state, triedWords } = saved;
    const base: SavedDay = saved.hints ? { state, triedWords, hintsUsed: hintsTaken(saved.hints) } : { state, triedWords };
    if (day !== utcDay(now)) return base;
    // Should the view's write have failed, or another tab have saved since,
    // the view must not stand for another state than the round carries on with.
    const round = resumableView(readJson(storage, VIEW_PREFIX + day), saved, day);
    return round ? { ...base, round } : base;
  } catch {
    return null;
  }
}

/** Every day of the window the player has played, by day. */
export function loadArchive(
  storage: Storage | undefined = globalThis.localStorage,
  now: Date = new Date()
): Record<string, ArchiveEntry> {
  if (!storage) return {};
  try {
    tidyOnce(storage, now);
    return readArchive(storage);
  } catch {
    return {};
  }
}

export function saveRound(
  round: RoundView,
  triedWords: TriedWord[],
  storage: Storage | undefined = globalThis.localStorage,
  now: Date = new Date()
): void {
  if (!storage) return;
  try {
    tidyOnce(storage, now);
    write(storage, { ...round, day: dayOf(round, now) }, triedWords, utcDay(now));
  } catch {
    // localStorage can throw (private browsing, quota, disabled storage) - persistence is a nice-to-have, never fatal.
  }
}

/**
 * Persisting the round is a nice-to-have, and it is not small: a real song's
 * masked view is hundreds of tokens, so serializing it and handing it to
 * localStorage (a synchronous, disk-backed write) cost a few milliseconds
 * right where the player is waiting to see their guess appear. So the write
 * is scheduled instead of done inline, and only the latest one per day
 * survives: two guesses in quick succession write once, not twice.
 */
interface PendingWrite {
  round: RoundView;
  triedWords: TriedWord[];
  storage: Storage;
}

const pendingWrites = new Map<string, PendingWrite>();
/** Rooms' progress waiting to be written, by storage key: see saveGroupSnapshotSoon. */
const pendingSnapshots = new Map<string, { snapshot: GroupSnapshot; storage: Storage }>();
let cancelScheduled: (() => void) | null = null;
let flushOnHideRegistered = false;

function schedule(run: () => void): () => void {
  // An idle callback where there is one, so the write waits for a gap in the
  // player's own activity; the timeout keeps it from being put off for ever.
  if (typeof requestIdleCallback === "function") {
    const handle = requestIdleCallback(run, { timeout: 1000 });
    return () => cancelIdleCallback(handle);
  }
  const handle = setTimeout(run, 0);
  return () => clearTimeout(handle);
}

/** Writes whatever is still pending, now. Safe to call when nothing is. */
export function flushSavedRound(): void {
  cancelScheduled?.();
  cancelScheduled = null;
  const pending = [...pendingWrites.values()];
  pendingWrites.clear();
  for (const write of pending) saveRound(write.round, write.triedWords, write.storage);
  writePendingSnapshots();
}

function writePendingSnapshots(): void {
  const snapshots = [...pendingSnapshots.values()];
  pendingSnapshots.clear();
  for (const { snapshot, storage } of snapshots) saveGroupSnapshot(snapshot, storage);
}

function registerFlushOnHide(): void {
  if (flushOnHideRegistered || typeof window === "undefined") return;
  flushOnHideRegistered = true;
  // A deferred write must not be lost to a tab being closed or backgrounded.
  // Both events, because neither covers it alone: a phone can discard a
  // backgrounded tab without ever firing pagehide, and a same-document
  // navigation fires pagehide without the page being hidden first.
  window.addEventListener("pagehide", flushSavedRound);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushSavedRound();
  });
}

/** Same as saveRound, off the critical path. The newest call per day wins; see flushSavedRound. */
export function saveRoundSoon(
  round: RoundView,
  triedWords: TriedWord[],
  storage: Storage | undefined = globalThis.localStorage
): void {
  if (!storage) return;
  registerFlushOnHide();
  pendingWrites.set(dayOf(round, new Date()), { round, triedWords, storage });
  cancelScheduled ??= schedule(flushSavedRound);
}

/**
 * What a room found on a day, kept while the player is in it: the room's
 * sealed state, and its found words to list among the player's. Once out of
 * the room (left, expired, or on the next visit), it joins the player's own
 * round of that day, the found words of both put together (useGame), and is
 * deleted. Not kept while the player looks alone after the group's win: their
 * solo round already holds the group's progress but the winning word.
 */
export interface GroupSnapshot {
  day: string;
  code: string;
  state: string;
  found: TriedWord[];
  /** The room's guesses that found nothing, listed among the player's words too. Absent from older snapshots. */
  missed?: TriedWord[];
}

function groupKey(day: string, code: string): string {
  return `${GROUP_PREFIX}${day}:${code}`;
}

function parseGroupSnapshot(value: unknown): GroupSnapshot | null {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Record<string, unknown>;
  const found = parseTriedWords(candidate.found);
  if (!isDayKey(candidate.day) || typeof candidate.code !== "string" || typeof candidate.state !== "string" || !found) {
    return null;
  }
  const missed = candidate.missed === undefined ? [] : parseTriedWords(candidate.missed);
  return { day: candidate.day, code: candidate.code, state: candidate.state, found, ...(missed?.length ? { missed } : {}) };
}

export function saveGroupSnapshot(snapshot: GroupSnapshot, storage: Storage | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(groupKey(snapshot.day, snapshot.code), JSON.stringify(snapshot));
  } catch {
    // Persistence is a nice-to-have: never fatal.
  }
}

/**
 * Same as saveGroupSnapshot, off the critical path, like saveRoundSoon: it is
 * written on every message of the room's (each guess of every member), right
 * when that guess is being drawn. The newest call per day and room wins;
 * flushSavedRound writes it early, and so does reading the snapshots back.
 */
export function saveGroupSnapshotSoon(
  snapshot: GroupSnapshot,
  storage: Storage | undefined = globalThis.localStorage
): void {
  if (!storage) return;
  registerFlushOnHide();
  pendingSnapshots.set(groupKey(snapshot.day, snapshot.code), { snapshot, storage });
  cancelScheduled ??= schedule(flushSavedRound);
}

export function clearGroupSnapshot(
  snapshot: Pick<GroupSnapshot, "day" | "code">,
  storage: Storage | undefined = globalThis.localStorage
): void {
  // A write still pending would bring it back.
  pendingSnapshots.delete(groupKey(snapshot.day, snapshot.code));
  try {
    storage?.removeItem(groupKey(snapshot.day, snapshot.code));
  } catch {
    // Same as above.
  }
}

/** Every room's progress still waiting to join the player's own, for days still in the archives. */
export function loadGroupSnapshots(
  storage: Storage | undefined = globalThis.localStorage,
  now: Date = new Date()
): GroupSnapshot[] {
  if (!storage) return [];
  // A room's latest progress may still be waiting to be written. Only that:
  // the rounds' own writes keep waiting for their turn.
  writePendingSnapshots();
  try {
    tidyOnce(storage, now);
    const snapshots: GroupSnapshot[] = [];
    for (const key of storageKeys(storage)) {
      if (!key.startsWith(GROUP_PREFIX)) continue;
      const snapshot = parseGroupSnapshot(readJson(storage, key));
      if (snapshot) snapshots.push(snapshot);
      else storage.removeItem(key);
    }
    return snapshots;
  } catch {
    return [];
  }
}

