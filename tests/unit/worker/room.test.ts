import { utcDay } from "../../../src/game/daily";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isRoomCode,
  MAX_ROOM_GUESSES,
  MAX_ROOM_MEMBERS,
  parseRoomEntry,
  parseRoomGuessResult,
  parseRoomMessage,
  parseRoomRoundAnswer,
  parseRoomRoundMessage,
  ROOM_CLOSE_EXPIRED,
  ROOM_CLOSE_LEFT,
  ROOM_CLOSE_TRY_AGAIN,
  ROOM_CLOSE_UNKNOWN,
  ROOM_PING,
  ROOM_PONG,
  type RoomEntry,
  type RoomGuessResult,
  type RoomMessage,
  type RoomRound,
  type RoomRoundMessage,
} from "../../../src/game/room";
import type { DisplayToken, RoundView } from "../../../src/game/types";
import app from "../../../worker/src/index";
import { DEV_STANDIN_SONG_ID, pickDailyEntry } from "../../../worker/src/catalog";
import { resetCoverMemo } from "../../../worker/src/covers";
import { Room, type RoomContext, type RoomSocket } from "../../../worker/src/room";
import { FEMALE_SINGERS, MALE_SINGERS } from "../../../worker/src/singerNames";
import type { EventsDataset } from "../../../worker/src/events";
import type { RateLimiter, RoomNamespace } from "../../../worker/src/roomRoutes";
import { resetSimilarityMemo } from "../../../worker/src/similarity";
import { getSongById, resetSongMemo, type SongsKv } from "../../../worker/src/songs";
import { sealState, openState } from "../../../worker/src/state";
import { titleLeaks } from "./titleLeak";
import { KNOWN_MISSES } from "./knownMisses";

/**
 * Rooms, end to end under plain Node: the Worker's routes in front of real
 * Room objects, each on an in-memory stand-in for its Durable Object state.
 * Only the WebSocket upgrade itself can't run here (WebSocketPair and a 101
 * response exist in the Workers runtime alone), so connections go through
 * Room.admit with a fake socket, and the e2e suite covers the real thing.
 *
 * LRCLIB has nothing here, and the Worker runs as in dev (DEV_STANDIN_SONG),
 * so every room plays songs.ts's stand-in, "Le refuge de novembre": a real
 * song, known in full, without a network.
 */

const SOCKET_OPEN = 1;
const SOCKET_CLOSING = 2;
const SOCKET_CLOSED = 3;

class FakeSocket implements RoomSocket {
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  #attachment: unknown = null;

  accept(): void {
    this.readyState = SOCKET_OPEN;
  }
  send(message: string): void {
    if (this.readyState !== SOCKET_OPEN) throw new Error("socket is not open");
    this.sent.push(message);
  }
  close(code?: number, reason?: string): void {
    if (this.readyState === SOCKET_CLOSED) throw new Error("socket is already closed");
    this.readyState = SOCKET_CLOSED;
    this.closed = { code, reason };
  }
  serializeAttachment(value: unknown): void {
    this.#attachment = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return this.#attachment;
  }

  /** Every round message received so far, parsed. */
  rounds(): RoomRoundMessage[] {
    return this.sent.flatMap((text) => {
      const message = parseRoomRoundMessage(JSON.parse(text) as unknown);
      return message ? [message] : [];
    });
  }
  lastRound(): RoomRoundMessage {
    const message = this.rounds().at(-1);
    if (!message) throw new Error("no round message received");
    return message;
  }

  /** Every room message received so far, parsed. */
  messages(): RoomMessage[] {
    return this.sent.flatMap((text) => {
      const message = parseRoomMessage(JSON.parse(text) as unknown);
      return message ? [message] : [];
    });
  }
  last(): RoomMessage {
    const message = this.messages().at(-1);
    if (!message) throw new Error("no room message received");
    return message;
  }
}

/** A Durable Object's state, in memory: storage (cloned in and out, like the real one), an alarm, and hibernatable sockets. */
class FakeState implements RoomContext {
  readonly store = new Map<string, unknown>();
  /** Every storage read, in order: a key, or the keys of one batched read. */
  readonly reads: (string | string[])[] = [];
  alarm: number | null = null;
  readonly sockets: { ws: RoomSocket; tags: string[] }[] = [];
  readonly storage = {
    get: (async (keys: string | string[]) => {
      this.reads.push(keys);
      if (typeof keys === "string") return structuredClone(this.store.get(keys));
      return new Map(keys.filter((key) => this.store.has(key)).map((key) => [key, structuredClone(this.store.get(key))]));
    }) as RoomContext["storage"]["get"],
    put: async <T>(key: string, value: T): Promise<void> => {
      this.store.set(key, structuredClone(value));
    },
    deleteAll: async (): Promise<void> => {
      this.store.clear();
    },
    setAlarm: async (time: number): Promise<void> => {
      this.alarm = time;
    },
    deleteAlarm: async (): Promise<void> => {
      this.alarm = null;
    },
  };

  acceptWebSocket(ws: RoomSocket, tags: string[] = []): void {
    (ws as FakeSocket).readyState = SOCKET_OPEN;
    this.sockets.push({ ws, tags });
  }
  getWebSockets(tag?: string): RoomSocket[] {
    // Like the runtime, a socket stays listed until it has fully closed.
    return this.sockets
      .filter(({ ws, tags }) => ws.readyState !== SOCKET_CLOSED && (tag === undefined || tags.includes(tag)))
      .map(({ ws }) => ws);
  }
  setWebSocketAutoResponse(): void {}
}

/** The ROOMS namespace: one Room per code, each on its own state, kept across requests like the real objects. */
class FakeRooms implements RoomNamespace {
  readonly states = new Map<string, FakeState>();
  readonly requests: Request[] = [];

  idFromName(name: string): DurableObjectId {
    return { name, toString: () => name, equals: (other: DurableObjectId) => other.toString() === name };
  }
  get(id: DurableObjectId) {
    return {
      fetch: async (request: Request): Promise<Response> => {
        this.requests.push(request);
        return this.room(id.toString()).fetch(request);
      },
    };
  }
  state(code: string): FakeState {
    let state = this.states.get(code);
    if (!state) {
      state = new FakeState();
      this.states.set(code, state);
    }
    return state;
  }
  /**
   * A fresh Room object on the code's state, as after hibernation: whatever it
   * knows, it has to have read back from storage and the sockets.
   */
  room(code: string): Room {
    return new Room(this.state(code), env);
  }
}

class FakeLimiter implements RateLimiter {
  readonly keys: string[] = [];
  constructor(private readonly allowed = Number.POSITIVE_INFINITY) {}
  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    this.keys.push(key);
    return { success: this.keys.filter((seen) => seen === key).length <= this.allowed };
  }
}

let rooms: FakeRooms;
let env: {
  STATE_SECRET: string;
  DEV_STANDIN_SONG?: string;
  ROOMS: FakeRooms;
  ROOM_CREATE_LIMIT: FakeLimiter;
  ROOM_JOIN_LIMIT: FakeLimiter;
  EVENTS?: EventsDataset;
  SONGS?: SongsKv;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 9, 18, 20, 0));
  // LRCLIB has nothing: every room plays the dev stand-in (see above).
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
  resetSongMemo();
  resetCoverMemo();
  rooms = new FakeRooms();
  env = {
    STATE_SECRET: "test-secret",
    DEV_STANDIN_SONG: "1",
    ROOMS: rooms,
    ROOM_CREATE_LIMIT: new FakeLimiter(),
    ROOM_JOIN_LIMIT: new FakeLimiter(),
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return app.request(
    path,
    { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) },
    env
  );
}

async function entryFrom(response: Response): Promise<RoomEntry> {
  expect(response.status).toBe(201);
  const entry = parseRoomEntry(await response.json());
  if (!entry) throw new Error("malformed room entry");
  return entry;
}

const SINGERS = [...MALE_SINGERS, ...FEMALE_SINGERS];

