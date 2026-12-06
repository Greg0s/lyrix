// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markTourSeen } from "../../../src/tourStorage";
import type { GuessResult, RoundView } from "../../../src/game/types";
import { ApiError } from "../../../src/api/base";
import { flushSavedRound, loadArchive, loadSavedDay, saveRound } from "../../../src/roundStorage";

/**
 * The archives (the last 30 days), as the player goes through them: the
 * header's button, the collection, a day played, won, and the way on. Mounted
 * under StrictMode, as in development: its double mount once left the game
 * stuck on "Chargement de la partie…".
 */

const fetchRound = vi.hoisted(() => vi.fn());
const resumeRound = vi.hoisted(() => vi.fn());
const submitGuess = vi.hoisted(() => vi.fn());
vi.mock("../../../src/api/client", () => ({ fetchRound, resumeRound, submitGuess }));

const { GameScreen } = await import("../../../src/components/GameScreen");
const { SONG_RETRY_DELAYS_MS, SONG_UNAVAILABLE_MESSAGE } = await import("../../../src/hooks/roundLoading");
const { ARCHIVES, HOME_TITLE, routeTitle } = await import("../../../src/routes");

const NOW = new Date("2026-10-20T10:00:00Z");
const TODAY = "2026-10-20";
const DAY = "2026-10-15";

function tokens(text: string, revealed = false) {
  return text.split(" ").flatMap((word, index) => {
    const token = { text: revealed ? word : "_".repeat(word.length), isWord: true, revealed };
    return index === 0 ? [token] : [{ text: " ", isWord: false, revealed: true }, token];
  });
}

function round(day: string, state = `state-${day}`): RoundView {
  return {
    state,
    day,
    title: { tokens: tokens("Le refuge de novembre") },
    sections: [{ label: "Couplet 1", lines: [{ tokens: tokens("Le vent referme la porte du jardin") }] }],
    victory: false,
  };
}

function answer(day: string, key: string, found: boolean, state = `${day}-${key}`): GuessResult {
  return { ...round(day, state), found, key, score: found ? 100 : 12, near: [] };
}

function won(day: string, key: string): GuessResult {
  return {
    ...answer(day, key, true, `${day}-won`),
    title: { tokens: tokens("Le refuge de novembre", true) },
    victory: true,
    artist: "Anaïs Verger",
  };
}

async function mount(path = "/"): Promise<void> {
  window.history.replaceState(null, "", path);
  await act(async () => {
    render(
      <StrictMode>
        <GameScreen />
      </StrictMode>
    );
  });
}

async function propose(word: string): Promise<void> {
  const input = await screen.findByPlaceholderText("Propose un mot…");
  fireEvent.change(input, { target: { value: word } });
  await act(async () => {
    fireEvent.submit(input);
  });
}

async function openArchives(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Archives" }));
  });
  await screen.findByRole("heading", { name: "Les 30 derniers jours" });
}

function cover(name: RegExp): HTMLElement {
  return screen.getByRole("link", { name });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  window.localStorage.clear();
  // A first visit's guided tour is productTour.test.tsx's: here, the player has seen it.
  markTourSeen();
  // Like fetch: a request aborted before its answer arrives rejects.
  fetchRound.mockReset().mockImplementation(async (signal?: AbortSignal, day?: string) => {
    await Promise.resolve();
    if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    return round(day ?? TODAY);
  });
  resumeRound.mockReset();
  submitGuess.mockReset();
});

