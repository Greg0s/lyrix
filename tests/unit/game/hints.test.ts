import { describe, expect, it } from "vitest";
import {
  AUDIO_HINT,
  AUDIO_HINT_SECONDS,
  AUDIO_HINT_THRESHOLD,
  availableHints,
  canReveal,
  canRevealAudio,
  hintCardText,
  hintRows,
  HINT_THRESHOLDS,
  isHintChoice,
  isHintId,
  parseRoundHints,
  revealedHintCount,
  TOTAL_HINTS,
  unlockedHints,
  waitingHints,
} from "../../../src/game/hints";
import type { RoundHints } from "../../../src/game/types";

const solo = { victory: false, group: false };

function hints(tried: number, used: RoundHints["used"] = [], values: RoundHints["values"] = {}): RoundHints {
  return { tried, used, values };
}

describe("unlocking hints", () => {
  it("allows one more hint at each threshold", () => {
    expect(HINT_THRESHOLDS).toEqual([50, 100, 150]);
    expect([0, 49, 50, 99, 100, 149, 150, 200].map(unlockedHints)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });

  it("counts the hints left to pick, whichever were picked", () => {
    expect(availableHints(hints(50))).toBe(1);
    expect(availableHints(hints(50, ["style"]))).toBe(0);
    expect(availableHints(hints(110))).toBe(2);
    expect(canReveal(hints(110, ["style"]), "era")).toBe(true);
    expect(canReveal(hints(110, ["style"]), "style")).toBe(false);
    expect(canReveal(hints(49), "era")).toBe(false);
  });
});

describe("parseRoundHints", () => {
  it("keeps well-formed hints and only their known text", () => {
    expect(parseRoundHints({ tried: 3, used: ["era"], values: { era: "Années 80", other: "x", style: 4 } })).toEqual(
      hints(3, ["era"], { era: "Années 80" })
    );
  });

  it("refuses anything else", () => {
    for (const value of [null, {}, { tried: -1, used: [], values: {} }, { tried: 1.5, used: [], values: {} }]) {
      expect(parseRoundHints(value)).toBeNull();
    }
    expect(parseRoundHints({ tried: 1, used: ["era", "era"], values: {} })).toBeNull();
    expect(parseRoundHints({ tried: 1, used: ["artist"], values: {} })).toBeNull();
  });
});

describe("the hints card", () => {
  it("shows every hint locked before the first threshold, with the rule and how far it is", () => {
    const text = hintCardText(hints(13), solo);
    expect(hintRows(hints(13), false).map((row) => row.kind)).toEqual(["locked", "locked", "locked", "locked"]);
    expect(text).toMatchObject({ badge: null, counter: "0 / 4", intro: null, proud: false });
    expect(text.meter).toEqual({ label: "Premier indice", from: 0, to: 50, now: 13 });
    expect(text.footer).toBe(
      "Un indice à 50, 100 et 150 essais : à chaque fois, tu choisis lequel. Puis l'extrait de la chanson à 250."
    );
  });

  it("offers the hints left once a threshold is reached, and says when the next ones come", () => {
    const first = hintCardText(hints(50), solo);
    expect(first).toMatchObject({ badge: "1 à choisir", intro: "Choisis l'indice à révéler.", meter: null });
    expect(first.footer).toBe("Les suivants à 100 puis 150 essais, l'extrait à 250 essais.");

    const second = hints(100, ["era"], { era: "Années 90" });
    expect(hintRows(second, false).map((row) => row.kind)).toEqual(["revealed", "choice", "choice", "locked"]);
    expect(hintCardText(second, solo)).toMatchObject({
      intro: "Choisis le deuxième indice.",
      footer: "Le suivant à 150 essais, l'extrait à 250 essais.",
    });

    const last = hints(150, ["era", "style"], { era: "Années 90", style: "Rock" });
    expect(hintCardText(last, solo)).toMatchObject({
      intro: "Il reste un dernier indice à révéler.",
      footer: "Puis l'extrait à 250 essais.",
    });
  });

  it("runs the meter from the last threshold to the next once a hint is taken", () => {
    const text = hintCardText(hints(77, ["era"], { era: "Années 90" }), solo);
    expect(text).toMatchObject({ badge: null, counter: "1 / 4", footer: null });
    expect(text.meter).toEqual({ label: "Prochain indice", from: 50, to: 100, now: 77 });
    expect(hintCardText(hints(110, ["era", "style"]), solo).meter?.label).toBe("Prochain indice");
  });

  it("keeps every row in place, a revealed value where its hint was", () => {
    expect(hintRows(hints(50, ["style"], { style: "Rock" }), false)).toEqual([
      { id: "era", label: "Époque", kind: "locked" },
      { id: "artistType", label: "Type d'artiste", kind: "locked" },
      { id: "style", label: "Style", kind: "revealed", value: "Rock" },
      { id: "audio", label: "Extrait", kind: "locked" },
    ]);
  });

  it("shows every hint once won, the unused ones marked, and how many helped", () => {
    const won = hints(80, ["era"], { era: "Années 90", artistType: "Un groupe français", style: "Rock" });
    expect(hintRows(won, true).map((row) => row.kind)).toEqual(["revealed", "unused", "unused", "unused"]);
    expect(hintCardText(won, { victory: true, group: false })).toMatchObject({ footer: "Trouvée avec 1 indice.", proud: false });
    expect(hintCardText(hints(12), { victory: true, group: false })).toMatchObject({ footer: "Trouvée sans indice !", proud: true });
  });

  it("speaks to the group in a room", () => {
    expect(hintCardText(hints(50), { victory: false, group: true })).toMatchObject({
      intro: "Pour tout le groupe : le premier qui choisit le révèle à tous.",
      footer: "Les suivants à 100 puis 150 essais, l'extrait à 250 essais du groupe.",
    });
    expect(hintCardText(hints(5), { victory: false, group: true }).footer).toBe(
      "Un indice à 50, 100 et 150 essais du groupe : à chaque fois, le groupe choisit lequel. Puis l'extrait de la chanson à 250."
    );
  });
});

describe("the extract hint", () => {
  const all = ["era", "artistType", "style"] as const;
  const values = { era: "Années 90", artistType: "Un groupe", style: "Rock" };

  it("unlocks on its own at 250 guesses, never as one of the three", () => {
    expect([AUDIO_HINT_THRESHOLD, AUDIO_HINT_SECONDS, TOTAL_HINTS]).toEqual([250, 5, 4]);
    expect(canRevealAudio({ tried: 249, audio: false })).toBe(false);
    expect(canRevealAudio({ tried: 250, audio: false })).toBe(true);
    expect(canRevealAudio({ tried: 300, audio: true })).toBe(false);
    // Not one of the three: no threshold of theirs is spent on it, nor it on theirs.
    expect(isHintId(AUDIO_HINT)).toBe(false);
    expect(isHintChoice(AUDIO_HINT)).toBe(true);
    expect(availableHints(hints(250))).toBe(3);
    expect(waitingHints(hints(250))).toBe(4);
    expect(waitingHints(hints(250), "missing")).toBe(3);
  });

  it("runs a meter to 250 once the three are taken, then offers the extract", () => {
    const taken = hintCardText(hints(180, [...all], values), solo);
    expect(taken).toMatchObject({ badge: null, counter: "3 / 4", footer: null });
    expect(taken.meter).toEqual({ label: "Extrait de la chanson", from: 150, to: 250, now: 180 });

    const ready = hints(250, [...all], values);
    expect(hintRows(ready, false).at(-1)).toEqual({ id: "audio", label: "Extrait", kind: "choice" });
    expect(hintCardText(ready, solo)).toMatchObject({ badge: "1 à choisir", intro: "Il reste l'extrait de la chanson, à écouter." });
    expect(hintCardText(hints(250), solo).badge).toBe("4 à choisir");
  });

  it("holds its token once revealed, and counts as a hint", () => {
    const heard: RoundHints = { ...hints(260, [...all], values), audio: "tok" };
    expect(hintRows(heard, false).at(-1)).toEqual({ id: "audio", label: "Extrait", kind: "revealed", audio: "tok" });
    expect(hintCardText(heard, solo)).toMatchObject({ counter: "4 / 4", footer: "Tous les indices sont révélés." });
    expect(hintCardText({ ...hints(260, ["era"], values), audio: "tok" }, { victory: true, group: false }).footer).toBe(
      "Trouvée avec 2 indices."
    );
    expect(revealedHintCount(heard)).toBe(4);
  });

  it("says so for a song without one, and offers nothing", () => {
    const ready = hints(250, [...all], values);
    expect(hintRows(ready, false, "missing").at(-1)?.kind).toBe("missing");
    expect(hintCardText(ready, { victory: false, group: false, extract: "missing" })).toMatchObject({
      badge: null,
      meter: null,
      footer: "Tous les indices sont révélés.",
    });
  });

  it("is never mentioned where it is hidden (the Android app), a teammate's reveal included", () => {
    const heard = { ...hints(260, ["era"], values), audio: "tok" };
    expect(hintRows(heard, false, "hidden").map((row) => row.id)).toEqual([...all]);
    expect(waitingHints(hints(250, [...all], values), "hidden")).toBe(0);
    expect(revealedHintCount(heard, "hidden")).toBe(1);
    for (const group of [false, true]) {
      for (const victory of [false, true]) {
        for (const round of [hints(5), hints(60), hints(60, ["era"], values), hints(180, [...all], values), heard]) {
          const text = hintCardText(round, { victory, group, extract: "hidden" });
          expect(JSON.stringify(text)).not.toMatch(/extrait|\b250\b/i);
          expect(text.counter).toMatch(/ \/ 3$/);
        }
      }
    }
    expect(hintCardText(hints(180, [...all], values), { victory: false, group: false, extract: "hidden" })).toMatchObject({
      badge: null,
      meter: null,
      footer: "Tous les indices sont révélés.",
    });
  });

  it("keeps its token through storage, and nothing else of it", () => {
    expect(parseRoundHints({ tried: 260, used: [], values: {}, audio: "tok" })).toEqual({ ...hints(260), audio: "tok" });
    expect(parseRoundHints({ tried: 260, used: [], values: {}, audio: 4 })).toEqual(hints(260));
  });
});
