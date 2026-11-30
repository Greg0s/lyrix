import type { GuessAnswer, HintAnswer, HintChoice, RoundView } from "../game/types";
import { isUnknownWordAnswer } from "../game/unknownWord";
import {
  API_BASE,
  ApiError,
  apiUrl,
  GUESS_TIMEOUT_MS,
  isNoHintAudio,
  NoHintAudioError,
  ROUND_LOAD_TIMEOUT_MS,
  UnknownWordError,
  withTimeout,
} from "./base";

interface ErrorBody {
  error: string;
}

function isErrorBody(value: unknown): value is ErrorBody {
  return typeof value === "object" && value !== null && typeof (value as Record<string, unknown>).error === "string";
}

async function parseJsonResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    if (isUnknownWordAnswer(body)) throw new UnknownWordError(body.key);
    if (isNoHintAudio(body)) throw new NoHintAudioError();
    throw new ApiError(isErrorBody(body) ? body.error : `request failed with status ${response.status}`, response.status);
  }
  return (await response.json()) as T;
}

/** Today's round, or with `day` (YYYY-MM-DD) the round of a day the archives hold. Gives up after ROUND_LOAD_TIMEOUT_MS. */
export function fetchRound(signal?: AbortSignal, day?: string): Promise<RoundView> {
  const path = day === undefined ? "/api/round" : `/api/round?day=${encodeURIComponent(day)}`;
  return withTimeout(
    ROUND_LOAD_TIMEOUT_MS,
    async (timed) => parseJsonResponse<RoundView>(await fetch(apiUrl(path), { signal: timed })),
    signal
  );
}

/**
 * A round's view rebuilt from sealed states of it: one to resume a saved day,
 * several to merge them. `day` names the round of a state sealed before the
 * archives, which doesn't carry one. Gives up after ROUND_LOAD_TIMEOUT_MS.
 */
export function resumeRound(states: readonly string[], day: string, signal?: AbortSignal): Promise<RoundView> {
  return withTimeout(
    ROUND_LOAD_TIMEOUT_MS,
    async (timed) => {
      const response = await fetch(`${API_BASE}/api/round/resume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ states, day }),
        signal: timed,
      });
      return parseJsonResponse<RoundView>(response);
    },
    signal
  );
}

/**
 * Reveals one of the round's hints (src/game/hints.ts): the round's state with
 * it sealed, and its hints. Throws when the Worker refused it or couldn't be
 * asked in time (GUESS_TIMEOUT_MS).
 */
export function revealHint(state: string, hint: HintChoice): Promise<HintAnswer> {
  return withTimeout(GUESS_TIMEOUT_MS, async (signal) => {
    const response = await fetch(`${API_BASE}/api/round/hint`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state, hint }),
      signal,
    });
    return parseJsonResponse<HintAnswer>(response);
  });
}

/**
 * Asks for what the guess changed (a GuessDelta, see src/game/delta.ts); a full
 * view comes back instead on a win, or from a Worker deployed before deltas.
 * Throws an UnknownWordError for a word the Worker doesn't know, and when the
 * guess couldn't be checked, a network that never answers
 * included (GUESS_TIMEOUT_MS).
 */
export function submitGuess(state: string, word: string): Promise<GuessAnswer> {
  return withTimeout(GUESS_TIMEOUT_MS, async (signal) => {
    const response = await fetch(`${API_BASE}/api/guess`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state, word, delta: true }),
      signal,
    });
    return parseJsonResponse<GuessAnswer>(response);
  });
}