async function createRoom(pseudo = "Camille"): Promise<RoomEntry> {
  return entryFrom(await post("/api/rooms", { pseudo }));
}

async function joinRoom(code: string, pseudo = "Léo"): Promise<RoomEntry> {
  return entryFrom(await post(`/api/rooms/${code}/members`, { pseudo }));
}

async function connect(entry: RoomEntry): Promise<FakeSocket> {
  const socket = new FakeSocket();
  await rooms.room(entry.room.code).admit(socket, entry.token);
  return socket;
}

describe("POST /api/rooms", () => {
  it("creates a room with a fresh code, the creator as its host", async () => {
    const entry = await createRoom("Camille");

    expect(isRoomCode(entry.room.code)).toBe(true);
    expect(entry.room.host).toEqual({ id: entry.you, name: "Camille", number: 1 });
    expect(entry.room.members).toEqual([entry.room.host]);
    expect(entry.token).toMatch(/^[0-9a-f]{32}$/);
  });

  it("expires the room at the next UTC midnight, with the day's song", async () => {
    const entry = await createRoom();

    expect(entry.room.expiresAt).toBe(Date.UTC(2026, 9, 19));
    expect(rooms.state(entry.room.code).alarm).toBe(Date.UTC(2026, 9, 19));
  });

  it("names an empty pseudo after a singer, and sanitizes any other", async () => {
    expect(SINGERS).toContain((await createRoom("   ")).room.host.name);
    expect(SINGERS).toContain((await createRoom("")).room.host.name);
    expect((await createRoom("  Zoé \u0000 la 🎤 Star du Karaoké ")).room.host.name).toBe("Zoé la 🎤 Star du");
  });

  it("gives two members who left their pseudo empty two different singers", async () => {
    const host = await createRoom("");
    const guest = await joinRoom(host.room.code, "");

    const names = [host.room.host.name, guest.room.members.find((m) => m.id === guest.you)?.name];
    expect(names.every((name) => name && SINGERS.includes(name))).toBe(true);
    expect(new Set(names).size).toBe(2);
  });

  it("draws another code when the first one is taken", async () => {
    const taken = await createRoom();
    const codes = [taken.room.code, "FRESH2"];
    vi.spyOn(crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
      const code = codes.shift() ?? "FRESH3";
      const bytes = array as unknown as Uint8Array;
      [...code].forEach((char, index) => {
        bytes[index] = "ABCDEFGHJKMNPQRSTUVWXYZ23456789".indexOf(char);
      });
      return array;
    });

    const entry = await createRoom("Léo");

    expect(entry.room.code).toBe("FRESH2");
    // The taken room is untouched.
    const takenState = rooms.state(taken.room.code).store.get("room") as { members: unknown[] };
    expect(takenState.members).toHaveLength(1);
  });

  it("is rate-limited per client", async () => {
    env.ROOM_CREATE_LIMIT = new FakeLimiter(1);

    expect((await post("/api/rooms", {}, { "CF-Connecting-IP": "203.0.113.7" })).status).toBe(201);
    const refused = await post("/api/rooms", {}, { "CF-Connecting-IP": "203.0.113.7" });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("60");
    expect((await post("/api/rooms", {}, { "CF-Connecting-IP": "198.51.100.2" })).status).toBe(201);
  });
});

describe("POST /api/rooms/:code/members", () => {
  it("joins a room, as a new member numbered in arrival order", async () => {
    const host = await createRoom("Camille");
    const entry = await joinRoom(host.room.code, "Léo");

    expect(entry.room.code).toBe(host.room.code);
    expect(entry.room.host.id).toBe(host.you);
    expect(entry.you).not.toBe(host.you);
    expect(entry.room.members.find((member) => member.id === entry.you)).toEqual({
      id: entry.you,
      name: "Léo",
      number: 2,
    });
  });

  it("answers 404 for a code nobody created", async () => {
    const response = await post("/api/rooms/ZZZZZZ/members", { pseudo: "Léo" });
    expect(response.status).toBe(404);
  });

  it("answers a malformed code exactly like an unknown one", async () => {
    const response = await post("/api/rooms/abc/members", { pseudo: "Léo" });
    expect(response.status).toBe(404);
    // Turned away before any room object is even asked.
    expect(rooms.requests).toHaveLength(0);
  });

  it("answers 404 once the room has expired, even if its alarm hasn't run yet", async () => {
    const host = await createRoom();
    vi.setSystemTime(Date.UTC(2026, 9, 19, 0, 0, 1));

    expect((await post(`/api/rooms/${host.room.code}/members`, {})).status).toBe(404);
    expect(rooms.state(host.room.code).store.size).toBe(0);
  });

  // Codes can't be enumerated: every attempt counts, whatever its outcome.
  it("rate-limits every attempt, including the ones that miss", async () => {
    env.ROOM_JOIN_LIMIT = new FakeLimiter(2);
    const host = await createRoom();

    expect((await post("/api/rooms/ZZZZZZ/members", {})).status).toBe(404);
    expect((await post("/api/rooms/nope/members", {})).status).toBe(404);
    expect((await post(`/api/rooms/${host.room.code}/members`, {})).status).toBe(429);
  });
});

describe("a member's connection", () => {
  it("is taken in with the room as it stands", async () => {
    const host = await createRoom("Camille");
    const socket = await connect(host);

    expect(socket.readyState).toBe(SOCKET_OPEN);
    expect(socket.last().room.members.map((member) => member.name)).toEqual(["Camille"]);
  });

  it("tells everyone once when a new member arrives, with the member in their list", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    const guestSocket = await connect(guest);

    const heard = hostSocket.last();
    expect(heard.event).toEqual({ kind: "joined", member: { id: guest.you, name: "Léo", number: 2 } });
    expect(heard.room.members.map((member) => member.name)).toEqual(["Camille", "Léo"]);
    expect(guestSocket.last().room.members).toHaveLength(2);

    // A second connection (another tab, a reconnection) is no news.
    await connect(guest);
    expect(hostSocket.last().event).toBeUndefined();
    expect(hostSocket.messages().filter((message) => message.event?.kind === "joined")).toHaveLength(1);
  });

  it("never sends anyone's token to the others", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    await connect(guest);

    expect(hostSocket.sent.join("")).not.toContain(guest.token);
    expect(JSON.stringify(guest.room)).not.toContain(host.token);
  });

  it("is turned away the same way for a wrong token as for a room that doesn't exist", async () => {
    const host = await createRoom();
    const wrongToken = new FakeSocket();
    await rooms.room(host.room.code).admit(wrongToken, "0".repeat(32));
    const noRoom = new FakeSocket();
    await rooms.room("ZZZZZZ").admit(noRoom, host.token);

    expect(wrongToken.closed?.code).toBe(ROOM_CLOSE_UNKNOWN);
    expect(noRoom.closed?.code).toBe(ROOM_CLOSE_UNKNOWN);
    expect(rooms.state(host.room.code).getWebSockets()).toHaveLength(0);
  });

  it("drops the member from the others' lists when it closes, without a notice", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guestSocket = await connect(await joinRoom(host.room.code, "Léo"));

    guestSocket.readyState = SOCKET_CLOSING;
    await rooms.room(host.room.code).webSocketClose(guestSocket, 1001);

    expect(hostSocket.last().room.members.map((member) => member.name)).toEqual(["Camille"]);
    expect(hostSocket.last().event).toBeUndefined();
    expect(guestSocket.readyState).toBe(SOCKET_CLOSED);
  });

  it("keeps a member listed while another of their tabs is still connected", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    const firstTab = await connect(guest);
    await connect(guest);
    const before = hostSocket.sent.length;

    firstTab.readyState = SOCKET_CLOSING;
    await rooms.room(host.room.code).webSocketClose(firstTab, 1000);

    expect(hostSocket.sent).toHaveLength(before);
  });

  it("brings a reconnecting member back, after the room was evicted from memory", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    const dropped = await connect(guest);
    dropped.readyState = SOCKET_CLOSING;
    await rooms.room(host.room.code).webSocketClose(dropped, 1006);

    // Every call below builds a fresh Room on the same state, as a woken object would.
    await connect(guest);

    const heard = hostSocket.last();
    expect(heard.room.members.map((member) => member.name)).toEqual(["Camille", "Léo"]);
    expect(heard.event).toBeUndefined();
  });

  it("answers a keep-alive", async () => {
    const host = await createRoom();
    const socket = await connect(host);

    await rooms.room(host.room.code).webSocketMessage(socket, ROOM_PING);

    expect(socket.sent.at(-1)).toBe(ROOM_PONG);
  });
});