afterEach(() => {
  flushSavedRound();
  cleanup();
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

describe("today's song, under StrictMode", () => {
  it("loads instead of staying on the loading screen", async () => {
    await mount();
    expect(await screen.findByPlaceholderText("Propose un mot…")).toBeTruthy();
    expect(fetchRound).toHaveBeenCalled();
    expect(screen.queryByText("Chargement de la partie…")).toBeNull();
  });
});

describe("the archives screen", () => {
  it("opens from the header, at its own address, and goes back to today's song", async () => {
    await mount();
    await screen.findByPlaceholderText("Propose un mot…");
    await openArchives();
    expect(window.location.pathname).toBe("/archives");
    expect(screen.getByRole("button", { name: "Archives" }).getAttribute("aria-current")).toBe("page");

    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "Chanson du jour" }));
    });
    expect(window.location.pathname).toBe("/");
    expect(await screen.findByPlaceholderText("Propose un mot…")).toBeTruthy();
  });

  it("names the screen in the tab's title, and today's song once back", async () => {
    await mount();
    await screen.findByPlaceholderText("Propose un mot…");
    expect(document.title).toBe(HOME_TITLE);
    await openArchives();
    expect(document.title).toBe(routeTitle(ARCHIVES));
    await act(async () => {
      fireEvent.click(cover(/^Jeudi 15 octobre/));
    });
    expect(document.title).toBe("Chanson du jeudi 15 octobre - Lyrix");
    await act(async () => {
      fireEvent.click(screen.getByRole("link", { name: "Lyrix, chanson du jour" }));
    });
    expect(document.title).toBe(HOME_TITLE);
  });

  it("holds the last 30 days, the ones before the first song unavailable", async () => {
    await mount("/archives");
    const list = await screen.findByRole("list");
    expect(within(list).getAllByRole("listitem")).toHaveLength(30);
    // 2026-10-01 to 2026-10-20: the game's first 20 days.
    expect(screen.getByText("0 chanson trouvée sur 20")).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Mercredi 30 septembre : pas de chanson/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^Mercredi 30 septembre/ })).toBeNull();
    expect(cover(/^Jeudi 1er octobre : à découvrir/)).toBeTruthy();
  });

  it("shows nothing of a song the player hasn't played", async () => {
    await mount("/archives");
    await screen.findByRole("list");
    expect(cover(/^Jeudi 15 octobre : à découvrir$/).textContent).not.toMatch(/refuge|xxx/);
    expect(fetchRound).not.toHaveBeenCalledWith(expect.anything(), DAY);
  });

  it("follows Back to the screen before", async () => {
    await mount();
    await screen.findByPlaceholderText("Propose un mot…");
    await openArchives();
    await act(async () => {
      fireEvent.click(cover(/^Jeudi 15 octobre/));
    });
    await screen.findByText("Jeudi 15 octobre");

    await act(async () => {
      window.history.back();
      await new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
    });
    expect(await screen.findByRole("heading", { name: "Les 30 derniers jours" })).toBeTruthy();
  });

  // Regression: closing went back to the screen before (here a day of the
  // archives); the header's button always goes to today's song.
  it("closes from the header's button to today's song, even from a day of the archives, and Back reopens it", async () => {
    await mount(`/archives/${DAY}`);
    await screen.findByText("Jeudi 15 octobre");
    await openArchives();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Archives" }));
    });
    expect(window.location.pathname).toBe("/");
    expect(await screen.findByPlaceholderText("Propose un mot…")).toBeTruthy();
    expect(screen.queryByText("Jeudi 15 octobre")).toBeNull();

    await act(async () => {
      const popped = new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
      window.history.back();
      await popped;
    });
    expect(window.location.pathname).toBe("/archives");
    expect(await screen.findByRole("heading", { name: "Les 30 derniers jours" })).toBeTruthy();
  });

  it("closes to today's song when the player landed on it from a link", async () => {
    await mount("/archives");
    await screen.findByRole("heading", { name: "Les 30 derniers jours" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Archives" }));
    });
    expect(window.location.pathname).toBe("/");
    expect(await screen.findByPlaceholderText("Propose un mot…")).toBeTruthy();
  });

  it("turns an address it doesn't serve into the archives", async () => {
    await mount("/archives/2026-09-30");
    expect(await screen.findByRole("heading", { name: "Les 30 derniers jours" })).toBeTruthy();
    expect(window.location.pathname).toBe("/archives");
  });
});

