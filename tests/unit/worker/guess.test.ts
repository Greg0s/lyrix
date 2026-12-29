import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalize } from "../../../src/game/normalize";
import { NEAR_SCORE, numberProximityScore } from "../../../src/game/similarity";
import { tokenize } from "../../../src/game/tokenize";
import type { DisplayToken, GuessResult, RoundView, Song } from "../../../src/game/types";
import { ARCHIVE_DAYS, archiveDays, utcDay } from "../../../src/game/daily";
import { pickDailyEntry } from "../../../worker/src/catalog";
import { resetFreshRoundMemo } from "../../../worker/src/freshRound";
import app from "../../../worker/src/index";
import { resetSimilarityMemo, SIMILARITY_TABLE_VERSION, type SimilarityKv } from "../../../worker/src/similarity";
import { getSongById, resetSongMemo } from "../../../worker/src/songs";
import { coverToken } from "../../../worker/src/covers";
import { SONG_FACTS } from "../../../worker/src/songFacts";
import { openState, sealState, type StatePayload } from "../../../worker/src/state";
import { encodeNear, type ReadableNear } from "./similarityTableFixture";
import { titleLeaks } from "./titleLeak";

const env = { STATE_SECRET: "test-secret" };

interface KvTable {
  scores?: Record<string, number>;
  near?: ReadableNear;
  /** When set, only this song has a table, which proves the right one is read. */
  songId?: string;
}

/** Stands in for the Workers KV namespace holding the precomputed tables. */
function similarityKv({ scores = {}, near = {}, songId }: KvTable): SimilarityKv {
  return {
    get: async (key: string) =>
      songId && key !== songId
        ? null
        : JSON.stringify({
            version: SIMILARITY_TABLE_VERSION,
            songId: key,
            model: "test-model",
            scores,
            ...encodeNear(near),
          }),
  };
}

/** A stored table holding these scores. */
function table(scores: Record<string, number>): string {
  return JSON.stringify({ version: SIMILARITY_TABLE_VERSION, songId: "any", model: "test-model", scores, targets: [], near: {} });
}

// Long enough to clear resolveSong.ts's MIN_LYRIC_WORDS floor, which a real
// song always does and an LRCLIB stub never does.
const FIXTURE_LYRICS = [
  "Premiere ligne du couplet",
  "Deuxieme ligne du couplet",
  "Troisieme ligne pour finir le couplet",
  "",
  "Refrain une ligne",
  "Refrain deux lignes",
  "Encore un refrain avant la fin",
].join("\n");

function requestUrl(input: string | URL | Request): URL {
  if (typeof input === "string") return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

/** Stubs the LRCLIB search call the Worker makes, so route tests never hit the real network. Echoes the requested artist back so `bestMatch` finds an exact hit for whichever song is active today. */
function mockLrclibFetch(plainLyrics: string = FIXTURE_LYRICS): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const artistName = requestUrl(input).searchParams.get("artist_name") ?? "Unknown";
      return new Response(JSON.stringify([{ artistName, instrumental: false, plainLyrics, syncedLyrics: null }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    })
  );
}

beforeEach(() => {
  mockLrclibFetch();
  // Each test starts from a cold isolate: getSongById memoizes a resolved song
  // for the isolate's lifetime (see worker/src/songs.ts), so without this a
  // test that counts LRCLIB calls would be answered from the previous test's
  // song and count none.
  resetSongMemo();
  resetSimilarityMemo();
  resetFreshRoundMemo();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function getRound(): Promise<RoundView> {
  const res = await app.request("/api/round", {}, env);
  expect(res.status).toBe(200);
  return (await res.json()) as RoundView;
}

/** The song a round is played on, as only the Worker can read it: from its sealed state. */
async function songIdOf(round: RoundView): Promise<string> {
  const payload = await openState(round.state, env.STATE_SECRET);
  if (!payload) throw new Error("round state does not open");
  return payload.songId;
}

async function playedSong(round: RoundView): Promise<Song> {
  const song = await getSongById(await songIdOf(round));
  if (!song) throw new Error("round song not found");
  return song;
}

async function guess(
  state: string,
  word: string,
  bindings: Record<string, unknown> = env
): Promise<{ status: number; body: GuessResult }> {
  const res = await app.request(
    "/api/guess",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state, word }) },
    bindings
  );
  const body = (await res.json()) as GuessResult;
  return { status: res.status, body };
}

function allTokens(round: RoundView): DisplayToken[] {
  return [...round.title.tokens, ...round.sections.flatMap((s) => s.lines.flatMap((l) => l.tokens))];
}

/**
 * Every word of the song in the order positions count them: the title's, then
 * the lyrics'. Written out here rather than taken from src/game/slots.ts, so
 * the route is checked against the contract instead of against itself.
 */
function wordsInOrder(song: Song): string[] {
  return [song.title, ...song.sections.flatMap((section) => section.lines)]
    .flatMap((text) => tokenize(text))
    .filter((token) => token.isWord)
    .map((token) => normalize(token.text));
}