describe("POST /api/rooms/:code/leave", () => {
  it("removes the member, closes all their tabs, and tells the others by name", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    const tabs = [await connect(guest), await connect(guest)];

    const response = await post(`/api/rooms/${host.room.code}/leave`, { token: guest.token });

    expect(response.status).toBe(204);
    for (const tab of tabs) expect(tab.closed?.code).toBe(ROOM_CLOSE_LEFT);
    expect(hostSocket.last().event).toEqual({ kind: "left", member: { id: guest.you, name: "Léo", number: 2 } });
    expect(hostSocket.last().room.members.map((member) => member.name)).toEqual(["Camille"]);

    const rejoined = new FakeSocket();
    await rooms.room(host.room.code).admit(rejoined, guest.token);
    expect(rejoined.closed?.code).toBe(ROOM_CLOSE_UNKNOWN);
  });

  it("hands the host role to the earliest member left", async () => {
    const host = await createRoom("Camille");
    const second = await joinRoom(host.room.code, "Léo");
    const third = await joinRoom(host.room.code, "Inès");
    const thirdSocket = await connect(third);

    await post(`/api/rooms/${host.room.code}/leave`, { token: host.token });

    expect(thirdSocket.last().room.host.id).toBe(second.you);
  });

  it("deletes the room, pseudos included, once its last member leaves", async () => {
    const host = await createRoom("Camille");
    const state = rooms.state(host.room.code);

    await post(`/api/rooms/${host.room.code}/leave`, { token: host.token });

    expect(state.store.size).toBe(0);
    expect(state.alarm).toBeNull();
    expect((await post(`/api/rooms/${host.room.code}/members`, {})).status).toBe(404);
  });

  it("answers the same whether or not there was anything to leave", async () => {
    const host = await createRoom();

    expect((await post(`/api/rooms/${host.room.code}/leave`, { token: "nope" })).status).toBe(204);
    expect((await post("/api/rooms/ZZZZZZ/leave", { token: host.token })).status).toBe(204);
    expect((await post("/api/rooms/abc/leave", {})).status).toBe(204);
  });
});

describe("a room's expiry", () => {
  it("closes every connection and deletes everything when the alarm fires", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guestSocket = await connect(await joinRoom(host.room.code, "Léo"));
    const state = rooms.state(host.room.code);

    vi.setSystemTime(Date.UTC(2026, 9, 19));
    await rooms.room(host.room.code).alarm();

    expect(hostSocket.closed?.code).toBe(ROOM_CLOSE_EXPIRED);
    expect(guestSocket.closed?.code).toBe(ROOM_CLOSE_EXPIRED);
    expect(state.store.size).toBe(0);
  });
});

describe("GET /api/rooms/:code/ws", () => {
  it("refuses anything but a WebSocket upgrade", async () => {
    const response = await app.request("/api/rooms/ABC234/ws?token=t", {}, env);
    expect(response.status).toBe(426);
  });

  it("hands the upgrade to the room's own object, token and upgrade headers included", async () => {
    const forwarded: Request[] = [];
    const recording: RoomNamespace = {
      idFromName: (name) => rooms.idFromName(name),
      get: (id) => ({
        fetch: async (request) => {
          forwarded.push(request);
          return new Response(`room ${id.toString()}`);
        },
      }),
    };

    const response = await app.request(
      "/api/rooms/ABC234/ws?token=secret%20token",
      { headers: { Upgrade: "websocket" } },
      { ...env, ROOMS: recording }
    );

    expect(await response.text()).toBe("room ABC234");
    expect(new URL(forwarded[0].url).pathname).toBe("/connect");
    expect(new URL(forwarded[0].url).searchParams.get("token")).toBe("secret token");
    expect(forwarded[0].headers.get("Upgrade")).toBe("websocket");
  });
});

async function guessIn(entry: RoomEntry, word: string): Promise<RoomGuessResult> {
  const response = await post(`/api/rooms/${entry.room.code}/guess`, { token: entry.token, word });
  expect(response.status).toBe(200);
  const result = parseRoomGuessResult(await response.json());
  if (!result) throw new Error("malformed guess result");
  return result;
}

function words(round: RoundView): DisplayToken[] {
  return [...round.title.tokens, ...round.sections.flatMap((s) => s.lines.flatMap((l) => l.tokens))].filter(
    (token) => token.isWord
  );
}

function revealed(round: RoundView): string[] {
  return words(round)
    .filter((token) => token.revealed)
    .map((token) => token.text);
}

