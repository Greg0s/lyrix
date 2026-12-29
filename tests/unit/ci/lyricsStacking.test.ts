import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Each hidden word is a positioned bar, so a song puts some 300 of them in one
 * stacking context unless its lines have their own. The browser then sorts and
 * repaints them all for one word found: measured on a phone's CPU (4x slower),
 * a found word took 505 ms of main thread, 263 ms with the lines isolated. The
 * page looks the same either way, so only this says it.
 */

const css = readFileSync(join(__dirname, "../../../src/styles/game.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

describe("the lyrics' stacking", () => {
  it.each([".lyrix-section", ".lyrix-lyric-line"])("%s is a stacking context of its own", (selector) => {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selectors]) =>
      selectors.split(",").some((one) => one.trim() === selector)
    );
    expect(rules.some(([, , body]) => /isolation:\s*isolate/.test(body))).toBe(true);
  });
});
