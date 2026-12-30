import { useCallback, useEffect, useRef, useState } from "react";
import { isAndroidApp } from "../androidApp";
import { isSongUnavailable, isTransientFailure, NoHintAudioError, UnknownWordError } from "../api/base";
import { resumeRound, revealHint as requestHint, submitGuess } from "../api/client";
import { revealRoomAnswer, revealRoomHint, submitRoomGuess } from "../api/rooms";
import { utcDay } from "../game/daily";
import { applyReveal, isGuessDelta, revealedWords, withHints } from "../game/delta";
import { AUDIO_HINT, NO_HINT_AUDIO_MESSAGE, type ExtractHint } from "../game/hints";
import { baseKey, elidedGuessKey, guessKey } from "../game/normalize";
import { memberName, type RoomDaySummary, type RoomHint, type RoomMember, type RoomRoundMessage } from "../game/room";
import { parseNearSlots } from "../game/slots";
import type { HintChoice, RoundView } from "../game/types";
import { loadSavedRoom, saveAnswerRevealed } from "../roomStorage";
import {
  clearGroupSnapshot,
  flushSavedRound,
  hintsTaken,
  loadGroupSnapshots,
  loadSavedDay,
  loadSavedRound,
  saveGroupSnapshotSoon,
  saveRound,
  saveRoundSoon,
  savedDayOfKey,
} from "../roundStorage";
import type { RoomSession, TriedWord } from "./gameTypes";
import { hintUnlocked, nextSeq, revealNotice, teammateNotice, unlockNotice } from "./gameNotices";
import { answerHidden, groupWinner, withRoomRound, type SharedRound } from "./sharedRound";
import {
  hydratedState,
  holdsMore,
  initialState,
  NO_ROOM_DAYS,
  NO_ROOM_HINTS,
  onRoomDay,
  roomShown,
  showsSoloRound,
  syncing,
  withOtherTabWords,
  withRoomWords,
  type GameState,
} from "./gameState";
import { fetchDay, isAbort, SONG_RETRY_DELAYS_MS } from "./roundLoading";

/** Whether the dock's news may speak of the extract hint: never in the Android app. */
function extractHint(): ExtractHint {
  return isAndroidApp() ? "hidden" : "offered";
}

/** What useGame gives the screen: the round on screen and what the player can do with it. */
export interface Game extends Omit<GameState, "noHintAudio"> {
  /** The room's round when it is the one shown, else the solo one. */
  round: RoundView | null;
  triedWords: TriedWord[];
  /** A guess is on its way, or the round on screen is about to be replaced: the dock waits. */
  submitting: boolean;
  inRoom: boolean;
  /** True while the room's round is the one shown and played. */
  playingRoom: boolean;
  /** Who found the song for the group, while its answer is hidden from this player; null otherwise. */
  aloneAfter: RoomMember | null;
  /** The day the player's room plays, once it has said so; null out of a room. */
  roomDay: string | null;
  /** Whether the player asked for the answer the group found on the room's day. */
  roomRevealed: boolean;
  /** Every day the player's room played, for the group's collection. */
  roomDays: RoomDaySummary[];
  /** While the room's round is the one shown: who revealed each of its hints. */
  roomHints: RoomHint[];
  /** The song on screen has no extract to give as a hint: the Worker said so when it was asked for. */
  noHintAudio: boolean;
  revealHint: (id: HintChoice) => Promise<void>;
  revealAnswer: () => void;
  setInputValue: (value: string) => void;
  submit: () => Promise<void>;
  loadRound: () => Promise<void>;
  /** Puts a line in the dock's feedback (a room event); cleared by the next guess's outcome. */
  announce: (text: string) => void;
  setRoomSession: (session: RoomSession | null) => void;
  receiveRoomRound: (message: RoomRoundMessage) => void;
}

/**
 * The game, on today's song (`day` null) or on a day of the archives. In a
 * room, the room's round takes today's place (#30); a day of the archives is
 * always played alone, and the room carries on meanwhile.
 */
