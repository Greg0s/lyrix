import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SOCIAL_IMAGE } from "../../../scripts/lib/socialImage";

/**
 * Search-result and link-preview metadata: nothing in the app reads it, so a
 * typo in a URL or a JSON-LD block that no longer parses would only show up as
 * a bare link in a chat or a plain result in Google, long after deploying.
 */

const SITE = "https://lyrix.mintymoon.app/";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root));
const html = read("index.html").toString("utf8");

/** A `<meta>`'s content, by its `name` or `property`. */
function meta(key: string): string | undefined {
  const tag = new RegExp(`<meta\\s+(?:name|property)="${key}"\\s+content="([^"]*)"`, "s").exec(html);
  return tag?.[1];
}

interface JsonLdNode {
  "@type": string | string[];
  "@id"?: string;
  [key: string]: unknown;
}

function jsonLd(): JsonLdNode[] {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)];
  expect(blocks).toHaveLength(1);
  const data = JSON.parse(blocks[0][1]) as { "@context": string; "@graph": JsonLdNode[] };
  expect(data["@context"]).toBe("https://schema.org");
  return data["@graph"];
}

const nodeOfType = (type: string) =>
  jsonLd().find((node) => ([] as string[]).concat(node["@type"]).includes(type));

describe("rich snippets", () => {
  it("describes the page for search results", () => {
    expect(html).toMatch(/<title>Lyrix[^<]+<\/title>/);
    expect(meta("description")?.length).toBeGreaterThan(50);
    // Google cuts descriptions around 160 characters.
    expect(meta("description")?.length).toBeLessThanOrEqual(160);
    expect(html).toContain(`<link rel="canonical" href="${SITE}" />`);
  });

  it("gives link previews a title, a description and a large image", () => {
    expect(meta("og:url")).toBe(SITE);
    expect(meta("og:title")).toBeTruthy();
    expect(meta("og:description")).toBeTruthy();
    expect(meta("og:locale")).toBe("fr_FR");
    expect(meta("og:image")).toBe(`${SITE}${SOCIAL_IMAGE.file}`);
    expect(meta("og:image:width")).toBe(String(SOCIAL_IMAGE.width));
    expect(meta("og:image:height")).toBe(String(SOCIAL_IMAGE.height));
    expect(meta("og:image:alt")).toBeTruthy();
    expect(meta("twitter:card")).toBe("summary_large_image");
  });

  it("ships the preview image at the size index.html announces", () => {
    const png = read(`public/${SOCIAL_IMAGE.file}`);
    expect(png.subarray(1, 4).toString("ascii")).toBe("PNG");
    expect({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) }).toEqual({
      width: SOCIAL_IMAGE.width,
      height: SOCIAL_IMAGE.height,
    });
  });

  it("names the site in structured data", () => {
    const site = nodeOfType("WebSite");
    expect(site).toMatchObject({ name: "Lyrix", url: SITE, inLanguage: "fr" });
    // Google's site name: an alternative helps it settle on one rather than
    // fall back to the domain (docs/LEARNINGS.md, 2026-11-13).
    expect(site?.alternateName).toMatch(/^Lyrix\b/);
  });

  // Google rewrote "Lyrix - retrouve la chanson…" as "retrouve la chanson… -
  // Lyrix", lowercase and all: the title starts with the site's name, and what
  // follows it reads well on its own, from a capital.
  it("titles the home page with the site's name, then a capitalised phrase", () => {
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "";
    expect(title).toMatch(/^Lyrix – \p{Lu}/u);
    expect(title).toMatch(/\bjeu\b/);
    // Google shows about 60 characters of a title.
    expect(title.length).toBeLessThanOrEqual(60);
    expect(meta("og:title")).toBe(title);
  });

  it("describes the game as free to play, with no invented rating", () => {
    const game = nodeOfType("VideoGame");
    expect(game).toMatchObject({
      name: "Lyrix",
      url: SITE,
      image: meta("og:image"),
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0" },
      isPartOf: { "@id": nodeOfType("WebSite")?.["@id"] },
    });
    expect(game).not.toHaveProperty("aggregateRating");
    expect(game).not.toHaveProperty("review");
  });

  // Crawlers that don't run scripts (AI ones above all) read only the HTML:
  // the game is described there until React replaces it.
  it("describes the game in the page itself, before the app runs", () => {
    const root = /<div id="root">(.*?)<\/div>/s.exec(html)?.[1] ?? "";
    expect(root).toMatch(/<h1 class="lyrix-static-title">[^<]*Lyrix[^<]*<\/h1>/);
    expect(root).toMatch(/chanson/);
    // Links to every page a crawler should know of, the room's included.
    for (const path of ["/comment-jouer", "/archives", "/jouer-a-plusieurs"]) expect(root).toContain(`<a href="${path}">`);
    expect(root).toContain("<noscript>");
  });

  it("points every absolute URL at the production site", () => {
    const urls = [...html.matchAll(/https:\/\/lyrix[^"\s]*/g)].map((m) => m[0]);
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url.startsWith(SITE)).toBe(true);
  });

  it("lets crawlers in and hands them the sitemap", () => {
    const robots = read("public/robots.txt").toString("utf8");
    expect(robots).toMatch(/^User-agent: \*$/m);
    expect(robots).not.toMatch(/^Disallow: \/\s*$/m);
    expect(robots).toContain(`Sitemap: ${SITE}sitemap.xml`);
    const sitemap = read("public/sitemap.xml").toString("utf8");
    expect(sitemap).toContain(`<loc>${SITE}</loc>`);
    // The rules are a page of their own (src/routes.ts), worth finding from a search.
    expect(sitemap).toContain(`<loc>${SITE}comment-jouer</loc>`);
  });

  // A summary for language models (llmstxt.org): a title, a quoted summary,
  // and links, all at the production site.
  it("sums the game up for language models in llms.txt", () => {
    const llms = read("public/llms.txt").toString("utf8");
    expect(llms).toMatch(/^# Lyrix\r?\n\r?\n> \S/);
    const links = [...llms.matchAll(/\]\((https?:[^)]+)\)/g)].map((m) => m[1]);
    expect(links).toContain(SITE);
    for (const path of ["comment-jouer", "archives", "jouer-a-plusieurs", "mentions-legales"]) {
      expect(links).toContain(`${SITE}${path}`);
    }
    for (const link of links) expect(link.startsWith(SITE)).toBe(true);
  });
});
