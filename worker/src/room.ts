import {
  isRoomCode,
  isTabId,
  MAX_ROOM_GUESSES,
  MAX_ROOM_MEMBERS,
  roomExpiresAt,
  ROOM_CLOSE_EXPIRED,
  ROOM_CLOSE_LEFT,
  ROOM_CLOSE_TRY_AGAIN,
  ROOM_CLOSE_UNKNOWN,
  ROOM_PING,
  ROOM_PONG,
  sanitizePseudo,
  type RoomEntry,
  type RoomEvent,
  type RoomGuess,
  type RoomGuessResult,
  type RoomHint,
  type RoomMember,
  type RoomMessage,
  type RoomRound,
  type RoomDaySummary,
  type RoomRoundMessage,
  type RoomSnapshot,
} from "../../src/game/room";
import { dayStart, isPlayableDay, utcDay } from "../../src/game/daily";
import { AUDIO_HINT, canReveal, canRevealAudio, isHintChoice } from "../../src/game/hints";
import { hintAudioRefusal } from "./hintAudio";
import { buildTitleView, isVictory, songGuessKey } from "../../src/game/mask";
import { baseKey } from "../../src/game/normalize";
import { revealedPercent } from "../../src/game/progress";
import type { HintChoice, HintId, RoundView, Song } from "../../src/game/types";
import { hintValues } from "./songFacts";
import {
  buildRoundView,
  evaluateGuess,
  MAX_WORD_LENGTH,
  NO_HINT_PROGRESS,
  parseGuessWord,
  unknownWordBody,
  type RoundEnv,
} from "./round";
import { recordEvent, roundKind } from "./events";
import { getSongById, getSongOfDay, SongUnavailableError } from "./songs";
import { pickSingerName } from "./singerNames";
import { hintProgressOf, mergedMissed, openState, type HintProgress } from "./state";

/**
 * One room ("salon", issue #29) per Durable Object, addressed by its code
 * (`idFromName(code)`). The Worker routes (roomRoutes.ts) issue codes,
 * rate-limit, and forward to it; everything about who is in the room lives
 * here, and only here.
 *
 * Members connect over WebSockets through the hibernation API, so an idle room
 * costs nothing: the object is evicted between messages, and rebuilds what it
 * needs from storage and from the sockets' attachments when it wakes.
 *
 * It also holds the room's rounds (issue #30): the song of the day the room
 * plays - today's, or a day of the archives any member takes it to - pinned
 * when the room first needs it, and every guess its members made, one round
 * per day played. Found words live here and nowhere else - a member only
 * ever sends a word - and every member is sent the same masked view, built
 * from them.
 *
 * Retention: a pseudo is kept in this object's storage for as long as its
 * member is in the room, and nowhere else. Everything is deleted when the
 * room expires (the next UTC midnight, with the day's song) or when its last
 * member leaves. Nothing about a member is logged.
 */

/** A member as the room stores it: the public part, plus what never leaves in a snapshot. */
interface MemberRecord extends RoomMember {
  /** Proves membership on (re)connection. Only ever sent to its own member. */
  token: string;
  /** Whether everyone has been told this member arrived: once, on their first connection. */
  announced: boolean;
}

interface RoomRecord {
  code: string;
  expiresAt: number;
  hostId: string;
  nextNumber: number;
  /** In arrival order. */
  members: MemberRecord[];
  /** The day whose song the room plays. Missing from a room created before rooms played the archives: today's. */
  day?: string;
  /** Every day the room has a round for, in the order first played. */
  days?: string[];
}

/** The room's round, stored apart from its members: a guess never rewrites the member list. */
interface RoundRecord {
  songId: string;
  /** The UTC day the song is the song of. Missing from a round pinned before the archives: always today's, as a room never outlives its day. */
  day?: string;
  /** Newest first. */
  guesses: RoomGuess[];
  /** The guess that completed the title, once one has. */
  winningKey?: string;
  /** What the group's collection shows of this day, written with each guess (never rebuilt per broadcast). */
  summary?: RoomDaySummary;
  /** The hints the group revealed, in the order chosen, and who picked each. */
  hints?: RoomHint[];
  /** Once won: the members (by id) who asked to see the answer (POST /answer). */
  answered?: string[];
  /** Once won: the members (by id) who found the winning word themselves after the group, on its veiled round. */
  solvers?: string[];
}

interface SocketAttachment {
  memberId: string;
  /** The browser tab the connection is from (see generateTabId); missing from a client that predates it. */
  tab?: string;
}