describe("GET /api/round", () => {
  it("never reveals word text before any guess", async () => {
    const round = await getRound();
    const words = allTokens(round).filter((t) => t.isWord);
    expect(words.length).toBeGreaterThan(0);
    expect(words.every((t) => !t.revealed && /^_+$/.test(t.text))).toBe(true);
  });

  it("omits the artist, year and cover before victory", async () => {
    const round = await getRound();
    expect(round.artist).toBeUndefined();
    expect(round.year).toBeUndefined();
    expect(round.cover).toBeUndefined();
  });

  it("returns the same song for repeated calls the same day", async () => {
    const first = await getRound();
    const second = await getRound();
    expect(await songIdOf(second)).toBe(await songIdOf(first));
  });

  // Every first visit of the day used to mask the whole song and seal a state
  // again, for a round that is the same for every player.
  it("builds the day's fresh round once, then serves it as is", async () => {
    const first = await getRound();
    const sealed = vi.spyOn(crypto.subtle, "encrypt");

    const again = await getRound();

    expect(sealed).not.toHaveBeenCalled();
    expect(again).toEqual(first);
    // Still a state the Worker opens, for a round with nothing found.
    expect((await openState(again.state, env.STATE_SECRET))?.foundKeys).toEqual([]);
    sealed.mockRestore();
  });

  it("keeps the fresh round of each configuration apart", async () => {
    const withHints = await app.request("/api/round", {}, { ...env, DEV_REVEAL_LYRICS: "1" });
    const plain = await getRound();
    const otherSecret = await app.request("/api/round", {}, { STATE_SECRET: "another-secret" });

    expect(JSON.stringify(await withHints.json())).toContain("devHint");
    expect(JSON.stringify(plain)).not.toContain("devHint");
    const { state } = (await otherSecret.json()) as RoundView;
    expect(await openState(state, "another-secret")).not.toBeNull();
    expect(await openState(state, env.STATE_SECRET)).toBeNull();
  });

  // At UTC midnight every player asks for the new song at once, and a cold
  // isolate used to search LRCLIB once per request rather than once in all.
  it("searches LRCLIB once for requests that arrive together on a cold isolate", async () => {
    const rounds = await Promise.all(Array.from({ length: 5 }, () => app.request("/api/round", {}, env)));

    for (const res of rounds) expect(res.status).toBe(200);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("searches LRCLIB again after a resolution that couldn't be had", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    expect((await app.request("/api/round", {}, env)).status).toBe(503);
    mockLrclibFetch();

    // The day's pick isn't given up on for the isolate's lifetime.
    const round = await getRound();
    expect(vi.mocked(fetch)).toHaveBeenCalled();
    expect(await songIdOf(round)).toBe(pickDailyEntry().id);
  });

  it("falls back to the next catalog entry when LRCLIB has no usable lyrics for the daily pick", async () => {
    let callCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        callCount += 1;
        const artistName = requestUrl(input).searchParams.get("artist_name") ?? "Unknown";
        const tracks =
          callCount === 1 ? [] : [{ artistName, instrumental: false, plainLyrics: FIXTURE_LYRICS, syncedLyrics: null }];
        return new Response(JSON.stringify(tracks), { status: 200, headers: { "content-type": "application/json" } });
      })
    );

    const round = await getRound();
    expect(await songIdOf(round)).not.toBe(pickDailyEntry().id);
    expect(callCount).toBe(2);
  });
});

// Regression tests for #40: catalog ids are slugs of the title, and the round
// used to send the id as \`songId\` and inside a signed-but-readable \`state\`, so
// DevTools named the day's song before a single guess.
describe("the song's identity", () => {
  it("is in no response before victory, state included", async () => {
    const round = await getRound();
    const song = await playedSong(round);
    const miss = await guess(round.state, "xylophone");
    const hit = await guess(miss.body.state, "ligne");
    expect(hit.body.found).toBe(true);
    expect(hit.body.victory).toBe(false);

    const sent = [round, miss.body, hit.body].map((body) => JSON.stringify(body)).join("\n");
    expect(titleLeaks(sent, song)).toEqual([]);
  });

  it("is in no response for the dev stand-in either", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
    const dev = { ...env, DEV_STANDIN_SONG: "1" };
    const res = await app.request("/api/round", {}, dev);
    const round = (await res.json()) as RoundView;
    const payload = await openState(round.state, env.STATE_SECRET);
    const song = payload ? await getSongById(payload.songId, dev) : null;
    if (!song) throw new Error("the stand-in can't be opened");
    expect(song.id).toBe("le-refuge-de-novembre");

    const miss = await guess(round.state, "xylophone", dev);
    const sent = [round, miss.body].map((body) => JSON.stringify(body)).join("\n");
    expect(titleLeaks(sent, song)).toEqual([]);
  });
});

