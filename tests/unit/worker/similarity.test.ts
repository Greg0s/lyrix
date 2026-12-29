import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isFunctionWord } from "../../../src/game/functionWords";
import { HOT_SCORE, NEAR_SCORE, numberProximityScore, WARM_SCORE } from "../../../src/game/similarity";
import { wordPositions } from "../../../src/game/slots";
import type { Song } from "../../../src/game/types";
import { SAMPLE_SIMILARITY_SCORES, sampleNearTable } from "../../../worker/src/sampleSimilarity";
import {
  loadSimilarityTable,
  nearSlotsFromTable,
  nearTargetsFromTable,
  numberHint,
  parseSimilarityTable,
  proximityHint,
  readStoredTable,
  resetSimilarityMemo,
  scoreFromTable,
  SIMILARITY_TABLE_VERSION,
  type SimilarityEnv,
  type SimilarityKv,
  type SimilarityTable,
  TABLE_MEMO_TTL_MS,
  type TableReader,
} from "../../../worker/src/similarity";
import { encodeNear, type ReadableNear } from "./similarityTableFixture";

// Word positions: Orage (0) | La (1) pluie (2) et (3) l (4) orage (5) | Encore (6) la (7) pluie (8)
const song: Song = {
  id: "orage-fixture",
  title: "Orage",
  artist: "Fixture",
  sections: [{ label: "Couplet 1", lines: ["La pluie et l'orage", "Encore la pluie"] }],
};

// Word positions: En (0) 2015 (1) | Et (2) en (3) 2000 (4) puis (5) 2015 (6)
const counted: Song = {
  id: "annees-fixture",
  title: "En 2015",
  artist: "Fixture",
  sections: [{ label: "Couplet 1", lines: ["Et en 2000 puis 2015"] }],
};

function table(scores: Record<string, number>, near: ReadableNear = {}, target: Song = song): string {
  return JSON.stringify({
    version: SIMILARITY_TABLE_VERSION,
    songId: target.id,
    model: "test-model",
    scores,
    ...encodeNear(near),
  });
}

function parsed(scores: Record<string, number>, near: ReadableNear = {}): SimilarityTable | null {
  return parseSimilarityTable(JSON.parse(table(scores, near)) as unknown);
}

/** A stored table as the Worker reads it. */
function stored(scores: Record<string, number>, near: ReadableNear = {}): TableReader | null {
  return readStoredTable(table(scores, near));
}

function fakeKv(entries: Record<string, string>): SimilarityKv {
  return { get: async (key: string) => entries[key] ?? null };
}

// Sample mode announces its vocabulary on stdout; silence it here so the
// suite's output stays readable.
let logged: ReturnType<typeof vi.spyOn>;
let warned: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  logged = vi.spyOn(console, "log").mockImplementation(() => {});
  warned = vi.spyOn(console, "warn").mockImplementation(() => {});
  // Each test starts from a cold isolate: a parsed table is memoized for the
  // isolate's lifetime (see loadSimilarityTable), so a test counting KV reads
  // would otherwise be answered from the previous test's table.
  resetSimilarityMemo();
});

afterEach(() => {
  logged.mockRestore();
  warned.mockRestore();
});

