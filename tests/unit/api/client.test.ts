import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, UnknownWordError } from "../../../src/api/base";
import { resumeRound, revealHint, submitGuess } from "../../../src/api/client";
import {
  createRoom,
  joinRoom,
  leaveRoom,
  moveRoom,
  revealRoomAnswer,
  revealRoomHint,
  submitRoomGuess,
} from "../../../src/api/rooms";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("submitGuess", () => {
  // Without the flag, the Worker answers with the whole round, as it does for
  // a tab still running a build from before deltas.
  it("asks for what the guess changed rather than the whole round", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await submitGuess("state-0", "pluie");

    const init = (fetchMock.mock.calls[0] as unknown[] | undefined)?.[1] as RequestInit | undefined;
    expect(JSON.parse(String(init?.body))).toEqual({ state: "state-0", word: "pluie", delta: true });
  });
});

describe("a word the Worker doesn't know", () => {
  const unknown = { error: "Mot « Azerty » inconnu.", code: "unknown-word", key: "azerty" };

  it("is an UnknownWordError carrying its key, solo and in a room alike", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(unknown), { status: 422 })));
    // The room's address is made from the page's, when no API origin is configured.
    vi.stubGlobal("window", { location: { origin: "http://localhost" } });

    const solo = await submitGuess("state-0", "Azerty").catch((error: unknown) => error);
    expect(solo).toBeInstanceOf(UnknownWordError);
    expect((solo as UnknownWordError).key).toBe("azerty");
    const room = await submitRoomGuess("ABC234", "t", "Azerty").catch((error: unknown) => error);
    expect(room).toBeInstanceOf(UnknownWordError);
  });

  it("is told apart from any other refusal", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "nope" }), { status: 422 })));

    const error = await submitGuess("state-0", "Azerty").catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(UnknownWordError);
    expect(error).toBeInstanceOf(ApiError);
  });
});

describe("every request to the Worker", () => {
  // The Worker is on another origin: a JSON content type, or any header of our
  // own, makes the browser ask permission first, a round trip the player waits
  // on and a request counted against the Worker's plan.
  it("is one the browser sends without a preflight", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 500 }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("window", { location: { origin: "http://localhost" } });

    leaveRoom("ABC234", "t");
    await Promise.allSettled([
      resumeRound(["state-0"], "2026-12-29"),
      revealHint("state-0", "era"),
      submitGuess("state-0", "pluie"),
      createRoom("Zoé"),
      joinRoom("ABC234", "Zoé"),
      submitRoomGuess("ABC234", "t", "pluie"),
      revealRoomHint("ABC234", "t", "era"),
      revealRoomAnswer("ABC234", "t", "2026-12-29"),
      moveRoom("ABC234", "t", "2026-12-29"),
    ]);

    const calls = fetchMock.mock.calls as unknown as [unknown, RequestInit][];
    expect(calls).toHaveLength(10);
    for (const [url, init] of calls) {
      const headers = [...new Headers(init.headers)];
      expect([String(url), headers]).toEqual([String(url), [["content-type", "text/plain;charset=UTF-8"]]]);
    }
  });
});
