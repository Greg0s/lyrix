import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { apiPreconnectPlugin } from "./scripts/lib/apiPreconnect";
import { appChunkPreloadPlugin } from "./scripts/lib/appChunkPreload";
import { invitePagePlugin } from "./scripts/lib/invitePage";
import { rulesPagePlugin } from "./scripts/lib/rulesPage";
import { unlistedPagesPlugin } from "./scripts/lib/unlistedPages";
import { serviceWorkerPlugin } from "./scripts/lib/serviceWorker";
import { umamiPlugin } from "./scripts/lib/umami";

// Where the dev server forwards /api/*: by default the Worker `npm run dev:all`
// starts on wrangler's default port. playwright.config.ts points it at the
// Worker the e2e run starts itself, so e2e never reaches one left running by
// another checkout.
const apiProxyTarget = process.env.API_PROXY_TARGET || "http://localhost:8787";

export default defineConfig({
  // apiPreconnectPlugin: index.html opens the connection to the API early, when it is on another origin.
  // appChunkPreloadPlugin: index.html asks for the game's chunk (src/mount.tsx) alongside the small entry.
  // invitePagePlugin: the page invite links (/salon/<code>) answer with, and its link preview.
  // rulesPagePlugin: the page the rules' address (/comment-jouer) answers with, titled and described as the rules.
  // unlistedPagesPlugin: the legal notice's and the archives' pages, under their own titles and kept out of search results.
  // serviceWorkerPlugin: /sw.js, which keeps the app shell for an installed Lyrix (#79).
  // umamiPlugin: the Umami audience script, in production builds only.
  plugins: [react(), apiPreconnectPlugin(), appChunkPreloadPlugin(), invitePagePlugin(), rulesPagePlugin(), unlistedPagesPlugin(), serviceWorkerPlugin(), umamiPlugin()],
  server: {
    proxy: {
      // ws: rooms keep their members live over a WebSocket on /api/rooms/:code/ws.
      "/api": { target: apiProxyTarget, ws: true },
    },
  },
});