describe("parseSimilarityTable", () => {
  it("accepts a well-formed table", () => {
    const loaded = parsed({ orage: 42 }, { averse: { pluie: 72 } });
    expect(loaded?.songId).toBe(song.id);
    expect(loaded?.scores.orage).toBe(42);
    expect(loaded?.targets).toEqual(["pluie"]);
    expect(loaded?.near.averse).toEqual([0, 72]);
  });

  it("rejects a table built for another format version", () => {
    expect(parseSimilarityTable({ version: 99, songId: "x", scores: {}, targets: [], near: {} })).toBeNull();
  });

  // Version 1 tables carry scores but no placements: they are stale, and
  // ignored as a whole rather than half-read.
  it("ignores a table built before close words were placed", () => {
    expect(parseSimilarityTable({ version: 1, songId: "x", model: "m", scores: { orage: 42 } })).toBeNull();
  });

  // Version 2 scores were cosines, and its placements included function words:
  // read against today's thresholds they would mean something else entirely.
  it("ignores a table whose scores were cosines", () => {
    const v2 = { version: 2, songId: "x", model: "m", scores: { orage: 42 }, near: { averse: { pluie: 72 } } };
    expect(parseSimilarityTable(v2)).toBeNull();
  });

  it("rejects malformed shapes instead of trusting them", () => {
    const valid = { version: SIMILARITY_TABLE_VERSION, songId: "x", scores: {}, targets: [], near: {} };
    expect(parseSimilarityTable(valid)).not.toBeNull();
    expect(parseSimilarityTable(null)).toBeNull();
    expect(parseSimilarityTable("nope")).toBeNull();
    expect(parseSimilarityTable({ ...valid, songId: 12 })).toBeNull();
    expect(parseSimilarityTable({ ...valid, scores: undefined })).toBeNull();
    expect(parseSimilarityTable({ ...valid, scores: [] })).toBeNull();
    expect(parseSimilarityTable({ ...valid, near: undefined })).toBeNull();
    expect(parseSimilarityTable({ ...valid, near: [] })).toBeNull();
    expect(parseSimilarityTable({ ...valid, targets: undefined })).toBeNull();
    expect(parseSimilarityTable({ ...valid, targets: { 0: "pluie" } })).toBeNull();
    expect(parseSimilarityTable({ ...valid, targets: ["pluie", 3] })).toBeNull();
  });

  it("falls back to an unknown model name rather than rejecting the table", () => {
    const unnamed = { version: SIMILARITY_TABLE_VERSION, songId: "x", scores: {}, targets: [], near: {} };
    expect(parseSimilarityTable(unnamed)?.model).toBe("unknown");
  });
});

describe("readStoredTable", () => {
  // Words that start, end, or hold one another, and what a key may hold besides letters.
  const scores = { mer: 12, amer: 55, "mer-ci": 7, amertume: 0, "aujourd'hui": 41, targets: 3, near: 100, "l": 9 };
  const near = { amer: { pluie: 55, orage: 41 }, mer: { pluie: 40 }, "aujourd'hui": { orage: 41 } };

  it("answers every word as the parsed table does, and nothing for the others", () => {
    const raw = table(scores, near);
    const read = readStoredTable(raw);
    const whole = JSON.parse(raw) as SimilarityTable;
    expect(read?.songId).toBe(song.id);
    expect(read?.model).toBe("test-model");
    expect(read?.targets).toEqual(whole.targets);
    for (const key of [...Object.keys(scores), "me", "er", "merc", "ci", "", "0", "pluie", '"mer', 'mer":12,"amer', "\\"]) {
      expect(read?.score(key), key).toEqual(whole.scores[key]);
      expect(read?.near(key), key).toEqual(whole.near[key]);
    }
  });

  it("reads a table with nothing in it", () => {
    const read = readStoredTable(table({}));
    expect(read?.targets).toEqual([]);
    expect(read?.score("mer")).toBeUndefined();
    expect(read?.near("mer")).toBeUndefined();
  });

  it("still reads a table laid out another way, and refuses what is no table of this version", () => {
    const whole = JSON.parse(table(scores, near)) as SimilarityTable;
    const { version, songId, ...rest } = whole;
    for (const raw of [JSON.stringify(whole, null, 2), JSON.stringify({ ...rest, songId, version })]) {
      expect(readStoredTable(raw)?.score("amer")).toBe(55);
      expect(readStoredTable(raw)?.near("amer")).toEqual(whole.near.amer);
    }
    expect(readStoredTable(JSON.stringify({ ...whole, version: SIMILARITY_TABLE_VERSION - 1 }))).toBeNull();
    expect(readStoredTable(JSON.stringify({ ...whole, targets: ["pluie", 3] }))).toBeNull();
    // Cut short on its way to the namespace.
    expect(readStoredTable(table(scores, near).slice(0, -20))).toBeNull();
    expect(readStoredTable("")).toBeNull();
  });

  // JSON.parse of a production table took about 33 ms of CPU, on a plan that
  // allows a request 10: the first missed guess of every isolate paid it.
  it("never parses the table as a whole, neither to open it nor to look words up", () => {
    const words = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`mot${i}`, i % 60]));
    const placed = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`mot${i}`, { pluie: 50 }]));
    const raw = table(words, placed);
    const parse = vi.spyOn(JSON, "parse");
    let longest: number;
    try {
      const read = readStoredTable(raw);
      expect(read?.score("mot4999")).toBe(4999 % 60);
      expect(read?.near("mot999")).toEqual([0, 50]);
      expect(read?.score("inconnu")).toBeUndefined();
      expect(parse).toHaveBeenCalled();
      longest = Math.max(...parse.mock.calls.map(([text]) => text.length));
    } finally {
      parse.mockRestore();
    }
    expect(longest).toBeLessThan(100);
  });
});