describe("the room's round (#30)", () => {
  it("is sent to a member as it stands when they connect", async () => {
    const host = await createRoom("Camille");
    const socket = await connect(host);

    const { round, guesses } = socket.lastRound();
    expect(guesses).toEqual([]);
    expect(round.victory).toBe(false);
    expect(revealed(round)).toEqual([]);
    expect(round.title.tokens.map((token) => token.text).join("")).toBe("__ ______ __ ________");
  });

  it("is the round of the day the room plays, sealed with it", async () => {
    const socket = await connect(await createRoom("Camille"));
    const { round } = socket.lastRound();
    expect(round.day).toBe(utcDay());
    expect((await openState(round.state, env.STATE_SECRET))?.day).toBe(utcDay());
  });

  it("reveals a word any member finds for every member, saying who found it", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    const guestSocket = await connect(guest);

    const result = await guessIn(guest, "Refuge");

    const leo = { id: guest.you, name: "Léo", number: 2 };
    expect(result.duplicate).toBe(false);
    expect(result.guess).toMatchObject({ key: "refuge", display: "Refuge", found: true, by: leo });
    for (const socket of [hostSocket, guestSocket]) {
      const heard = socket.lastRound();
      expect(heard.latest).toBe("refuge");
      expect(heard.guesses).toEqual([result.guess]);
      expect(revealed(heard.round)).toEqual(["refuge", "refuge"]);
    }
  });

  it("shares a miss too, and counts every guess in the room", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");

    await guessIn(guest, "Refuge");
    const miss = await guessIn(host, "  guitare ");

    expect(miss.guess).toMatchObject({ key: "guitare", display: "guitare", found: false, score: null, near: [] });
    expect(hostSocket.lastRound().guesses.map((guess) => [guess.key, guess.by.name])).toEqual([
      ["guitare", "Camille"],
      ["refuge", "Léo"],
    ]);
  });

  it("refuses a word the game doesn't know: nobody's try, kept for nobody, sent to nobody", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    await guessIn(host, "guitare");
    const heardBefore = hostSocket.sent.length;

    const response = await post(`/api/rooms/${host.room.code}/guess`, { token: guest.token, word: "Gitarre" });

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "Je ne connais pas le mot « Gitarre ».", code: "unknown-word", key: "gitarre" });
    expect(hostSocket.sent).toHaveLength(heardBefore);
    const next = await guessIn(guest, "violon");
    expect(next.guesses.map((guess) => guess.key)).toEqual(["violon", "guitare"]);
    expect(next.round.hints?.tried).toBe(2);
  });

  it("says so, and changes nothing, when someone in the room already proposed the word", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    const first = await guessIn(host, "guitare");
    const heardBefore = hostSocket.sent.length;

    const again = await guessIn(guest, "Guitaré");

    expect(again.duplicate).toBe(true);
    expect(again.guess).toEqual(first.guess);
    expect(again.guesses).toHaveLength(1);
    expect(hostSocket.sent).toHaveLength(heardBefore);
  });

  // "s'allume" is in the song whole: it is found with its elision, and the word alone after it is the same word.
  it("reveals a word typed with the elision the lyrics give it, elision included, and takes the word alone as a duplicate", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);

    const found = await guessIn(host, "S’allume");
    expect(found.guess).toMatchObject({ key: "s'allume", found: true });
    expect(revealed(hostSocket.lastRound().round)).toEqual(["s", "allume"]);

    const again = await guessIn(host, "allume");
    expect(again.duplicate).toBe(true);
    expect(again.guesses).toHaveLength(1);
  });

  it("keeps the round across the object's eviction: a reconnection catches up", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await guessIn(host, "novembre");

    // Every call builds a fresh Room on the same state, as a woken object would.
    const late = await connect(guest);

    expect(late.lastRound().guesses.map((guess) => guess.key)).toEqual(["novembre"]);
    expect(revealed(late.lastRound().round)).toContain("novembre");
  });

  it("is won for the member who completed the title, and only then shows them the rest of the lyrics", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    const guestSocket = await connect(guest);

    await guessIn(host, "le");
    await guessIn(guest, "refuge");
    await guessIn(host, "de");
    expect(hostSocket.lastRound().round.victory).toBe(false);
    expect(hostSocket.sent.join("")).not.toContain("jardin");

    await guessIn(guest, "novembre");

    const { round } = guestSocket.lastRound();
    expect(round.victory).toBe(true);
    expect(round.artist).toBe("Anaïs Verger");
    expect(words(round).some((token) => token.revealHint === "jardin")).toBe(true);
  });

  // The answer, the lyrics in full included, used to be sent to every member
  // and only hidden on screen: readable in DevTools by anyone looking alone.
  it("sends a member who didn't complete the title the round without its answer, until they ask for it", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    await connect(guest);
    await winTogether(host, guest);
    await guessIn(guest, "vent");

    const veiled = hostSocket.lastRound();
    expect(veiled.veiled).toBe(true);
    expect(veiled.winner).toEqual({ id: guest.you, name: "Léo", number: 2 });
    expect(veiled.winningKey).toBeUndefined();
    expect(veiled.round.victory).toBe(false);
    expect(veiled.guesses.map((guess) => guess.key)).toEqual(["vent", "de", "refuge", "le"]);
    const heard = hostSocket.sent.join("") + JSON.stringify(await (await connect(host)).lastRound());
    for (const hidden of ["novembre", "jardin", "Verger"]) expect(heard).not.toContain(hidden);

    const answered = await post(`/api/rooms/${host.room.code}/answer`, { token: host.token, day: utcDay() });
    expect(answered.status).toBe(200);
    const full = (await answered.json()) as RoomRound;
    expect(full.veiled).toBeUndefined();
    expect(full.winningKey).toBe("novembre");
    expect(full.round.victory).toBe(true);
    // And from then on, everything the room sends them.
    await guessIn(guest, "lampe");
    expect(hostSocket.lastRound().round.victory).toBe(true);
    expect((await connect(host)).lastRound().winningKey).toBe("novembre");
  });

  it("answers the answer only once won, only to a member, only on the room's day", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await guessIn(host, "le");
    const answer = (entry: RoomEntry, day?: string) =>
      post(`/api/rooms/${host.room.code}/answer`, { token: entry.token, day });
    expect((await answer(host)).status).toBe(409);
    await guessIn(guest, "refuge");
    await guessIn(host, "de");
    await guessIn(guest, "novembre");
    expect((await answer(host, "2026-01-01")).status).toBe(409);
    const wrong = await post(`/api/rooms/${host.room.code}/answer`, { token: "0".repeat(32) });
    const guess = await post(`/api/rooms/${host.room.code}/guess`, { token: "0".repeat(32), word: "x" });
    expect(wrong.status).toBe(404);
    expect(await wrong.json()).toEqual(await guess.json());
  });

  it("never sends a still-hidden word's text before the round is won", async () => {
    const host = await createRoom("Camille");
    const socket = await connect(host);
    const result = await guessIn(host, "vent");

    const everything = socket.sent.join("") + JSON.stringify(result);
    for (const hidden of ["jardin", "feuilles", "lampe", "Verger"]) expect(everything).not.toContain(hidden);
    expect(words(result.round).some((token) => token.revealHint !== undefined || token.devHint !== undefined)).toBe(
      false
    );
  });

  // #40: a catalog id is a slug of the title, so neither it nor a readable state may reach a member.
  it("never names the song before the round is won, not even by id or in its state", async () => {
    const host = await createRoom("Camille");
    const socket = await connect(host);
    const miss = await guessIn(host, "guitare");
    const hit = await guessIn(host, "vent");

    const song = await getSongById("le-refuge-de-novembre", env);
    if (!song) throw new Error("the emergency song can't be resolved");
    const sent = [...socket.sent, JSON.stringify(miss), JSON.stringify(hit)].join("\n");
    expect(socket.lastRound().round.victory).toBe(false);
    expect(titleLeaks(sent, song)).toEqual([]);
  });

  it("refuses a guess the same way for a wrong token, an unknown room, and a malformed code", async () => {
    const host = await createRoom();

    const answers = await Promise.all([
      post(`/api/rooms/${host.room.code}/guess`, { token: "0".repeat(32), word: "refuge" }),
      post("/api/rooms/ZZZZZZ/guess", { token: host.token, word: "refuge" }),
      post("/api/rooms/abc/guess", { token: host.token, word: "refuge" }),
    ]);

    expect(answers.map((response) => response.status)).toEqual([404, 404, 404]);
    const bodies = await Promise.all(answers.map((response) => response.json()));
    expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1);
  });

  it("refuses an empty or overlong word", async () => {
    const host = await createRoom();
    for (const word of ["   ", "a".repeat(65), 42]) {
      expect((await post(`/api/rooms/${host.room.code}/guess`, { token: host.token, word })).status).toBe(400);
    }
  });

  it("is deleted with the room", async () => {
    const host = await createRoom("Camille");
    await guessIn(host, "refuge");
    const state = rooms.state(host.room.code);
    expect(state.store.has(`round:${utcDay()}`)).toBe(true);

    await post(`/api/rooms/${host.room.code}/leave`, { token: host.token });

    expect(state.store.size).toBe(0);
  });

  it("never carries over into a later room drawn with the same code", async () => {
    const state = rooms.state("ABC234");
    state.store.set("round", { songId: "leftover", guesses: [{ key: "refuge" }] });

    const response = await rooms.room("ABC234").fetch(
      new Request("https://room/create", { method: "POST", body: JSON.stringify({ code: "ABC234", pseudo: "Zoé" }) })
    );
    const entry = await entryFrom(response);
    const socket = await connect(entry);

    expect(socket.lastRound().guesses).toEqual([]);
  });
});

async function winTogether(host: RoomEntry, guest: RoomEntry): Promise<void> {
  await guessIn(host, "le");
  await guessIn(guest, "refuge");
  await guessIn(host, "de");
  await guessIn(guest, "novembre");
}

async function alone(entry: RoomEntry, state?: string): Promise<Response> {
  return post(`/api/rooms/${entry.room.code}/alone`, { token: entry.token, state });
}

