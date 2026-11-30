import { expect, test, type Page } from "@playwright/test";
import { KNOWN_MISSES } from "../unit/worker/knownMisses";

/**
 * Hints (src/game/hints.ts), on whatever song the day plays: unlocked at 50
 * guesses, revealed only when picked, kept across a reload. The words guessed
 * are words the game knows and nobody's lyrics, so the round is never won
 * on the way.
 */

async function guessNonsense(page: Page, count: number, from = 0): Promise<void> {
  const input = page.getByPlaceholder("Propose un mot…");
  for (const word of KNOWN_MISSES.slice(from, from + count)) {
    await input.fill(word);
    await input.press("Enter");
    await expect(input).toHaveValue("");
  }
}

test("unlocks a hint at 50 guesses, reveals the one picked, and keeps it on reload", async ({ page }) => {
  await page.goto("/");
  const card = page.getByRole("region", { name: "Indices" });
  await expect(card.getByText("0 / 50 essais")).toBeVisible();
  await expect(card.getByRole("button", { name: /Révéler/ })).toHaveCount(0);

  await guessNonsense(page, 50);
  await expect(page.getByText("Un indice est débloqué.")).toBeVisible();
  await expect(card.getByText("1 à choisir")).toBeVisible();

  await card.getByRole("button", { name: /Époque/ }).click();
  const value = card.locator(".lyrix-hint.is-revealed .lyrix-hint-value");
  await expect(value).toHaveText(/^Années \d+$/);
  await expect(card.getByText("1 / 4")).toBeVisible();
  const era = await value.textContent();

  await page.reload();
  await expect(page.getByRole("region", { name: "Indices" }).locator(".lyrix-hint.is-revealed .lyrix-hint-value")).toHaveText(
    era ?? ""
  );
});

test("offers the extract at 250 guesses, apart from the three", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  const card = page.getByRole("region", { name: "Indices" });
  await guessNonsense(page, 249);
  await expect(card.getByRole("button", { name: /Extrait/ })).toHaveCount(0);
  await guessNonsense(page, 1, 249);
  await expect(card.getByText("4 à choisir")).toBeVisible();

  // Whether Deezer has the day's song depends on the song: either its seconds
  // are offered, or the card says there are none and nothing was spent.
  await card.getByRole("button", { name: /Extrait/ }).click();
  const play = card.getByRole("button", { name: /Écouter 5 s/ });
  const none = card.getByText("Pas d'extrait pour cette chanson.");
  await expect(play.or(none)).toBeVisible();
  // The three are still there to pick, whichever it was.
  await expect(card.getByText("3 à choisir")).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 800 } });

  test("offers the hint from the dock, in a sheet that closes once one is picked", async ({ page }) => {
    await page.goto("/");
    await guessNonsense(page, 50);

    await page.getByRole("button", { name: "Choisir", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Choisis un indice" });
    await sheet.getByRole("button", { name: /Style/ }).click();

    await expect(sheet).toHaveCount(0);
    await expect(page.locator(".lyrix-feedback")).toHaveText(/^Style : .+\.$/);
  });
});