describe("scoreFromTable", () => {
  const scored = stored({ orage: 42, pluie: 200, vent: Number.NaN });

  it("returns the stored score", () => {
    expect(scoreFromTable(scored, "orage")).toBe(42);
  });

  it("returns null for a word the table doesn't cover", () => {
    expect(scoreFromTable(scored, "xylophoneinexistant")).toBeNull();
  });

  it("returns null when there is no table at all", () => {
    expect(scoreFromTable(null, "orage")).toBeNull();
  });

  it("clamps an out-of-range score and ignores a non-numeric one", () => {
    expect(scoreFromTable(scored, "pluie")).toBe(100);
    expect(scoreFromTable(scored, "vent")).toBeNull();
  });

  it("does not mistake an inherited Object property for a score", () => {
    // The lookup key is normalized player input, so "__proto__",
    // "constructor" and friends all reach this function verbatim.
    expect(scoreFromTable(scored, "constructor")).toBeNull();
    expect(scoreFromTable(scored, "tostring")).toBeNull();
    expect(scoreFromTable(scored, "__proto__")).toBeNull();
  });
});

describe("nearTargetsFromTable", () => {
  it("names the song words a word is close to, in the table's order", () => {
    expect(nearTargetsFromTable(stored({}, { averse: { pluie: 72, orage: 41 } }), "averse")).toEqual([
      { target: "pluie", score: 72 },
      { target: "orage", score: 41 },
    ]);
  });

  it("has nothing for a word without placements, or without a table", () => {
    expect(nearTargetsFromTable(stored({ tracteur: 9 }), "tracteur")).toEqual([]);
    expect(nearTargetsFromTable(null, "averse")).toEqual([]);
  });
});

