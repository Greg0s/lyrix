import { Hono } from "hono";
import { AUDIO_HINT_SECONDS, NO_HINT_AUDIO, NO_HINT_AUDIO_MESSAGE } from "../../src/game/hints";
import { catalog } from "./catalog";
import { type CoverEnv, getSongMedia } from "./covers";
import { DeezerUnavailableError } from "./deezer";
import { audioResponse, previewAudio } from "./preview";

/**
 * The extract hint (src/game/hints.ts, AUDIO_HINT): the first
 * AUDIO_HINT_SECONDS of the song's Deezer extract (preview.ts), for a round
 * that revealed it, long before it is won. Nothing of it may name the song:
 *
 * - it is asked for by a token of its own, a MAC of the song id under a key
 *   derived apart from the cover's, so it opens neither the cover nor the
 *   whole extract, and none of those opens it;
 * - its bytes are MPEG audio frames alone: the ID3 tags (title, artist,
 *   album, even a cover picture) and the Xing/Info frame (which gives the
 *   whole extract's length) are dropped, and nothing but the cut is sent.
 *
 * The cut is made between frames, without decoding: no dependency, a few
 * hundred headers read per extract.
 */

const encoder = new TextEncoder();

const RETRY_AFTER_SECONDS = 30;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------- Tokens ----------

/** How many bytes of the MAC a token keeps: 128 bits, never guessed. */
const TOKEN_BYTES = 16;

const macKeys = new Map<string, Promise<CryptoKey>>();
const tokens = new Map<string, Map<string, Promise<string>>>();
const tokenMaps = new Map<string, Promise<Map<string, string>>>();

function macKey(secret: string): Promise<CryptoKey> {
  let key = macKeys.get(secret);
  if (!key) {
    // Its own key: a cover token is no use here, nor this one for a cover or the whole extract.
    key = crypto.subtle
      .importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"])
      .then((material) =>
        crypto.subtle.deriveKey(
          { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode("lyrix hint audio v1") },
          material,
          { name: "HMAC", hash: "SHA-256", length: 256 },
          false,
          ["sign"]
        )
      );
    key.catch(() => macKeys.delete(secret));
    macKeys.set(secret, key);
  }
  return key;
}

/** The token a revealed extract hint is asked for by (RoundHints.audio): the same for every player of the song. */
export function hintAudioToken(songId: string, secret: string): Promise<string> {
  let bySong = tokens.get(secret);
  if (!bySong) {
    bySong = new Map();
    tokens.set(secret, bySong);
  }
  let token = bySong.get(songId);
  if (!token) {
    token = macKey(secret).then(async (key) => {
      const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(songId));
      return toBase64Url(new Uint8Array(mac).subarray(0, TOKEN_BYTES));
    });
    bySong.set(songId, token);
  }
  return token;
}

/** The catalog song a hint token stands for, or null. */
export async function songOfHintAudioToken(token: string, secret: string): Promise<string | null> {
  let map = tokenMaps.get(secret);
  if (!map) {
    map = Promise.all(catalog.map(async (entry) => [await hintAudioToken(entry.id, secret), entry.id] as const)).then(
      (pairs) => new Map(pairs)
    );
    tokenMaps.set(secret, map);
  }
  return (await map).get(token) ?? null;
}

export function resetHintAudioMemo(): void {
  macKeys.clear();
  tokens.clear();
  tokenMaps.clear();
}

/**
 * Whether the song's extract hint can be revealed: asked before a reveal is
 * sealed, so a song Deezer has no track for never spends the player's hint
 * ("none"). "unavailable": Deezer couldn't be asked, which is no refusal
 * (CLAUDE.md): the reveal is to be tried again.
 */
export async function hintAudioAvailability(songId: string, env: CoverEnv): Promise<"yes" | "none" | "unavailable"> {
  try {
    const media = await getSongMedia(songId, env);
    return media?.deezer ? "yes" : "none";
  } catch (error) {
    if (!(error instanceof DeezerUnavailableError)) throw error;
    console.warn(`hint audio: ${error.message}`);
    return "unavailable";
  }
}

/** The answer to a reveal of the extract hint that can't be made now, or null when it can. */
export async function hintAudioRefusal(songId: string, env: CoverEnv): Promise<Response | null> {
  const availability = await hintAudioAvailability(songId, env);
  if (availability === "yes") return null;
  if (availability === "unavailable") {
    return new Response(JSON.stringify({ error: "the extract is unavailable, try again" }), {
      status: 503,
      headers: { "content-type": "application/json", "Retry-After": String(RETRY_AFTER_SECONDS), "Cache-Control": "no-store" },
    });
  }
  return new Response(JSON.stringify({ error: NO_HINT_AUDIO_MESSAGE, code: NO_HINT_AUDIO }), {
    status: 404,
    headers: { "content-type": "application/json" },
  });
}

// ---------- Cutting MPEG audio ----------

// Bitrates in kb/s by [MPEG-1 ? 0 : 1][layer index][bitrate index]; 0 is "free", -1 "bad".
const BITRATES: readonly (readonly (readonly number[])[])[] = [
  [
    [],
    [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, -1], // Layer III
    [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, -1], // Layer II
    [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, -1], // Layer I
  ],
  [
    [],
    [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, -1],
    [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, -1],
    [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, -1],
  ],
];
const SAMPLE_RATES: Readonly<Record<number, readonly number[]>> = {
  3: [44100, 48000, 32000], // MPEG-1
  2: [22050, 24000, 16000], // MPEG-2
  0: [11025, 12000, 8000], // MPEG-2.5
};

export interface MpegFrame {
  /** Its length in bytes, header included. */
  length: number;
  /** How long it plays, in seconds. */
  seconds: number;
}

