import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { dayStart, isDayKey, isPlayableDay, utcDay } from "../../src/game/daily";
import { AUDIO_HINT, canReveal, canRevealAudio, isHintChoice } from "../../src/game/hints";
import type { GuessResult, HintAnswer, HintId } from "../../src/game/types";
import { recordEvent, roundKind, type EventsEnv } from "./events";
import { clientErrorRoutes } from "./clientError";
import { coverRoutes, prepareCovers } from "./covers";
import { previewRoutes } from "./preview";
import { hintAudioRefusal, hintAudioRoutes } from "./hintAudio";
import { freshRoundBody } from "./freshRound";
import { prepareSongs } from "./prepare";
import { isVictory } from "../../src/game/mask";
import {
  buildGuessDelta,
  buildRoundView,
  evaluateGuess,
  MAX_WORD_LENGTH,
  parseGuessWord,
  roundHints,
  sealRound,
  unknownWordBody,
  type RoundEnv,
} from "./round";
import { roomRoutes, type RoomsEnv } from "./roomRoutes";
import { getSongById, getSongOfDay, SongUnavailableError, type SongsEnv } from "./songs";
import { warmSimilarityTable } from "./similarity";
import { hintProgressOf, mergedMissed, openState, progressAfterGuess, type HintProgress } from "./state";
import { visitRoutes } from "./visit";

type Env = RoundEnv & RoomsEnv;

const app = new Hono<{ Bindings: Env }>();

/** How long a client is asked to wait before trying again a song LRCLIB couldn't give. */
const SONG_RETRY_AFTER_SECONDS = 5;

/**
 * The answer when the song couldn't be had right now (songs.ts): a 503 the
 * client tries again, never another song, and never "invalid state", which
 * would make it start the day afresh (src/hooks/useGame.ts, fetchDay).
 */
function songUnavailable(c: Context<{ Bindings: Env }>, error: unknown): Response {
  if (!(error instanceof SongUnavailableError)) throw error;
  c.header("Retry-After", String(SONG_RETRY_AFTER_SECONDS));
  return c.json({ error: "the song is unavailable, try again" }, 503);
}

/**
 * Lets `work`, which never throws, go on once the request is answered. There
 * is no execution context under plain Node (the tests): it runs all the same.
 */
function inBackground(c: Context<{ Bindings: Env }>, work: Promise<void>): void {
  let context;
  try {
    context = c.executionCtx;
  } catch {
    return;
  }
  context.waitUntil(work);
}

// Pages and the Worker sit on different origins (see the deploy job in
// .github/workflows/ci.yml). The game sends its JSON as text/plain, which
// needs no preflight (postJson, src/api/base.ts), but a tab still running an
// older build sends application/json, which the browser asks permission for.
// Hono sends no Access-Control-Max-Age by default, which leaves browsers on
// their own default of a few seconds — near enough one extra round trip per
// guess. A day (browsers clamp it to their own maximum, 2h in Chromium)
// makes it one preflight per session instead.
const PREFLIGHT_MAX_AGE_SECONDS = 86_400;

app.use("/api/*", cors({ maxAge: PREFLIGHT_MAX_AGE_SECONDS }));

// Without this, a missing STATE_SECRET used to surface as an opaque Web Crypto
// "Imported HMAC key length (0)" DataError, several frames deep (sealState
// now throws its own error, still from deep inside a request) and saying
// nothing about the actual problem - a config file that was
// never created. That has cost real time twice (see docs/LEARNINGS.md), so
// the misconfiguration now names itself in the Worker's own log.
app.use("/api/*", async (c, next) => {
  if (typeof c.env.STATE_SECRET !== "string" || c.env.STATE_SECRET.length === 0) {
    console.error(
      "STATE_SECRET is not set, so round state can't be signed. " +
        "Local dev: copy worker/.dev.vars.example to worker/.dev.vars (npm run dev:worker does it for you). " +
        "Production: npx wrangler secret put STATE_SECRET --config worker/wrangler.toml."
    );
    return c.json({ error: "server is misconfigured" }, 500);
  }
  return next();
});

// Today's round, or with ?day=YYYY-MM-DD the round of a day the archives
// hold: one that had a song, among the last ARCHIVE_DAYS, never one to come -
// tomorrow's song stays secret.
app.get("/api/round", async (c) => {
  const requested = c.req.query("day");
  if (requested !== undefined && !isDayKey(requested)) {
    return c.json({ error: "day must be a date written YYYY-MM-DD" }, 400);
  }
  if (requested !== undefined && !isPlayableDay(requested)) {
    return c.json({ error: "no round for that day" }, 404);
  }
  const day = requested ?? utcDay();
  let song;
  try {
    song = await getSongOfDay(dayStart(day), c.env);
  } catch (error) {
    return songUnavailable(c, error);
  }
  // The first word tried is a few seconds away, and most miss: their song's table is ready by then.
  inBackground(c, warmSimilarityTable(c.env, song.id));
  return c.body(await freshRoundBody(song, c.env, day), 200, { "Content-Type": "application/json" });
});