// Asked for by the developer: once the title is found, everyone keeps playing
// the room's round, the answer hidden from whoever didn't find it.
describe("playing on once the group has won", () => {
  const TAB = "a".repeat(32);
  const OTHER_TAB = "b".repeat(32);

  async function connectTab(entry: RoomEntry, tab: string): Promise<FakeSocket> {
    const socket = new FakeSocket();
    await rooms.room(entry.room.code).admit(socket, entry.token, tab);
    return socket;
  }

  it("takes the words of a member it veils the answer from, for everyone, the answer still hidden from them", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    const guestSocket = await connect(guest);
    await winTogether(host, guest);

    const found = await guessIn(host, "vent");

    expect(found.duplicate).toBe(false);
    expect(found.veiled).toBe(true);
    expect(found.guess).toMatchObject({ key: "vent", found: true });
    expect(revealed(found.round)).toContain("vent");
    expect(found.round.victory).toBe(false);
    expect(guestSocket.lastRound().latest).toBe("vent");
    expect(revealed(guestSocket.lastRound().round)).toContain("vent");
    const heard = JSON.stringify(found) + hostSocket.sent.join("");
    for (const hidden of ["novembre", "jardin", "Verger"]) expect(heard).not.toContain(hidden);
  });

  it("gives the song to a member who types its winning word themselves, and changes nobody else's round", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    const third = await joinRoom(host.room.code, "Inès");
    const guestSocket = await connect(guest);
    const thirdSocket = await connect(third);
    const typing = await connectTab(host, TAB);
    const otherTab = await connectTab(host, OTHER_TAB);
    await winTogether(host, guest);
    const heardBefore = [guestSocket, thirdSocket, typing].map((socket) => socket.sent.length);

    const response = await post(`/api/rooms/${host.room.code}/guess`, { token: host.token, word: "Novembre", tab: TAB });
    expect(response.status).toBe(200);
    const solved = parseRoomGuessResult(await response.json());

    expect(solved?.duplicate).toBe(false);
    expect(solved?.veiled).toBeUndefined();
    expect(solved?.winningKey).toBe("novembre");
    expect(solved?.guess).toMatchObject({ key: "novembre", by: { id: guest.you } });
    expect(solved?.guesses).toHaveLength(4);
    expect(solved?.round.victory).toBe(true);
    expect(solved?.round.artist).toBe("Anaïs Verger");
    // Her other tab learns it too; nobody else hears anything.
    expect(otherTab.lastRound().round.victory).toBe(true);
    expect([guestSocket, thirdSocket, typing].map((socket) => socket.sent.length)).toEqual(heardBefore);
    // From then on, the room sends her the round in full; Inès still doesn't know it.
    expect((await connect(host)).lastRound().winningKey).toBe("novembre");
    const ines = (await connect(third)).lastRound();
    expect(ines.veiled).toBe(true);
    expect(JSON.stringify(ines)).not.toContain("novembre");
    // Typed again, it is the word already proposed, as for the member who found it first.
    expect((await guessIn(host, "novembre")).duplicate).toBe(true);
    expect((await guessIn(guest, "novembre")).duplicate).toBe(true);
  });

  it("keeps a day a member found the winning word of themselves in full in their collection", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await winTogether(host, guest);
    expect((await connect(host)).lastRound().days?.[0]).toMatchObject({ victory: true, veiled: true });

    await guessIn(host, "novembre");

    const day = (await connect(host)).lastRound().days?.[0];
    expect(day?.veiled).toBeUndefined();
    expect(day?.artist).toBe("Anaïs Verger");
  });
});

describe("keeping looking alone once the group has won (tabs from before one round for everyone)", () => {
  it("names the guess that completed the title, for everyone, and only from then on", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");

    await guessIn(host, "vent");
    expect(hostSocket.lastRound().winningKey).toBeUndefined();
    await winTogether(host, guest);
    await guessIn(host, "jardin");

    // The winning word itself only to the member who found it (see "veiled").
    expect(hostSocket.lastRound().winner?.id).toBe(guest.you);
    expect(hostSocket.lastRound().winningKey).toBeUndefined();
    expect((await connect(guest)).lastRound().winningKey).toBe("novembre");
  });

  it("is refused before the group has won", async () => {
    const host = await createRoom();
    await guessIn(host, "refuge");

    expect((await alone(host)).status).toBe(409);
  });

  it("is refused the same way as a guess for anyone who isn't a member", async () => {
    const host = await createRoom();
    const wrong = await post(`/api/rooms/${host.room.code}/alone`, { token: "0".repeat(32) });
    const guess = await post(`/api/rooms/${host.room.code}/guess`, { token: "0".repeat(32), word: "x" });

    expect(wrong.status).toBe(404);
    expect(await wrong.json()).toEqual(await guess.json());
  });

  it("signs a solo round holding the group's finds but the winning word, without the answer", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await guessIn(host, "vent");
    await winTogether(host, guest);

    const response = await alone(host);
    expect(response.status).toBe(200);
    const view = (await response.json()) as RoundView;

    expect(view.victory).toBe(false);
    expect(view.artist).toBeUndefined();
    expect(revealed(view)).not.toContain("novembre");
    expect(revealed(view)).toEqual(expect.arrayContaining(["Le", "refuge", "de", "vent"]));
    expect(words(view).some((token) => token.revealHint !== undefined)).toBe(false);
    const payload = await openState(view.state, env.STATE_SECRET);
    expect(new Set(payload?.foundKeys)).toEqual(new Set(["le", "refuge", "de", "vent"]));
  });

  it("keeps the player's own solo finds, and only a genuine state of the same song", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await winTogether(host, guest);
    const songId = (await openState((await connect(host)).lastRound().round.state, env.STATE_SECRET))?.songId;
    if (!songId) throw new Error("the room's round state does not open");

    const own = await sealState({ songId, foundKeys: ["jardin"], day: utcDay() }, env.STATE_SECRET);
    const otherSong = await sealState({ songId: "another-song", foundKeys: ["lampe"], day: utcDay() }, env.STATE_SECRET);
    const forged = await sealState({ songId, foundKeys: ["maison"], day: utcDay() }, "not-the-secret");

    const keys = async (state: string) =>
      (await openState(((await (await alone(guest, state)).json()) as RoundView).state, env.STATE_SECRET))
        ?.foundKeys ?? [];
    expect(await keys(own)).toContain("jardin");
    expect(await keys(otherSong)).not.toContain("lampe");
    expect(await keys(forged)).not.toContain("maison");
  });

  it("hands over a round the solo route plays on: finding the winning word wins it", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await winTogether(host, guest);
    const view = (await (await alone(host)).json()) as RoundView;

    const response = await post("/api/guess", { state: view.state, word: "novembre" });

    expect(((await response.json()) as RoundView).victory).toBe(true);
  });
});

describe("a Worker missing the room bindings", () => {
  it("names what is missing instead of failing somewhere deeper", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await app.request("/api/rooms", { method: "POST", body: "{}" }, { STATE_SECRET: "test-secret" });

    expect(response.status).toBe(500);
    expect(log.mock.calls[0]?.[0]).toContain("ROOMS, ROOM_CREATE_LIMIT, ROOM_JOIN_LIMIT");
  });
});