/** The MPEG audio frame whose header starts at `offset`, or null when none does. */
export function mpegFrameAt(bytes: Uint8Array, offset: number): MpegFrame | null {
  if (offset + 4 > bytes.length) return null;
  const b1 = bytes[offset + 1] as number;
  const b2 = bytes[offset + 2] as number;
  if (bytes[offset] !== 0xff || (b1 & 0xe0) !== 0xe0) return null;
  const version = (b1 >> 3) & 0x03; // 3: MPEG-1, 2: MPEG-2, 0: MPEG-2.5, 1: reserved
  const layer = (b1 >> 1) & 0x03; // 1: III, 2: II, 3: I, 0: reserved
  const rates = SAMPLE_RATES[version];
  if (!rates || layer === 0) return null;
  const bitrate = BITRATES[version === 3 ? 0 : 1]?.[layer]?.[(b2 >> 4) & 0x0f] ?? -1;
  const sampleRate = rates[(b2 >> 2) & 0x03];
  if (bitrate <= 0 || sampleRate === undefined) return null;
  const padding = (b2 >> 1) & 0x01;
  let samples: number;
  let length: number;
  if (layer === 3) {
    samples = 384;
    length = (Math.floor((12 * bitrate * 1000) / sampleRate) + padding) * 4;
  } else {
    samples = layer === 1 && version !== 3 ? 576 : 1152;
    length = Math.floor(((samples / 8) * bitrate * 1000) / sampleRate) + padding;
  }
  if (length < 4) return null;
  return { length, seconds: samples / sampleRate };
}

/** Where the audio starts: past an ID3v2 tag (and its footer), if any. */
function audioStart(bytes: Uint8Array): number {
  let offset = 0;
  // Some files carry more than one tag in a row.
  while (offset + 10 <= bytes.length && bytes[offset] === 0x49 && bytes[offset + 1] === 0x44 && bytes[offset + 2] === 0x33) {
    const size =
      (((bytes[offset + 6] as number) & 0x7f) << 21) |
      (((bytes[offset + 7] as number) & 0x7f) << 14) |
      (((bytes[offset + 8] as number) & 0x7f) << 7) |
      ((bytes[offset + 9] as number) & 0x7f);
    const footer = ((bytes[offset + 5] as number) & 0x10) !== 0 ? 10 : 0;
    offset += 10 + size + footer;
  }
  return offset;
}

/** Whether a frame is the Xing/Info or VBRI header an encoder writes first: it holds no sound, and the whole file's length. */
function isInfoFrame(bytes: Uint8Array, offset: number, length: number): boolean {
  const end = Math.min(offset + length, bytes.length);
  for (let index = offset + 4; index + 4 <= end && index < offset + 64; index++) {
    const tag = String.fromCharCode(
      bytes[index] as number,
      bytes[index + 1] as number,
      bytes[index + 2] as number,
      bytes[index + 3] as number
    );
    if (tag === "Xing" || tag === "Info" || tag === "VBRI") return true;
  }
  return false;
}

/**
 * The first `seconds` of an MP3, as whole frames and nothing else: no tag,
 * no Xing/Info frame. Null when no frame is found. Stops at the first byte
 * that isn't a frame (an ID3v1 tag at the end, say).
 */
export function cutMp3(input: ArrayBuffer, seconds: number): Uint8Array | null {
  const bytes = new Uint8Array(input);
  let offset = audioStart(bytes);
  // Resynchronise on the first frame header, should anything sit before it.
  while (offset < bytes.length && !mpegFrameAt(bytes, offset)) offset++;
  const frames: [number, number][] = [];
  let played = 0;
  let first = true;
  while (played < seconds) {
    const frame = mpegFrameAt(bytes, offset);
    if (!frame || offset + frame.length > bytes.length) break;
    if (!(first && isInfoFrame(bytes, offset, frame.length))) {
      frames.push([offset, frame.length]);
      played += frame.seconds;
    }
    first = false;
    offset += frame.length;
  }
  if (frames.length === 0) return null;
  const size = frames.reduce((total, [, length]) => total + length, 0);
  const out = new Uint8Array(size);
  let at = 0;
  for (const [start, length] of frames) {
    out.set(bytes.subarray(start, start + length), at);
    at += length;
  }
  return out;
}

// ---------- Route ----------

const NO_AUDIO_MAX_AGE_SECONDS = 60 * 60 * 24;

export const hintAudioRoutes = new Hono<{ Bindings: CoverEnv }>();

// GET /api/hint-audio/<token>: a revealed extract hint's few seconds. An
// unknown token and a song without an extract get the same 404, and the card
// says there is none.
hintAudioRoutes.get("/:token", async (c) => {
  const id = await songOfHintAudioToken(c.req.param("token"), c.env.STATE_SECRET);
  let cut: Uint8Array | null = null;
  if (id !== null) {
    try {
      const bytes = await previewAudio(id, c.env);
      cut = bytes === null ? null : cutMp3(bytes, AUDIO_HINT_SECONDS);
    } catch (error) {
      if (!(error instanceof DeezerUnavailableError)) throw error;
      console.warn(`hint audio: ${error.message}`);
      c.header("Retry-After", String(RETRY_AFTER_SECONDS));
      c.header("Cache-Control", "no-store");
      return c.json({ error: "the extract is unavailable, try again" }, 503);
    }
  }
  if (cut === null) {
    c.header("Cache-Control", `public, max-age=${NO_AUDIO_MAX_AGE_SECONDS}`);
    return c.json({ error: "no extract" }, 404);
  }
  const body = cut.buffer.slice(cut.byteOffset, cut.byteOffset + cut.byteLength) as ArrayBuffer;
  return audioResponse(body, c.req.header("Range") ?? null);
});
