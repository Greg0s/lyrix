import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LEXICON_FILE, lexiconKeys, lexiconText, parseExtraWords } from "../../../scripts/build-lexicon";

describe("the lexicon", () => {
  it("is embedded in the Worker in step with its sources (npm run lexicon:build)", () => {
    const written = readFileSync(LEXICON_FILE, "utf8").replace(/\r\n/g, "\n");
    expect(written === lexiconText()).toBe(true);
  });

  // As a string in a script, its 3.6 MB were compiled as code by every cold
  // isolate: some 30 ms before the Worker could answer its first request.
  it("reaches the Worker as a text module, never as a script", () => {
    expect(LEXICON_FILE).toMatch(/\.txt$/);
    const scripts = readdirSync("worker/src").filter((name) => name.endsWith(".ts"));
    expect(scripts.length).toBeGreaterThan(0);
    expect(scripts.filter((name) => statSync(join("worker/src", name)).size > 100_000)).toEqual([]);
  });

  it("reads the curated words one per line, comments and blank lines left out", () => {
    expect(parseExtraWords("# a comment\r\nmeuf\n\n  wesh  \n#kiffer\n")).toEqual(["meuf", "wesh"]);
  });

  it("holds every word normalized, each once, sorted as a binary search compares them", () => {
    const keys = lexiconKeys(["Été", "œuvre", "ete", "zèbre", "abricot"]);
    expect(keys).toEqual(["abricot", "ete", "oeuvre", "zebre"]);
  });

  it("knows each part of a word the lyrics split, and writes apostrophes plainly", () => {
    expect(lexiconKeys(["Aujourd’hui", "rendez-vous"])).toEqual(["aujourd", "aujourd'hui", "hui", "rendez", "rendez-vous", "vous"]);
  });
});