describe("the header's logo", () => {
  async function clickLogo(): Promise<void> {
    const logo = screen.getByRole("link", { name: "Lyrix, chanson du jour" });
    expect(logo.getAttribute("href")).toBe("/");
    await act(async () => {
      fireEvent.click(logo);
    });
  }

  it("goes from the archives screen to today's song", async () => {
    await mount("/archives");
    await screen.findByRole("heading", { name: "Les 30 derniers jours" });
    await clickLogo();
    expect(window.location.pathname).toBe("/");
    expect(await screen.findByPlaceholderText("Propose un mot…")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Les 30 derniers jours" })).toBeNull();
  });

  it("goes from a day of the archives to today's song", async () => {
    await mount(`/archives/${DAY}`);
    await screen.findByText("Jeudi 15 octobre");
    await clickLogo();
    expect(window.location.pathname).toBe("/");
    await screen.findByPlaceholderText("Propose un mot…");
    expect(screen.queryByText("Jeudi 15 octobre")).toBeNull();
    expect(fetchRound).toHaveBeenLastCalledWith(expect.anything(), undefined);
  });
});

describe("a day of the archives", () => {
  it("is played on its own round, alone, under a bar naming the day", async () => {
    await mount(`/archives/${DAY}`);
    await screen.findByPlaceholderText("Propose un mot…");
    expect(fetchRound).toHaveBeenCalledWith(expect.anything(), DAY);
    expect(screen.getByText("Jeudi 15 octobre")).toBeTruthy();
    expect(screen.getByText("Archives · il y a 5 jours")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Jour suivant : Vendredi 16 octobre" })).toBeTruthy();
    expect(screen.queryByText("Chercher à plusieurs")).toBeNull();
  });

  it("joins the archives once a word is tried on it, and not before", async () => {
    await mount(`/archives/${DAY}`);
    await screen.findByPlaceholderText("Propose un mot…");
    flushSavedRound();
    expect(loadArchive()[DAY]).toBeUndefined();

    submitGuess.mockResolvedValueOnce(answer(DAY, "vent", true));
    await propose("vent");
    flushSavedRound();
    expect(loadSavedDay(DAY)?.state).toBe(`${DAY}-vent`);
    expect(loadArchive()[DAY]).toMatchObject({ tries: 1, victory: false });

    await openArchives();
    expect(cover(/^Jeudi 15 octobre : en cours/)).toBeTruthy();
  });

  it("resumes from its saved state, without starting it afresh", async () => {
    saveRound(answer(DAY, "vent", true, "saved-state"), [{ key: "vent", display: "vent", found: true, score: 100, near: [] }]);
    resumeRound.mockResolvedValue(round(DAY, "resumed-state"));
    await mount(`/archives/${DAY}`);
    await screen.findByPlaceholderText("Propose un mot…");
    expect(resumeRound).toHaveBeenCalledWith(["saved-state"], DAY, expect.anything());
    expect(fetchRound).not.toHaveBeenCalledWith(expect.anything(), DAY);
    expect(screen.getByText("vent", { selector: ".lyrix-chip" })).toBeTruthy();
  });

  it("starts afresh when its saved state no longer opens", async () => {
    saveRound(answer(DAY, "vent", true, "stale-state"), []);
    resumeRound.mockRejectedValue(new Error("invalid or expired round state"));
    await mount(`/archives/${DAY}`);
    await screen.findByPlaceholderText("Propose un mot…");
    expect(fetchRound).toHaveBeenCalledWith(expect.anything(), DAY);
  });

  // Starting afresh there would have overwritten the day's progress with the
  // next guess: a state the Worker couldn't be asked about isn't a stale one.
  it("offers to try again, its progress kept, when the Worker takes too long to resume it", async () => {
    saveRound(answer(DAY, "vent", true, "saved-state"), [{ key: "vent", display: "vent", found: true, score: 100, near: [] }]);
    resumeRound.mockRejectedValue(new DOMException("request timed out", "TimeoutError"));
    await mount(`/archives/${DAY}`);

    await screen.findByText("Impossible de charger la partie.");
    expect(fetchRound).not.toHaveBeenCalledWith(expect.anything(), DAY);

    resumeRound.mockResolvedValue(round(DAY, "resumed-state"));
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await screen.findByPlaceholderText("Propose un mot…");
    expect(resumeRound).toHaveBeenLastCalledWith(["saved-state"], DAY, expect.anything());
    expect(screen.getByText("vent", { selector: ".lyrix-chip" })).toBeTruthy();
  });

  // 2026-10-18: LRCLIB was down, the Worker refused the saved state as
  // invalid, and the day was started afresh: "not started" where the
  // archives said "found". Now a 503, tried again by itself.
  it("keeps its progress and tries again by itself while its song is unavailable", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: NOW });
    saveRound(answer(DAY, "vent", true, "saved-state"), [{ key: "vent", display: "vent", found: true, score: 100, near: [] }]);
    resumeRound.mockRejectedValue(new ApiError("the song is unavailable, try again", 503));
    await mount(`/archives/${DAY}`);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByText(SONG_UNAVAILABLE_MESSAGE)).toBeTruthy();
    expect(fetchRound).not.toHaveBeenCalledWith(expect.anything(), DAY);

    resumeRound.mockResolvedValue(round(DAY, "resumed-state"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SONG_RETRY_DELAYS_MS[0]);
    });
    expect(screen.getByPlaceholderText("Propose un mot…")).toBeTruthy();
    expect(resumeRound).toHaveBeenLastCalledWith(["saved-state"], DAY, expect.anything());
    expect(screen.getByText("vent", { selector: ".lyrix-chip" })).toBeTruthy();
  });

  it("once won, says when it was and offers the next day still to find", async () => {
    await mount(`/archives/${DAY}`);
    submitGuess.mockResolvedValueOnce(won(DAY, "novembre"));
    await propose("novembre");

    expect(screen.getByText("Chanson du jeudi 15 octobre, trouvée en 1 essai.")).toBeTruthy();
    expect(screen.queryByText(/Prochaine chanson dans/)).toBeNull();
    expect(screen.getByText("Lundi 19 octobre")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Jouer la chanson du lundi 19 octobre" }));
    });
    expect(window.location.pathname).toBe("/archives/2026-10-19");
    await screen.findByText("Lundi 19 octobre");
    expect(fetchRound).toHaveBeenCalledWith(expect.anything(), "2026-10-19");
  });

  it("is a cover with its title once won", async () => {
    await mount(`/archives/${DAY}`);
    submitGuess.mockResolvedValueOnce(won(DAY, "novembre"));
    await propose("novembre");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Toutes les archives" }));
    });
    expect(cover(/^Jeudi 15 octobre : Le refuge de novembre, Anaïs Verger, trouvée en 1 essai$/)).toBeTruthy();
    expect(screen.getByText("Le refuge de novembre")).toBeTruthy();
  });
});