// Phase B of the archives: a room plays one day's song at a time, today's or
// a day of the archives any member takes everyone to, and keeps a round per day.
describe("the day a room plays", () => {
  // The suite's clock: 2026-10-18, so the archives run from 2026-10-01.
  const TODAY = "2026-10-18";
  const ARCHIVED = "2026-10-09";

  async function setDay(entry: RoomEntry, day: unknown): Promise<Response> {
    return post(`/api/rooms/${entry.room.code}/day`, { token: entry.token, day });
  }

  function dayEvents(socket: FakeSocket) {
    return socket.messages().flatMap((message) => (message.event?.kind === "day" ? [message.event] : []));
  }

  it("is today's to begin with", async () => {
    const host = await createRoom("Camille");
    expect(host.room.day).toBe(TODAY);
    expect((await connect(host)).lastRound().round.day).toBe(TODAY);
  });

  it("is changed by any member, for everyone, who is told who moved the room", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    const guestSocket = await connect(guest);

    const response = await setDay(guest, ARCHIVED);

    expect(response.status).toBe(200);
    for (const socket of [hostSocket, guestSocket]) {
      expect(dayEvents(socket)).toEqual([{ kind: "day", member: { id: guest.you, name: "Léo", number: 2 }, day: ARCHIVED }]);
      expect(socket.messages().at(-1)?.room.day).toBe(ARCHIVED);
      expect(socket.lastRound().round.day).toBe(ARCHIVED);
      expect(socket.lastRound().guesses).toEqual([]);
    }
  });

  it("keeps each day's round apart, and picks one up where the room left it", async () => {
    const host = await createRoom("Camille");
    const socket = await connect(host);
    await guessIn(host, "refuge");

    await setDay(host, ARCHIVED);
    expect(socket.lastRound().guesses).toEqual([]);
    const archived = await guessIn(host, "vent");
    expect(archived.round.day).toBe(ARCHIVED);
    expect(revealed(archived.round)).toContain("vent");
    expect(revealed(archived.round)).not.toContain("refuge");

    await setDay(host, TODAY);
    expect(socket.lastRound().guesses.map((guess) => guess.key)).toEqual(["refuge"]);
    expect(socket.lastRound().round.day).toBe(TODAY);
  });

  it("refuses a day the archives don't offer, and stays where it was", async () => {
    const host = await createRoom("Camille");
    const socket = await connect(host);
    for (const day of ["2026-10-19", "2026-09-30", "2026-02-30", "hier", undefined]) {
      expect((await setDay(host, day)).status, String(day)).toBe(400);
    }
    expect(dayEvents(socket)).toEqual([]);
    expect((await guessIn(host, "vent")).round.day).toBe(TODAY);
  });

  it("answers a stranger like a room that doesn't exist", async () => {
    const host = await createRoom("Camille");
    expect((await setDay({ ...host, token: "not-a-member" }, ARCHIVED)).status).toBe(404);
    expect((await post("/api/rooms/ZZZZZZ/day", { token: host.token, day: ARCHIVED })).status).toBe(404);
  });

  it("turns away a word typed for a day the room has just left", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await setDay(guest, ARCHIVED);

    const late = await post(`/api/rooms/${host.room.code}/guess`, { token: host.token, word: "vent", day: TODAY });
    expect(late.status).toBe(409);
    const onTime = await post(`/api/rooms/${host.room.code}/guess`, { token: host.token, word: "vent", day: ARCHIVED });
    expect(onTime.status).toBe(200);
  });

  it("summarizes every day played for the group's collection, never with a hidden word's text", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await guessIn(host, "vent");
    await setDay(host, ARCHIVED);
    await winTogether(host, guest);
    const socket = await connect(guest);

    const days = socket.lastRound().days ?? [];
    expect(days.map((summary) => summary.day)).toEqual([TODAY, ARCHIVED]);
    const [today, archived] = days;
    expect(today).toMatchObject({ victory: false, guesses: 1 });
    expect(today.percent).toBeGreaterThan(0);
    expect(today.title.every((token) => !token.isWord || /^_+$/.test(token.text))).toBe(true);
    expect(archived).toMatchObject({
      victory: true,
      percent: expect.any(Number),
      guesses: 4,
      artist: "Anaïs Verger",
      winner: { id: guest.you, name: "Léo", number: 2 },
    });
    expect(archived.title.map((token) => token.text).join("")).toBe("Le refuge de novembre");
    // What a member looking alone may see: everything but the winning word.
    expect(archived.titleBeforeWin?.map((token) => token.text).join("")).toBe("Le refuge de ________");
    expect(JSON.stringify(days)).not.toMatch(/devHint|revealHint/);

    // A member who didn't find it sees the day as it stood before the winning word.
    const [, veiled] = (await connect(host)).lastRound().days ?? [];
    expect(veiled.title.map((token) => token.text).join("")).toBe("Le refuge de ________");
    expect(veiled.artist).toBeUndefined();
    expect(veiled.winner?.id).toBe(guest.you);
  });

  // A day won before summaries kept their title before the win: veiled, it showed the whole title.
  it("shows none of a won day's title to a member who doesn't know it, when its summary has no title before the win", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await setDay(host, ARCHIVED);
    await winTogether(host, guest);
    const state = rooms.state(host.room.code);
    for (const [key, value] of state.store) {
      const round = value as { summary?: { titleBeforeWin?: unknown } };
      if (key.startsWith("round") && round.summary) delete round.summary.titleBeforeWin;
    }

    const veiled = (await connect(host)).lastRound().days?.find((summary) => summary.day === ARCHIVED);
    if (!veiled) throw new Error("the day won isn't summarized");
    expect(veiled.victory).toBe(true);
    expect(veiled.title.some((token) => token.isWord && token.revealed)).toBe(false);
    expect(JSON.stringify(veiled)).not.toContain("novembre");
  });

  it("lets a member look on alone on the day the room plays", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await setDay(host, ARCHIVED);
    await winTogether(host, guest);

    const response = await alone(host);
    expect(response.status).toBe(200);
    const view = (await response.json()) as RoundView;
    expect(view.day).toBe(ARCHIVED);
    expect(revealed(view)).not.toContain("novembre");
    expect((await post(`/api/rooms/${host.room.code}/alone`, { token: host.token, day: TODAY })).status).toBe(409);
  });

  it("takes the round a room kept before it played several days as today's", async () => {
    const host = await createRoom("Camille");
    const state = rooms.state(host.room.code);
    const songId = (await openState((await connect(host)).lastRound().round.state, env.STATE_SECRET))?.songId;
    state.store.delete(`round:${TODAY}`);
    const room = state.store.get("room") as Record<string, unknown>;
    state.store.set("room", { ...room, day: undefined, days: undefined });
    state.store.set("round", {
      songId,
      guesses: [{ key: "vent", display: "vent", found: true, score: 100, near: [], by: host.room.host }],
    });

    // A fresh object, as after the deploy: nothing in memory.
    const fresh = new Room(state, env);
    const freshSocket = new FakeSocket();
    await fresh.admit(freshSocket, host.token);
    expect(freshSocket.lastRound().guesses.map((guess) => guess.key)).toEqual(["vent"]);
    expect(freshSocket.lastRound().round.day).toBe(TODAY);
  });

  // The group's collection rides along with every guess: once the object woke
  // from hibernation, each other day's round used to be read on its own, one
  // await after the other, and read again on the next guess.
  // The day was summarized in memory only until someone guessed on it: once
  // the object woke from hibernation, it was gone from the group's collection.
  it("keeps a day the room opened without guessing in the group's collection, after a wake", async () => {
    const host = await createRoom("Camille");
    await connect(host);
    await setDay(host, ARCHIVED);
    await setDay(host, TODAY);

    // A fresh object, as after hibernation: nothing in memory.
    const fresh = new Room(rooms.state(host.room.code), env);
    const socket = new FakeSocket();
    await fresh.admit(socket, host.token);

    const days = socket.lastRound().days ?? [];
    expect(days.map((summary) => summary.day)).toEqual([TODAY, ARCHIVED]);
    expect(days.find((summary) => summary.day === ARCHIVED)?.guesses).toBe(0);
  });

  it("reads the other days' rounds in one storage call after a wake, and not again", async () => {
    const host = await createRoom("Camille");
    await connect(host);
    await guessIn(host, "refuge");
    await setDay(host, ARCHIVED);
    await guessIn(host, "refuge");
    await setDay(host, "2026-10-10");
    await guessIn(host, "refuge");
    await setDay(host, TODAY);

    const state = rooms.state(host.room.code);
    // A fresh object, as after hibernation: nothing in memory.
    const room = new Room(state, env);
    const guess = (word: string) =>
      room.fetch(
        new Request("https://room/guess", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: host.token, word }),
        })
      );

    state.reads.length = 0;
    expect((await guess("vent")).status).toBe(200);
    const roundReads = state.reads.filter((read) => Array.isArray(read) || read.startsWith("round"));
    expect(roundReads).toEqual([`round:${TODAY}`, [`round:${ARCHIVED}`, "round:2026-10-10"]]);

    state.reads.length = 0;
    const second = await guess("porte");
    expect(second.status).toBe(200);
    expect(state.reads).toEqual([]);
    const result = parseRoomGuessResult(await second.json());
    expect(result?.days?.map((summary) => summary.day)).toEqual([TODAY, ARCHIVED, "2026-10-10"]);
  });
});

