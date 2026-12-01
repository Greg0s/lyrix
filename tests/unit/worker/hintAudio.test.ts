import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { utcDay } from "../../../src/game/daily";
import { NO_HINT_AUDIO } from "../../../src/game/hints";
import type { HintAnswer, HintId, RoundView, Song } from "../../../src/game/types";
import { catalog } from "../../../worker/src/catalog";
import { coverToken, resetCoverMemo } from "../../../worker/src/covers";
import { resetFreshRoundMemo } from "../../../worker/src/freshRound";
import { cutMp3, hintAudioToken, mpegFrameAt, resetHintAudioMemo } from "../../../worker/src/hintAudio";
import app from "../../../worker/src/index";
import { resetSimilarityMemo } from "../../../worker/src/similarity";
import { getSongById, resetSongMemo } from "../../../worker/src/songs";
import { openState, sealState } from "../../../worker/src/state";

const SECRET = "test-secret";
const PREVIEW_URL = "https://cdnt-preview.dzcdn.net/api/1/1/a/b/c/0/abc.mp3?hdnea=exp=1~acl=*~hmac=x";
const encoder = new TextEncoder();

// ---------- A made-up extract: an ID3 tag naming the song, a Xing frame, then 30 s of frames ----------

/** MPEG-1 Layer III, 128 kb/s, 44.1 kHz, no padding: 417 bytes, 1152 samples (26.1 ms) a frame. */
const FRAME_HEADER = [0xff, 0xfb, 0x90, 0x00];
const FRAME_BYTES = 417;
const FRAME_SECONDS = 1152 / 44100;
const SECRET_TITLE = "Titre secret";

function frame(fill: number, tag?: string): Uint8Array {
  const bytes = new Uint8Array(FRAME_BYTES).fill(fill);
  bytes.set(FRAME_HEADER);
  if (tag) bytes.set(encoder.encode(tag), 36);
  return bytes;
}

function id3(text: string): Uint8Array {
  const body = encoder.encode(`TIT2${text}TPE1Un artiste`);
  const size = body.length;
  const header = [0x49, 0x44, 0x33, 4, 0, 0, (size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f];
  return new Uint8Array([...header, ...body]);
}

function extract(seconds = 30): Uint8Array {
  const parts = [id3(SECRET_TITLE), frame(0, `Info${SECRET_TITLE}`)];
  for (let index = 0; index * FRAME_SECONDS < seconds; index++) parts.push(frame(index % 200));
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function contains(haystack: Uint8Array, needle: string): boolean {
  // Latin-1, one character per byte: a byte search as a string search.
  return String.fromCharCode(...haystack).includes(needle);
}

describe("cutMp3", () => {
  it("reads a frame's length and duration from its header", () => {
    expect(mpegFrameAt(frame(1), 0)).toEqual({ length: FRAME_BYTES, seconds: FRAME_SECONDS });
    expect(mpegFrameAt(new Uint8Array([0x49, 0x44, 0x33, 4]), 0)).toBeNull();
  });

  it("keeps the first seconds as whole frames, and drops the tags and the Xing/Info frame", () => {
    const cut = cutMp3(extract().buffer as ArrayBuffer, 5);
    if (!cut) throw new Error("nothing cut");
    const frames = Math.ceil(5 / FRAME_SECONDS);
    expect(cut.length).toBe(frames * FRAME_BYTES);
    // Every frame of it, and nothing else, from the first sound on.
    for (let offset = 0; offset < cut.length; offset += FRAME_BYTES) expect(mpegFrameAt(cut, offset)).not.toBeNull();
    expect(cut[FRAME_BYTES - 1]).toBe(0);
    expect(contains(cut, SECRET_TITLE)).toBe(false);
    expect(contains(cut, "ID3")).toBe(false);
    expect(contains(cut, "Info")).toBe(false);
  });

  it("gives what there is of a shorter extract, and nothing of a file with no frame", () => {
    expect(cutMp3(extract(2).buffer as ArrayBuffer, 5)?.length).toBe(Math.ceil(2 / FRAME_SECONDS) * FRAME_BYTES);
    expect(cutMp3(id3("rien").buffer as ArrayBuffer, 5)).toBeNull();
  });
});

// ---------- The Worker: LRCLIB and Deezer stubbed ----------

const FIXTURE_LYRICS = [
  "Premiere ligne du couplet",
  "Deuxieme ligne du couplet",
  "Troisieme ligne pour finir le couplet",
  "",
  "Refrain une ligne",
  "Refrain deux lignes",
  "Encore un refrain avant la fin",
].join("\n");

class FakeKv {
  readonly store = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
}

let SONGS: FakeKv;
let deezer: { down: boolean; noTrack: boolean };
let calls: string[];

const env = () => ({ STATE_SECRET: SECRET, SONGS });

beforeEach(() => {
  SONGS = new FakeKv();
  deezer = { down: false, noTrack: false };
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      calls.push(url.href);
      if (url.hostname === "lrclib.net") {
        const artistName = url.searchParams.get("artist_name") ?? "Unknown";
        return Response.json([{ artistName, instrumental: false, plainLyrics: FIXTURE_LYRICS, syncedLyrics: null }]);
      }
      if (deezer.down) return new Response("", { status: 503 });
      if (url.href.startsWith("https://api.deezer.com/search")) {
        const query = url.searchParams.get("q") ?? "";
        const entry = catalog.find((candidate) => query === `${candidate.artist} ${candidate.title}`) ?? catalog[0];
        const artist = deezer.noTrack ? "Quelqu'un d'autre" : entry?.artist;
        const data = [{ id: 42, title: entry?.title, artist: { name: artist }, album: { id: 7, cover_medium: null } }];
        return Response.json({ data, total: data.length });
      }
      if (url.href === "https://api.deezer.com/track/42") return Response.json({ id: 42, preview: PREVIEW_URL });
      if (url.href === PREVIEW_URL) return new Response(extract(), { headers: { "content-type": "audio/mpeg" } });
      return new Response("", { status: 404 });
    })
  );
  vi.spyOn(console, "warn").mockImplementation(() => {});
  resetSongMemo();
  resetSimilarityMemo();
  resetFreshRoundMemo();
  resetCoverMemo();
  resetHintAudioMemo();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function todaysSong(): Promise<Song> {
  const res = await app.request("/api/round", {}, env());
  const round = (await res.json()) as RoundView;
  const payload = await openState(round.state, SECRET);
  const song = payload ? await getSongById(payload.songId) : null;
  if (!song) throw new Error("today's song didn't resolve");
  return song;
}

function stateAfter(song: Song, tried: number, hints: HintId[] = []): Promise<string> {
  return sealState({ songId: song.id, foundKeys: [], day: utcDay(), tried, ...(hints.length ? { hints } : {}) }, SECRET);
}

async function reveal(state: string, hint: unknown): Promise<{ status: number; body: HintAnswer & { error?: string; code?: string } }> {
  const res = await app.request(
    "/api/round/hint",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state, hint }) },
    env()
  );
  return { status: res.status, body: (await res.json()) as HintAnswer & { error?: string; code?: string } };
}