describe("a device whose clock runs ahead of the Worker's", () => {
  // At the countdown's end, "Jouer" reloads the page a second early: the
  // device is on the next day, the Worker still on the one just won.
  const AHEAD = new Date("2026-10-21T00:00:01Z");

  it("resumes the day the Worker serves instead of overwriting its victory", async () => {
    saveRound(won(TODAY, "novembre"), [{ key: "novembre", display: "novembre", found: true, score: 100, near: [] }]);
    flushSavedRound();
    vi.setSystemTime(AHEAD);
    fetchRound.mockImplementation(async () => round(TODAY));
    resumeRound.mockResolvedValue(won(TODAY, "novembre"));

    await mount();
    await screen.findByText("novembre", { selector: ".lyrix-chip" });
    flushSavedRound();

    expect(resumeRound).toHaveBeenCalledWith([`${TODAY}-won`], TODAY, expect.anything());
    expect(loadSavedDay(TODAY, window.localStorage, AHEAD)?.state).toBe(`${TODAY}-won`);
    expect(loadArchive(window.localStorage, AHEAD)[TODAY]).toMatchObject({ victory: true, tries: 1 });
  });
});

describe("today's victory", () => {
  it("points to the days of the archives still to find", async () => {
    await mount();
    submitGuess.mockResolvedValueOnce(won(TODAY, "novembre"));
    await propose("novembre");
    // Every past day of the window that had a song: 2026-10-01 to 2026-10-19.
    expect(screen.getByText("En attendant, 19 chansons des 30 derniers jours t'attendent.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Voir les archives" }));
    });
    expect(window.location.pathname).toBe("/archives");
    expect(cover(/^Chanson du jour, trouvée : Le refuge de novembre/)).toBeTruthy();
  });
});