export function useGame(day: string | null = null): Game {
  const [state, setState] = useState<GameState>(() => hydratedState(day) ?? { ...initialState, day });
  // Aborts any load a newer one supersedes (React StrictMode's double-invoked
  // mount effect, a retry fired while a load is still in flight, or the
  // player moving on to another day), so a slower, superseded response can
  // never overwrite a newer one.
  const abortRef = useRef<AbortController | null>(null);
  // Which day the round in state was loaded for, so the effect below doesn't
  // load it again: today's, when it hydrated from storage on the first render.
  const loadedFor = useRef<string | null | undefined>(state.round ? day : undefined);
  const dayRef = useRef(day);
  dayRef.current = day;
  // The state as last rendered, for the callbacks that must stay the same
  // function across renders (revealHint, handed to a memoized card).
  const stateRef = useRef(state);
  stateRef.current = state;
  // A load whose song was unavailable is tried again by itself, a little later each time.
  const retry = useRef<{ timer: ReturnType<typeof setTimeout> | null; attempt: number }>({ timer: null, attempt: 0 });
  const cancelRetry = useCallback(() => {
    if (retry.current.timer !== null) clearTimeout(retry.current.timer);
    retry.current.timer = null;
  }, []);

  const loadDay = useCallback(async (target: string | null) => {
    abortRef.current?.abort();
    cancelRetry();
    const controller = new AbortController();
    abortRef.current = controller;
    loadedFor.current = target;

    // Today's round, saved with its view, needs no network at all.
    const saved = target === null ? loadSavedRound() : null;
    setState((prev) => {
      const switching = prev.day !== target;
      // In a room, the notice is likely why the day changed ("Léo a lancé l'archive du…"): it stays.
      const reset = switching
        ? { inputValue: "", feedback: null, celebration: 0, submitting: false, ...(prev.shared ? {} : { notice: null }) }
        : {};
      if (saved) {
        return {
          ...prev,
          ...reset,
          day: target,
          round: saved.round,
          triedWords: saved.triedWords,
          loading: false,
          error: null,
          songUnavailable: false,
        };
      }
      return switching
        ? { ...prev, ...reset, day: target, round: null, triedWords: [], loading: true, error: null }
        : { ...prev, loading: true, error: null };
    });
    if (saved) {
      retry.current.attempt = 0;
      return;
    }

    try {
      const { round, triedWords } = await fetchDay(target, controller.signal);
      // Superseded (or unmounted) meanwhile, whatever answered this load: only the newest lands.
      if (controller.signal.aborted) return;
      setState((prev) => {
        if (prev.day !== target) return prev;
        return {
          ...prev,
          round,
          triedWords,
          // A room's round is no business of the solo round's. What the player
          // is typing is never cleared here: a day switch already did, and on
          // the same day it is a word meant for this very round.
          ...(roomShown(prev) ? {} : { feedback: null, notice: null }),
          loading: false,
          error: null,
          songUnavailable: false,
        };
      });
      retry.current.attempt = 0;
    } catch (error) {
      if (isAbort(error) || controller.signal.aborted) return;
      const unavailable = isSongUnavailable(error);
      if (unavailable && abortRef.current === controller) {
        const { attempt } = retry.current;
        retry.current = {
          attempt: attempt + 1,
          timer: setTimeout(
            () => {
              retry.current.timer = null;
              void loadDay(target);
            },
            SONG_RETRY_DELAYS_MS[Math.min(attempt, SONG_RETRY_DELAYS_MS.length - 1)]
          ),
        };
      }
      setState((prev) =>
        prev.day !== target
          ? prev
          : {
              ...prev,
              loading: false,
              error: error instanceof Error ? error.message : "Impossible de charger la partie.",
              songUnavailable: unavailable,
            }
      );
    }
  }, [cancelRetry]);

  /** Loads the round of the day shown again: the retry button. */
  const loadRound = useCallback(() => loadDay(dayRef.current), [loadDay]);

  useEffect(() => {
    if (loadedFor.current === day) return;
    void loadDay(day);
    // Superseded (another day) or unmounted (StrictMode's double mount
    // included): the load is dropped, and forgotten, so the next run of
    // this effect loads the day again instead of believing it loaded.
    return () => {
      abortRef.current?.abort();
      cancelRetry();
      loadedFor.current = undefined;
    };
  }, [day, loadDay, cancelRetry]);

  const setInputValue = useCallback((value: string) => {
    setState((prev) => ({ ...prev, inputValue: value }));
  }, []);

  /**
   * Replaces the solo round with the view `sealed` stands for, rebuilt by the
   * Worker: what a delta that didn't add up comes to. Only while that state is
   * still the round's: a later guess has moved it on, and brought its own.
   * Failing, the round stays as it was shown: the next guess sends the right state anyway.
   */
  const resyncRound = useCallback(async (sealed: string, roundDay: string, playedDay: string | null) => {
    let view: RoundView;
    try {
      view = await resumeRound([sealed], roundDay);
    } catch {
      return;
    }
    setState((prev) => {
      if (prev.day !== playedDay || prev.round?.state !== sealed) return prev;
      saveRoundSoon(view, prev.triedWords);
      return { ...prev, round: view };
    });
  }, []);

  const submit = useCallback(async () => {
    const { inputValue, submitting, revealingHint } = state;
    // A day won alone, or a day of the archives: the player's guesses are their own.
    const shared = roomShown(state) ? state.shared : null;
    const round = shared ? shared.round : state.round;
    const triedWords = shared ? shared.triedWords : state.triedWords;
    const raw = inputValue.trim();
    // Guards against a second guess firing while one is still in flight
    // (e.g. a fast double Enter), which would otherwise race and let a
    // slower response clobber a faster one's revealed words.
    // A hint on its way too: its answer carries the state, which a guess
    // answered meanwhile would have moved on without it.
    if (!raw || !round || submitting || revealingHint || syncing(state)) return;

    // Mirror the server's own normalization so a repeat guess is a free,
    // instant no-op instead of a round trip. In a room, anyone's counts.
    // "j'aime" is a guess of its own (it reveals the "j'" too), unless already
    // tried; "aime" after a found "j'aime" was found with it.
    const key = elidedGuessKey(raw) ?? guessKey(raw);
    const triedAs = (key: string) => (word: TriedWord) => word.key === key || (word.found && baseKey(word.key) === key);
    const tried = triedAs(key);
    const by = shared ? triedWords.find(tried)?.by : undefined;
    if (triedWords.some(tried)) {
      setState((prev) => ({
        ...prev,
        inputValue: "",
        error: null,
        notice: null,
        feedback: { word: raw, key, found: false, duplicate: true, nearCount: 0, seq: nextSeq(prev.feedback), by },
      }));
      return;
    }

    setState((prev) => ({ ...prev, submitting: true, error: null }));
    try {
      if (shared) {
        const result = await submitRoomGuess(shared.code, shared.token, raw, round.day);
        const { guess } = result;
        // This very guess completed the title (RoomRound.winningKey): the
        // group's win is the player's. A teammate's, landing first, is not.
        const won = !result.duplicate && !round.victory && result.round.victory && result.winningKey === guess.key;
        const unlocked = !result.duplicate && !result.round.victory && hintUnlocked(round.hints, result.round.hints, extractHint());
        setState((prev) => ({
          ...prev,
          // Unless the player left the room while the guess was on its way.
          shared: prev.shared?.code === shared.code ? withRoomRound(prev.shared, result) : prev.shared,
          inputValue: prev.inputValue === inputValue ? "" : prev.inputValue,
          submitting: false,
          notice: unlocked
            ? unlockNotice((prev.notice?.seq ?? 0) + 1, true, guess.found ? guess.key : undefined)
            : null,
          feedback: {
            word: result.duplicate ? raw : guess.display,
            key: guess.key,
            found: !result.duplicate && guess.found,
            duplicate: result.duplicate,
            nearCount: result.duplicate ? 0 : guess.near.length,
            seq: nextSeq(prev.feedback),
            by: guess.by,
          },
          celebration: won && prev.shared?.code === shared.code ? prev.celebration + 1 : prev.celebration,
        }));
        return;
      }

      const result = await submitGuess(round.state, raw);
      // "j'aime" in a song that never glues "j'" to "aime" is the "aime" already tried.
      if (result.key !== key && triedWords.some(triedAs(result.key))) {
        setState((prev) => ({
          ...prev,
          inputValue: prev.inputValue === inputValue ? "" : prev.inputValue,
          submitting: false,
          notice: null,
          feedback: { word: raw, key: result.key, found: false, duplicate: true, nearCount: 0, seq: nextSeq(prev.feedback) },
        }));
        return;
      }
      // What the guess changed, applied to the round it was made on (the one
      // whose state was sent); a full view (a win, or an older Worker) as is.
      const next = isGuessDelta(result) ? applyReveal(round, result.reveal, result.state, result.hints) : result;
      const unlocked = !next.victory && hintUnlocked(round.hints, next.hints, extractHint());
      // Parsed rather than trusted: a Worker deployed before close words were
      // placed in the lyrics sends no `near` at all.
      const near = parseNearSlots(result.near);
      const newTriedWords = [
        { key: result.key, display: raw, found: result.found, score: result.score ?? null, near },
        ...triedWords,
      ];
      // Deferred: serializing the whole masked round is the one heavy thing
      // between the answer arriving and the player seeing it (see roundStorage).
      saveRoundSoon(next, newTriedWords);
      // This very guess completed the title: the one moment the win is celebrated.
      const won = next.victory && !round.victory;
      // Saved all the same, but not shown over the day the player moved on to.
      const playedDay = state.day;
      // The round on screen no longer agrees with the Worker's count of what is
      // revealed: shown as it is, then replaced by the view the state stands for.
      if (isGuessDelta(result) && revealedWords(next) !== result.revealed) {
        void resyncRound(result.state, next.day, playedDay);
      }
      setState((prev) => prev.day !== playedDay ? { ...prev, submitting: false } : ({
        ...prev,
        round: next,
        // The input stays editable while a guess is in flight (disabling it
        // would close a phone's keyboard): keep whatever was typed meanwhile.
        inputValue: prev.inputValue === inputValue ? "" : prev.inputValue,
        submitting: false,
        notice: unlocked ? unlockNotice((prev.notice?.seq ?? 0) + 1, false, result.found ? result.key : undefined) : null,
        feedback: {
          word: raw,
          key: result.key,
          found: result.found,
          duplicate: false,
          nearCount: near.length,
          seq: nextSeq(prev.feedback),
        },
        triedWords: newTriedWords,
        // Unless another round took the screen while the guess was on its way.
        celebration: won && showsSoloRound(prev) ? prev.celebration + 1 : prev.celebration,
      }));
    } catch (error) {
      if (error instanceof UnknownWordError) {
        // No word at all: not a try, so the round and the words tried stay as they were.
        setState((prev) => ({
          ...prev,
          inputValue: prev.inputValue === inputValue ? "" : prev.inputValue,
          submitting: false,
          notice: null,
          feedback: { word: raw, key: error.key, found: false, duplicate: false, unknown: true, nearCount: 0, seq: nextSeq(prev.feedback) },
        }));
        return;
      }
      setState((prev) => ({
        ...prev,
        submitting: false,
        notice: null,
        error: error instanceof Error ? error.message : "Impossible de vérifier ce mot.",
      }));
    }
  }, [state, resyncRound]);

  /**
   * Reveals one of the hints of the round on screen: the player's own, or the
   * room's for everyone. Never while a guess is on its way (see submit), and
   * one at a time. The dock then says what it was.
   */
  const revealHint = useCallback(
    async (id: HintChoice) => {
      const state = stateRef.current;
      const shared = roomShown(state) ? state.shared : null;
      const round = shared ? shared.round : state.round;
      if (!round?.hints || state.revealingHint || state.submitting || syncing(state)) return;
      setState((prev) => ({ ...prev, revealingHint: true }));
      try {
        if (shared) {
          const result = await revealRoomHint(shared.code, shared.token, id, round.day);
          setState((prev) => ({
            ...prev,
            shared: prev.shared?.code === shared.code ? withRoomRound(prev.shared, result) : prev.shared,
            revealingHint: false,
            notice: revealNotice(id, result.round.hints, (prev.notice?.seq ?? 0) + 1),
          }));
          return;
        }
        const answer = await requestHint(round.state, id);
        const playedDay = state.day;
        setState((prev) => {
          // The round moved on meanwhile (another day on screen): the hint is
          // the answer's to keep, sealed in a state no longer the round's.
          if (prev.day !== playedDay || prev.round?.state !== round.state) return { ...prev, revealingHint: false };
          const next = withHints(prev.round, answer.state, answer.hints);
          saveRoundSoon(next, prev.triedWords);
          return { ...prev, round: next, revealingHint: false, notice: revealNotice(id, answer.hints, (prev.notice?.seq ?? 0) + 1) };
        });
      } catch (error) {
        if (error instanceof NoHintAudioError) {
          // Nothing spent: the card says there is none, for this day's song.
          const day = round.day;
          setState((prev) => ({
            ...prev,
            revealingHint: false,
            noHintAudio: prev.noHintAudio.includes(day) ? prev.noHintAudio : [...prev.noHintAudio, day],
            notice: { text: NO_HINT_AUDIO_MESSAGE, seq: (prev.notice?.seq ?? 0) + 1 },
          }));
          return;
        }
        setState((prev) => ({
          ...prev,
          revealingHint: false,
          notice: { text: "L'indice n'a pas pu être révélé, réessaie.", seq: (prev.notice?.seq ?? 0) + 1 },
        }));
      }
    },
    []
  );

  const announce = useCallback((text: string) => {
    setState((prev) => ({ ...prev, notice: { text, seq: (prev.notice?.seq ?? 0) + 1 } }));
  }, []);

  /** Called by useRoom whenever the player enters, changes or leaves a room. Pass null for none. */
  const setRoomSession = useCallback((session: RoomSession | null) => {
    setState((prev) => {
      const current = prev.shared;
      if (!session) return current ? { ...prev, shared: null, submitting: false, celebration: 0 } : prev;
      if (current && current.code === session.code && current.token === session.token) return prev;
      const shared: SharedRound = {
        ...session,
        round: null,
        triedWords: [],
        winningKey: null,
        winner: null,
        veiled: false,
        revealed: false,
        days: [],
        hints: [],
      };
      return { ...prev, shared, submitting: false, error: null, celebration: 0 };
    });
  }, []);

  /** A round message off the room's socket: the room's round as it now stands, and whose guess changed it. */
  const receiveRoomRound = useCallback((message: RoomRoundMessage) => {
    setState((prev) => {
      const current = prev.shared;
      if (!current) return prev;
      const shared = withRoomRound(current, message);
      if (shared === current) return prev;
      // The player's own guess is told by its answer (submit), with the player's own wording.
      const latest = message.latest ? message.guesses.find((guess) => guess.key === message.latest) : undefined;
      // A veiled round never names the winning guess: the win is a winner appearing.
      const veiledWin = message.veiled === true && message.winner !== undefined && current.winner === null;
      const winning = veiledWin || (latest !== undefined && latest.key === message.winningKey);
      // On another day than the room's, its round isn't the one played: none of it is.
      const quiet = !onRoomDay({ ...prev, shared });
      const seq = (prev.notice?.seq ?? 0) + 1;
      // A teammate revealed a hint: the player hears what it says.
      const hintBy = message.latestHint ? message.hints?.find((hint) => hint.id === message.latestHint)?.by : undefined;
      let notice = prev.notice;
      if (message.latestHint && hintBy && hintBy.id !== current.you && !quiet) {
        // The Android app has no extract to listen to, so nothing to say of it.
        if (message.latestHint !== AUDIO_HINT || extractHint() !== "hidden") notice = revealNotice(message.latestHint, message.round.hints, seq, hintBy, current.you);
      } else if (veiledWin && message.winner && message.winner.id !== current.you && !quiet) {
        notice = { text: `${memberName(message.winner, current.you)} a trouvé la chanson !`, seq, by: message.winner, outcome: "found" };
      } else if (latest && latest.by.id !== current.you && !quiet) {
        // Their guess made a hint available: that is the news, more than the word.
        notice =
          !winning && hintUnlocked(current.round?.hints, message.round.hints, extractHint())
            ? unlockNotice(seq, true, latest.found ? latest.key : undefined)
            : teammateNotice(latest, current.you, seq, winning);
      }
      return { ...prev, shared, notice };
    });
  }, []);

  /** Shows the room's round, the answer included, to a player the room was veiling it for. */
  const revealAnswer = useCallback(() => {
    setState((prev) => {
      if (!prev.shared?.round) return prev;
      saveAnswerRevealed(prev.shared.code, prev.shared.round.day);
      return { ...prev, shared: { ...prev.shared, revealed: true }, notice: null, feedback: null, error: null, celebration: 0 };
    });
  }, []);

  // The player asked for the answer, which the room only sends once asked
  // (RoomRound.veiled): fetched, and the room's round shown in full. Asked
  // again after a reload, the room keeping who asked until its day ends.
  const answerShared = state.shared?.revealed && state.shared.veiled ? state.shared : null;
  const answerCode = answerShared?.code ?? null;
  const answerToken = answerShared?.token ?? null;
  const answerRound = answerShared?.round ?? null;
  // One request per room and day at a time: every room message changes the shared round meanwhile.
  const answerAsked = useRef<string | null>(null);
  useEffect(() => {
    if (answerCode === null || answerToken === null || answerRound === null) return;
    const key = `${answerCode}|${answerRound.day}`;
    if (answerAsked.current === key) return;
    answerAsked.current = key;
    revealRoomAnswer(answerCode, answerToken, answerRound.day)
      .then((update) => {
        setState((prev) =>
          prev.shared?.code === answerCode ? { ...prev, shared: withRoomRound(prev.shared, update) } : prev
        );
      })
      .catch(() => {
        // Asked again on the next change of the room's round.
        if (answerAsked.current === key) answerAsked.current = null;
      });
  }, [answerCode, answerToken, answerRound]);

  // While in a room, what it has found is kept aside, to join the player's own
  // round once out of it (see GroupSnapshot). For a player the answer is
  // hidden from, that is the veiled round the room sends them: its state is
  // sealed without the winning word, so leaving never hands it to them.
  const sharedNow = state.shared;
  useEffect(() => {
    if (!sharedNow?.round) return;
    saveGroupSnapshotSoon({
      day: sharedNow.round.day ?? utcDay(),
      code: sharedNow.code,
      state: sharedNow.round.state,
      found: sharedNow.triedWords.filter((word) => word.found),
      missed: sharedNow.triedWords.filter((word) => !word.found),
    });
  }, [sharedNow]);

  // Out of every room (left, expired, or on a later visit): each room's
  // progress joins the player's own round of its day, their found words put
  // together by the Worker (POST /api/round/resume), so nothing found alone
  // or together is lost. A saved room means the player is still in one, on
  // its way back: nothing is merged then. Nor while a round is loading, whose
  // answer would land over the merged one, on screen and in storage.
  const outOfRoom = state.shared === null && !state.loading;
  // One merge at a time (StrictMode runs the effect twice).
  const merging = useRef(false);
  useEffect(() => {
    if (!outOfRoom || merging.current || loadSavedRoom() !== null) return;
    const snapshots = loadGroupSnapshots();
    if (snapshots.length === 0) return;
    merging.current = true;
    setState((prev) => ({ ...prev, merging: true }));
    void (async () => {
      for (const snapshot of snapshots) {
        // The latest of the player's own first, a write of it still pending included.
        flushSavedRound();
        const own = loadSavedDay(snapshot.day);
        let merged: RoundView;
        try {
          merged = await resumeRound(own ? [own.state, snapshot.state] : [snapshot.state], snapshot.day);
        } catch (error) {
          // Offline, too slow, or the song unavailable for now: tried again on the next visit. Refused (a
          // state the Worker no longer opens): nothing to merge, ever.
          if (!isTransientFailure(error)) clearGroupSnapshot(snapshot);
          continue;
        }
        const triedWords = withRoomWords(own?.triedWords ?? [], [...snapshot.found, ...(snapshot.missed ?? [])]);
        saveRound(merged, triedWords);
        clearGroupSnapshot(snapshot);
        // On screen if it is the solo round of that day.
        setState((prev) =>
          prev.shared === null && prev.round?.day === snapshot.day ? { ...prev, round: merged, triedWords } : prev
        );
      }
      merging.current = false;
      setState((prev) => ({ ...prev, merging: false }));
    })();
  }, [outOfRoom]);

  // Two tabs on the same day each saved their own round, the last write
  // winning: what one had found vanished from storage. A tab now hears the
  // other's saves (a storage event only reaches the other tabs): one holding
  // something new is merged by the Worker, as a room's progress is; one
  // missing something of this tab's gets it written back. Both stop once
  // they hold the same words and hints.
  useEffect(() => {
    let merging = false;
    const onStorage = (event: StorageEvent) => {
      const day = savedDayOfKey(event.key);
      const current = stateRef.current;
      const ours = current.round;
      if (day === null || event.newValue === null || merging) return;
      if (current.shared !== null || current.loading || !ours || ours.day !== day) return;
      const theirs = loadSavedDay(day);
      if (!theirs || theirs.state === ours.state) return;
      const mine = { words: current.triedWords, hints: ours.hints ? hintsTaken(ours.hints) : [] };
      const other = { words: theirs.triedWords, hints: theirs.hintsUsed ?? [] };
      if (!holdsMore(other, mine)) {
        if (holdsMore(mine, other)) saveRoundSoon(ours, current.triedWords);
        return;
      }
      merging = true;
      resumeRound([ours.state, theirs.state], day)
        .then((merged) => {
          setState((prev) => {
            // A guess landed meanwhile: its save reaches the other tab, which merges in turn.
            if (prev.round !== ours || prev.shared !== null) return prev;
            const triedWords = withOtherTabWords(prev.triedWords, theirs.triedWords);
            saveRoundSoon(merged, triedWords);
            return { ...prev, round: merged, triedWords };
          });
        })
        .catch(() => {})
        .finally(() => {
          merging = false;
        });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  // In a room, its round takes the solo one's place on the room's day, unless
  // the player won that day alone; the solo round is kept as it was, for when
  // the player leaves. A day of the archives is always the player's own.
  const shared = roomShown(state) ? state.shared : null;
  const winner = state.shared ? groupWinner(state.shared) : null;
  return {
    ...state,
    submitting: state.submitting || syncing(state),
    round: shared ? shared.round : state.round,
    triedWords: shared ? shared.triedWords : state.triedWords,
    inRoom: state.shared !== null,
    playingRoom: shared !== null,
    aloneAfter: answerHidden(state.shared) && onRoomDay(state) ? winner : null,
    roomDay: state.shared?.round?.day ?? null,
    roomRevealed: state.shared?.revealed ?? false,
    roomDays: state.shared?.days ?? NO_ROOM_DAYS,
    roomHints: shared ? shared.hints : NO_ROOM_HINTS,
    noHintAudio: (() => {
      const shown = shared ? shared.round : state.round;
      return shown != null && state.noHintAudio.includes(shown.day);
    })(),
    revealHint,
    revealAnswer,
    setInputValue,
    submit,
    loadRound,
    announce,
    setRoomSession,
    receiveRoomRound,
  };
}
