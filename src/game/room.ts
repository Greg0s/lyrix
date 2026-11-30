import { isDayKey, msUntilNextSong } from "./daily";
import { isHintChoice } from "./hints";
import { parseNearSlots } from "./slots";
import type { DisplayToken, HintChoice, NearSlot, RoundView } from "./types";

/**
 * Rooms ("salons", issue #29): a group of players looking for the day's song
 * together. The Worker issues the codes and holds who is in each room (one
 * Durable Object per room, worker/src/room.ts); the frontend validates what
 * the player types and draws the members. Both halves of the contract live
 * here, so they can only disagree by editing one file.
 *
 * A room also plays the day's round together (issue #30): its object holds
 * the room's guesses, found words included, and builds the one masked view
 * every member sees. The found words live there and only there - a member
 * sends a word, never a list of what they think is found.
 *
 * The round a room plays is the song of one day: today's, or a day of the
 * archives any member takes the whole room to (`day`). It keeps one round
 * per day it played, until the room ends at midnight.
 */

/** No 0/O, 1/I/L: a code read aloud or copied off a screen can't be misread. */
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_LENGTH = 6;
export const PSEUDO_MAX_LENGTH = 16;
/**
 * The most members a room takes: a join beyond it is refused (409). A room is
 * one value in its Durable Object's storage, sent whole to every member, so
 * nothing in it may grow without bound.
 */
export const MAX_ROOM_MEMBERS = 20;
/** The most words a room may propose on one day's song, for the same reason (a guess beyond it: 403). */
export const MAX_ROOM_GUESSES = 2_000;
/** How the local player is named when they left "Ton pseudo" empty. */
export const OWN_FALLBACK_NAME = "Toi";

/**
 * WebSocket close codes the room's server side uses, so the client can tell
 * "stop, you are no longer in a room" from a dropped connection worth retrying.
 * The same one is used whether the room doesn't exist or the token isn't a
 * member's: telling those apart would let anyone probe which codes are live
 * without going through the rate-limited join.
 */
export const ROOM_CLOSE_UNKNOWN = 4404;
/** The room reached its expiry (the next UTC midnight, with the day's song). */
export const ROOM_CLOSE_EXPIRED = 4410;
/** The member left the room, possibly from another tab. */
export const ROOM_CLOSE_LEFT = 4001;
/** The room's song couldn't be had right now (LRCLIB): the client reconnects, with its backoff, and asks again. */
export const ROOM_CLOSE_TRY_AGAIN = 4503;

/** Keep-alive: answered by the runtime itself (setWebSocketAutoResponse), without waking the room. */
export const ROOM_PING = "ping";
export const ROOM_PONG = "pong";

export interface RoomMember {
  /** Public and stable for as long as the player stays in the room. */
  id: string;
  /** Sanitized pseudo; null when the player left it empty. */
  name: string | null;
  /** Arrival order, from 1 for the creator: names an unnamed player, and picks their colour. */
  number: number;
}

export interface RoomSnapshot {
  code: string;
  host: RoomMember;
  /** Members with a live connection, in arrival order. */
  members: RoomMember[];
  /** Epoch ms of the next UTC midnight after the room was created: the room ends with the day's song. */
  expiresAt: number;
  /**
   * The day whose song the room plays (YYYY-MM-DD): today's, or a day of the
   * archives. Missing from a room created before rooms played the archives,
   * which plays today's.
   */
  day?: string;
}

/** What creating or joining a room answers. */
export interface RoomEntry {
  /** The member id the player has in this room. */
  you: string;
  /** Proves membership when (re)connecting. Only ever sent to its own member. */
  token: string;
  room: RoomSnapshot;
}

export type RoomEvent =
  | { kind: "joined" | "left"; member: RoomMember }
  /** A member took the room to another day's song. */
  | { kind: "day"; member: RoomMember; day: string };

/** Every message the room's WebSocket sends: the room as it now stands, and what changed, when worth telling. */
export interface RoomMessage {
  type: "room";
  room: RoomSnapshot;
  event?: RoomEvent;
}