/** How many sealed states one resume may merge: a round's own, plus a room's (see POST /api/round/resume). */
const MAX_RESUMED_STATES = 4;

/**
 * The view of a round from its sealed state, with nothing guessed: how the
 * archives resume a day they only kept the state of (src/roundStorage.ts).
 * Several states of the same round (same song, same day) are merged, their
 * found words put together - how a room's progress joins the player's own.
 * Only states the Worker sealed itself count, so nothing found can be forged.
 * `day`, which clients still send, is checked but not needed: every state names its own.
 */
app.post("/api/round/resume", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid JSON body" }, 400);
  }
  if (typeof body !== "object" || body === null) {
    return c.json({ error: "request body must be a JSON object" }, 400);
  }
  const { states, day: hint } = body as Record<string, unknown>;
  if (
    !Array.isArray(states) ||
    states.length === 0 ||
    states.length > MAX_RESUMED_STATES ||
    !states.every((state) => typeof state === "string")
  ) {
    return c.json({ error: `states must be 1 to ${MAX_RESUMED_STATES} round states` }, 400);
  }
  if (hint !== undefined && !isDayKey(hint)) {
    return c.json({ error: "day must be a date written YYYY-MM-DD" }, 400);
  }

  const payloads = await Promise.all(states.map((state: string) => openState(state, c.env.STATE_SECRET)));
  const opened = payloads.filter((payload) => payload !== null);
  if (opened.length !== payloads.length) {
    return c.json({ error: "invalid or expired round state" }, 400);
  }
  const [first] = opened;
  const { day } = first;
  if (opened.some((payload) => payload.songId !== first.songId || payload.day !== day)) {
    return c.json({ error: "those states are not of the same round" }, 400);
  }
  inBackground(c, warmSimilarityTable(c.env, first.songId));

  let song;
  try {
    song = await getSongById(first.songId, c.env);
  } catch (error) {
    return songUnavailable(c, error);
  }
  if (!song) {
    return c.json({ error: "invalid or expired round state" }, 400);
  }
  const foundKeys = new Set(opened.flatMap((payload) => payload.foundKeys));
  // Hints too: as many guesses as the furthest state counted, every hint any of them revealed.
  const progresses = opened.map(hintProgressOf);
  const used: HintId[] = [];
  for (const id of progresses.flatMap((progress) => progress.used)) if (!used.includes(id)) used.push(id);
  const tried = Math.max(...progresses.map((p) => p.tried));
  const audio = progresses.some((p) => p.audio) ? { audio: true } : {};
  const progress: HintProgress = { tried, used, ...audio, ...mergedMissed(tried, ...progresses.map((p) => p.missed)) };
  return c.json(await buildRoundView(song, foundKeys, c.env, day, progress));
});

app.post("/api/guess", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid JSON body" }, 400);
  }

  if (typeof body !== "object" || body === null) {
    return c.json({ error: "request body must be a JSON object" }, 400);
  }
  const { state, word, delta } = body as Record<string, unknown>;
  if (typeof state !== "string" || typeof word !== "string") {
    return c.json({ error: "state and word must both be strings" }, 400);
  }

  const trimmed = parseGuessWord(word);
  if (trimmed === null) {
    return c.json({ error: `word must be between 1 and ${MAX_WORD_LENGTH} characters` }, 400);
  }

  const payload = await openState(state, c.env.STATE_SECRET);
  if (!payload) {
    return c.json({ error: "invalid or expired round state" }, 400);
  }

  // A cold isolate has neither the song nor its table: read together, not one after the other.
  inBackground(c, warmSimilarityTable(c.env, payload.songId));
  let song;
  try {
    song = await getSongById(payload.songId, c.env);
  } catch (error) {
    return songUnavailable(c, error);
  }
  if (!song) {
    return c.json({ error: "invalid or expired round state" }, 400);
  }

  const outcome = await evaluateGuess(c.env, song, new Set(payload.foundKeys), trimmed);
  // A word the game doesn't know changes nothing: no try counted, no state moved on.
  if (outcome === null) return c.json(unknownWordBody(song, trimmed), 422);
  const foundKeys = outcome.found ? [...payload.foundKeys, outcome.key] : payload.foundKeys;
  const { day } = payload;
  // Every new word answered counts towards the next hint, found or not; the
  // same word sent again doesn't.
  const before = hintProgressOf(payload);
  const progress = progressAfterGuess(before, payload.foundKeys, outcome.key, outcome.found);
  const won = isVictory(song, new Set(foundKeys));

  // Statistics (events.ts): a round's first guess, and the one that wins it.
  // A state sent again counts again, the Worker keeping none; rare enough
  // not to skew a count.
  const kind = roundKind(day, utcDay());
  if (before.tried === 0) recordEvent(c.env, "start", { mode: "solo", kind, day });
  if (won && !isVictory(song, new Set(payload.foundKeys))) {
    recordEvent(c.env, "win", { mode: "solo", kind, day, song: song.id, tries: progress.tried, hints: progress.used.length });
  }

  // A client that asked for it gets what the guess changed rather than the
  // whole round, short of a win: a won round's view carries the artist and
  // every hidden word's revealHint. One that didn't ask (a tab still running
  // an older build) gets the full view, as it always has, for ever.
  if (delta === true && !won) {
    return c.json(await buildGuessDelta(song, foundKeys, outcome, c.env, day, progress));
  }

  const view = await buildRoundView(song, foundKeys, c.env, day, progress);

  const result: GuessResult = { ...view, ...outcome };
  return c.json(result);
});