describe("POST /api/round/hint, the extract", () => {
  it("is refused before 250 guesses, whichever hints were taken", async () => {
    const song = await todaysSong();
    expect((await reveal(await stateAfter(song, 249, ["era", "artistType", "style"]), "audio")).status).toBe(409);
  });

  it("is revealed at 250, sealed apart from the three, with its token and nothing that names the song", async () => {
    const song = await todaysSong();
    const { status, body } = await reveal(await stateAfter(song, 250, ["era"]), "audio");
    expect(status).toBe(200);
    expect(body.hints.audio).toBe(await hintAudioToken(song.id, SECRET));
    expect(body.hints.used).toEqual(["era"]);
    expect(await openState(body.state, SECRET)).toMatchObject({ tried: 250, hints: ["era"], audio: true });
    expect(JSON.stringify(body)).not.toContain(song.id);
    // The three's thresholds are untouched: two of them are still to pick.
    const next = await reveal(body.state, "style");
    expect(next.body.hints).toMatchObject({ used: ["era", "style"], audio: body.hints.audio });
    // A second press is harmless.
    expect((await reveal(body.state, "audio")).body.state).toBe(body.state);
  });

  it("spends nothing on a song Deezer has no track of, and says so", async () => {
    deezer.noTrack = true;
    const song = await todaysSong();
    const { status, body } = await reveal(await stateAfter(song, 250), "audio");
    expect(status).toBe(404);
    expect(body.code).toBe(NO_HINT_AUDIO);
  });

  it("asks to try again when Deezer doesn't answer, never refuses", async () => {
    const song = await todaysSong();
    deezer.down = true;
    const { status } = await reveal(await stateAfter(song, 250), "audio");
    expect(status).toBe(503);
  });

  it("rides along on every later view of the round", async () => {
    const song = await todaysSong();
    const { body } = await reveal(await stateAfter(song, 250), "audio");
    const res = await app.request(
      "/api/round/resume",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ states: [body.state] }) },
      env()
    );
    expect(((await res.json()) as RoundView).hints?.audio).toBe(body.hints.audio);
  });
});

describe("GET /api/hint-audio/:token", () => {
  const entry = catalog[0];
  if (!entry) throw new Error("empty catalog");

  it("serves the extract's first 5 seconds, cut by the Worker, with no tag naming the song", async () => {
    const res = await app.request(`/api/hint-audio/${await hintAudioToken(entry.id, SECRET)}`, {}, env());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(bytes.length).toBe(Math.ceil(5 / FRAME_SECONDS) * FRAME_BYTES);
    expect(contains(bytes, SECRET_TITLE)).toBe(false);
    expect(calls).toContain(PREVIEW_URL);
  });

  it("answers byte ranges, as Safari needs", async () => {
    const res = await app.request(
      `/api/hint-audio/${await hintAudioToken(entry.id, SECRET)}`,
      { headers: { Range: "bytes=0-9" } },
      env()
    );
    expect(res.status).toBe(206);
    expect((await res.arrayBuffer()).byteLength).toBe(10);
  });

  it("opens with its own token only: neither the cover's opens it, nor it the cover or the whole extract", async () => {
    const hint = await hintAudioToken(entry.id, SECRET);
    const cover = await coverToken(entry.id, SECRET);
    expect(hint).not.toBe(cover);
    expect((await app.request(`/api/hint-audio/${cover}`, {}, env())).status).toBe(404);
    expect((await app.request(`/api/preview/${hint}`, {}, env())).status).toBe(404);
    expect((await app.request(`/api/cover/${hint}`, {}, env())).status).toBe(404);
  });

  it("asks to try again when Deezer doesn't answer", async () => {
    deezer.down = true;
    const res = await app.request(`/api/hint-audio/${await hintAudioToken(entry.id, SECRET)}`, {}, env());
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).not.toBeNull();
  });
});