// A guess's answer and its broadcast carry the same round, the largest thing
// a room sends: the tab that guessed used to receive it twice.
describe("a guess's broadcast", () => {
  const TAB = "a".repeat(32);
  const OTHER_TAB = "b".repeat(32);

  async function connectTab(entry: RoomEntry, tab: string): Promise<FakeSocket> {
    const socket = new FakeSocket();
    await rooms.room(entry.room.code).admit(socket, entry.token, tab);
    return socket;
  }

  function guessFrom(entry: RoomEntry, word: string, tab: string): Promise<Response> {
    return post(`/api/rooms/${entry.room.code}/guess`, { token: entry.token, word, tab });
  }

  it("spares the tab that guessed, whose answer carries the round, but not the member's other tabs", async () => {
    const host = await createRoom("Camille");
    const guessing = await connectTab(host, TAB);
    const otherTab = await connectTab(host, OTHER_TAB);
    const guest = await joinRoom(host.room.code, "Léo");
    const guestSocket = await connect(guest);
    const before = guessing.rounds().length;

    const response = await guessFrom(host, "vent", TAB);

    expect(response.status).toBe(200);
    expect(revealed(parseRoomGuessResult(await response.json())?.round ?? ({} as RoundView))).toContain("vent");
    expect(guessing.rounds()).toHaveLength(before);
    for (const socket of [otherTab, guestSocket]) expect(socket.lastRound().latest).toBe("vent");
  });

  it("spares the tab that moved the room to another day, whose answer carries the round", async () => {
    const host = await createRoom("Camille");
    const moving = await connectTab(host, TAB);
    const otherTab = await connectTab(host, OTHER_TAB);
    const before = moving.rounds().length;

    const response = await post(`/api/rooms/${host.room.code}/day`, { token: host.token, day: "2026-10-09", tab: TAB });

    expect(response.status).toBe(200);
    expect(((await response.json()) as { round: RoundView }).round.day).toBe("2026-10-09");
    expect(moving.rounds()).toHaveLength(before);
    expect(otherTab.lastRound().round.day).toBe("2026-10-09");
    // The day itself is news for every tab, the mover's included.
    expect(moving.last().room.day).toBe("2026-10-09");
  });

  it("never spares another member's tab, whatever tab a guess names", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connectTab(host, TAB);
    const guest = await joinRoom(host.room.code, "Léo");
    await connectTab(guest, OTHER_TAB);

    expect((await guessFrom(guest, "vent", TAB)).status).toBe(200);
    expect(hostSocket.lastRound().latest).toBe("vent");
  });

  it("reaches every tab of a client that names none", async () => {
    const host = await createRoom("Camille");
    const socket = await connectTab(host, TAB);

    await guessIn(host, "vent");
    expect(socket.lastRound().latest).toBe("vent");
  });

  it("carries the tab through the Worker's socket route", async () => {
    const host = await createRoom("Camille");
    // The upgrade itself needs the Workers runtime (WebSocketPair): only what reaches the object counts here.
    await Promise.resolve(
      app.request(`/api/rooms/${host.room.code}/ws?token=t&tab=${TAB}`, { headers: { Upgrade: "websocket" } }, env)
    ).catch(() => {});
    const forwarded = rooms.requests.at(-1);
    expect(forwarded && new URL(forwarded.url).searchParams.get("tab")).toBe(TAB);
  });
});

// A word someone already proposed changes nothing: it used to be looked up in
// the similarity table all the same, and the whole song masked and a state
// sealed again, to answer with the round as it already stood.
// Regression tests: a room is one storage value sent whole to every member,
// and nothing bounded how many members or words it held.
describe("a room's bounds", () => {
  it("refuses a member beyond MAX_ROOM_MEMBERS", async () => {
    const host = await createRoom("Camille");
    for (let joined = 1; joined < MAX_ROOM_MEMBERS; joined++) await joinRoom(host.room.code, `Joueur ${joined}`);
    const response = await post(`/api/rooms/${host.room.code}/members`, { pseudo: "Un de trop" });
    expect(response.status).toBe(409);
  });

  it("refuses a word beyond MAX_ROOM_GUESSES on one day's song", async () => {
    const host = await createRoom("Camille");
    const guess = (word: string) =>
      post(`/api/rooms/${host.room.code}/guess`, { token: host.token, word });
    expect((await guess("xylophone")).status).toBe(200);

    const state = rooms.state(host.room.code);
    const key = `round:${utcDay()}`;
    const round = state.store.get(key) as { guesses: unknown[] };
    const [first] = round.guesses;
    state.store.set(key, { ...round, guesses: Array.from({ length: MAX_ROOM_GUESSES }, () => first) });

    expect((await guess("trombone")).status).toBe(403);
  });
});

describe("a word already proposed in a room", () => {
  it("is answered without a similarity lookup, nor a new view of the round", async () => {
    const host = await createRoom("Camille");
    const get = vi.fn(async () => null);
    const room = new Room(rooms.state(host.room.code), { ...env, SIMILARITY: { get } });
    const guess = async (word: string) => {
      const response = await room.fetch(
        new Request("https://room/guess", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token: host.token, word }),
        })
      );
      const result = parseRoomGuessResult(await response.json());
      if (!result) throw new Error("malformed guess result");
      return result;
    };
    const first = await guess("xylophone");

    resetSimilarityMemo();
    get.mockClear();
    const sealed = vi.spyOn(crypto.subtle, "encrypt");
    const again = await guess("Xylophone");

    expect(again.duplicate).toBe(true);
    expect(again.guess).toEqual(first.guess);
    expect(again.round).toEqual(first.round);
    expect(get).not.toHaveBeenCalled();
    expect(sealed).not.toHaveBeenCalled();
  });
});

// 2026-10-18: LRCLIB was overloaded when a room first needed the day's song,
// and the room pinned the made-up emergency song production stood in with,
// for everyone in it, for the rest of the day - and without close words.
describe("a song LRCLIB can't give right now", () => {
  const LYRICS = Array.from({ length: 8 }, (_, index) => `ligne numero ${index} du vrai couplet`).join("\n");

  function lrclibDown(): void {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
  }

  function lrclibUp(): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(input instanceof Request ? input.url : input);
        const artistName = url.searchParams.get("artist_name") ?? "Unknown";
        return new Response(JSON.stringify([{ artistName, instrumental: false, plainLyrics: LYRICS, syncedLyrics: null }]));
      })
    );
  }

  async function songIdOf(socket: FakeSocket): Promise<string | undefined> {
    return (await openState(socket.lastRound().round.state, env.STATE_SECRET))?.songId;
  }

  beforeEach(() => {
    // Production: no stand-in.
    delete env.DEV_STANDIN_SONG;
  });

  it("pins nothing, and has the member's connection try again", async () => {
    lrclibDown();
    const host = await createRoom("Camille");

    const socket = await connect(host);

    expect(socket.closed?.code).toBe(ROOM_CLOSE_TRY_AGAIN);
    expect(rooms.state(host.room.code).store.has(`round:${utcDay()}`)).toBe(false);
    expect((await post(`/api/rooms/${host.room.code}/guess`, { token: host.token, word: "vent" })).status).toBe(503);

    lrclibUp();
    const again = await connect(host);
    expect(await songIdOf(again)).toBe(pickDailyEntry().id);
  });

  // Any other failure used to be swallowed: no log, no close, and the member
  // sat in the room with no round until they happened to reconnect.
  it("logs any other failure and has the member's connection try again", async () => {
    lrclibUp();
    const host = await createRoom("Camille");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const secret = env.STATE_SECRET;
    env.STATE_SECRET = "";
    try {
      const socket = await connect(host);
      expect(socket.closed?.code).toBe(ROOM_CLOSE_TRY_AGAIN);
      expect(error).toHaveBeenCalled();
    } finally {
      env.STATE_SECRET = secret;
      error.mockRestore();
    }
  });

  it("replaces a round left pinned to the stand-in with the day's song, from scratch", async () => {
    lrclibUp();
    const host = await createRoom("Camille");
    rooms.state(host.room.code).store.set(`round:${utcDay()}`, {
      songId: "le-refuge-de-novembre",
      day: utcDay(),
      guesses: [],
    });

    const socket = await connect(host);

    expect(await songIdOf(socket)).toBe(pickDailyEntry().id);
    expect(rooms.state(host.room.code).store.get(`round:${utcDay()}`)).toMatchObject({ songId: pickDailyEntry().id });
  });
});

