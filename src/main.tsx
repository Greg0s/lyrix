import { detectAndroidApp } from "./androidApp";
import { startErrorReports } from "./errorReport";
import { captureInstallPrompt } from "./install";
import { registerServiceWorker } from "./pwa";
import { prefetchTodayRound } from "./roundPrefetch";
import { startVisit } from "./stats";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/global.css";
import "./styles/game.css";

// Before React renders anything: errors are reported from the first line run
// (errorReport.ts), the round is asked for (roundPrefetch.ts), and the visit
// is read off the address before GameScreen rewrites an invite link's (stats.ts).
startErrorReports();
// Whether this is the Play Store's app, read off the address and the referrer first.
detectAndroidApp();
prefetchTodayRound();
startVisit();
// Chromium may offer to install at once: its prompt is kept for InstallOffer.tsx.
captureInstallPrompt();

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element not found");
}

// React DOM and the game are a chunk of their own (mount.tsx), most of the
// page's script: in one bundle, today's round was only asked for once all of
// it had been downloaded and run, and on a phone the lyrics waited for both
// one after the other. This entry is small, so the round's request now leaves
// while that chunk is still downloading (index.html preloads it alongside:
// scripts/lib/appChunkPreload.ts), and the two arrive together.
void import("./mount").then(({ mount }) => mount(rootElement));

if (import.meta.env.PROD) registerServiceWorker();