/** A guess made in a room: who made it, and what it gave. Everyone in the room sees it. */
export interface RoomGuess {
  /** Normalized, as the round compares words: one guess per key, per room. */
  key: string;
  /** As its player typed it. */
  display: string;
  found: boolean;
  /** Semantic proximity, 0-100; null when unscored (see GuessResult.score). */
  score: number | null;
  /** The hidden words it is close to, by position (see GuessResult.near). */
  near: NearSlot[];
  /** Kept with the guess, so its colour and name outlive the player leaving. */
  by: RoomMember;
}

/**
 * The room's round as it stands: the masked view everyone sees and every
 * guess made so far, newest first. A room's guesses only ever grow, so how
 * many there are orders two of these that arrived out of order.
 */
/** A hint revealed in a room: for everyone, by whoever picked it. */
export interface RoomHint {
  /** The extract (AUDIO_HINT) too: a build before it drops that entry, the round's own `hints` unchanged for it. */
  id: HintChoice;
  by: RoomMember;
}

export interface RoomRound {
  round: RoundView;
  guesses: RoomGuess[];
  /**
   * The hints revealed so far, in the order chosen, with who picked each (the
   * round's own `hints` holds their text). A reveal adds one without a guess,
   * so two rounds with as many guesses are ordered by how many hints they hold.
   */
  hints?: RoomHint[];
  /**
   * Once the group has found the song: the key of the guess that completed the
   * title. Its player found it; everyone else keeps playing the same round,
   * veiled, until they find that word too or ask for the answer.
   */
  winningKey?: string;
  /** Once the group has found the song: who completed the title. Sent to every member, veiled or not. */
  winner?: RoomMember;
  /**
   * Sent instead of the answer to a member who neither completed the title,
   * nor found its winning word since, nor asked for the answer (POST
   * /api/rooms/:code/answer): the round as it
   * stood but for the winning word, which is left out of `guesses`, `round`
   * and `winningKey`, and the days it won shown as before their winning word.
   * The answer used to reach every member and was only hidden on screen.
   */
  veiled?: boolean;
  /** Every day the room played, the current one included. */
  days?: RoomDaySummary[];
}

/** Sent to a member on (re)connection, and to everyone after each new guess. */
export interface RoomRoundMessage extends RoomRound {
  type: "round";
  /** The key of the guess this message announces; absent on a (re)connection. */
  latest?: string;
  /** The hint this message announces a member revealed. */
  latestHint?: HintChoice;
}

/**
 * What the room found on one day it played, for the group's collection in the
 * archives. The title is the room's: spelled out once won, which a member
 * who doesn't know its answer must not be shown (`titleBeforeWin` is theirs).
 */
export interface RoomDaySummary {
  day: string;
  /** The title as the room has it: found words spelled out, the others blanks of their length. */
  title: DisplayToken[];
  /** Share of the song's words the room revealed, 0-100. */
  percent: number;
  victory: boolean;
  /** How many words the room tried. */
  guesses: number;
  /** Once won. */
  artist?: string;
  /** Once won: who completed the title. */
  winner?: RoomMember;
  /** Once won: the title as it stood just before the winning word, what a member who doesn't know the answer may see. */
  titleBeforeWin?: DisplayToken[];
  /**
   * Sent to a member who doesn't know this day's answer (see RoomRound.veiled):
   * its title is the one before the winning word, and no artist.
   */
  veiled?: true;
}

/** What POST /api/rooms/:code/guess answers. */
export interface RoomGuessResult extends RoomRound {
  /** The guess the word made, or the one made before when it was already proposed. */
  guess: RoomGuess;
  /** True when someone in the room had already proposed the word: nothing changed. */
  duplicate: boolean;
}

/** What the player typed, as a code: whitespace dropped, uppercased, capped at the code's length. */
export function normalizeRoomCodeInput(input: string): string {
  return input.replace(/\s+/g, "").toUpperCase().slice(0, ROOM_CODE_LENGTH);
}

/** Strict: exactly ROOM_CODE_LENGTH characters of the alphabet, nothing normalized. */
export function isRoomCode(value: string): boolean {
  if (value.length !== ROOM_CODE_LENGTH) return false;
  for (const char of value) {
    if (!ROOM_CODE_ALPHABET.includes(char)) return false;
  }
  return true;
}