// The archives (last 30 days) replay any day that had a song, under the
// same rules as today's round; tomorrow's song stays secret.
describe("GET /api/round?day=", () => {
  function at(now: string): void {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  async function roundOf(day: string): Promise<Response> {
    return app.request(`/api/round?day=${encodeURIComponent(day)}`, {}, env);
  }

  it("names the day of today's round when none is asked for", async () => {
    at("2026-11-08T10:00:00Z");
    const round = await getRound();
    expect(round.day).toBe("2026-11-08");
    expect(await songIdOf(round)).toBe(pickDailyEntry(new Date("2026-11-08T00:00:00Z")).id);
  });

  it("serves a day the archives hold, on the song it had", async () => {
    at("2026-10-20T10:00:00Z");
    const res = await roundOf("2026-10-15");
    expect(res.status).toBe(200);
    const round = (await res.json()) as RoundView;
    expect(round.day).toBe("2026-10-15");
    expect(await songIdOf(round)).toBe("femme-liberee");
    expect(allTokens(round).filter((t) => t.isWord).every((t) => !t.revealed)).toBe(true);
  });

  it("keeps the round on its day through a guess", async () => {
    at("2026-10-20T10:00:00Z");
    const round = (await (await roundOf("2026-10-15")).json()) as RoundView;
    const { status, body } = await guess(round.state, "xylophone");
    expect(status).toBe(200);
    expect(body.day).toBe("2026-10-15");
  });

  it("serves the oldest day of the window and nothing before it", async () => {
    at("2026-12-04T10:00:00Z");
    expect((await roundOf("2026-11-05")).status).toBe(200);
    expect((await roundOf("2026-11-04")).status).toBe(404);
  });

  it("never serves a day to come", async () => {
    at("2026-10-20T23:59:59Z");
    expect((await roundOf("2026-10-21")).status).toBe(404);
    expect((await roundOf("2027-10-20")).status).toBe(404);
  });

  it("has nothing for a day before the game had songs", async () => {
    at("2026-10-20T10:00:00Z");
    expect((await roundOf("2026-09-30")).status).toBe(404);
    expect((await roundOf("2026-10-01")).status).toBe(200);
  });

  it("refuses anything that isn't a calendar day", async () => {
    at("2026-10-20T10:00:00Z");
    for (const day of ["2026-02-30", "2026-9-26", "yesterday", "", "2026-10-15T00:00:00Z"]) {
      expect((await roundOf(day)).status, day).toBe(400);
    }
  });

  it("names nothing of the song before victory", async () => {
    at("2026-10-20T10:00:00Z");
    const round = (await (await roundOf("2026-10-15")).json()) as RoundView;
    const song = await playedSong(round);
    const miss = await guess(round.state, "xylophone");
    const sent = [round, miss.body].map((body) => JSON.stringify(body)).join("\n");
    expect(titleLeaks(sent, song)).toEqual([]);
  });

  it("keeps the song of every day of the window resolved, once each", async () => {
    at("2026-10-30T10:00:00Z");
    const fetched = vi.mocked(fetch);
    const rounds: RoundView[] = [];
    for (const day of archiveDays()) {
      const res = await roundOf(day);
      expect(res.status, day).toBe(200);
      rounds.push((await res.json()) as RoundView);
    }
    const resolved = fetched.mock.calls.length;
    expect(resolved).toBe(ARCHIVE_DAYS);

    for (const round of rounds) expect((await guess(round.state, "xylophone")).status).toBe(200);
    expect(fetched.mock.calls.length).toBe(resolved);
  });

  // A state with no day was read as today's, for ever. One can only have been
  // sealed before the archives, before FIRST_SONG_DAY: none is a round left.
  it("refuses a state sealed with no day", async () => {
    at("2026-10-20T10:00:00Z");
    const song = await playedSong(await getRound());
    const dayless = await sealState({ songId: song.id, foundKeys: [] } as unknown as StatePayload, env.STATE_SECRET);
    expect((await guess(dayless, "xylophone")).status).toBe(400);
  });
});

describe("POST /api/round/resume", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-20T10:00:00Z") });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function dayRound(day: string): Promise<RoundView> {
    return (await (await app.request(`/api/round?day=${day}`, {}, env)).json()) as RoundView;
  }

  async function resume(body: unknown): Promise<{ status: number; body: RoundView }> {
    const res = await app.request(
      "/api/round/resume",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      env
    );
    return { status: res.status, body: (await res.json()) as RoundView };
  }

  function revealedKeys(round: RoundView): string[] {
    return [...new Set(allTokens(round).filter((t) => t.isWord && t.revealed).map((t) => normalize(t.text)))].sort();
  }

  it("rebuilds a saved day's view from its state alone", async () => {
    const played = (await guess((await dayRound("2026-10-15")).state, "ligne")).body;
    const { status, body } = await resume({ states: [played.state] });
    expect(status).toBe(200);
    expect(body.day).toBe("2026-10-15");
    expect(revealedKeys(body)).toEqual(["ligne"]);
  });

  it("puts together what several states of the same round found", async () => {
    const start = await dayRound("2026-10-15");
    const mine = (await guess(start.state, "ligne")).body;
    const theirs = (await guess(start.state, "refrain")).body;
    const { status, body } = await resume({ states: [mine.state, theirs.state] });
    expect(status).toBe(200);
    expect(revealedKeys(body)).toEqual(["ligne", "refrain"]);
  });

  it("wins the round when the states together hold the whole title", async () => {
    const start = await dayRound("2026-10-15");
    const song = await playedSong(start);
    const titleWords = tokenize(song.title).filter((t) => t.isWord);
    const states = await Promise.all(titleWords.map(async (word) => (await guess(start.state, word.text)).body.state));
    expect(states.length).toBeLessThanOrEqual(4);
    const { body } = await resume({ states });
    expect(body.victory).toBe(true);
    expect(body.artist).toBe(song.artist);
  });

  it("refuses states of two different rounds", async () => {
    const one = await dayRound("2026-10-15");
    const other = await dayRound("2026-10-16");
    expect((await resume({ states: [one.state, other.state] })).status).toBe(400);
  });

  it("refuses a state it didn't seal", async () => {
    const song = await playedSong(await dayRound("2026-10-15"));
    const forged = await sealState({ songId: song.id, foundKeys: ["ligne"], day: "2026-10-15" }, "not-the-secret");
    expect((await resume({ states: [forged] })).status).toBe(400);
  });

  it("refuses a state sealed with no day, whatever day it is told", async () => {
    const song = await playedSong(await dayRound("2026-10-19"));
    const dayless = await sealState({ songId: song.id, foundKeys: ["ligne"] } as unknown as StatePayload, env.STATE_SECRET);
    expect((await resume({ states: [dayless], day: "2026-10-19" })).status).toBe(400);
  });

  it("refuses a malformed request", async () => {
    const { state } = await dayRound("2026-10-15");
    for (const body of [{}, { states: [] }, { states: "x" }, { states: [1] }, { states: [state, state, state, state, state] }, { states: [state], day: "hier" }]) {
      expect((await resume(body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
  });

  it("names nothing of the song before victory", async () => {
    const start = await dayRound("2026-10-15");
    const song = await playedSong(start);
    const { body } = await resume({ states: [start.state] });
    expect(titleLeaks(JSON.stringify(body), song)).toEqual([]);
  });
});

describe("POST /api/guess", () => {
  it("reveals every occurrence of a correctly guessed word", async () => {
    const round = await getRound();
    const song = await playedSong(round);

    const titleWord = tokenize(song.title).find((t) => t.isWord);
    if (!titleWord) throw new Error("song title has no word tokens");

    const { status, body } = await guess(round.state, titleWord.text);
    expect(status).toBe(200);
    expect(body.found).toBe(true);
    expect(body.key).toBe(normalize(titleWord.text));
    expect(allTokens(body).some((t) => t.isWord && t.revealed && normalize(t.text) === body.key)).toBe(true);
  });

  it("matches guesses regardless of case or accents", async () => {
    const round = await getRound();
    const song = await playedSong(round);

    const titleWord = tokenize(song.title).find((t) => t.isWord);
    if (!titleWord) throw new Error("song title has no word tokens");

    const { body } = await guess(round.state, titleWord.text.toUpperCase());
    expect(body.found).toBe(true);
  });

  // Regression test: the lyrics are tokenized with an elision apart
  // ("l'amour" -> "l", "'", "amour"), the guess used to be compared whole, so
  // "l'amour" was never found where "amour" was.
  it("finds a word typed with an elided word in front, or punctuation around it", async () => {
    for (const typed of ["l'couplet", "qu’couplet", "« couplet ! »"]) {
      const round = await getRound();
      const { body } = await guess(round.state, typed);
      expect(body.found).toBe(true);
      expect(body.key).toBe("couplet");
    }
  });

  it("does not reveal anything for a word that is not in the song", async () => {
    const round = await getRound();
    const { body } = await guess(round.state, "xylophone");
    expect(body.found).toBe(false);
    expect(allTokens(body).filter((t) => t.isWord).every((t) => !t.revealed)).toBe(true);
  });

  it("refuses a word the game doesn't know, counting nothing and keeping nothing", async () => {
    const round = await getRound();
    const missed = await guess(round.state, "xylophone");
    const { status, body } = await guess(missed.body.state, "Azertyuiop");
    expect(status).toBe(422);
    expect(body).toEqual({ error: "Mot « Azertyuiop » inconnu.", code: "unknown-word", key: "azertyuiop" });
    // The next word goes on from the state before it, as if it had never been typed.
    const next = await guess(missed.body.state, "betterave");
    expect((await openState(next.body.state, env.STATE_SECRET))?.tried).toBe(2);
  });

  it("knows every word of the song, whatever the dictionary says", async () => {
    mockLrclibFetch(`${FIXTURE_LYRICS}\nZorglub et Zorglub encore`);
    const round = await getRound();
    const { status, body } = await guess(round.state, "zorglub");
    expect(status).toBe(200);
    expect(body.found).toBe(true);
    expect((await guess(round.state, "zorglubs")).status).toBe(422);
  });

  it("knows a word the song's similarity table scores, and refuses nothing while the table can't be read", async () => {
    const round = await getRound();
    const scoring = { ...env, SIMILARITY: similarityKv({ scores: { pikachu: 31 } }) };
    expect((await guess(round.state, "pikachu", scoring)).body.score).toBe(31);
    resetSimilarityMemo();
    const failing: SimilarityKv = {
      get: async () => {
        throw new Error("KV is down");
      },
    };
    expect((await guess(round.state, "pikachu", { ...env, SIMILARITY: failing })).status).toBe(200);
  });

  it("knows a number, and an elided word by the word itself", async () => {
    const round = await getRound();
    expect((await guess(round.state, "1987")).status).toBe(200);
    expect((await guess(round.state, "qu’importe")).status).toBe(200);
    expect((await guess(round.state, "l'azertyuiop")).status).toBe(422);
  });

  it("declares victory and reveals the artist once every title word is found", async () => {
    const round = await getRound();
    const song = await playedSong(round);

    const titleWords = tokenize(song.title).filter((t) => t.isWord);
    let state = round.state;
    let last: GuessResult | undefined;
    for (const word of titleWords) {
      const result = await guess(state, word.text);
      state = result.body.state;
      last = result.body;
    }

    expect(last?.victory).toBe(true);
    expect(last?.artist).toBe(song.artist);
    expect(last?.year).toBe(SONG_FACTS[song.id]?.year);
    // The cover's address names the song by a token, never by its id (a slug of its title).
    expect(last?.cover).toBe(await coverToken(song.id, env.STATE_SECRET));
    expect(last?.cover).not.toContain(song.id);
  });

  it("rejects a tampered state token", async () => {
    const round = await getRound();
    // Flip the token's first character (its IV), not its last: the last
    // character of a base64url token can carry padding bits decoding ignores,
    // so swapping it could leave the token's bytes intact on some days.
    const first = round.state[0];
    const tampered = (first === "a" ? "b" : "a") + round.state.slice(1);
    const { status } = await guess(tampered, "le");
    expect(status).toBe(400);
  });

  it("does not let a client forge already-found words via a tampered state", async () => {
    // An attacker can't construct a validly-signed state without the server
    // secret, so a forged/foreign token must be rejected outright rather
    // than accepted with attacker-supplied foundKeys.
    const round = await getRound();
    const { status } = await guess(`${round.state}tampered`, "le");
    expect(status).toBe(400);
  });
});

describe("POST /api/guess — proximity score", () => {
  it("scores a missed word from the song's precomputed table", async () => {
    const round = await getRound();
    const scoring = { ...env, SIMILARITY: similarityKv({ scores: { xylophone: 37 } }) };
    const { body } = await guess(round.state, "xylophone", scoring);
    expect(body.found).toBe(false);
    expect(body.score).toBe(37);
  });

  it("gives a found word the top score without waiting for the table", async () => {
    const round = await getRound();
    const song = await playedSong(round);
    const titleWord = tokenize(song.title).find((t) => t.isWord);
    if (!titleWord) throw new Error("song title has no word tokens");

    // A KV that never answers: the guess would hang with it.
    const get = () => new Promise<string | null>(() => {});
    const { body } = await guess(round.state, titleWord.text, { ...env, SIMILARITY: { get } });
    expect(body.found).toBe(true);
    expect(body.score).toBe(100);
    expect(body.near).toEqual([]);
  });

  // The first missed word used to wait for its song's table, over a megabyte
  // out of KV: seconds after the round was handed out, on the same isolate.
  it("has the table read by the time the round is played, held by the request past its answer", async () => {
    const get = vi.fn(async () => table({ xylophone: 37 }));
    const scoring = { ...env, SIMILARITY: { get } };
    const waited: Promise<unknown>[] = [];
    const ctx = { waitUntil: (work: Promise<unknown>) => void waited.push(work), passThroughOnException: () => {}, props: {} };

    const round = (await (await app.request("/api/round", {}, scoring, ctx)).json()) as RoundView;
    expect(waited).toHaveLength(1);
    await Promise.all(waited);
    expect(get).toHaveBeenCalledTimes(1);

    expect((await guess(round.state, "xylophone", scoring)).body.score).toBe(37);
    expect(get).toHaveBeenCalledTimes(1);
  });

  // A returning player's first guess can be a cold isolate's first request.
  it("reads the table alongside the song, not after it, on a cold isolate", async () => {
    const round = await getRound();
    resetSongMemo();
    const asked: string[] = [];
    let answerSong: (value: null) => void = () => {};
    const SONGS = {
      get: (key: string) => {
        asked.push(key);
        return new Promise<null>((resolve) => (answerSong = resolve));
      },
      put: async () => {},
    };
    const get = vi.fn(async () => table({ xylophone: 37 }));

    const answer = guess(round.state, "xylophone", { ...env, SONGS, SIMILARITY: { get } });
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(get).toHaveBeenCalledTimes(1);

    answerSong(null);
    expect((await answer).body.score).toBe(37);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("reads the table once for a whole round, not once per guess", async () => {
    const round = await getRound();
    const get = vi.fn(async (key: string) =>
      JSON.stringify({
        version: SIMILARITY_TABLE_VERSION,
        songId: key,
        model: "test-model",
        scores: {},
        targets: [],
        near: {},
      })
    );
    const scoring = { ...env, SIMILARITY: { get } };

    const first = await guess(round.state, "xylophone", scoring);
    await guess(first.body.state, "betterave", scoring);

    expect(get).toHaveBeenCalledTimes(1);
  });

  it("reads the table of the song actually being played", async () => {
    const round = await getRound();
    const scoring = {
      ...env,
      SIMILARITY: similarityKv({ scores: { xylophone: 12 }, songId: await songIdOf(round) }),
    };
    expect((await guess(round.state, "xylophone", scoring)).body.score).toBe(12);
  });

  it("returns a null score for a word outside the reference vocabulary", async () => {
    const round = await getRound();
    const scoring = { ...env, SIMILARITY: similarityKv({ scores: { autrechose: 80 } }) };
    expect((await guess(round.state, "xylophone", scoring)).body.score).toBeNull();
  });

  it("keeps working with no similarity namespace bound at all", async () => {
    const round = await getRound();
    const { status, body } = await guess(round.state, "xylophone");
    expect(status).toBe(200);
    expect(body.found).toBe(false);
    expect(body.score).toBeNull();
    expect(body.near).toEqual([]);
  });

  it("never leaks a hidden word or a vector alongside the hint", async () => {
    const round = await getRound();
    const song = await playedSong(round);

    const scoring = {
      ...env,
      SIMILARITY: similarityKv({
        scores: { xylophone: 64 },
        near: { xylophone: { couplet: 64, ligne: 52 } },
      }),
    };
    const { body } = await guess(round.state, "xylophone", scoring);

    // The response may only ever grow by numbers: a score, and positions with
    // a score each. No neighbour word, no vector, no table excerpt. Hints
    // ride along as a guess count, with no text before one is revealed.
    expect(Object.keys(body).sort()).toEqual([
      "day",
      "found",
      "hints",
      "key",
      "near",
      "score",
      "sections",
      "state",
      "title",
      "victory",
    ]);
    expect(body.hints).toEqual({ tried: 1, used: [], values: {} });
    expect(body.near.length).toBeGreaterThan(0);
    for (const slot of body.near) {
      expect(Object.keys(slot).sort()).toEqual(["position", "score"]);
      expect(Number.isInteger(slot.position)).toBe(true);
    }

    // Still-masked lyrics must stay masked, the very words the guess is close
    // to included: the table is read server side and answered with numbers.
    const serialized = JSON.stringify(body);
    const hiddenWords = song.sections
      .flatMap((section) => section.lines)
      .flatMap((line) => tokenize(line))
      .filter((token) => token.isWord)
      .map((token) => normalize(token.text))
      .filter((key) => key.length > 3);
    expect(hiddenWords).toContain("couplet");
    expect(hiddenWords.some((key) => serialized.includes(key))).toBe(false);
  });
});

describe("POST /api/guess — close words", () => {
  it("points a missed guess at every hidden occurrence of the words it is close to", async () => {
    const round = await getRound();
    const words = wordsInOrder(await playedSong(round));
    const scoring = {
      ...env,
      SIMILARITY: similarityKv({
        scores: { xylophone: 64 },
        near: { xylophone: { couplet: 64, refrain: 41 } },
      }),
    };

    const { body } = await guess(round.state, "xylophone", scoring);

    const expected = words.flatMap((word, position) =>
      word === "couplet" ? [{ position, score: 64 }] : word === "refrain" ? [{ position, score: 41 }] : []
    );
    expect(expected.length).toBeGreaterThanOrEqual(2);
    expect(body.found).toBe(false);
    expect(body.near).toEqual(expected);
  });

  it("leaves out a word the player has already found", async () => {
    const round = await getRound();
    const scoring = {
      ...env,
      SIMILARITY: similarityKv({ scores: { xylophone: 64 }, near: { xylophone: { couplet: 64 } } }),
    };

    const first = await guess(round.state, "couplet", scoring);
    expect(first.body.found).toBe(true);

    const { body } = await guess(first.body.state, "xylophone", scoring);
    expect(body.score).toBe(64);
    expect(body.near).toEqual([]);
  });

  it("never places a word that is itself in the lyrics", async () => {
    const round = await getRound();
    const scoring = { ...env, SIMILARITY: similarityKv({ near: { couplet: { refrain: 90 } } }) };
    const { body } = await guess(round.state, "couplet", scoring);
    expect(body.found).toBe(true);
    expect(body.near).toEqual([]);
  });

  it("places nothing for a word that isn't close enough to any hidden word", async () => {
    const round = await getRound();
    const scoring = {
      ...env,
      SIMILARITY: similarityKv({
        scores: { xylophone: 20 },
        near: { xylophone: { couplet: NEAR_SCORE - 1 } },
      }),
    };
    const { body } = await guess(round.state, "xylophone", scoring);
    expect(body.score).toBe(20);
    expect(body.near).toEqual([]);
  });
});

// The shared fixture plus the two dated lines these tests need: a blob of its
// own would have to clear the MIN_LYRIC_WORDS floor all over again.
const NUMBER_LYRICS = `${FIXTURE_LYRICS}\n\nNee en 1975\nRevenue en 2015`;

describe("POST /api/guess — numbers", () => {
  beforeEach(() => {
    mockLrclibFetch(NUMBER_LYRICS);
  });

  it("hides a number in the lyrics until it is guessed", async () => {
    const round = await getRound();
    expect(wordsInOrder(await playedSong(round))).toContain("2015");
    expect(allTokens(round).some((t) => t.text.includes("2015"))).toBe(false);

    const { body } = await guess(round.state, "2015");
    expect(body.found).toBe(true);
    expect(allTokens(body).some((t) => t.revealed && t.text === "2015")).toBe(true);
  });

  it("shows a close number in place of the hidden ones, once similarity is on", async () => {
    const round = await getRound();
    const words = wordsInOrder(await playedSong(round));

    const { body } = await guess(round.state, "2010", { ...env, SIMILARITY: similarityKv({}) });
    expect(body.found).toBe(false);
    expect(body.score).toBe(numberProximityScore("2010", "2015"));
    expect(body.near).toContainEqual({ position: words.indexOf("2015"), score: numberProximityScore("2010", "2015") });
  });

  it("gives a number nothing when similarity is off", async () => {
    const round = await getRound();
    const { body } = await guess(round.state, "2010");
    expect(body.score).toBeNull();
    expect(body.near).toEqual([]);
  });
});

describe("DEV_REVEAL_LYRICS", () => {
  it("never attaches devHint by default", async () => {
    const round = await getRound();
    expect(allTokens(round).every((t) => t.devHint === undefined)).toBe(true);

    const { body } = await guess(round.state, "xylophone");
    expect(allTokens(body).every((t) => t.devHint === undefined)).toBe(true);
  });

  it("attaches every still-hidden word's real text when on, matching the actual song", async () => {
    const devEnv = { ...env, DEV_REVEAL_LYRICS: "1" };
    const res = await app.request("/api/round", {}, devEnv);
    const round = (await res.json()) as RoundView;
    const song = await getSongById(await songIdOf(round));
    if (!song) throw new Error("round song not found");

    const words = allTokens(round).filter((t) => t.isWord);
    expect(words.length).toBeGreaterThan(0);
    const realKeys = new Set(wordsInOrder(song));
    // Nothing is found yet, so every word is still masked, and every one now
    // carries its real text - checked against the song itself, not echoed back.
    for (const token of words) {
      expect(token.revealed).toBe(false);
      expect(typeof token.devHint).toBe("string");
      expect(realKeys.has(normalize(token.devHint as string))).toBe(true);
    }
  });

  it("never sends devHint for a word that is already found", async () => {
    const devEnv = { ...env, DEV_REVEAL_LYRICS: "1" };
    const round = (await (await app.request("/api/round", {}, devEnv)).json()) as RoundView;
    const song = await getSongById(await songIdOf(round));
    if (!song) throw new Error("round song not found");
    const titleWord = tokenize(song.title).find((t) => t.isWord);
    if (!titleWord) throw new Error("song title has no word tokens");

    const { body } = await guess(round.state, titleWord.text, devEnv);
    const found = allTokens(body).find((t) => t.isWord && t.revealed && normalize(t.text) === normalize(titleWord.text));
    expect(found).toBeDefined();
    expect(found?.devHint).toBeUndefined();

    const stillHidden = allTokens(body).filter((t) => t.isWord && !t.revealed);
    expect(stillHidden.every((t) => typeof t.devHint === "string")).toBe(true);
  });

  it("treats any value other than the literal string \"1\" as off", async () => {
    const round = (await (await app.request("/api/round", {}, { ...env, DEV_REVEAL_LYRICS: "true" })).json()) as RoundView;
    expect(allTokens(round).every((t) => t.devHint === undefined)).toBe(true);
  });
});

describe("reveal all lyrics (post-victory checkbox)", () => {
  it("never attaches revealHint before the round is won", async () => {
    const round = await getRound();
    expect(allTokens(round).every((t) => t.revealHint === undefined)).toBe(true);

    const { body } = await guess(round.state, "xylophone");
    expect(body.victory).toBe(false);
    expect(allTokens(body).every((t) => t.revealHint === undefined)).toBe(true);
  });

  it("attaches every still-hidden word's real text once every title word is found, matching the actual song", async () => {
    const round = await getRound();
    const song = await playedSong(round);

    const titleWords = tokenize(song.title).filter((t) => t.isWord);
    let state = round.state;
    let last: GuessResult | undefined;
    for (const word of titleWords) {
      const result = await guess(state, word.text);
      state = result.body.state;
      last = result.body;
    }
    if (!last) throw new Error("no guess was made");

    expect(last.victory).toBe(true);
    const realKeys = new Set(wordsInOrder(song));
    const stillHidden = allTokens(last).filter((t) => t.isWord && !t.revealed);
    expect(stillHidden.length).toBeGreaterThan(0);
    for (const token of stillHidden) {
      expect(typeof token.revealHint).toBe("string");
      expect(realKeys.has(normalize(token.revealHint as string))).toBe(true);
    }
  });

  it("never sends revealHint for a word that is already found", async () => {
    const round = await getRound();
    const song = await playedSong(round);
    const titleWords = tokenize(song.title).filter((t) => t.isWord);

    let state = round.state;
    let last: GuessResult | undefined;
    for (const word of titleWords) {
      const result = await guess(state, word.text);
      state = result.body.state;
      last = result.body;
    }
    if (!last) throw new Error("no guess was made");

    const found = allTokens(last).filter((t) => t.isWord && t.revealed);
    expect(found.every((t) => t.revealHint === undefined)).toBe(true);
  });
});

describe("a missing STATE_SECRET", () => {
  // Regression test: with no worker/.dev.vars on disk, env.STATE_SECRET is
  // undefined and every request used to blow up inside Web Crypto with
  // "Imported HMAC key length (0) must be a non-zero value...", five frames
  // deep, naming neither the variable nor the file that was never created.
  it("names itself in the log instead of failing inside Web Crypto", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await app.request("/api/round", {}, {});

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server is misconfigured" });
    expect(logged).toHaveBeenCalledTimes(1);
    const message = String(logged.mock.calls[0][0]);
    expect(message).toContain("STATE_SECRET");
    expect(message).toContain("worker/.dev.vars");
    logged.mockRestore();
  });

  it("rejects a guess the same way rather than half-processing it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await app.request(
      "/api/guess",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state: "x", word: "le" }) },
      {}
    );

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "server is misconfigured" });
    logged.mockRestore();
  });

  it("treats an empty secret as missing, not as a usable key", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await app.request("/api/round", {}, { STATE_SECRET: "" })).status).toBe(500);
    logged.mockRestore();
  });
});

