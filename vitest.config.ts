import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vitest/config";

/** Gives a .txt file the Worker imports as a string, as wrangler does (worker/src/lexicon.txt): Vite would give its address. */
function textModules(): Plugin {
  return {
    name: "lyrix:text-modules",
    enforce: "pre",
    load(id) {
      return id.endsWith(".txt") ? `export default ${JSON.stringify(readFileSync(id, "utf8"))};` : undefined;
    },
  };
}

export default defineConfig({
  plugins: [textModules()],
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.{ts,tsx}"],
  },
});