/**
 * Invite links: `/salon/<code>`. Opening one offers to join that room, the
 * code already typed in; nothing is asked of the server until the player
 * confirms, so the link goes through the same rate-limited join as a typed
 * code. The path is served its own page, whose link preview says it is an
 * invitation (scripts/lib/invitePage.ts), and that page never looks the code
 * up: a preview must read the same for a live code as for a dead one.
 */
export const INVITE_PATH = "/salon/";

/** The link that invites a player into this room, on the site at `origin`. */
export function inviteUrl(code: string, origin: string): string {
  return new URL(`${INVITE_PATH}${code}`, origin).toString();
}

/**
 * The room code an invite link carries, if `pathname` is one. Forgiving about
 * case and a trailing slash (a code retyped from a chat); null for any other
 * path, and for a code that can't exist.
 */
export function parseInvitePath(pathname: string): string | null {
  if (!pathname.startsWith(INVITE_PATH)) return null;
  const code = pathname.slice(INVITE_PATH.length).replace(/\/$/, "").toUpperCase();
  return isRoomCode(code) ? code : null;
}

function cryptoBytes(count: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(count));
}

// The largest multiple of the alphabet's size a byte can hold: a byte at or
// above it is drawn again, so every character is exactly as likely.
const UNBIASED_BYTE_LIMIT = 256 - (256 % ROOM_CODE_ALPHABET.length);

/** A fresh random code. `randomBytes` is only there for tests. */
export function generateRoomCode(randomBytes: (count: number) => Uint8Array = cryptoBytes): string {
  let code = "";
  while (code.length < ROOM_CODE_LENGTH) {
    for (const byte of randomBytes(ROOM_CODE_LENGTH)) {
      if (byte >= UNBIASED_BYTE_LIMIT) continue;
      code += ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length];
      if (code.length === ROOM_CODE_LENGTH) break;
    }
  }
  return code;
}

/**
 * Names one browser tab's connection to its room (issue #30's guesses): the
 * tab sends it when it opens its socket and with each guess, and the room
 * leaves that socket out of the guess's broadcast, since the guess's own
 * answer already carries the very same round. Drawn once per page load, so
 * it outlives a reconnection; random, so it can't be aimed at anyone else's
 * tab (and only ever spares a socket of the member who sent it).
 */
export const TAB_ID_PATTERN = /^[0-9a-f]{32}$/;

