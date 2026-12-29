import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { build } from "vite";
import { appChunkPreloadTags, type ChunkInfo } from "../../../scripts/lib/appChunkPreload";

/**
 * main.tsx is a small entry that asks for the day's round, then imports the
 * game (src/mount.tsx: React DOM and every component) as a chunk of its own.
 * In one bundle, the round was only asked for once all of it had been
 * downloaded and run; index.html preloads the game's chunk so it still
 * downloads alongside the entry.
 */

const root = new URL("../../../", import.meta.url);

const chunk = (fileName: string, facadeModuleId: string | null, isDynamicEntry: boolean, imports: string[] = []): ChunkInfo => ({
  fileName,
  facadeModuleId,
  isDynamicEntry,
  imports,
});

describe("the game chunk's preload", () => {
  it("names the chunk of src/mount.tsx, and what it imports that the entry doesn't load", () => {
    const chunks = [
      chunk("assets/index-1.js", "/repo/index.html", false, ["assets/runtime-1.js"]),
      chunk("assets/runtime-1.js", null, false),
      chunk("assets/mount-1.js", "C:\\repo\\src\\mount.tsx", true, ["assets/index-1.js", "assets/runtime-1.js", "assets/shared-1.js"]),
      chunk("assets/shared-1.js", null, false),
    ];
    const loaded = new Set(["assets/index-1.js", "assets/runtime-1.js"]);
    expect(appChunkPreloadTags(chunks, "/", loaded)).toEqual(
      ["/assets/mount-1.js", "/assets/shared-1.js"].map((href) => ({
        tag: "link",
        attrs: { rel: "modulepreload", crossorigin: true, href },
        injectTo: "head",
      }))
    );
  });

  it("fails the build when the game is no longer a chunk of its own", () => {
    expect(() => appChunkPreloadTags([chunk("assets/index-1.js", "/repo/index.html", false)], "/")).toThrow(/src\/mount\.tsx/);
  });

  it("is in the built index.html, and the entry holds neither React DOM nor the game", async () => {
    const result = await build({ root: fileURLToPath(root), logLevel: "silent", build: { write: false } });
    if (Array.isArray(result) || !("output" in result)) throw new Error("expected a single, unwatched build");
    const html = result.output.find((file) => file.fileName === "index.html");
    if (html?.type !== "asset") throw new Error("no index.html in the build");
    const entry = result.output.find((file) => file.type === "chunk" && file.isEntry);
    const game = result.output.find((file) => file.type === "chunk" && file.facadeModuleId?.endsWith("/src/mount.tsx"));
    if (entry?.type !== "chunk" || game?.type !== "chunk") throw new Error("no entry or game chunk in the build");

    expect(String(html.source)).toContain(`<link rel="modulepreload" crossorigin href="/${game.fileName}">`);
    const entryModules = Object.keys(entry.modules).map((id) => id.replace(/\\/g, "/"));
    expect(entryModules.filter((id) => /react-dom|\/src\/components\//.test(id))).toEqual([]);
    expect(entryModules.some((id) => id.endsWith("/src/roundPrefetch.ts"))).toBe(true);
  }, 60_000);
});
