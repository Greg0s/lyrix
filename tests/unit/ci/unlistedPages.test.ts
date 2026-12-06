import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { ARCHIVE_DAY_PAGE, archiveDayPageHtml, NOINDEX, UNLISTED_PAGES, unlistedPageFile, unlistedPageHeading, unlistedPageHtml, unlistedPageUrl } from "../../../scripts/lib/unlistedPages";
import { ARCHIVES, LEGAL, ROOM, routePath, routeTitle } from "../../../src/routes";

/**
 * The legal notice's and the archives' pages: index.html under their own
 * title, description and canonical link, kept out of search results. Served
 * as index.html itself, they were copies of the home page to Google, and the
 * legal notice came first on a search for "Lyrix jeu" (docs/LEARNINGS.md,
 * 2026-11-13).
 */

const SITE = "https://lyrix.mintymoon.app/";

const root = new URL("../../../", import.meta.url);
const indexHtml = readFileSync(new URL("index.html", root), "utf8");

function meta(page: string, key: string): string | undefined {
  return new RegExp(`<meta\\s+(?:name|property)="${key}"\\s+content="([^"]*)"`, "s").exec(page)?.[1];
}

describe("the pages kept out of search results", () => {
  it("are the legal notice, the archives and the room's page", () => {
    expect(UNLISTED_PAGES.map((page) => page.route)).toEqual([LEGAL, ARCHIVES, ROOM]);
    expect(UNLISTED_PAGES.map(unlistedPageFile)).toEqual(["mentions-legales.html", "archives.html", "jouer-a-plusieurs.html"]);
  });

  for (const page of UNLISTED_PAGES) {
    const path = routePath(page.route);
    const html = unlistedPageHtml(indexHtml, page);

    describe(path, () => {
      it("is canonical at its own address, never the home page's", () => {
        expect(unlistedPageUrl(page)).toBe(`${SITE}${path.slice(1)}`);
        expect(html.match(/<link rel="canonical"[^>]*>/g)).toEqual([`<link rel="canonical" href="${unlistedPageUrl(page)}" />`]);
        expect(meta(html, "og:url")).toBe(unlistedPageUrl(page));
      });

      it("asks search engines to leave it out, and to follow its links", () => {
        expect(meta(html, "robots")).toBe(NOINDEX);
        expect(NOINDEX).toBe("noindex, follow");
      });

      it("is titled as the tab names it once the app runs, and described as itself", () => {
        expect(html.match(/<title>[^<]*<\/title>/g)).toEqual([`<title>${routeTitle(page.route)}</title>`]);
        expect(meta(html, "og:title")).toBe(routeTitle(page.route));
        expect(meta(html, "description")).toBe(page.description);
        expect(meta(html, "og:description")).toBe(page.description);
        expect(page.description.length).toBeLessThanOrEqual(160);
      });

      it("says what it is before the app runs, without the home page's structured data", () => {
        expect(unlistedPageHeading(page)).not.toMatch(/Lyrix$/);
        expect(html).toContain(`<h1 class="lyrix-static-title">${unlistedPageHeading(page)}</h1>`);
        expect(html).toContain(page.lead);
        expect(html).not.toContain("application/ld+json");
        expect(html).toContain('<script type="module" src="/src/main.tsx"></script>');
      });
    });
  }

  it("leaves the home page listed", () => {
    expect(indexHtml).not.toContain('name="robots"');
    expect(indexHtml).toContain(`<link rel="canonical" href="${SITE}" />`);
  });

  // A day of the archives has no file of its own: the SPA fallback answers it
  // with index.html, so the noindex goes in a header.
  it("keeps a day of the archives out with a header", () => {
    const headers = readFileSync(new URL("public/_headers", root), "utf8");
    expect(headers).toMatch(/^\/archives\/\*\r?\n {2}X-Robots-Tag: noindex\r?$/m);
  });

  // Pages serves the same build at the project's pages.dev addresses: only the
  // real domain may be listed.
  it("keeps the project's pages.dev copies out with a header", () => {
    const headers = readFileSync(new URL("public/_headers", root), "utf8");
    expect(headers).toMatch(/^https:\/\/:project\.pages\.dev\/\*\r?\n {2}X-Robots-Tag: noindex\r?$/m);
    expect(headers).toMatch(/^https:\/\/:version\.:project\.pages\.dev\/\*\r?\n {2}X-Robots-Tag: noindex\r?$/m);
  });
});

// A day of the archives used to be the SPA fallback's index.html: noindex by
// header, yet canonical at the home page, which could carry the noindex over
// to it.
describe("a day of the archives", () => {
  const html = archiveDayPageHtml(indexHtml);

  it("is the archives' page: canonical at /archives, never the home page, and noindex", () => {
    expect(html.match(/<link rel="canonical"[^>]*>/g)).toEqual([`<link rel="canonical" href="${SITE}archives" />`]);
    expect(meta(html, "robots")).toBe(NOINDEX);
    expect(html).not.toContain("application/ld+json");
  });

  it("is what Cloudflare Pages answers every day's address with, keeping the address", () => {
    const rules = readFileSync(new URL("public/_redirects", root), "utf8")
      .split(/\r?\n/)
      .filter((line) => line.trim() && !line.startsWith("#"))
      .map((line) => line.trim().split(/\s+/));
    expect(rules).toContainEqual(["/archives/:day", ARCHIVE_DAY_PAGE.rewriteTo, "200"]);
    expect(ARCHIVE_DAY_PAGE.file).toBe(`${ARCHIVE_DAY_PAGE.rewriteTo.slice(1)}index.html`);
  });

  it("is emitted by the build, from the built index.html", async () => {
    const result = await build({ root: fileURLToPath(root), logLevel: "silent", build: { write: false } });
    if (Array.isArray(result) || !("output" in result)) throw new Error("expected a single, unwatched build");
    const files = new Map(result.output.map((file) => [file.fileName, file]));
    const built = files.get("index.html");
    const day = files.get(ARCHIVE_DAY_PAGE.file);
    if (built?.type !== "asset" || day?.type !== "asset") throw new Error("expected index.html and the day's page");
    expect(day.source).toBe(archiveDayPageHtml(String(built.source)));
    // Absolute paths, so the bundled app loads under /archives/<day>.
    expect(String(day.source)).toMatch(/<script type="module" crossorigin src="\/assets\/[^"]+\.js">/);
  }, 60_000);
});
