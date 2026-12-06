import { isTransientFailure } from "../api/base";
import { fetchRound, resumeRound } from "../api/client";
import { utcDay } from "../game/daily";
import type { RoundView } from "../game/types";
import { restorePrefetchedRound, takePrefetchedRound } from "../roundPrefetch";
import { loadSavedDay, saveRoundSoon } from "../roundStorage";
import type { TriedWord } from "./gameTypes";

/** While the round's song can't be had (LRCLIB, see worker/src/songs.ts): it is tried again by itself. */
export const SONG_UNAVAILABLE_MESSAGE = "La chanson est momentanément indisponible — nouvelle tentative dans un instant…";

/** Waits before loading again a round whose song was unavailable, attempt by attempt; the last one repeats. */
export const SONG_RETRY_DELAYS_MS: readonly number[] = [5_000, 10_000, 20_000, 30_000];

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

/**
 * The prefetched round, for a load `signal` can supersede. The prefetch itself
 * doesn't know about `signal`: superseded before the round arrives (React
 * StrictMode's double mount), the load gives it back at once, for the load
 * superseding it to take instead of asking a second time, and drops it.
 */
export async function awaitPrefetched(prefetched: Promise<RoundView>, signal: AbortSignal): Promise<RoundView> {
  const giveBack = () => restorePrefetchedRound(prefetched);
  signal.addEventListener("abort", giveBack, { once: true });
  try {
    const round = await prefetched;
    if (signal.aborted) throw new DOMException("The load was superseded.", "AbortError");
    return round;
  } finally {
    signal.removeEventListener("abort", giveBack);
  }
}

/**
 * A day's round and the words tried on it: from its saved state when it was
 * played before (the Worker rebuilds the view), fresh otherwise. A saved
 * state the Worker no longer opens starts the day afresh rather than lock
 * the player out of it. One it couldn't be asked about (offline, too slow to
 * answer, or its song unavailable for now) is a failed load instead, retried
 * as is: starting afresh then would have overwritten the day's progress with
 * the next guess.
 */
export async function fetchDay(day: string | null, signal: AbortSignal): Promise<{ round: RoundView; triedWords: TriedWord[] }> {
  const saved = loadSavedDay(day ?? utcDay());
  if (saved) {
    try {
      return { round: await resumeRound([saved.state], day ?? utcDay(), signal), triedWords: saved.triedWords };
    } catch (error) {
      if (isAbort(error) || isTransientFailure(error)) throw error;
    }
  }
  // Today's, asked for before the app even rendered when there is one (roundPrefetch.ts).
  const prefetched = day === null ? takePrefetchedRound() : null;
  const round = await (prefetched ? awaitPrefetched(prefetched, signal) : fetchRound(signal, day ?? undefined));
  // Today's is the Worker's today, not the device's: a clock running even a
  // second fast asks for "today" while the Worker still serves yesterday, whose
  // progress is saved. Starting it afresh would overwrite that progress, a
  // victory included, with a round of nothing found: it is resumed instead.
  if (day === null && round.day !== utcDay()) {
    const kept = loadSavedDay(round.day);
    if (kept) {
      try {
        return { round: await resumeRound([kept.state], round.day, signal), triedWords: kept.triedWords };
      } catch (error) {
        if (isAbort(error) || isTransientFailure(error)) throw error;
      }
    }
  }
  // Deferred too: the freshly loaded round is the largest thing we ever
  // serialize, and it sits right before the game's first paint. Today's
  // only: a day of the archives joins them once the player tries a word.
  if (day === null) saveRoundSoon(round, []);
  return { round, triedWords: [] };
}