describe("nearSlotsFromTable", () => {
  const nothingFound = new Set<string>();

  it("points at every position of every song word the guess is close to, in reading order", () => {
    const close = stored({}, { averse: { pluie: 72, orage: 41 } });
    expect(nearSlotsFromTable(close, "averse", song, nothingFound)).toEqual([
      { position: 0, score: 41 },
      { position: 2, score: 72 },
      { position: 5, score: 41 },
      { position: 8, score: 72 },
    ]);
  });

  it("leaves out the words the player has already found", () => {
    const close = stored({}, { averse: { pluie: 72, orage: 41 } });
    expect(nearSlotsFromTable(close, "averse", song, new Set(["pluie"]))).toEqual([
      { position: 0, score: 41 },
      { position: 5, score: 41 },
    ]);
  });

  it("drops a pair below the placement threshold, even when the table kept it", () => {
    const close = stored({}, { averse: { pluie: NEAR_SCORE - 1, orage: NEAR_SCORE } });
    expect(nearSlotsFromTable(close, "averse", song, nothingFound)).toEqual([
      { position: 0, score: NEAR_SCORE },
      { position: 5, score: NEAR_SCORE },
    ]);
  });

  it("skips a song word the lyrics no longer hold", () => {
    const close = stored({}, { averse: { grele: 80 } });
    expect(nearSlotsFromTable(close, "averse", song, nothingFound)).toEqual([]);
  });

  it("has nothing for a word without placements, or without a table", () => {
    const close = stored({ tracteur: 9 }, { averse: { pluie: 72 } });
    expect(nearSlotsFromTable(close, "tracteur", song, nothingFound)).toEqual([]);
    expect(nearSlotsFromTable(null, "averse", song, nothingFound)).toEqual([]);
  });

  it("survives malformed placements", () => {
    const close = readStoredTable(JSON.stringify({
      version: SIMILARITY_TABLE_VERSION,
      songId: song.id,
      model: "test-model",
      scores: {},
      targets: ["pluie"],
      near: {
        objet: { pluie: 72 },
        texte: "pluie",
        chaine: [0, "72"],
        nan: [0, Number.NaN],
        horsliste: [5, 72],
        negatif: [-1, 72],
        virgule: [0.5, 72],
        orphelin: [0],
      },
    }));
    for (const key of ["objet", "texte", "chaine", "nan", "horsliste", "negatif", "virgule", "orphelin"]) {
      expect(nearSlotsFromTable(close, key, song, nothingFound)).toEqual([]);
    }
  });

  it("clamps an out-of-range score", () => {
    const close = stored({}, { averse: { pluie: 250 } });
    expect(nearSlotsFromTable(close, "averse", song, nothingFound).map((slot) => slot.score)).toEqual([100, 100]);
  });

  it("does not mistake an inherited Object property for placements", () => {
    const close = stored({}, { averse: { pluie: 72 } });
    expect(nearSlotsFromTable(close, "constructor", song, nothingFound)).toEqual([]);
    expect(nearSlotsFromTable(close, "tostring", song, nothingFound)).toEqual([]);
    expect(nearSlotsFromTable(close, "__proto__", song, nothingFound)).toEqual([]);
  });
});

describe("numberHint", () => {
  const nothingFound = new Set<string>();

  it("scores a guessed number by the closest number of the song", () => {
    expect(numberHint(counted, "2010", nothingFound).score).toBe(numberProximityScore("2010", "2015"));
  });

  it("points at every hidden number close enough, each at its own score", () => {
    expect(numberHint(counted, "2010", nothingFound).near).toEqual([
      { position: 1, score: numberProximityScore("2010", "2015") },
      { position: 4, score: numberProximityScore("2010", "2000") },
      { position: 6, score: numberProximityScore("2010", "2015") },
    ]);
  });

  it("leaves out the numbers already found, and the ones too far off to count", () => {
    expect(numberHint(counted, "2010", new Set(["2015"])).near).toEqual([
      { position: 4, score: numberProximityScore("2010", "2000") },
    ]);
    const farOff = numberHint(counted, "30", nothingFound);
    expect(farOff.score).toBeLessThan(NEAR_SCORE);
    expect(farOff.near).toEqual([]);
  });

  it("has no score to give when the song has no number", () => {
    expect(numberHint(song, "2015", nothingFound)).toEqual({ score: null, near: [] });
  });
});

