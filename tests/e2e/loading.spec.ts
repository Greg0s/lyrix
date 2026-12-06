import { expect, test } from "@playwright/test";
import { previewUrl } from "../../playwright.config";

/**
 * A first visit, on the production build: the day's round is asked for by
 * the small entry script (main.tsx), before the game's chunk (src/mount.tsx,
 * React DOM and every component) has arrived. In one bundle, the round's
 * request left only once all of the script had been downloaded and run, and
 * a phone waited for the two one after the other.
 */
test.use({ baseURL: previewUrl });

test("asks for the day's round before the game's script has arrived", async ({ page }) => {
  let roundAsked: () => void = () => {};
  const roundRequest = new Promise<void>((resolve) => (roundAsked = resolve));
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/round") roundAsked();
  });
  // The game's chunk is held back until the round has been asked for: were the
  // request still made by the game itself, the page would never get there.
  let gameChunkHeld = false;
  await page.route(/\/assets\/mount-[^/]+\.js$/, async (route) => {
    gameChunkHeld = true;
    await roundRequest;
    await route.continue();
  });

  await page.goto("/");

  await expect(page.getByPlaceholder("Propose un mot…")).toBeVisible();
  await expect(page.locator(".lyrix-lyrics")).toBeVisible();
  expect(gameChunkHeld).toBe(true);
});