describe("malformed input", () => {
  it("rejects a missing word field", async () => {
    const round = await getRound();
    const res = await app.request(
      "/api/guess",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state: round.state }) },
      env
    );
    expect(res.status).toBe(400);
  });

  it("rejects non-JSON bodies", async () => {
    const res = await app.request(
      "/api/guess",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "not json" },
      env
    );
    expect(res.status).toBe(400);
  });

  it("rejects an empty or whitespace-only word", async () => {
    const round = await getRound();
    expect((await guess(round.state, "   ")).status).toBe(400);
  });

  it("rejects an oversized word", async () => {
    const round = await getRound();
    expect((await guess(round.state, "a".repeat(65))).status).toBe(400);
  });

  it("rejects a missing state field", async () => {
    const res = await app.request(
      "/api/guess",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ word: "le" }) },
      env
    );
    expect(res.status).toBe(400);
  });
});

describe("CORS preflight", () => {
  // Pages and the Worker are on different origins in production, so a guess
  // sent as application/json, as an older build's tab still does, is
  // preflighted. Without an explicit max-age the browser caches that preflight
  // for its own default of a few seconds, and the player pays an extra round
  // trip on most guesses.
  it("tells the browser it can keep the preflight", async () => {
    const res = await app.request(
      "/api/guess",
      {
        method: "OPTIONS",
        headers: {
          Origin: "https://lyrix-eyg.pages.dev",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
        },
      },
      env
    );

    expect(res.status).toBe(204);
    expect(Number(res.headers.get("access-control-max-age"))).toBeGreaterThanOrEqual(3600);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("access-control-allow-methods")).toContain("POST");
  });

  // What the game sends (postJson, src/api/base.ts): a type the browser asks no permission for.
  it("reads a body sent as plain text, which needs no preflight", async () => {
    const res = await app.request(
      "/api/round/resume",
      { method: "POST", headers: { "Content-Type": "text/plain;charset=UTF-8" }, body: JSON.stringify({ states: "nope" }) },
      env
    );
    const json = await app.request(
      "/api/round/resume",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ states: "nope" }) },
      env
    );
    expect(res.status).toBe(json.status);
    expect(await res.text()).toBe(await json.text());
  });

  it("answers a preflight without needing the signing secret", async () => {
    const res = await app.request(
      "/api/guess",
      { method: "OPTIONS", headers: { Origin: "https://lyrix-eyg.pages.dev", "Access-Control-Request-Method": "POST" } },
      {}
    );
    expect(res.status).toBe(204);
  });
});

