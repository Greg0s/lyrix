import { expect, test, type Page } from "@playwright/test";
import type { GuessAnswer, RoundView } from "../../src/game/types";
import { titleWords } from "./titleWords";

/**
 * The Play Store's app opens the site with `?app=android`
 * (LauncherActivity.java): a round won there shows neither the checkbox for
 * the full lyrics nor anything of Deezer's, which isn't even asked for. The
 * same round on the site has them all (src/androidApp.ts).
 */

const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

/** Wins today's round, whose cover is stood in for, and lists what was asked of Deezer's. */
async function win(page: Page, address: string): Promise<string[]> {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/(cover|preview|hint-audio)\//.test(request.url())) asked.push(new URL(request.url()).pathname);
  });
  await page.route("**/api/guess", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as GuessAnswer;
    if (!("kind" in body) && body.victory) body.cover = "e2e-token";
    await route.fulfill({ response, json: body });
  });
  await page.route("**/api/cover/*", (route) => route.fulfill({ body: PIXEL, contentType: "image/png" }));
  await page.route("**/api/preview/*", (route) => route.fulfill({ status: 404, json: { error: "no extract" } }));
  const answer = page.waitForResponse((res) => res.url().includes("/api/round") && res.request().method() === "GET");
  await page.goto(address);
  const round = (await (await answer).json()) as RoundView;
  const input = page.getByPlaceholder("Propose un mot…");
  for (const word of titleWords(round)) {
    await input.fill(word);
    await input.press("Enter");
    await expect(input).toHaveValue("");
  }
  await expect(page.locator(".lyrix-victory")).toBeVisible();
  return asked;
}

async function expectNothingUnlicensed(page: Page): Promise<void> {
  await expect(page.locator(".lyrix-victory")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Afficher tous les lyrics" })).toHaveCount(0);
  await expect(page.locator(".lyrix-sleeve")).toHaveCount(0);
  await expect(page.getByText("Extrait", { exact: true })).toHaveCount(0);
}

test("shows neither the full lyrics nor Deezer's content in the Android app, a reload included", async ({ page }) => {
  const asked = await win(page, "/?app=android");
  await expect(page).toHaveURL(/\/$/);
  await expectNothingUnlicensed(page);
  await page.reload();
  await expectNothingUnlicensed(page);
  expect(asked).toEqual([]);
});

test("shows them all on the site", async ({ page }) => {
  const asked = await win(page, "/");
  await expect(page.getByRole("checkbox", { name: "Afficher tous les lyrics" })).toBeVisible();
  await expect(page.locator(".lyrix-victory-cover")).toHaveClass(/has-image/);
  expect(asked).toContain("/api/cover/e2e-token");
});