export function generateTabId(randomBytes: (count: number) => Uint8Array = cryptoBytes): string {
  return Array.from(randomBytes(16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isTabId(value: unknown): value is string {
  return typeof value === "string" && TAB_ID_PATTERN.test(value);
}

/** Only this much of a typed pseudo is looked at: the rest could never fit anyway. */
const PSEUDO_RAW_MAX_LENGTH = 512;
/** The longest emoji sequences (a kiss with two skin tones) are 10 code points; anything longer is padding. */
const EMOJI_MAX_CODE_POINTS = 10;
/**
 * One whole emoji: a flag, a keycap, or pictographs with their skin tone and
 * presentation selector, joined by ZWJ, a subdivision flag's tags included.
 */
const EMOJI =
  /^(?:\p{Regional_Indicator}{2}|[0-9#*]️?⃣|\p{Extended_Pictographic}[️\p{Emoji_Modifier}]*(?:[\u{E0020}-\u{E007E}]+\u{E007F})?(?:‍\p{Extended_Pictographic}[️\p{Emoji_Modifier}]*)*)$/u;
/** Everything but letters, digits, punctuation, symbols and the space: controls, invisibles, bidi overrides, marks. */
const NOT_PRINTABLE = /[^\p{L}\p{N}\p{P}\p{S} ]/gu;

const graphemeSegmenter =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter("fr", { granularity: "grapheme" }) : null;

/**
 * `text` as the characters a reader sees: an emoji made of several code points
 * (👩‍💻, 🇫🇷, 👍🏽) is one. Code points where the browser can't segment.
 */
export function graphemes(text: string): string[] {
  if (!graphemeSegmenter) return Array.from(text);
  return Array.from(graphemeSegmenter.segment(text), ({ segment }) => segment);
}

/**
 * A pseudo as everyone else will see it: NFC, letters, digits, punctuation,
 * symbols, emoji and spaces, runs of whitespace collapsed, at most
 * PSEUDO_MAX_LENGTH characters (an emoji counting as one). Everything else
 * goes, in particular control and invisible characters, bidi overrides, and
 * combining marks (which is what stacks "zalgo" text over the rest of the
 * page) — but the joiners and selectors inside a whole emoji. Empty means unnamed.
 */
export function sanitizePseudo(raw: string): string {
  const normalized = raw.slice(0, PSEUDO_RAW_MAX_LENGTH).normalize("NFC").replace(/\s+/gu, " ");
  const kept = graphemes(normalized)
    .map((grapheme) =>
      EMOJI.test(grapheme) && Array.from(grapheme).length <= EMOJI_MAX_CODE_POINTS
        ? grapheme
        : grapheme.replace(NOT_PRINTABLE, "")
    )
    .join("")
    .replace(/ {2,}/g, " ")
    .trim();
  return graphemes(kept).slice(0, PSEUDO_MAX_LENGTH).join("").trim();
}

/** A member's display name: their pseudo, else "Toi" for the local player and "Joueur N" for anyone else. */
export function memberName(member: RoomMember, you: string | null): string {
  if (member.name) return member.name;
  return member.id === you ? OWN_FALLBACK_NAME : `Joueur ${member.number}`;
}

/** French: 0 and 1 take the singular. */
export function playerCountLabel(count: number): string {
  return `${count} ${count < 2 ? "joueur" : "joueurs"}`;
}

/** When a room created at `nowMs` expires: the next UTC midnight, when the day's song changes. */
export function roomExpiresAt(nowMs: number): number {
  return nowMs + msUntilNextSong(nowMs);
}

// ---------- Parsing what comes off the network or out of storage ----------
// Never trusted: a malformed value is rejected, never thrown on.

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function parseRoomMember(value: unknown): RoomMember | null {
  if (!isRecord(value)) return null;
  const { id, name, number } = value;
  if (typeof id !== "string" || id.length === 0) return null;
  if (name !== null && typeof name !== "string") return null;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) return null;
  return { id, name: name || null, number };
}

export function parseRoomSnapshot(value: unknown): RoomSnapshot | null {
  if (!isRecord(value)) return null;
  const { code, host, members, expiresAt, day } = value;
  if (typeof code !== "string" || !isRoomCode(code)) return null;
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
  const parsedHost = parseRoomMember(host);
  if (!parsedHost || !Array.isArray(members)) return null;
  const parsedMembers: RoomMember[] = [];
  for (const entry of members) {
    const member = parseRoomMember(entry);
    if (!member) return null;
    parsedMembers.push(member);
  }
  if (day !== undefined && !isDayKey(day)) return null;
  return { code, host: parsedHost, members: parsedMembers, expiresAt, ...(day !== undefined ? { day } : {}) };
}

export function parseRoomEntry(value: unknown): RoomEntry | null {
  if (!isRecord(value)) return null;
  const { you, token } = value;
  if (typeof you !== "string" || typeof token !== "string" || token.length === 0) return null;
  const room = parseRoomSnapshot(value.room);
  return room ? { you, token, room } : null;
}

export function parseRoomMessage(value: unknown): RoomMessage | null {
  if (!isRecord(value) || value.type !== "room") return null;
  const room = parseRoomSnapshot(value.room);
  if (!room) return null;
  if (value.event === undefined) return { type: "room", room };
  if (!isRecord(value.event)) return null;
  const { kind, day } = value.event;
  const member = parseRoomMember(value.event.member);
  if (!member) return null;
  if (kind === "day") return isDayKey(day) ? { type: "room", room, event: { kind, member, day } } : null;
  if (kind !== "joined" && kind !== "left") return null;
  return { type: "room", room, event: { kind, member } };
}

/** A light structural check: a RoundView is always built by the Worker, this only guards against garbage. */
export function isRoundView(value: unknown): value is RoundView {
  if (!isRecord(value)) return false;
  return (
    typeof value.state === "string" &&
    typeof value.victory === "boolean" &&
    isRecord(value.title) &&
    Array.isArray(value.title.tokens) &&
    Array.isArray(value.sections)
  );
}

export function parseRoomGuess(value: unknown): RoomGuess | null {
  if (!isRecord(value)) return null;
  const { key, display, found, score } = value;
  if (typeof key !== "string" || typeof display !== "string" || typeof found !== "boolean") return null;
  const by = parseRoomMember(value.by);
  if (!by) return null;
  return {
    key,
    display,
    found,
    score: typeof score === "number" && Number.isFinite(score) ? score : null,
    near: parseNearSlots(value.near),
    by,
  };
}

function isDisplayTokens(value: unknown): value is DisplayToken[] {
  return (
    Array.isArray(value) &&
    value.every(
      (token) =>
        isRecord(token) &&
        typeof token.text === "string" &&
        typeof token.isWord === "boolean" &&
        typeof token.revealed === "boolean"
    )
  );
}

/** Only what a summary may hold: a hidden word's text never rides along, whatever was sent. */
function tokensOnly(tokens: DisplayToken[]): DisplayToken[] {
  return tokens.map(({ text, isWord, revealed }) => ({ text, isWord, revealed }));
}

export function parseRoomDaySummary(value: unknown): RoomDaySummary | null {
  if (!isRecord(value) || !isDayKey(value.day) || !isDisplayTokens(value.title)) return null;
  const { percent, victory, guesses } = value;
  if (typeof percent !== "number" || !Number.isFinite(percent) || typeof victory !== "boolean") return null;
  if (typeof guesses !== "number" || !Number.isInteger(guesses) || guesses < 0) return null;
  const winner = value.winner === undefined ? null : parseRoomMember(value.winner);
  return {
    day: value.day,
    title: tokensOnly(value.title),
    percent,
    victory,
    guesses,
    ...(typeof value.artist === "string" ? { artist: value.artist } : {}),
    ...(winner ? { winner } : {}),
    ...(isDisplayTokens(value.titleBeforeWin) ? { titleBeforeWin: tokensOnly(value.titleBeforeWin) } : {}),
    ...(value.veiled === true ? { veiled: true as const } : {}),
  };
}

export function parseRoomHint(value: unknown): RoomHint | null {
  if (!isRecord(value) || !isHintChoice(value.id)) return null;
  const by = parseRoomMember(value.by);
  return by ? { id: value.id, by } : null;
}

function parseRoomRound(value: Record<string, unknown>): RoomRound | null {
  if (!isRoundView(value.round) || !Array.isArray(value.guesses)) return null;
  const guesses: RoomGuess[] = [];
  for (const entry of value.guesses) {
    const guess = parseRoomGuess(entry);
    if (!guess) return null;
    guesses.push(guess);
  }
  // A malformed summary is dropped, never the round with it.
  const days = Array.isArray(value.days)
    ? value.days.map(parseRoomDaySummary).filter((summary): summary is RoomDaySummary => summary !== null)
    : undefined;
  const winner = value.winner === undefined ? null : parseRoomMember(value.winner);
  // A malformed hint is dropped too: the round's own hints still show its text.
  const hints = Array.isArray(value.hints)
    ? value.hints.map(parseRoomHint).filter((hint): hint is RoomHint => hint !== null)
    : undefined;
  return {
    round: value.round,
    guesses,
    ...(hints && hints.length > 0 ? { hints } : {}),
    ...(typeof value.winningKey === "string" ? { winningKey: value.winningKey } : {}),
    ...(winner ? { winner } : {}),
    ...(value.veiled === true ? { veiled: true } : {}),
    ...(days ? { days } : {}),
  };
}

/** What POST /api/rooms/:code/day answers: the room's round on the day it now plays. */
export function parseRoomRoundAnswer(value: unknown): RoomRound | null {
  return isRecord(value) ? parseRoomRound(value) : null;
}

export function parseRoomRoundMessage(value: unknown): RoomRoundMessage | null {
  if (!isRecord(value) || value.type !== "round") return null;
  const parsed = parseRoomRound(value);
  if (!parsed) return null;
  return {
    type: "round",
    ...parsed,
    ...(typeof value.latest === "string" ? { latest: value.latest } : {}),
    ...(isHintChoice(value.latestHint) ? { latestHint: value.latestHint } : {}),
  };
}

export function parseRoomGuessResult(value: unknown): RoomGuessResult | null {
  if (!isRecord(value) || typeof value.duplicate !== "boolean") return null;
  const parsed = parseRoomRound(value);
  const guess = parseRoomGuess(value.guess);
  return parsed && guess ? { ...parsed, guess, duplicate: value.duplicate } : null;
}