/** The part of a hibernatable WebSocket the room uses: a real one in production, a fake in the unit tests. */
export interface RoomSocket {
  readonly readyState: number;
  accept(): void;
  send(message: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

/** The part of DurableObjectState the room uses. */
export interface RoomContext {
  readonly storage: {
    get<T>(key: string): Promise<T | undefined>;
    /** Several keys in one read (at most 128); a key with no value is missing from the map. */
    get<T>(keys: string[]): Promise<Map<string, T>>;
    put<T>(key: string, value: T): Promise<void>;
    deleteAll(): Promise<void>;
    setAlarm(scheduledTime: number): Promise<void>;
    deleteAlarm(): Promise<void>;
  };
  acceptWebSocket(ws: RoomSocket, tags?: string[]): void;
  getWebSockets(tag?: string): RoomSocket[];
  setWebSocketAutoResponse(pair?: WebSocketRequestResponsePair): void;
}

const STORAGE_KEY = "room";
/** A round from before rooms played several days: today's, the only one. */
const LEGACY_ROUND_KEY = "round";

function roundKey(day: string): string {
  return `round:${day}`;
}
/** WebSocket.OPEN, which plain Node (the unit tests) has no global for. */
const SOCKET_OPEN = 1;
/** Close codes a server may not send itself; a close is answered with a plain 1000 instead. */
const RESERVED_CLOSE_CODES = new Set([1005, 1006, 1015]);

function randomHex(byteCount: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(byteCount)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
}

function publicMember({ id, name, number }: MemberRecord): RoomMember {
  return { id, name, number };
}

/** A member without a pseudo goes by a singer's name no one else in the room has. */
function newMember(number: number, pseudo: unknown, others: readonly MemberRecord[] = []): MemberRecord {
  const typed = typeof pseudo === "string" ? sanitizePseudo(pseudo) : "";
  const name = typed || pickSingerName(others.map((member) => member.name));
  return { id: randomHex(8), token: randomHex(16), name, number, announced: false };
}

function attachedMemberId(ws: RoomSocket): string | null {
  const attachment = ws.deserializeAttachment() as Partial<SocketAttachment> | null;
  return typeof attachment?.memberId === "string" ? attachment.memberId : null;
}

/** Whether `ws` is `member`'s connection from `tab`: the one a guess's own answer already updates. */
function isTabOf(ws: RoomSocket, member: MemberRecord, tab: unknown): boolean {
  if (!isTabId(tab)) return false;
  const attachment = ws.deserializeAttachment() as Partial<SocketAttachment> | null;
  return attachment?.memberId === member.id && attachment.tab === tab;
}

function roundDay(round: RoundRecord): string {
  return round.day ?? utcDay();
}

function roomDay(room: RoomRecord): string {
  return room.day ?? utcDay();
}

function tokensOnly(tokens: RoundView["title"]["tokens"]): RoundView["title"]["tokens"] {
  return tokens.map(({ text, isWord, revealed }) => ({ text, isWord, revealed }));
}

/** Who completed the title, once someone has. */
function winnerOf(round: RoundRecord): RoomMember | undefined {
  if (round.winningKey === undefined) return undefined;
  return round.guesses.find((guess) => guess.key === round.winningKey)?.by;
}

/**
 * Whether a member may be sent the answer to a round: before the win anyone,
 * after it only the member who completed the title, those who found the
 * winning word themselves since, and those who asked for it. Anyone else is
 * sent the round veiled (RoomRound.veiled).
 */
function knowsAnswer(round: RoundRecord, memberId: string | null): boolean {
  if (round.winningKey === undefined) return true;
  return (
    memberId !== null &&
    (winnerOf(round)?.id === memberId ||
      (round.answered ?? []).includes(memberId) ||
      (round.solvers ?? []).includes(memberId))
  );
}

/** A won day's summary as a member who doesn't know its answer sees it: the title before the winning word, no artist. */
function veiledSummary(summary: RoomDaySummary): RoomDaySummary {
  // A day won before summaries kept their title before the win shows none of its title.
  const title =
    summary.titleBeforeWin ??
    summary.title.map((token) =>
      token.isWord && token.revealed ? { text: "_".repeat(token.text.length), isWord: true, revealed: false } : token
    );
  const veiled: RoomDaySummary = { ...summary, title, veiled: true };
  delete veiled.artist;
  return veiled;
}

/**
 * Whether a guess already in the room stands for `key`: the same key, or a
 * found "j'aime" for "aime", which it revealed everywhere already. "j'aime"
 * after "aime" is new: it reveals the elision.
 */
function sameWord(guess: RoomGuess, key: string): boolean {
  return guess.key === key || (guess.found && baseKey(guess.key) === key);
}

function foundKeys(round: RoundRecord): Set<string> {
  return new Set(round.guesses.filter((guess) => guess.found).map((guess) => guess.key));
}

/** The room's hint progress: every guess of the group counts, and a hint anyone revealed is everyone's. */
function hintProgress(round: RoundRecord): HintProgress {
  const used: HintId[] = [];
  let audio = false;
  for (const { id } of round.hints ?? []) {
    if (id === AUDIO_HINT) audio = true;
    else used.push(id);
  }
  return { tried: round.guesses.length, used, ...(audio ? { audio } : {}) };
}

/** Both progresses at once: the larger guess count, and every hint either revealed. */
function mergedProgress(a: HintProgress, b: HintProgress): HintProgress {
  const used: HintId[] = [...a.used];
  for (const id of b.used) if (!used.includes(id)) used.push(id);
  const tried = Math.max(a.tried, b.tried);
  const audio = a.audio || b.audio ? { audio: true } : {};
  return { tried, used, ...audio, ...mergedMissed(tried, a.missed, b.missed) };
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

export class Room {
  // undefined until read from storage; null once known not to exist.
  #room: RoomRecord | null | undefined;
  // The rounds read or pinned so far, by day.
  readonly #rounds = new Map<string, RoundRecord>();
  // The last view built of each round, and how many guesses and hints it was
  // built at: a duplicate guess, a (re)connection or a move to a day already
  // played answers with it rather than mask the whole song and seal a state again.
  readonly #views = new WeakMap<RoundRecord, { guesses: number; hints: number; view: RoundView }>();
  // The same, of the round without its winning word: what a member who
  // doesn't know the answer is sent (see knowsAnswer).
  readonly #veiledViews = new WeakMap<RoundRecord, { guesses: number; hints: number; view: RoundView }>();

  constructor(
    private readonly ctx: RoomContext,
    private readonly env: RoundEnv
  ) {
    // Keep-alives are answered by the runtime without waking the object.
    // Only defined in the Workers runtime; the unit tests answer them in
    // webSocketMessage instead.
    if (typeof WebSocketRequestResponsePair === "function") {
      ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(ROOM_PING, ROOM_PONG));
    }
  }

  /** Internal API, reached only through the Worker's routes (roomRoutes.ts), never from the internet directly. */
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    if (route === "GET /connect") return this.#connect(url.searchParams.get("token"), url.searchParams.get("tab"));
    if (route === "POST /create") return this.#create(await readBody(request));
    if (route === "POST /join") return this.#join(await readBody(request));
    if (route === "POST /leave") return this.#leave(await readBody(request));
    if (route === "POST /guess") return this.#guess(await readBody(request));
    if (route === "POST /alone") return this.#alone(await readBody(request));
    if (route === "POST /hint") return this.#hint(await readBody(request));
    if (route === "POST /day") return this.#setDay(await readBody(request));
    if (route === "POST /answer") return this.#answer(await readBody(request));
    return json({ error: "not found" }, 404);
  }

  async #create({ code, pseudo }: Record<string, unknown>): Promise<Response> {
    if (typeof code !== "string" || !isRoomCode(code)) return json({ error: "invalid room code" }, 400);
    // The Worker draws the code at random; on the rare collision it draws again.
    if (await this.#load()) return json({ error: "room code already in use" }, 409);

    // Nothing left over from an earlier room with this code (a round written
    // while that one was being deleted) may carry over into this one.
    this.#rounds.clear();
    await this.ctx.storage.deleteAll();

    // The creator is there from the start: nobody is around to be told they arrived.
    const host = { ...newMember(1, pseudo), announced: true };
    const room: RoomRecord = {
      code,
      expiresAt: roomExpiresAt(Date.now()),
      hostId: host.id,
      nextNumber: 2,
      members: [host],
    };
    await this.#save(room);
    await this.ctx.storage.setAlarm(room.expiresAt);
    recordEvent(this.env, "room", { action: "create", members: room.members.length });
    return json(this.#entry(room, host), 201);
  }

  async #join({ pseudo }: Record<string, unknown>): Promise<Response> {
    const room = await this.#load();
    if (!room) return json({ error: "no such room" }, 404);
    if (room.members.length >= MAX_ROOM_MEMBERS) return json({ error: "the room is full" }, 409);

    const member = newMember(room.nextNumber, pseudo, room.members);
    room.nextNumber += 1;
    room.members.push(member);
    await this.#save(room);
    recordEvent(this.env, "room", { action: "join", members: room.members.length });
    // Everyone else hears about the new member once they connect (admit), so
    // the notice and the member showing up in their list arrive together.
    return json(this.#entry(room, member), 201);
  }

  async #leave({ token }: Record<string, unknown>): Promise<Response> {
    const room = await this.#load();
    const member = room && typeof token === "string" ? room.members.find((m) => m.token === token) : undefined;
    // Same answer whether or not there was anything to leave: no oracle on which codes are live.
    if (!room || !member) return new Response(null, { status: 204 });

    room.members = room.members.filter((m) => m !== member);
    // Every tab the member had open: they left the room, not just this one.
    for (const ws of this.ctx.getWebSockets(member.id)) {
      try {
        ws.close(ROOM_CLOSE_LEFT, "left the room");
      } catch {
        // Already closing.
      }
    }

    if (room.members.length === 0) {
      await this.#destroy();
      return new Response(null, { status: 204 });
    }
    if (room.hostId === member.id) room.hostId = room.members[0].id;
    await this.#save(room);
    this.#broadcast(room, { kind: "left", member: publicMember(member) });
    return new Response(null, { status: 204 });
  }

  async #connect(token: string | null, tab: string | null): Promise<Response> {
    const [client, server] = Object.values(new WebSocketPair());
    // The server end has to be accepted (or turned away) before the upgrade
    // is answered; what admit sends it meanwhile is queued for the client.
    await this.admit(server, token, tab);
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Takes a new connection in, or turns it away. Separate from the upgrade
   * itself only because WebSocketPair exists in the Workers runtime alone:
   * the unit tests hand it a fake socket.
   *
   * A connection is turned away with ROOM_CLOSE_UNKNOWN whether the room is
   * gone or the token isn't a member's: telling those apart would let anyone
   * probe for live codes without going through the rate-limited join.
   */
  async admit(socket: RoomSocket, token: string | null, tab: string | null = null): Promise<void> {
    const room = await this.#load();
    const member = room && token ? room.members.find((m) => m.token === token) : undefined;
    if (!room || !member) {
      socket.accept();
      socket.close(ROOM_CLOSE_UNKNOWN, "not a member of a live room");
      return;
    }

    this.ctx.acceptWebSocket(socket, [member.id]);
    socket.serializeAttachment({
      memberId: member.id,
      ...(isTabId(tab) ? { tab } : {}),
    } satisfies SocketAttachment);
    let event: RoomEvent | undefined;
    if (!member.announced) {
      member.announced = true;
      await this.#save(room);
      event = { kind: "joined", member: publicMember(member) };
    }
    // Everyone, the new socket included: a reconnecting member reappears in
    // the others' lists, and gets the room as it stands now.
    this.#broadcast(room, event);
    // And the round as it stands, to the new socket alone: whatever it missed
    // while away, a (re)connection catches up on in one message.
    let message: RoomRoundMessage;
    try {
      message = await this.#roundMessage(room, member.id);
    } catch (error) {
      // LRCLIB couldn't give the song: the client reconnects, with its
      // backoff, and asks again (src/hooks/useRoom.ts).
      if (error instanceof SongUnavailableError) {
        try {
          socket.close(ROOM_CLOSE_TRY_AGAIN, "the song is unavailable, try again");
        } catch {
          // Already closed.
        }
        return;
      }
      // Anything else is a bug: logged, and the connection closed the same
      // way, so the member's client tries again instead of sitting there
      // with no round and nobody knowing.
      console.error("room: couldn't send the round to a connecting member", error);
      try {
        socket.close(ROOM_CLOSE_TRY_AGAIN, "the round couldn't be loaded, try again");
      } catch {
        // Already closed.
      }
      return;
    }
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // Closed while the song was being resolved: its close event follows.
    }
  }

