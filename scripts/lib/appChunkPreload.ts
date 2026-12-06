import type { HtmlTagDescriptor, Plugin } from "vite";

/** The module main.tsx imports dynamically: React DOM and the whole game. */
export const APP_MODULE = "src/mount.tsx";

/** What appChunkPreloadTags needs to know of a chunk in the bundle. */
export interface ChunkInfo {
  fileName: string;
  facadeModuleId: string | null;
  isDynamicEntry: boolean;
  imports: readonly string[];
}

/**
 * The game's chunk (mount.tsx), asked for by index.html itself. main.tsx is a
 * small entry that sends the day's round request before loading the rest:
 * left to its dynamic import, that chunk, most of the page's script, was only
 * requested once the entry had downloaded and run, a round trip later on a
 * phone. A modulepreload starts both downloads together; the page still runs
 * the chunk only when main.tsx imports it.
 *
 * Also preloads what the chunk imports that the entry doesn't already load,
 * so nothing it needs waits for it to arrive.
 */
export function appChunkPreloadTags(
  chunks: readonly ChunkInfo[],
  base: string,
  alreadyLoaded: ReadonlySet<string> = new Set()
): HtmlTagDescriptor[] {
  const app = chunks.find(
    (chunk) => chunk.isDynamicEntry && chunk.facadeModuleId?.replace(/\\/g, "/").endsWith(`/${APP_MODULE}`)
  );
  if (!app) throw new Error(`appChunkPreload: no dynamically imported chunk for ${APP_MODULE} in the bundle`);
  const files = [app.fileName, ...app.imports.filter((file) => !alreadyLoaded.has(file))];
  return files.map((file) => ({
    tag: "link",
    attrs: { rel: "modulepreload", crossorigin: true, href: `${base}${file}` },
    injectTo: "head",
  }));
}

/** Adds the game chunk's modulepreload to the built index.html (see appChunkPreloadTags). */
export function appChunkPreloadPlugin(): Plugin {
  let base = "/";
  return {
    name: "lyrix:app-chunk-preload",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, context) {
        // The dev server serves modules one by one: there is no chunk to preload.
        if (!context.bundle || !context.chunk) return [];
        const chunks: ChunkInfo[] = [];
        for (const output of Object.values(context.bundle)) {
          if (output.type === "chunk") chunks.push(output);
        }
        const entry = context.chunk;
        return appChunkPreloadTags(chunks, base, new Set([entry.fileName, ...entry.imports]));
      },
    },
  };
}
