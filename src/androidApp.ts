/**
 * Whether the page runs inside the Play Store's app (android/, a Trusted Web
 * Activity), which shows less than the site (decided with the developer):
 * nothing of Deezer's (covers, extracts, the extract hint), which isn't
 * licensed, and Google Play takes down apps over it. The site and the
 * installed PWA show it all. The full lyrics of a won round stay in the app
 * (the developer's decision).
 *
 * The app says so twice, on the first page it opens only: Chrome gives that
 * page an `android-app://<package>` referrer, and LauncherActivity.java adds
 * `?app=android` to its address, for a browser that gives none. So it is
 * remembered for the tab, never longer: the app shares its localStorage with
 * Chrome, where the site must stay whole.
 */

/** The app's package name (android/twa-manifest.json): another app's link opens the site as usual. */
export const ANDROID_PACKAGE = "app.mintymoon.lyrix";
/** What LauncherActivity.java adds to the address it opens. */
export const ANDROID_PARAM = "app";
export const ANDROID_PARAM_VALUE = "android";
export const ANDROID_STORAGE_KEY = "lyrix:android-app";

let inApp = false;

function remembered(win: Window): boolean {
  try {
    return win.sessionStorage.getItem(ANDROID_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * Reads where the page was opened from (main.tsx, before anything else reads
 * or rewrites the address), and takes the app's mark back off the address, so
 * a link the player copies from it opens the whole site.
 */
export function detectAndroidApp(win: Window = window): void {
  const address = new URL(win.location.href);
  const marked = address.searchParams.get(ANDROID_PARAM) === ANDROID_PARAM_VALUE;
  const { referrer } = win.document;
  const fromApp = referrer === `android-app://${ANDROID_PACKAGE}` || referrer.startsWith(`android-app://${ANDROID_PACKAGE}/`);
  inApp = marked || fromApp || remembered(win);
  if (!inApp) return;
  try {
    win.sessionStorage.setItem(ANDROID_STORAGE_KEY, "1");
  } catch {
    // Storage refused: known for as long as the page lasts.
  }
  if (marked) {
    address.searchParams.delete(ANDROID_PARAM);
    win.history.replaceState(win.history.state, "", `${address.pathname}${address.search}${address.hash}`);
  }
}

/** Whether this page runs inside the Android app, as `detectAndroidApp` found. */
export function isAndroidApp(): boolean {
  return inApp;
}

/** Forgets what was detected: tests only. */
export function resetAndroidApp(): void {
  inApp = false;
}
