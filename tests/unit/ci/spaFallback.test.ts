import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../../..");

/**
 * A day of the archives has an address of its own (/archives/2026-09-26,
 * src/routes.ts) that no file answers to (the rules', the archives' and the
 * legal notice's, /comment-jouer, /archives and /mentions-legales, are
 * answered by the pages the build emits for them, scripts/lib/rulesPage.ts
 * and scripts/lib/unlistedPages.ts). Cloudflare Pages serves the root
 * index.html for any such path, its SPA fallback, as long as the site has no
 * 404.html; and a _redirects rewrite to /index.html would be redirected to /
 * by Pages' pretty URLs, losing the address. So: neither. A day of the
 * archives is rewritten to a directory's index.html instead, like invite
 * links (scripts/lib/unlistedPages.ts, ARCHIVE_DAY_PAGE), which keeps it.
 */
describe("the game's page addresses on Pages", () => {
  it("are answered by the app, the site having no 404 page", () => {
    expect(existsSync(join(root, "public/404.html"))).toBe(false);
    expect(existsSync(join(root, "404.html"))).toBe(false);
  });

  it("are left to that fallback by _redirects", () => {
    const rules = readFileSync(join(root, "public/_redirects"), "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    const pages = ["/archives", "/comment-jouer", "/jouer-a-plusieurs", "/mentions-legales", "/*"];
    const others = rules.filter((rule) => rule.split(/\s+/)[0] !== "/archives/:day");
    expect(others.some((rule) => pages.some((page) => rule.startsWith(page)))).toBe(false);
    for (const rule of rules) expect(rule.split(/\s+/)[1]).not.toMatch(/\.html$|^\/$/);
  });
});