/** Stands in for the SONGS namespace: songs once resolved, and each day's song id. */
class FakeSongsKv {
  readonly store = new Map<string, string>();
  readonly writes: string[] = [];
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.writes.push(key);
    this.store.set(key, value);
  }
}

// 2026-10-18: LRCLIB was overloaded one morning, every song of the day's
// rotation came back as "no results", and the Worker served a made-up
// emergency song instead - with no similarity table, so no close words - which
// a room then kept for the whole day. Resuming a saved day on a cold isolate
// was refused as an invalid state, which the client read as "start it afresh".
describe("a song LRCLIB can't give right now", () => {
  function lrclibDown(): void {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
  }

  async function resume(states: string[]): Promise<Response> {
    return app.request(
      "/api/round/resume",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ states }) },
      env
    );
  }

  it("is a 503 to try again, never another song", async () => {
    lrclibDown();

    const res = await app.request("/api/round", {}, env);

    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).not.toBeNull();
    // Only the day's pick was asked about, a few times: no other song stood in.
    const asked = vi.mocked(fetch).mock.calls.map(([input]) => requestUrl(input).searchParams.get("track_name"));
    expect(new Set(asked)).toEqual(new Set([pickDailyEntry().title]));
    expect(asked.length).toBeGreaterThan(1);
  });

  it("serves the day's song once LRCLIB answers again after a failed attempt", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        calls += 1;
        if (calls === 1) return new Response("", { status: 503 });
        const artistName = requestUrl(input).searchParams.get("artist_name") ?? "Unknown";
        return new Response(
          JSON.stringify([{ artistName, instrumental: false, plainLyrics: FIXTURE_LYRICS, syncedLyrics: null }]),
          { status: 200 }
        );
      })
    );

    expect(await songIdOf(await getRound())).toBe(pickDailyEntry().id);
  });

  it("answers a saved round's resume and guesses with a 503, not as an invalid state", async () => {
    const round = await getRound();
    const found = await guess(round.state, "ligne");
    resetSongMemo();
    lrclibDown();

    expect((await resume([found.body.state])).status).toBe(503);
    expect((await guess(found.body.state, "refrain")).status).toBe(503);
  });

  it("asks LRCLIB about a song once, ever, when the SONGS namespace keeps it", async () => {
    const SONGS = new FakeSongsKv();
    const first = await app.request("/api/round", {}, { ...env, SONGS });
    expect(first.status).toBe(200);
    expect(SONGS.writes).toEqual([`song:${pickDailyEntry().id}`, expect.stringMatching(/^day:/)]);

    // A new isolate, with LRCLIB down: the kept copy is played.
    resetSongMemo();
    resetFreshRoundMemo();
    lrclibDown();
    const again = await app.request("/api/round", {}, { ...env, SONGS });

    expect(again.status).toBe(200);
    expect(await songIdOf((await again.json()) as RoundView)).toBe(pickDailyEntry().id);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("keeps the song a day was played on, whatever LRCLIB says later", async () => {
    const SONGS = new FakeSongsKv();
    // Any catalog song but today's: on the day the catalog plays one of them, the other.
    const other = ["papaoutai", "la-tribu-de-dana"].find((id) => id !== pickDailyEntry().id) as string;
    SONGS.store.set(`day:${utcDay()}`, other);

    const res = await app.request("/api/round", {}, { ...env, SONGS });

    expect(await songIdOf((await res.json()) as RoundView)).toBe(other);
    expect(SONGS.writes).toEqual([`song:${other}`]);
  });
});