  /**
   * A member's guess, for the whole room. Answered like the room doesn't exist
   * for a token that isn't a member's (see admit). A word someone already
   * proposed changes nothing and says so; any other is checked against the
   * room's song, kept, and sent to every member with the room's new view.
   */
  async #guess({ token, word, day, tab }: Record<string, unknown>): Promise<Response> {
    const room = await this.#load();
    const member = room && typeof token === "string" ? room.members.find((m) => m.token === token) : undefined;
    if (!room || !member) return json({ error: "not a member of a live room" }, 404);
    const trimmed = parseGuessWord(word);
    if (trimmed === null) return json({ error: `word must be between 1 and ${MAX_WORD_LENGTH} characters` }, 400);
    // A word typed for a day the room has just left is not a word for the next one.
    if (day !== undefined && day !== roomDay(room)) return json({ error: "the room has moved to another day" }, 409);

    let loaded: { round: RoundRecord; song: Song };
    try {
      loaded = await this.#loadRound(room, roomDay(room));
    } catch {
      return json({ error: "the song is unavailable, try again" }, 503);
    }
    const { round, song } = loaded;
    // A word someone already proposed changes nothing: answered before any
    // work on it, the similarity lookup included.
    const proposed = round.guesses.find((guess) => sameWord(guess, songGuessKey(song, trimmed)));
    if (proposed) return this.#proposedAgain(room, round, song, member, proposed, tab);
    if (round.guesses.length >= MAX_ROOM_GUESSES) {
      return json({ error: "the room has proposed as many words as a round takes" }, 403);
    }
    const outcome = await evaluateGuess(this.env, song, foundKeys(round), trimmed);
    // A word the game doesn't know is nobody's try: not kept, not sent to the room.
    if (outcome === null) return json(unknownWordBody(song, trimmed), 422);