// A tab left open on today's song went on with it past midnight, saying
// nothing: only a winner had the countdown's "Jouer".
describe("a tab left open past midnight", () => {
  const notice = () => screen.queryByRole("region", { name: "Nouvelle chanson" });

  async function nextDay(at: string): Promise<void> {
    vi.setSystemTime(new Date(at));
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }

  it("says the day's song changed once it has, and offers the new one", async () => {
    await mount();
    await screen.findByPlaceholderText("Propose un mot…");
    expect(notice()).toBeNull();

    // Midnight on the device, but the Worker's clock may lag: not yet.
    await nextDay("2026-10-21T00:00:30Z");
    expect(notice()).toBeNull();

    await nextDay("2026-10-21T00:05:00Z");
    expect(notice()).not.toBeNull();
    expect(screen.getByRole("button", { name: "Jouer la nouvelle" })).toBeTruthy();
  });

  it("leaves a won round to its countdown", async () => {
    await mount();
    submitGuess.mockResolvedValueOnce(won(TODAY, "novembre"));
    await propose("novembre");
    await nextDay("2026-10-21T00:05:00Z");
    expect(notice()).toBeNull();
  });

  it("never shows on a day of the archives", async () => {
    fetchRound.mockImplementation(async () => round(DAY));
    await mount(`/archives/${DAY}`);
    await nextDay("2026-10-21T00:05:00Z");
    expect(notice()).toBeNull();
  });
});

// Two tabs on the same day each saved their own round over the other's: the
// words found in one vanished from storage, the archives and the next visit.
describe("two tabs on the same day", () => {
  const chip = (word: string) => screen.queryByText(word, { selector: ".lyrix-chip" });
  const tried = (key: string, found: boolean) => ({ key, display: key, found, score: found ? 100 : 12, near: [] });

  /** The other tab saving its round, as this one hears it. */
  async function otherTabSaves(state: string, words: ReturnType<typeof tried>[]): Promise<void> {
    // This tab's own save first: the other tab's comes after it.
    flushSavedRound();
    saveRound(round(TODAY, state), words);
    flushSavedRound();
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: `lyrix:day:${TODAY}`, newValue: "{}" }));
    });
  }

  it("merges what the other tab found, and saves both", async () => {
    await mount();
    submitGuess.mockResolvedValueOnce(answer(TODAY, "vent", true));
    await propose("vent");
    resumeRound.mockResolvedValueOnce(round(TODAY, "merged"));

    await otherTabSaves("other", [tried("jardin", true), tried("orage", false)]);

    expect(resumeRound).toHaveBeenCalledWith([`${TODAY}-vent`, "other"], TODAY);
    await screen.findByText("jardin", { selector: ".lyrix-chip" });
    expect(chip("vent")).not.toBeNull();
    expect(chip("orage")).not.toBeNull();
    flushSavedRound();
    const saved = loadSavedDay(TODAY);
    expect(saved?.state).toBe("merged");
    expect(saved?.triedWords.map((word) => word.key).sort()).toEqual(["jardin", "orage", "vent"]);
  });

  it("writes its own round back over one missing its words, without asking the Worker", async () => {
    await mount();
    submitGuess.mockResolvedValueOnce(answer(TODAY, "vent", true));
    await propose("vent");
    flushSavedRound();

    await otherTabSaves("other", []);
    flushSavedRound();

    expect(resumeRound).not.toHaveBeenCalled();
    expect(loadSavedDay(TODAY)?.state).toBe(`${TODAY}-vent`);
  });

  it("stops once both hold the same words", async () => {
    await mount();
    submitGuess.mockResolvedValueOnce(answer(TODAY, "vent", true));
    await propose("vent");
    flushSavedRound();

    await otherTabSaves("other", [tried("vent", true)]);
    flushSavedRound();

    expect(resumeRound).not.toHaveBeenCalled();
    expect(loadSavedDay(TODAY)?.state).toBe("other");
  });
});