describe("a room's hints", () => {
  async function revealIn(entry: RoomEntry, hint: unknown): Promise<Response> {
    return post(`/api/rooms/${entry.room.code}/hint`, { token: entry.token, hint });
  }

  /** `count` guesses nobody would find, from `entry`: every one counts towards the group's next hint. */
  async function missIn(entry: RoomEntry, count: number, from = 0): Promise<void> {
    for (let index = from; index < from + count; index += 1) await guessIn(entry, KNOWN_MISSES[index]);
  }

  it("unlock on the group's guesses, whoever made them", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await missIn(host, 25);
    await missIn(guest, 24, 25);
    expect((await revealIn(guest, "era")).status).toBe(409);

    const last = await guessIn(host, KNOWN_MISSES[49]);
    expect(last.round.hints).toEqual({ tried: 50, used: [], values: {} });
    expect((await revealIn(guest, "era")).status).toBe(200);
  });

  it("are revealed for everyone, with who picked each, and announced to the others", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    await missIn(host, 50);

    const response = await revealIn(guest, "style");
    expect(response.status).toBe(200);
    const answer = parseRoomRoundAnswer(await response.json());
    expect(answer?.round.hints).toEqual({ tried: 50, used: ["style"], values: { style: "Chanson" } });
    expect(answer?.hints?.map((hint) => [hint.id, hint.by.name])).toEqual([["style", "Léo"]]);

    const heard = hostSocket.lastRound();
    expect(heard.latestHint).toBe("style");
    expect(heard.round.hints?.values).toEqual({ style: "Chanson" });
    // Kept by the room: a member connecting later gets it, from a fresh object.
    expect((await connect(host)).lastRound().hints?.map((hint) => hint.id)).toEqual(["style"]);
  });

  it("allow one per threshold for the whole room, and refuse a stranger like a guess does", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await missIn(host, 50);
    expect((await revealIn(host, "era")).status).toBe(200);
    expect((await revealIn(guest, "style")).status).toBe(409);
    // Picked twice: the round as it stands, nothing used up.
    expect((await revealIn(guest, "era")).status).toBe(200);

    const wrong = await post(`/api/rooms/${host.room.code}/hint`, { token: "0".repeat(32), hint: "era" });
    const guess = await post(`/api/rooms/${host.room.code}/guess`, { token: "0".repeat(32), word: "x" });
    expect(wrong.status).toBe(404);
    expect(await wrong.json()).toEqual(await guess.json());
  });

  it("stay revealed for a member who keeps looking alone, and show in full once won", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await missIn(host, 50);
    await revealIn(guest, "era");
    await winTogether(host, guest);

    const won = (await connect(guest)).lastRound().round;
    expect(won.hints?.values).toEqual({ era: "Années 90", artistType: "Une artiste française", style: "Chanson" });
    // Still one per threshold: the next comes at 100 guesses.
    expect((await revealIn(host, "style")).status).toBe(409);

    const view = (await (await alone(host)).json()) as RoundView;
    expect(view.hints).toEqual({ tried: 54, used: ["era"], values: { era: "Années 90" } });
  });

  it("can still be revealed, for the group, by a member the answer is hidden from, never by one who knows it", async () => {
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    await missIn(host, 46);
    await winTogether(host, guest);
    expect((await revealIn(guest, "era")).status).toBe(409);

    const response = await revealIn(host, "era");

    expect(response.status).toBe(200);
    const answer = parseRoomRoundAnswer(await response.json());
    expect(answer?.veiled).toBe(true);
    expect(answer?.round.hints).toEqual({ tried: 50, used: ["era"], values: { era: "Années 90" } });
    expect(answer?.hints?.map((hint) => [hint.id, hint.by.name])).toEqual([["era", "Camille"]]);
    expect(JSON.stringify(answer) + hostSocket.sent.join("")).not.toContain("novembre");
    expect((await connect(guest)).lastRound().hints?.map((hint) => hint.id)).toEqual(["era"]);
  });
});

describe("a room's extract hint", () => {
  async function revealIn(entry: RoomEntry, hint: unknown): Promise<Response> {
    return post(`/api/rooms/${entry.room.code}/hint`, { token: entry.token, hint });
  }

  /** The stand-in song given a Deezer track, as the scheduled run would have kept one. */
  function withTrack(): void {
    const store = new Map([[`media:${DEV_STANDIN_SONG_ID}`, JSON.stringify({ deezer: { trackId: 42, albumId: 7 } })]]);
    env.SONGS = {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
    };
  }

  async function missIn(entry: RoomEntry, count: number): Promise<void> {
    for (let index = 0; index < count; index += 1) await guessIn(entry, KNOWN_MISSES[index]);
  }

  it("unlocks at the group's 250th guess, for everyone, named apart from the three", async () => {
    withTrack();
    const host = await createRoom("Camille");
    const hostSocket = await connect(host);
    const guest = await joinRoom(host.room.code, "Léo");
    await missIn(host, 249);
    expect((await revealIn(guest, "audio")).status).toBe(409);
    await guessIn(guest, KNOWN_MISSES[249]);

    const response = await revealIn(guest, "audio");
    expect(response.status).toBe(200);
    const answer = parseRoomRoundAnswer(await response.json());
    expect(answer?.round.hints).toMatchObject({ tried: 250, used: [] });
    expect(typeof answer?.round.hints?.audio).toBe("string");
    expect(answer?.hints?.map((hint) => [hint.id, hint.by.name])).toEqual([["audio", "Léo"]]);
    expect(hostSocket.lastRound().latestHint).toBe("audio");
    expect(hostSocket.lastRound().round.hints?.audio).toBe(answer?.round.hints?.audio);
    // The three's thresholds are all still there to pick.
    expect((await revealIn(host, "era")).status).toBe(200);
  });

  it("spends nothing on a song Deezer has no track of", async () => {
    const host = await createRoom("Camille");
    await missIn(host, 250);
    const response = await revealIn(host, "audio");
    expect(response.status).toBe(404);
    expect(((await response.json()) as { code?: string }).code).toBe("NO_HINT_AUDIO");
    expect((await connect(host)).lastRound().hints).toBeUndefined();
  });
});

describe("a room's statistics", () => {
  type Point = Parameters<EventsDataset["writeDataPoint"]>[0];
  let points: Point[];

  beforeEach(() => {
    points = [];
    env.EVENTS = { writeDataPoint: (point) => points.push(point) };
  });

  const of = (event: string) => points.filter((point) => point.blobs?.[0] === event);

  it("count a room created and joined, with how many members it then has, and never a pseudo", async () => {
    const host = await createRoom("Camille");
    await joinRoom(host.room.code, "Léo");
    await joinRoom(host.room.code, "Inès");

    expect(of("room").map((point) => [point.blobs?.[1], point.doubles?.[0]])).toEqual([
      ["create", 1],
      ["join", 2],
      ["join", 3],
    ]);
    expect(JSON.stringify(points)).not.toMatch(/Camille|Léo|Inès|ABCDEFGHJKMNPQRSTUVWXYZ/);
    expect(JSON.stringify(points)).not.toContain(host.room.code);
  });

  it("count the room's win once, with every guess the group made", async () => {
    const host = await createRoom("Camille");
    const guest = await joinRoom(host.room.code, "Léo");
    await guessIn(host, "xylophone");
    await winTogether(host, guest);
    await guessIn(guest, "encore");
    // Camille finding the winning word on her own since is no second win of the room's.
    await guessIn(host, "novembre");

    const wins = of("win");
    expect(wins).toHaveLength(1);
    expect(wins[0].blobs?.slice(1, 4)).toEqual(["room", "today", utcDay()]);
    expect(wins[0].doubles).toEqual([5, 0]);
    // A solo round's first guess is counted as a start; a room's are not.
    expect(of("start")).toEqual([]);
  });
});