/**
 * Reveals one of the round's hints (src/game/hints.ts): one the guesses
 * sealed in the state have unlocked and no earlier reveal used up, never
 * once the round is won (every hint is shown then). A hint already revealed
 * answers the round as it stands, so a double click is harmless. Only the
 * state and the hints come back: a hint changes no lyrics.
 */
app.post("/api/round/hint", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid JSON body" }, 400);
  }
  if (typeof body !== "object" || body === null) {
    return c.json({ error: "request body must be a JSON object" }, 400);
  }
  const { state, hint } = body as Record<string, unknown>;
  if (typeof state !== "string" || !isHintChoice(hint)) {
    return c.json({ error: "state must be a round state and hint one of the song's hints" }, 400);
  }

  const payload = await openState(state, c.env.STATE_SECRET);
  if (!payload) {
    return c.json({ error: "invalid or expired round state" }, 400);
  }
  let song;
  try {
    song = await getSongById(payload.songId, c.env);
  } catch (error) {
    return songUnavailable(c, error);
  }
  if (!song) {
    return c.json({ error: "invalid or expired round state" }, 400);
  }
  const progress = hintProgressOf(payload);
  const current = await roundHints(song, progress, false, c.env);
  if (!current) {
    return c.json({ error: "this song has no hints" }, 404);
  }
  if (isVictory(song, new Set(payload.foundKeys))) {
    return c.json({ error: "the round is already won" }, 409);
  }
  if (hint === AUDIO_HINT ? progress.audio === true : progress.used.includes(hint)) {
    const answer: HintAnswer = { state, hints: current };
    return c.json(answer);
  }
  if (hint === AUDIO_HINT ? !canRevealAudio({ tried: progress.tried, audio: false }) : !canReveal(progress, hint)) {
    return c.json({ error: "no hint is unlocked yet" }, 409);
  }
  // A song Deezer has no extract of never spends the player's hint on nothing.
  if (hint === AUDIO_HINT) {
    const refused = await hintAudioRefusal(song.id, c.env);
    if (refused) return refused;
  }
  const next: HintProgress =
    hint === AUDIO_HINT ? { ...progress, audio: true } : { ...progress, used: [...progress.used, hint] };
  const { day } = payload;
  recordEvent(c.env, "hint", { mode: "solo", kind: roundKind(day, utcDay()), hint, tries: progress.tried });
  const answer: HintAnswer = {
    state: await sealRound(song, payload.foundKeys, c.env, day, next),
    hints: (await roundHints(song, next, false, c.env)) ?? current,
  };
  return c.json(answer);
});

// A page's audience report (src/stats.ts), counted (events.ts).
app.route("/api/visit", visitRoutes);

// An error a player's browser met (src/errorReport.ts), logged and counted.
app.route("/api/client-error", clientErrorRoutes);

// A won round's album cover (RoundView.cover), served by the Worker itself.
app.route("/api/cover", coverRoutes);

// A revealed extract hint's few seconds, cut from that same extract.
app.route("/api/hint-audio", hintAudioRoutes);

// A won round's 30-second extract, fetched from Deezer and served by the Worker itself.
app.route("/api/preview", previewRoutes);

// Rooms ("salons", issue #29), and the round each plays together (#30).
app.route("/api/rooms", roomRoutes);

export default {
  fetch: app.fetch,
  /** The app's own in-process requests, for the tests (Hono's app.request). */
  request: app.request,
  /** The scheduled runs (worker/wrangler.toml's [triggers]): the days to come get their songs, then their covers, ahead of time. */
  scheduled(_controller: ScheduledController, env: SongsEnv & EventsEnv, ctx: ExecutionContext): void {
    ctx.waitUntil(
      prepareSongs(env).then((prepared) =>
        prepareCovers(
          prepared.flatMap((day) => (day.song ? [day.song] : [])),
          env
        )
      )
    );
  },
};
// The room's Durable Object class, which the runtime looks up by name (see worker/wrangler.toml).
export { Room } from "./room";