    // Checked again now, with nothing awaited between here and the write below:
    // the similarity table is awaited above, and another guess of the same
    // word could have landed meanwhile.
    const earlier = round.guesses.find((guess) => sameWord(guess, outcome.key));
    if (earlier) return this.#proposedAgain(room, round, song, member, earlier, tab);

    const guess: RoomGuess = { ...outcome, display: trimmed, by: publicMember(member) };
    const wonBefore = isVictory(song, foundKeys(round));
    round.guesses.unshift(guess);
    if (!wonBefore && isVictory(song, foundKeys(round))) round.winningKey = guess.key;
    const guesses = round.guesses.length;
    const hints = round.hints?.length ?? 0;
    if (round.winningKey === guess.key) {
      const day = roundDay(round);
      recordEvent(this.env, "win", { mode: "room", kind: roundKind(day, utcDay()), day, song: song.id, tries: guesses, hints });
    }
    const view = await buildRoundView(song, foundKeys(round), this.env, roundDay(round), hintProgress(round));
    this.#views.set(round, { guesses, hints, view });
    this.#summarizeFrom(round, song, view);
    await this.ctx.storage.put(roundKey(roundDay(round)), round);

    const current = await this.#roundOf(room, round, song, member.id, view);
    // Not to the tab that guessed: this answer brings it the same round, and
    // the room's round is the largest thing it ever sends. The member's other
    // tabs still get it.
    await this.#sendRound(room, round, song, { latest: guess.key }, (ws) => isTabOf(ws, member, tab), view);
    const result: RoomGuessResult = { ...current, guess, duplicate: false };
    return json(result, 200);
  }

  /**
   * A word someone in the room already proposed changes nothing, but for one
   * member: one the round is veiled for (knowsAnswer), who just typed its
   * winning word. They found the song themselves, so they know its answer from
   * now on, and get the round in full, that guess as their own find: their
   * win, celebrated like the winner's. Nobody else's round changes, so only
   * the member's other tabs are sent it.
   */
  async #proposedAgain(
    room: RoomRecord,
    round: RoundRecord,
    song: Song,
    member: MemberRecord,
    proposed: RoomGuess,
    tab: unknown
  ): Promise<Response> {
    const solved = proposed.key === round.winningKey && !knowsAnswer(round, member.id);
    if (solved) {
      round.solvers = [...(round.solvers ?? []), member.id];
      await this.ctx.storage.put(roundKey(roundDay(round)), round);
    }
    const current = await this.#roundOf(room, round, song, member.id);
    if (solved) {
      await this.#sendRound(room, round, song, {}, (ws) => attachedMemberId(ws) !== member.id || isTabOf(ws, member, tab));
    }
    const result: RoomGuessResult = { ...current, guess: proposed, duplicate: !solved };
    return json(result, 200);
  }

  /**
   * Once the group has found the song, a member who didn't complete the title
   * used to keep looking on their own: this signs them a solo round holding
   * everything the group found except the winning word, plus whatever their
   * own solo round (`state`, verified here) had found. Refused before the
   * group has won: until then, the room's own view is all there is. Today's
   * client keeps playing the room's round, veiled (see #proposedAgain); this
   * stays for a tab still running an older build, until it reloads.
   */
  async #alone({ token, state, day }: Record<string, unknown>): Promise<Response> {
    const room = await this.#load();
    const member = room && typeof token === "string" ? room.members.find((m) => m.token === token) : undefined;
    if (!room || !member) return json({ error: "not a member of a live room" }, 404);
    if (day !== undefined && day !== roomDay(room)) return json({ error: "the room has moved to another day" }, 409);

    let loaded: { round: RoundRecord; song: Song };
    try {
      loaded = await this.#loadRound(room, roomDay(room));
    } catch {
      return json({ error: "the song is unavailable, try again" }, 503);
    }
    const { round, song } = loaded;
    const { winningKey } = round;
    if (winningKey === undefined) return json({ error: "the room hasn't found the song yet" }, 409);

    const keys = foundKeys(round);
    keys.delete(winningKey);
    const own = typeof state === "string" ? await openState(state, this.env.STATE_SECRET) : null;
    // Only the player's own progress on this same song: a found word of theirs
    // is theirs to keep, the winning one included.
    const mine = own && own.songId === song.id ? own : null;
    if (mine) for (const key of mine.foundKeys) keys.add(key);
    // The hints the group revealed stay revealed, the player's own too.
    const progress = mergedProgress(hintProgress(round), mine ? hintProgressOf(mine) : NO_HINT_PROGRESS);
    const view: RoundView = await buildRoundView(song, keys, this.env, roundDay(round), progress);
    return json(view, 200);
  }

  /**
   * Reveals one of the round's hints for the whole room, checked like a solo
   * reveal (index.ts) on the group's guesses. Same answers as #guess for a
   * stranger or a room that moved day; a hint already revealed answers the
   * round as it stands. Everyone else is sent the round, naming the hint.
   */
  async #hint({ token, hint, day, tab }: Record<string, unknown>): Promise<Response> {
    const room = await this.#load();
    const member = room && typeof token === "string" ? room.members.find((m) => m.token === token) : undefined;
    if (!room || !member) return json({ error: "not a member of a live room" }, 404);
    if (!isHintChoice(hint)) return json({ error: "hint must be one of the song's hints" }, 400);
    if (day !== undefined && day !== roomDay(room)) return json({ error: "the room has moved to another day" }, 409);

    let loaded: { round: RoundRecord; song: Song };
    try {
      loaded = await this.#loadRound(room, roomDay(room));
    } catch {
      return json({ error: "the song is unavailable, try again" }, 503);
    }
    const { round, song } = loaded;
    // Asked first, before the checks: nothing may be awaited between them and the write.
    if (hint === AUDIO_HINT && !hintProgress(round).audio) {
      const refused = await hintAudioRefusal(song.id, this.env);
      if (refused) return refused;
    }
    const progress = hintProgress(round);
    if (!hintValues(song.id)) return json({ error: "this song has no hints" }, 404);
    // Once won, a member the round is veiled for is still looking for its title: their hints still count.
    if (isVictory(song, foundKeys(round)) && knowsAnswer(round, member.id)) {
      return json({ error: "the round is already won" }, 409);
    }
    const audio = hint === AUDIO_HINT;
    if (audio ? progress.audio : progress.used.includes(hint)) {
      return json(await this.#roundOf(room, round, song, member.id), 200);
    }
    if (audio ? !canRevealAudio({ tried: progress.tried, audio: false }) : !canReveal(progress, hint)) {
      return json({ error: "no hint is unlocked yet" }, 409);
    }

    // Nothing awaited between the checks above and this write: two members
    // picking at once can't both use up the same threshold.
    round.hints = [...(round.hints ?? []), { id: hint, by: publicMember(member) }];
    const guesses = round.guesses.length;
    recordEvent(this.env, "hint", { mode: "room", kind: roundKind(roundDay(round), utcDay()), hint, tries: guesses });
    const hints = round.hints.length;
    const view = await buildRoundView(song, foundKeys(round), this.env, roundDay(round), hintProgress(round));
    this.#views.set(round, { guesses, hints, view });
    await this.ctx.storage.put(roundKey(roundDay(round)), round);

    const current = await this.#roundOf(room, round, song, member.id, view);
    // Not to the tab that revealed it: this answer brings it the round (see #guess).
    await this.#sendRound(room, round, song, { latestHint: hint }, (ws) => isTabOf(ws, member, tab), view);
    return json(current, 200);
  }

  /**
   * Takes the whole room to another day's song (#B): today's, or a day of the
   * archives. Its round there is picked up where the room left it, or pinned
   * the first time, and everyone is sent it, with who moved the room.
   */
  async #setDay({ token, day, tab }: Record<string, unknown>): Promise<Response> {
    const room = await this.#load();
    const member = room && typeof token === "string" ? room.members.find((m) => m.token === token) : undefined;
    if (!room || !member) return json({ error: "not a member of a live room" }, 404);
    if (typeof day !== "string" || !isPlayableDay(day)) return json({ error: "no round for that day" }, 400);

    let loaded: { round: RoundRecord; song: Song };
    try {
      loaded = await this.#loadRound(room, day);
    } catch {
      return json({ error: "the song is unavailable, try again" }, 503);
    }
    const current = await this.#roundOf(room, loaded.round, loaded.song, member.id);
    if (roomDay(room) === day) return json(current, 200);

    room.day = day;
    await this.#save(room);
    this.#broadcast(room, { kind: "day", member: publicMember(member), day });
    // Not to the tab that moved the room: this answer brings it the round (see #guess).
    await this.#sendRound(room, loaded.round, loaded.song, {}, (ws) => isTabOf(ws, member, tab));
    return json(current, 200);
  }

  /**
   * A member who didn't complete the title asks to see the answer the group
   * found: from now on they are sent the round in full, this answer first.
   * Refused before the group has won, or for a day the room has left.
   */
  async #answer({ token, day }: Record<string, unknown>): Promise<Response> {
    const room = await this.#load();
    const member = room && typeof token === "string" ? room.members.find((m) => m.token === token) : undefined;
    if (!room || !member) return json({ error: "not a member of a live room" }, 404);
    if (day !== undefined && day !== roomDay(room)) return json({ error: "the room has moved to another day" }, 409);

    let loaded: { round: RoundRecord; song: Song };
    try {
      loaded = await this.#loadRound(room, roomDay(room));
    } catch {
      return json({ error: "the song is unavailable, try again" }, 503);
    }
    const { round, song } = loaded;
    if (round.winningKey === undefined) return json({ error: "the room hasn't found the song yet" }, 409);
    if (!knowsAnswer(round, member.id)) {
      round.answered = [...(round.answered ?? []), member.id];
      await this.ctx.storage.put(roundKey(roundDay(round)), round);
    }
    return json(await this.#roundOf(room, round, song, member.id), 200);
  }

  /**
   * The room's round of a day, pinned to that day's song the first time it is
   * needed. A room from before rooms played several days kept today's round
   * under one key: it is taken as today's.
   */
  async #loadRound(room: RoomRecord, day: string): Promise<{ round: RoundRecord; song: Song }> {
    let round = this.#rounds.get(day) ?? (await this.ctx.storage.get<RoundRecord>(roundKey(day))) ?? null;
    if (!round) {
      const legacy = await this.ctx.storage.get<RoundRecord>(LEGACY_ROUND_KEY);
      if (legacy && roundDay(legacy) === day) round = { ...legacy, day };
    }
    if (!round) {
      const pinned = await getSongOfDay(dayStart(day), this.env);
      // Another request may have pinned it while the song was being resolved.
      round = this.#rounds.get(day) ?? { songId: pinned.id, day, guesses: [] };
    }
    // Memoized per isolate (songs.ts): after the first guess, this costs nothing.
    let song = await getSongById(round.songId, this.env);
    if (!song) {
      // Pinned to a song nobody serves any more: the made-up one production
      // used to stand in with while LRCLIB was down (docs/LEARNINGS.md,
      // 2026-10-18). The day's real song takes its place, from scratch.
      song = await getSongOfDay(dayStart(day), this.env);
      round = { songId: song.id, day, guesses: [] };
    }
    // Another request may have read or pinned the same round meanwhile: that one is kept.
    const kept = this.#rounds.get(day);
    if (kept && kept.songId === round.songId) round = kept;
    const fresh = kept !== round;
    if (fresh) this.#rounds.set(day, round);
    if (!(room.days ?? []).includes(day)) {
      room.days = [...(room.days ?? []), day];
      await this.#save(room);
    }
    // Stored with its summary: a day the room opened but didn't guess on yet
    // used to keep it in memory only, and left the group's collection once
    // the object woke from hibernation.
    const unsummarized = !round.summary;
    if (unsummarized) await this.#summarize(round, song);
    if (fresh || unsummarized) await this.ctx.storage.put(roundKey(day), round);
    return { round, song };
  }

  /**
   * What the group's collection shows of a round, kept with it. Rebuilt on
   * each guess, never per broadcast: a message carries every day's summary,
   * and none of them may cost a pass over its song each time.
   */
  async #summarize(round: RoundRecord, song: Song): Promise<void> {
    this.#summarizeFrom(round, song, await this.#viewOf(round, song));
  }

  /** The room's view of a round as it stands, built again only once a guess has changed it. */
  async #viewOf(round: RoundRecord, song: Song): Promise<RoundView> {
    const last = this.#views.get(round);
    const guesses = round.guesses.length;
    const hints = round.hints?.length ?? 0;
    if (last && last.guesses === guesses && last.hints === hints) return last.view;
    // Counted before the await: a guess landing meanwhile makes this view stale, not current.
    const view = await buildRoundView(song, foundKeys(round), this.env, roundDay(round), hintProgress(round));
    this.#views.set(round, { guesses, hints, view });
    return view;
  }

  /** The same, from the round's view already built: a guess builds it once, for its answer and for this. */
  #summarizeFrom(round: RoundRecord, song: Song, view: RoundView): void {
    const keys = foundKeys(round);
    const winner = round.guesses.find((guess) => guess.key === round.winningKey)?.by;
    let titleBeforeWin = round.summary?.titleBeforeWin;
    if (round.winningKey !== undefined && !titleBeforeWin) {
      const before = new Set(keys);
      before.delete(round.winningKey);
      titleBeforeWin = tokensOnly(buildTitleView(song, before));
    }
    round.summary = {
      day: roundDay(round),
      title: tokensOnly(view.title.tokens),
      percent: revealedPercent(view),
      victory: view.victory,
      guesses: round.guesses.length,
      ...(view.victory && view.artist !== undefined ? { artist: view.artist } : {}),
      ...(winner ? { winner } : {}),
      ...(titleBeforeWin ? { titleBeforeWin } : {}),
    };
  }

  /**
   * Every day the room played, as the group's collection shows it. Sent with
   * every guess, so the rounds not in memory yet (all of them but the one in
   * play, once the object has woken from hibernation) are read in a single
   * storage call and kept: they used to be read one by one, one await each,
   * and again on the next guess.
   */
  async #summaries(room: RoomRecord): Promise<RoomDaySummary[]> {
    const days = room.days ?? [];
    const missing = days.filter((day) => !this.#rounds.has(day)).map(roundKey);
    if (missing.length > 0) {
      const stored = await this.ctx.storage.get<RoundRecord>(missing);
      for (const day of days) {
        const round = stored.get(roundKey(day));
        // Another request may have read or pinned it meanwhile: that one is kept.
        if (round && !this.#rounds.has(day)) this.#rounds.set(day, round);
      }
    }
    return days.flatMap((day) => {
      const summary = this.#rounds.get(day)?.summary;
      return summary ? [summary] : [];
    });
  }

  /** The view of a round without its winning word, built again only once a guess or a hint has changed it. */
  async #veiledViewOf(round: RoundRecord, song: Song): Promise<RoundView> {
    const last = this.#veiledViews.get(round);
    const guesses = round.guesses.length;
    const hints = round.hints?.length ?? 0;
    if (last && last.guesses === guesses && last.hints === hints) return last.view;
    const keys = foundKeys(round);
    if (round.winningKey !== undefined) keys.delete(round.winningKey);
    const view = await buildRoundView(song, keys, this.env, roundDay(round), hintProgress(round));
    this.#veiledViews.set(round, { guesses, hints, view });
    return view;
  }

  /** The room's days as `memberId` may see them: a day won without them shows no more than before its winning word. */
  #daysFor(summaries: readonly RoomDaySummary[], memberId: string | null): RoomDaySummary[] {
    return summaries.map((summary) => {
      const round = this.#rounds.get(summary.day);
      return summary.victory && round && !knowsAnswer(round, memberId) ? veiledSummary(summary) : summary;
    });
  }

  /**
   * The room's round as `memberId` is sent it: in full, or veiled when they
   * don't know its answer (knowsAnswer). The answer, the lyrics in full
   * included, used to reach every member and only be hidden on screen.
   */
  async #roundOf(
    room: RoomRecord,
    round: RoundRecord,
    song: Song,
    memberId: string | null,
    view?: RoundView
  ): Promise<RoomRound> {
    const days = this.#daysFor(await this.#summaries(room), memberId);
    const hints = round.hints && round.hints.length > 0 ? { hints: round.hints } : {};
    const winner = winnerOf(round);
    if (knowsAnswer(round, memberId)) {
      return {
        round: view ?? (await this.#viewOf(round, song)),
        guesses: round.guesses,
        ...hints,
        ...(round.winningKey !== undefined ? { winningKey: round.winningKey } : {}),
        ...(winner ? { winner } : {}),
        days,
      };
    }
    return {
      round: await this.#veiledViewOf(round, song),
      guesses: round.guesses.filter((guess) => guess.key !== round.winningKey),
      ...hints,
      ...(winner ? { winner } : {}),
      veiled: true,
      days,
    };
  }

  async #roundMessage(room: RoomRecord, memberId: string): Promise<RoomRoundMessage> {
    const { round, song } = await this.#loadRound(room, roomDay(room));
    return { type: "round", ...(await this.#roundOf(room, round, song, memberId)) };
  }

  /**
   * Sends every open connection but `except` the round as its member may see
   * it, naming what changed it. Built once per kind of member, not per
   * connection: the room's round is the largest thing it sends. A veiled
   * member is never told the winning word was the latest guess.
   */
  async #sendRound(
    room: RoomRecord,
    round: RoundRecord,
    song: Song,
    news: { latest?: string; latestHint?: HintChoice },
    except: (ws: RoomSocket) => boolean,
    view?: RoundView
  ): Promise<void> {
    const sockets = this.#openSockets(except);
    const texts = new Map<string, string>();
    const textOf = new Map<RoomSocket, string>();
    for (const ws of sockets) {
      const memberId = attachedMemberId(ws);
      const variant = this.#variantOf(room, round, memberId);
      let text = texts.get(variant);
      if (text === undefined) {
        const current = await this.#roundOf(room, round, song, memberId, view);
        const latest =
          news.latest !== undefined && !(current.veiled && news.latest === round.winningKey) ? { latest: news.latest } : {};
        const message: RoomRoundMessage = {
          type: "round",
          ...current,
          ...latest,
          ...(news.latestHint ? { latestHint: news.latestHint } : {}),
        };
        text = JSON.stringify(message);
        texts.set(variant, text);
      }
      textOf.set(ws, text);
    }
    // Sent together, nothing awaited in between.
    for (const [ws, text] of textOf) {
      try {
        ws.send(text);
      } catch {
        // Closing under us: its own close event will follow.
      }
    }
  }

  /** What a member's round message depends on: whether they know this round's answer, and each day's. */
  #variantOf(room: RoomRecord, round: RoundRecord, memberId: string | null): string {
    const days = (room.days ?? []).map((day) => {
      const dayRound = this.#rounds.get(day);
      return dayRound && knowsAnswer(dayRound, memberId) ? "1" : "0";
    });
    return `${knowsAnswer(round, memberId) ? "1" : "0"}|${days.join("")}`;
  }

  async webSocketMessage(ws: RoomSocket, message: string | ArrayBuffer): Promise<void> {
    // In production the runtime answers keep-alives before they get here.
    if (message === ROOM_PING) ws.send(ROOM_PONG);
  }

  async webSocketClose(ws: RoomSocket, code: number): Promise<void> {
    try {
      ws.close(RESERVED_CLOSE_CODES.has(code) ? 1000 : code, "closed");
    } catch {
      // Already closed on this side.
    }
    await this.#dropped(ws);
  }

  async webSocketError(ws: RoomSocket): Promise<void> {
    await this.#dropped(ws);
  }

  /** The room's expiry: the day's song changed. */
  async alarm(): Promise<void> {
    await this.#expire();
  }

  async #dropped(ws: RoomSocket): Promise<void> {
    const memberId = attachedMemberId(ws);
    const room = await this.#load();
    if (!room || !memberId) return;
    // Left: everyone was already told, with the member's name.
    if (!room.members.some((m) => m.id === memberId)) return;
    // Still there from another tab.
    if (this.#online(ws).has(memberId)) return;
    // Out of the others' lists until they reconnect; no notice, since a
    // dropped phone connection isn't a goodbye.
    this.#broadcast(room, undefined, ws);
  }

  async #load(): Promise<RoomRecord | null> {
    if (this.#room === undefined) this.#room = (await this.ctx.storage.get<RoomRecord>(STORAGE_KEY)) ?? null;
    // The alarm can run late; a room is never served past its expiry.
    if (this.#room && Date.now() >= this.#room.expiresAt) await this.#expire();
    return this.#room;
  }

  async #save(room: RoomRecord): Promise<void> {
    this.#room = room;
    await this.ctx.storage.put(STORAGE_KEY, room);
  }

  async #expire(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(ROOM_CLOSE_EXPIRED, "room expired");
      } catch {
        // Already closing.
      }
    }
    await this.#destroy();
  }

  async #destroy(): Promise<void> {
    this.#room = null;
    this.#rounds.clear();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  #openSockets(except?: RoomSocket | ((ws: RoomSocket) => boolean)): RoomSocket[] {
    const skipped = typeof except === "function" ? except : (ws: RoomSocket) => ws === except;
    return this.ctx.getWebSockets().filter((ws) => !skipped(ws) && ws.readyState === SOCKET_OPEN);
  }

  /** Ids of the members with at least one open connection. */
  #online(except?: RoomSocket): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.#openSockets(except)) {
      const memberId = attachedMemberId(ws);
      if (memberId) ids.add(memberId);
    }
    return ids;
  }

  #snapshot(room: RoomRecord, online: ReadonlySet<string>): RoomSnapshot {
    const host = room.members.find((m) => m.id === room.hostId) ?? room.members[0];
    return {
      code: room.code,
      host: publicMember(host),
      members: room.members.filter((m) => online.has(m.id)).map(publicMember),
      expiresAt: room.expiresAt,
      day: roomDay(room),
    };
  }

  /** What creating or joining answers. The new member counts as there already: their socket is on its way. */
  #entry(room: RoomRecord, member: MemberRecord): RoomEntry {
    const online = this.#online();
    online.add(member.id);
    return { you: member.id, token: member.token, room: this.#snapshot(room, online) };
  }

  #broadcast(room: RoomRecord, event?: RoomEvent, except?: RoomSocket): void {
    const message: RoomMessage = { type: "room", room: this.#snapshot(room, this.#online(except)) };
    if (event) message.event = event;
    this.#send(JSON.stringify(message), except);
  }

  #send(text: string, except?: RoomSocket | ((ws: RoomSocket) => boolean)): void {
    for (const ws of this.#openSockets(except)) {
      try {
        ws.send(text);
      } catch {
        // Closing under us: its own close event will follow.
      }
    }
  }
}