describe("loadSimilarityTable", () => {
  it("reads the table stored for the song being played", async () => {
    const env: SimilarityEnv = { SIMILARITY: fakeKv({ [song.id]: table({ orage: 42 }) }) };
    expect((await loadSimilarityTable(env, song))?.score("orage")).toBe(42);
  });

  it("returns null when the namespace isn't bound", async () => {
    expect(await loadSimilarityTable({}, song)).toBeNull();
  });

  it("returns null when the song has no table yet", async () => {
    const env: SimilarityEnv = { SIMILARITY: fakeKv({}) };
    expect(await loadSimilarityTable(env, song)).toBeNull();
  });

  it("survives a KV read that throws", async () => {
    const env: SimilarityEnv = {
      SIMILARITY: {
        get: () => Promise.reject(new Error("KV unavailable")),
      },
    };
    expect(await loadSimilarityTable(env, song)).toBeNull();
  });

  // A failed read was remembered as "no table" for a minute: one KV hiccup
  // took every score away from every guess on the isolate.
  it("doesn't remember a failed read as a missing table: the next guess reads again", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const get = vi
      .fn<() => Promise<string | null>>()
      .mockRejectedValueOnce(new Error("KV unavailable"))
      .mockResolvedValue(table({ orage: 42 }));
    const env: SimilarityEnv = { SIMILARITY: { get } };
    expect(await loadSimilarityTable(env, song)).toBeNull();
    expect((await loadSimilarityTable(env, song))?.score("orage")).toBe(42);
    expect(get).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("survives a stored value that isn't valid JSON", async () => {
    const env: SimilarityEnv = { SIMILARITY: fakeKv({ [song.id]: "{not json" }) };
    expect(await loadSimilarityTable(env, song)).toBeNull();
  });

  it("serves the dev placeholder table only when explicitly enabled", async () => {
    expect(await loadSimilarityTable({ SIMILARITY_SAMPLE: "1" }, song)).not.toBeNull();
    expect(await loadSimilarityTable({ SIMILARITY_SAMPLE: "0" }, song)).toBeNull();
    expect(await loadSimilarityTable({}, song)).toBeNull();
  });

  it("prefers a real KV table over the dev placeholder", async () => {
    const env: SimilarityEnv = {
      SIMILARITY: fakeKv({ [song.id]: table({ chanson: 7 }) }),
      SIMILARITY_SAMPLE: "1",
    };
    const loaded = await loadSimilarityTable(env, song);
    expect(loaded?.model).toBe("test-model");
    expect(loaded?.score("chanson")).toBe(7);
    expect(loaded?.targets).toEqual([]);
  });
});

describe("proximityHint", () => {
  it("reads the KV namespace once per guess, for the score and the placements alike", async () => {
    const get = vi.fn(async () => table({ averse: 72 }, { averse: { pluie: 72 } }));
    expect(await proximityHint({ SIMILARITY: { get } }, song, "averse", new Set())).toEqual({
      score: 72,
      near: [
        { position: 2, score: 72 },
        { position: 8, score: 72 },
      ],
    });
    expect(get).toHaveBeenCalledTimes(1);
    // The read asks KV to serve from the colo cache when it can; the table
    // changes only when a song is rebuilt.
    expect(get).toHaveBeenCalledWith(song.id, { cacheTtl: expect.any(Number) });
  });

  // A production table holds tens of thousands of entries, and it used to be
  // read from KV again on every single guess of the day.
  it("reads the table once, then answers later guesses from the isolate", async () => {
    const get = vi.fn(async () => table({ averse: 72, orage: 40 }, { averse: { pluie: 72 } }));
    const env: SimilarityEnv = { SIMILARITY: { get } };

    const first = await proximityHint(env, song, "averse", new Set());
    const second = await proximityHint(env, song, "orage", new Set());

    expect(get).toHaveBeenCalledTimes(1);
    expect(first.score).toBe(72);
    expect(second.score).toBe(40);
  });

  // Guesses landing together on a cold isolate used to each read and parse the
  // whole table: megabytes, the most expensive step of a guess, done N times.
  it("reads and parses the table once for guesses that arrive together", async () => {
    const get = vi.fn(async () => table({ averse: 72, orage: 40 }));
    const env: SimilarityEnv = { SIMILARITY: { get } };

    const hints = await Promise.all(
      ["averse", "orage", "averse", "orage"].map((word) => proximityHint(env, song, word, new Set()))
    );

    expect(get).toHaveBeenCalledTimes(1);
    expect(hints.map((hint) => hint.score)).toEqual([72, 40, 72, 40]);
  });

  it("reads the table again once a shared read has settled, if it found nothing", async () => {
    const get = vi.fn(async () => null);
    const env: SimilarityEnv = { SIMILARITY: { get } };

    await Promise.all([loadSimilarityTable(env, song), loadSimilarityTable(env, song)]);
    expect(get).toHaveBeenCalledTimes(1);

    vi.useFakeTimers({ now: Date.now() + 61_000 });
    try {
      await loadSimilarityTable(env, song);
    } finally {
      vi.useRealTimers();
    }
    expect(get).toHaveBeenCalledTimes(2);
  });

  // A table is parsed again only once its memo has expired: megabytes each
  // time, for a table that changes when a song joins the catalog.
  it("keeps a parsed table for half an hour, then reads it again", async () => {
    const get = vi.fn(async () => table({ averse: 72 }));
    const env: SimilarityEnv = { SIMILARITY: { get } };
    vi.useFakeTimers();
    try {
      await proximityHint(env, song, "averse", new Set());
      vi.advanceTimersByTime(TABLE_MEMO_TTL_MS - 1);
      await proximityHint(env, song, "averse", new Set());
      expect(get).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1);
      await proximityHint(env, song, "averse", new Set());
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
    expect(TABLE_MEMO_TTL_MS).toBe(30 * 60 * 1000);
  });

  // The archives put several songs in play at once: two players on two days
  // used to evict each other's table, one KV read and parse per guess.
  it("keeps the tables of several songs played at once, each read once", async () => {
    const get = vi.fn(async (key: string) => (key === song.id ? table({ averse: 72 }) : table({ cent: 30 }, {}, counted)));
    const env: SimilarityEnv = { SIMILARITY: { get } };

    for (let round = 0; round < 3; round++) {
      expect((await proximityHint(env, song, "averse", new Set())).score).toBe(72);
      expect((await proximityHint(env, counted, "cent", new Set())).score).toBe(30);
    }
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("lets the least recently used table go first, past its bound", async () => {
    const songs: Song[] = Array.from({ length: 9 }, (_, index) => ({ ...song, id: `fixture-${index}` }));
    const get = vi.fn(async (key: string) => JSON.stringify({ ...JSON.parse(table({ averse: 72 })), songId: key }));
    const env: SimilarityEnv = { SIMILARITY: { get } };

    for (const played of songs.slice(0, 8)) await proximityHint(env, played, "averse", new Set());
    // The first song, used again, is now the most recent; the second is the oldest.
    await proximityHint(env, songs[0], "averse", new Set());
    await proximityHint(env, songs[8], "averse", new Set());
    expect(get).toHaveBeenCalledTimes(9);

    await proximityHint(env, songs[0], "averse", new Set());
    expect(get).toHaveBeenCalledTimes(9);
    await proximityHint(env, songs[1], "averse", new Set());
    expect(get).toHaveBeenCalledTimes(10);
  });

  it("re-reads the table once the memo is dropped", async () => {
    const first = vi.fn(async () => table({ averse: 72 }));
    const second = vi.fn(async () => table({ averse: 11 }));

    expect((await proximityHint({ SIMILARITY: { get: first } }, song, "averse", new Set())).score).toBe(72);
    resetSimilarityMemo();
    expect((await proximityHint({ SIMILARITY: { get: second } }, song, "averse", new Set())).score).toBe(11);
  });

  it("never answers an unbound request from a table read through a binding", async () => {
    const get = vi.fn(async () => table({ averse: 72 }));

    expect((await proximityHint({ SIMILARITY: { get } }, song, "averse", new Set())).score).toBe(72);
    // No namespace and no sample table: the feature is simply off, and a
    // memoized table must not bring it back.
    expect(await proximityHint({}, song, "averse", new Set())).toEqual({ score: null, near: [] });
  });

  it("does not answer one song's guess from another song's table", async () => {
    const get = vi.fn(async (key: string) => (key === song.id ? table({ averse: 72 }) : table({ averse: 3 })));
    const env: SimilarityEnv = { SIMILARITY: { get } };
    const other: Song = { ...song, id: "another-song" };

    expect((await proximityHint(env, song, "averse", new Set())).score).toBe(72);
    expect((await proximityHint(env, other, "averse", new Set())).score).toBe(3);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("compares a guessed number with the song's numbers rather than looking it up", async () => {
    // Whatever a table might say about "2010", a number is judged by value.
    const get = vi.fn(async () => table({ "2010": 5 }, {}, counted));
    const hint = await proximityHint({ SIMILARITY: { get } }, counted, "2010", new Set());
    expect(hint.score).toBe(numberProximityScore("2010", "2015"));
    expect(hint.near.map((slot) => slot.position)).toEqual([1, 4, 6]);
  });

  it("scores and places a word from the dev placeholder table", async () => {
    const hint = await proximityHint({ SIMILARITY_SAMPLE: "1" }, song, "clavecin", new Set());
    expect(hint.score).toBe(SAMPLE_SIMILARITY_SCORES.clavecin);
    expect(hint.near.length).toBeGreaterThan(0);
    expect(Math.max(...hint.near.map((slot) => slot.score))).toBe(SAMPLE_SIMILARITY_SCORES.clavecin);
  });

  it("returns neither a score nor a placement when scoring is unavailable, for words and numbers alike", async () => {
    expect(await proximityHint({}, song, "averse", new Set())).toEqual({ score: null, near: [] });
    expect(await proximityHint({}, counted, "2010", new Set())).toEqual({ score: null, near: [] });
  });
});

describe("the dev placeholder table", () => {
  it("only holds normalized keys, so lookups can match a player's guess", () => {
    for (const key of Object.keys(SAMPLE_SIMILARITY_SCORES)) {
      expect(key).toMatch(/^[a-z]+$/);
    }
  });

  // It is the only way to see the colours without the real model, so every
  // tier has to be reachable — a table that scored nothing above 60 would
  // leave the "hot" chip untested and unseen.
  it("covers every colour tier with several words each", () => {
    const scores = Object.values(SAMPLE_SIMILARITY_SCORES);
    expect(scores.filter((score) => score >= HOT_SCORE).length).toBeGreaterThanOrEqual(3);
    expect(scores.filter((score) => score >= WARM_SCORE && score < HOT_SCORE).length).toBeGreaterThanOrEqual(3);
    expect(scores.filter((score) => score < WARM_SCORE).length).toBeGreaterThanOrEqual(3);
  });

  it("stays inside the 0-100 scale", () => {
    for (const score of Object.values(SAMPLE_SIMILARITY_SCORES)) {
      expect(Number.isInteger(score)).toBe(true);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(100);
    }
  });

  describe("placements", () => {
    const { targets, near } = sampleNearTable(song);
    const songWords = new Set(wordPositions(song).keys());

    it("places every word close enough on distinct words of the song, at its own score first", () => {
      for (const [word, score] of Object.entries(SAMPLE_SIMILARITY_SCORES)) {
        if (score < NEAR_SCORE) {
          expect(near[word]).toBeUndefined();
          continue;
        }
        const indices = near[word].filter((_, i) => i % 2 === 0);
        const scores = near[word].filter((_, i) => i % 2 === 1);
        expect(indices.every((i) => songWords.has(targets[i]))).toBe(true);
        expect(new Set(indices).size).toBe(indices.length);
        expect(scores[0]).toBe(score);
        expect(scores.every((value) => value >= NEAR_SCORE)).toBe(true);
      }
    });

    it("spreads a word over several song words, each a shade further off", () => {
      const richer: Song = {
        ...song,
        sections: [{ label: "Couplet 1", lines: ["La pluie, le vent, la grêle", "Un ciel de tempête"] }],
      };
      const scores = sampleNearTable(richer).near.clavecin.filter((_, i) => i % 2 === 1);
      expect(scores.length).toBeGreaterThan(2);
      scores.slice(1).forEach((value, i) => expect(value).toBeLessThan(scores[i]));
    });

    it("gives a song the same placements every time", () => {
      expect(sampleNearTable(song)).toEqual({ targets, near });
    });

    it("points at words that mean something, and makes do with the others in a song without any", () => {
      expect(targets.some((target) => isFunctionWord(target))).toBe(false);

      const grammarOnly: Song = { ...song, title: "Oh", sections: [{ label: "Refrain", lines: ["Oh la la, on y est"] }] };
      expect(Object.keys(sampleNearTable(grammarOnly).near).length).toBeGreaterThan(0);
    });

    it("never points at a number when the song has words", () => {
      const numbered: Song = { ...song, title: "Pluie de 2015", sections: [{ label: "Couplet 1", lines: ["En 2000 déjà"] }] };
      expect(sampleNearTable(numbered).targets).toEqual(["pluie"]);
    });

    it("places nothing on a song without a single word", () => {
      const wordless: Song = { ...song, title: "...", sections: [{ label: "Pont", lines: ["!!!"] }] };
      expect(sampleNearTable(wordless)).toEqual({ targets: [], near: {} });
    });
  });

  // Regression test: the placeholder words used to be discoverable only by
  // reading the source, so every guess outside the list looked like a broken
  // feature rather than an out-of-vocabulary word.
  it("names its words once, so they don't have to be looked up in the source", async () => {
    vi.resetModules();
    const fresh = await import("../../../worker/src/similarity");

    await fresh.loadSimilarityTable({ SIMILARITY_SAMPLE: "1" }, song);
    await fresh.loadSimilarityTable({ SIMILARITY_SAMPLE: "1" }, song);

    expect(logged).toHaveBeenCalledTimes(1);
    const message = String(logged.mock.calls[0][0]);
    expect(message).toContain("SIMILARITY_SAMPLE");
    expect(message).toContain("clavecin");
  });

  it("stays quiet when sample mode is off", async () => {
    vi.resetModules();
    const fresh = await import("../../../worker/src/similarity");

    await fresh.loadSimilarityTable({}, song);

    expect(logged).not.toHaveBeenCalled();
  });
});

// A namespace bound with nothing usable in it for the song in play answers
// every guess without a score - which is exactly what an unbound namespace
// does, and what a Worker with the feature switched off does. Nothing on the
// page can tell them apart, so the Worker says which it is.
describe("a table that isn't there", () => {
  it("names the song it has none for, and how to load one", async () => {
    expect(await loadSimilarityTable({ SIMILARITY: fakeKv({}) }, song)).toBeNull();

    const message = String(warned.mock.calls[0][0]);
    expect(message).toContain(song.id);
    expect(message).toContain("npm run dev:debug");
  });

  it("says a stale table is being ignored, rather than half-reading it", async () => {
    const stale = JSON.stringify({ version: SIMILARITY_TABLE_VERSION - 1, songId: song.id, scores: { orage: 42 }, near: {} });
    const env: SimilarityEnv = { SIMILARITY: fakeKv({ [song.id]: stale }), SIMILARITY_SAMPLE: "1" };

    // Not even the placeholder stands in for it: a wrong score is worse than
    // no score, and the player would have no way of knowing which they got.
    expect(await loadSimilarityTable(env, song)).toBeNull();
    expect(String(warned.mock.calls[0][0])).toContain(`version ${SIMILARITY_TABLE_VERSION}`);
  });

  it("says it once, not once per guess", async () => {
    vi.useFakeTimers();
    try {
      const env: SimilarityEnv = { SIMILARITY: fakeKv({}) };
      await loadSimilarityTable(env, song);
      // Past the point where the miss stops being remembered, so the namespace
      // is read again - the guess after that must not complain a second time.
      vi.advanceTimersByTime(10 * 60 * 1000);
      await loadSimilarityTable(env, song);

      expect(warned).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays quiet when there is no namespace to complain about", async () => {
    await loadSimilarityTable({ SIMILARITY_SAMPLE: "1" }, song);
    await loadSimilarityTable({}, song);

    expect(warned).not.toHaveBeenCalled();
  });
});
