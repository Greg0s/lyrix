# CLAUDE.md

This file gives Claude Code the context and rules needed to work on this project. Keep it in English and keep it up to date — see "Continuous Improvement Loop" below.

## Project Overview

A free web game inspired by Pedantix, built around song lyrics instead of Wikipedia articles. The player types words to progressively reveal a song's lyrics; the round is won once the title is fully uncovered.

- One song per day, same puzzle for everyone (Motus/Wordle-style), rotating at UTC midnight from a curated catalog (`worker/src/catalog.ts`). No "replay with a different song": once solved, the player waits for tomorrow's, or plays a day they missed in the archives (the last 30 days, `/archives`), never a day to come.
- Target audience: French-speaking, tech-savvy web users. No user accounts or personal data.
- Project name: **Lyrix**.

## Product State: final form (no 3D)

The UI follows the "Lyrix v3" mockup, in a light and a dark theme: sticky header, one song card whose hidden words are accent bars, a sticky guess dock, and a side column (progress, tried words, hints). Below 880px, and on every touch screen whatever its width (a phone turned sideways, a tablet: `src/layout.ts`, asked for by the developer; game.css's layout media queries spell out its two queries, `tests/unit/ci/layoutMedia.test.ts`), it is laid out like an installed app (decided with the developer, proposition "B5"): the song first, the side column out of the page, the round's progress in the header (`HeaderProgress`: percent, words found and tries in a pill whose background fills as the round goes, proposition "H4"; the logo's mark alone under 360px), the words tried and the hints as sheets from two buttons on the dock (`DockShortcuts`), which a finger pulls back down off the screen by their grip or title's row, or by their content once scrolled to its top, as a native bottom sheet (`useSheetDrag`, asked for by the developer: it follows the finger, springs back from a pull too short, and closes at once without following under reduced motion), and the header's buttons as a bar of tabs along the bottom edge (`TabBar`: Jouer, Archives, Salon, Plus; Salon is the room's page, `/jouer-a-plusieurs` (`RoomScreen`), a tab like the others rather than the dialog the header's button opens from 880px (asked for by the developer); Plus is the rules' page with a ⋯ icon, since it holds the theme's card too), which steps aside while the guess input has a phone's keyboard up (and comes back once the keyboard goes down, even by Android's Back, which leaves the field focused: `watchKeyboardDismiss` blurs it). A sideways swipe moves to the tab beside the one shown, in place like a tap on it (`useSwipeTabs`, asked for by the developer), animated (also asked for): the screen (`.lyrix-app > main`) follows the finger, springs back if let go too soon or past the first or last tab, else slides out as the next one slides in from the other side, all written to the DOM, none of it under reduced motion; never from a screen's edge (the system's back gesture), the guess dock, a sideways-scrolling strip, a touch that scrolled first, or while typing or a dialog is open; the browser's own history swipe is turned off there (`overscroll-behavior-x`), or it went Back on top of it. The theme's button leaves the header there for a card of its own on the rules' page (`ThemePicker`: Clair, Sombre, or Auto, which forgets the choice and follows the phone again). The tab bar moves between screens as an Android app's does (`useRoute`'s `navigateTab`, asked for by the developer): Back from any tab goes to « Jouer », then out of the app (leaving « Jouer » adds a history entry, any other tab replaces it, and « Jouer » goes back to its own entry, found through `src/historyEntries.ts`), each screen comes back scrolled where it was left, and tapping the tab already shown scrolls it to its top. A press on the dock never takes focus from the input (`keepInputFocus`): with the keyboard up, a blur brings the tab bar back and moves the dock under the finger. Back (Android's button or the system's gesture) closes an open dialog, sheet or the guided tour first, never the screen under it nor the app: each takes a history entry of its own while open and takes it back off when closed another way (`useBackCloses`), and a screen change while one is open replaces that entry (`useRoute`). A word of the player's own that wins the round puts a phone's keyboard down, so the victory panel shows. The archives follow the "Lyrix Archives" mockup's "Collection" variant (1c, as integrated in "Lyrix v4"): a cover per song found, an empty slot per day still to play. Short CSS animations only, all disabled under `prefers-reduced-motion`. The site is in its final form, not a stepping stone: 3D was once planned and has been dropped for good (decided with the developer), so there is no 3D phase to prepare for and no 3D dependency (`three`, `@react-three/fiber`, `@react-three/drei`) to add. Future work is ordinary updates to this game. Core loop: masked lyrics (blanks matching word length, punctuation/line breaks preserved), a text input that reveals every occurrence of a correctly guessed word, and a win state once the title is fully uncovered.

## Tech Stack

- **Frontend**: Vite + React, TypeScript strict mode.
- **Backend**: Cloudflare Workers + Hono. Keeps the target lyrics secret server-side — never expose the full lyrics text to the client, even hidden or obfuscated in the bundle or a response.
- **Hosting**: Cloudflare Pages (frontend) + Cloudflare Workers (API).
- **Lyrics source**: LRCLIB (lrclib.net), queried server-side via `/api/search` (not `/api/get` — see `docs/LEARNINGS.md`), cleaned before it is ever masked (`worker/src/lyrics.ts`), then kept for good in the `SONGS` KV namespace (`song:<id>`, plus each day's song id as `day:<YYYY-MM-DD>`) and per datacenter with the Workers Cache API (`worker/src/cache.ts`): LRCLIB is asked about a song once, ever (`worker/src/songs.ts`).
- **Album covers and 30-second extracts**: Deezer's public API, queried by the Worker alone (`worker/src/deezer.ts`), the cover and the Deezer track id kept for good as `media:<id>` in `SONGS` (`worker/src/covers.ts`) and served by the Worker itself. The extract (`worker/src/preview.ts`, and its first seconds as a hint, `worker/src/hintAudio.ts`) comes from the same track id: its address is signed by Deezer for a limited time, so it is asked for anew, and the MP3 is only kept a day in the datacenter's cache, never in KV.
- **Database**: none. Cloudflare D1 is reserved for a later phase (accounts, leaderboard) — do not add it now. Workers KV holds only the precomputed similarity tables (see below) and the songs resolved from LRCLIB with their covers (`SONGS`), not application data.
- **Rooms** ("salons", #29): one SQLite-backed Durable Object per room code (`worker/src/room.ts`), members kept live over hibernatable WebSockets, everything deleted at the next UTC midnight. Creating and joining are rate-limited per client with the Workers Rate Limiting binding (`worker/src/roomRoutes.ts`). Each room also plays a round together (#30): today's song, or a day of the archives any member takes the room to; its object holds the room's guesses, one round per day, and sends every member the same masked view.
- **Semantic proximity scoring**: French word embeddings, precomputed offline into a per-song score table — see `docs/SIMILARITY.md`.
- **Statistics**: Workers Analytics Engine (the `EVENTS` dataset, `lyrix_events`), written by the Worker (`worker/src/events.ts`) and read back with `npm run stats` (`scripts/stats.ts`, the SQL API). Plus Umami, the developer's own cookieless instance (on Vercel), its script added to index.html's head by production builds only (`scripts/lib/umami.ts`, asked for by the developer): the only third-party script, and no other may be added. It also counts a few clicks, as `data-umami-event` attributes (`track()`, `src/analytics.ts`): a control's name and fixed labels only, never a typed word, room code, pseudo or song; a shipped event name is never renamed. Never on a link: Umami's script cancels a click on an `<a>` carrying them and loads its address itself, a full page reload; a link counts its click from the click (`RouteLink`'s `tracked`, `countClick()`).
- **Installable (PWA, #79)**: `public/manifest.webmanifest` and a hand-written service worker (`src/serviceWorker/sw.ts`, about 2 kB), bundled on its own into `/sw.js` by a Vite plugin (`scripts/lib/serviceWorker.ts`) that writes the build's file list in. No `vite-plugin-pwa`/Workbox.
- **Android app (Google Play)**: `android/`, a Trusted Web Activity generated by Bubblewrap that opens the production site in Chrome, full screen; the game stays the site. Built as an AAB by `.github/workflows/android.yml`, signed there with the upload key from repository secrets only (Play App Signing; no key ever in the repository). The site names it in `public/.well-known/assetlinks.json`. Kept in step with the web manifest by `tests/unit/ci/android.test.ts`; how to sign and release: `android/README.md`. Inside it the install offer is hidden, and so is what isn't licensed (see "The Android app shows less than the site" below).
- **Planned, not yet in scope**: word-usage counter.

## Working on this project

- Install: `npm install`
- Run: `npm run dev:all` (Vite + `wrangler dev` side by side; `/api/*` is proxied to the Worker)
- Test: `npm test` (lint + typecheck + Vitest), `npm run test:e2e` (Playwright)
- Debug mode — play against real proximity scores instead of the dev placeholder: `npm run dev:debug`
- Statistics (visits, play) of the last 7 days: `npm run stats` (`-- --days 30` for more); needs `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in `.env` (`.env.example`)
- Knowledge graph refresh after code changes: `npm run graph:update` (see "graphify" below)
- There is no Prettier config or dependency: never run `npx prettier --write` here — its defaults reformat every file it touches. Match the surrounding style by hand.
- In a cloud session, the pre-installed Chromium is not the build the pinned `@playwright/test` expects, so every e2e test fails at launch ("Executable doesn't exist"). Run the suite through a throwaway, uncommitted config that re-exports `playwright.config.ts` with `use.launchOptions.executablePath: "/opt/pw-browsers/chromium"` — kept in the scratchpad, it must be a `.mts` file and set each `webServer`'s `cwd` to the repository (see `docs/LEARNINGS.md`, 2026-10-07). LRCLIB is unreachable there too, so the Worker serves its dev stand-in song (`DEV_STANDIN_SONG`) — which is why e2e specs read the day's title off the round's dev hints (`tests/e2e/titleWords.ts`), never from `catalog`: the round doesn't name its song (#40).

## TypeScript Rules

- `strict: true` for both the frontend and the Worker (`tsconfig.json`, `worker/tsconfig.json`).
- Never use `any`. If a type is genuinely unknown (an external API response), use `unknown` and narrow it, or write a proper interface — including for LRCLIB responses. Enforced by `@typescript-eslint/no-explicit-any` as a lint error, and `npm test` runs the linter.
- Every exported function in `src/` and `worker/src/` states its return type (`@typescript-eslint/explicit-module-boundary-types`): a component returns `ReactElement` (`| null` when it may render nothing), a hook returns a named interface (`Game`, `RoomControls`), so a module's contract reads from its signatures.

## Language Policy

Everything in this repository is in English: code, comments, identifiers, commit messages, documentation, this file. The developer communicates with Claude in French in chat — that's fine — but anything written to the repository must be in English.

## Git Workflow & Commit Convention

Conventional Commits + Gitmoji: `<gitmoji> <type>(<optional scope>): <short description in English, imperative mood>`

| Gitmoji | Type     | Use for                                                 |
| ------- | -------- | ------------------------------------------------------- |
| ✨      | feat     | A new feature                                           |
| 🐛      | fix      | A bug fix                                               |
| ♻️      | refactor | Code change that neither fixes a bug nor adds a feature |
| ✅      | test     | Adding or correcting tests                              |
| 📝      | docs     | Documentation only (including this file)                |
| 🔧      | chore    | Tooling, config, dependency bumps                       |
| ⚡️      | perf     | Performance improvement                                 |
| 👷      | ci       | CI/CD pipeline changes                                  |
| 💄      | style    | UI/visual-only change, no logic change                  |
| 🔥      | remove   | Removing code, files, or dead features                  |

Example: `🐛 fix(matching): ignore accents when comparing guesses`

- One logical change per commit. Commit body explains _why_ when the change isn't obvious from the diff.
- Never commit secrets, API tokens, or `.env` files.

## Testing Philosophy

Never test manually when it can be scripted instead — this applies to the developer and to Claude equally. Don't verify your own work with one-off ad-hoc checks either (a throwaway `curl`, temporary `console.log`, clicking through by hand): if a check is worth doing, script it and add it to the suite. Every feature or fix needs an automated way to verify it, runnable as a single command.

- **Unit tests** (Vitest): game logic (word masking, matching, French text normalization) and Worker request handlers, decoupled from any rendering concern.
- **Component tests** (Vitest + jsdom + Testing Library, `tests/unit/components`): what a React change does to the player's experience — above all how much of the page a keystroke re-renders. Assert on counted work (renders, reads, writes), never timings.
- **End-to-end tests** (Playwright): the real player flow. Assert against the DOM/game state, not visual output. `npm run test:e2e` starts its own Vite/Worker instances on dedicated ports and never reuses a server already running — see `tests/unit/ci/e2e-servers.test.ts` if a run fails with "already in use". It also builds the app into `dist-e2e/` and serves it with `npm run preview`: the service worker only exists in a production build, so its specs (`tests/e2e/pwa.spec.ts`) run there.
- **A test never depends on the line endings of a file it reads.** `.gitattributes` checks every text file out with LF (`tests/unit/ci/lineEndings.test.ts`), but a Windows checkout made before it still has them in CRLF: split on `/\r?\n/`, write `\r?\n` in a regex, and turn `\r\n` into `\n` before comparing a file with what a script writes. Three times a test passed on CI and failed on Windows over this (`docs/LEARNINGS.md`, 2026-10-19).
- Before marking a task done, run the relevant test script(s) yourself and report the result. If a check isn't yet scripted, write that script first.
- Every bug fix adds a regression test that would have caught it, in the same commit as the fix.
- CI (`.github/workflows/ci.yml`) runs the full suite on every push/PR, and deploys on merge to `main`.
- **Production is checked every day** (`.github/workflows/canary.yml`, 00:17 UTC, `npm run canary`): the site answers with the game, and the Worker hands out today's round. A failure fails the workflow and GitHub emails the owner. It only reads, never guesses: a guess would be counted as a player's round. Its addresses are the deployed ones (`tests/unit/ci/canary-workflow.test.ts`).

## Performance

The game's own logic is cheap; everything that has ever been slow here was correct work repeated for a value that hadn't changed.

- **Nothing in the Worker's per-guess path may scale with the length of the song.** A song is immutable once resolved, so anything derived from it — tokenization (`src/game/analyze.ts`), the resolved song, the opened similarity table, the HMAC key — is derived once and memoized per isolate. When adding an isolate-level cache, add its `reset*()` and call it from the affected tests' `beforeEach` in the same commit.
- **A similarity table is never parsed whole** (`readStoredTable`, `worker/src/similarity.ts`): it is over a megabyte, some 25 ms to parse where a request has 10 ms of CPU on the free plan. It is searched in place, in the text KV holds. It is also read ahead: while the round is handed out, and alongside a guess's song.
- **A guess is answered with what it changed, not the round.** A client that sends `delta: true` gets a `GuessDelta` (`src/game/types.ts`): the new state, the outcome, and each occurrence a found word uncovered, by position (`buildGuessDelta`, `worker/src/round.ts`). The client applies it to the view it sent the state of (`applyReveal`, `src/game/delta.ts`), copying only the lines touched. **A delta only ever reveals**; anything else (a win, another day) is a full view, and so is every answer to a client that didn't ask: tabs still running an older build keep working, for ever. Every delta carries `revealed`, the round's revealed-word count: a client whose own count disagrees resyncs through `POST /api/round/resume`.
- **Typing a guess must not re-render the lyrics.** Derived state goes through `useMemo` keyed on what it actually reads; components that display it are `memo()`d. Neither may opening a dialog, tapping a bar (its "N lettres" tip is local state in `WordToken`'s `Blank`), moving between bars with the arrow keys (the roving tab stop lives in the DOM — `useRovingBlanks`), or the win's confetti falling (its state is `Celebration`'s own). A guess re-renders only the lines it changed, plus those holding the word highlighted before or after it: lines a guess didn't touch keep their arrays through `applyReveal` and `createNearPlacer` (`src/game/slots.ts`), and `TokenRun` is `memo()`'d on them.
- **A request to the Worker needs no CORS preflight**: every POST goes through `postJson` (`src/api/base.ts`), JSON sent as `text/plain`, with no header of our own. The Worker reads a body as JSON whatever its type.
- **Each section and line of the lyrics is its own stacking context** (`isolation: isolate`, `game.css`): in one shared by their 300 or so bars, a found word cost a phone twice the painting (`tests/unit/ci/lyricsStacking.test.ts`).
- **Measure before and after, and pin the result with a test that counts the work** — tokenization calls, KV reads, tokens re-rendered per keystroke. Never assert on elapsed time; an unpinned fix comes straight back.

## Continuous Improvement Loop

Keep `docs/LEARNINGS.md` as a running log of things worth remembering across sessions:

1. When you hit a gotcha (an LRCLIB quirk, a French-text-matching edge case, a Wrangler/Cloudflare detail, anything that cost real time), append a short, dated entry.
2. When you fix a bug, note the root cause there too, alongside the regression test added for it.
3. Periodically (or when asked to "review learnings"), re-read it: if the same category of mistake shows up more than once, turn it into an explicit rule in this file instead of leaving it as a log entry.
4. Treat this loop as making the fix permanent, not as a substitute for fixing the root cause first.

## Domain-Specific Rules

- **Anti-cheat is a hard requirement**, the Worker is the only thing that knows the actual lyrics. It receives a guessed word and returns which positions match — never the full text before the round is won. The one exception is `DEV_REVEAL_LYRICS` (`worker/src/index.ts`), which attaches each hidden word's real text as `devHint` for local debugging (`WordToken.tsx`); wired only into `dev:worker`/`dev:all`/`test:e2e`, never in `wrangler.toml` or production.
- **The "show all lyrics" checkbox reuses that same mechanism, gated on `victory` instead of a dev flag.** Once `RoundView.victory` is true — recomputed by the Worker itself from sealed state, never client-supplied — `buildRoundView` attaches every still-hidden lyrics word's real text as `DisplayToken.revealHint`, riding along on the normal round/guess response (no extra endpoint or round trip). The checkbox itself is local, unsigned UI state owned by `GameScreen`, rendered only once won (`TitleGuess`); `WordToken` shows `revealHint` in place of a blank only while checked, ahead of a close-guess placement and the dev hint.
- **The victory panel names the artist and the year, beside the song's sleeve** (decided with the developer: proposition C's title and Artiste/Année fields, proposition A's sleeve): `RoundView.artist`, `year` (from `songFacts.ts`) and `cover` ride along only once `victory` is true, like `revealHint`. `cover` is a token, a MAC of the song id under `STATE_SECRET` (never the id: it is a slug of the title), asked for at `GET /api/cover/<token>`; the panel (`VictoryCover.tsx`) shows the cover once loaded and nothing at all in its place, before or without one (decided with the developer: no placeholder). **The song's 30-second extract plays from a record out of that sleeve** (`VictoryPreview.tsx`, decided with the developer: proposal "F3"): asked for by the same token at `GET /api/preview/<token>`, which answers byte ranges (Safari plays no audio without them); shown only once its metadata loaded, never playing unasked. The record is one button whose hit area reaches back under the sleeve, so a tap anywhere on either plays it; while it plays, its label turns slowly, coming up to speed and slowing to a stop where it is on pause, never snapping back (`vinylSpin.ts`, Web Animations on `rotate`; decided with the developer), and a ring round the play sign fills with the time played, both written to the DOM, never through state. A catalog song Deezer has no cover for gets one by hand: `worker/covers/<id>.jpg` (250×250), embedded in the Worker by `npm run covers:embed` (`worker/src/coverOverrides.ts`, never edited by hand, checked by `tests/unit/scripts/embedCovers.test.ts`) and served before Deezer is asked. A player's browser never contacts Deezer. Deezer not answering is a 503 and nothing kept; only an answer with no matching track (same artist, never "the first result") is kept as "no cover". The scheduled run finds the week's covers after its songs (`prepareCovers`). The suite mocks Deezer: run `npm run covers:check` (which cover each catalog song would get) after editing the catalog, alongside `catalog:check`, and tell the developer which songs have none.
- **Hints** (`src/game/hints.ts`, `docs/superpowers/specs/2026-10-19-song-hints-design.md`, decided with the developer): three per song, the same every day — *Époque*, *Type d'artiste*, *Style* — and one more may be revealed at 50, 100 and 150 guesses (`HINT_THRESHOLDS`), the player picking which. Unlocking never reveals: a hint shows only once picked, or once the round is won. Their text lives in `worker/src/songFacts.ts` alone, curated by hand: a song added to the catalog gets its facts in the same commit, and no hint may share a word with its song's title or artist (`tests/unit/worker/songFacts.test.ts`). The guess count (`tried`: every guess the Worker answered, found or not) and the hints revealed are sealed in the round state, which `POST /api/round/hint` checks a reveal against; a state sealed before hints counts its found words. In a room, hints are the group's: unlocked on its guesses, revealed by any member for everyone (`/api/rooms/:code/hint`), `RoomRound.hints` naming who. The day's entry in `roundStorage` keeps the round's hints, since today's view is only rewritten when words are revealed. **A fourth hint, the song's extract, is a last resort** (decided with the developer): `AUDIO_HINT`, unlocked on its own at `AUDIO_HINT_THRESHOLD` (250) guesses whichever of the three were taken, never one of their choice, sealed apart from them (`audio` in the state, `RoundHints.audio` its token, a room's `RoomHint` with id `audio`, which a build before it drops). It plays the first `AUDIO_HINT_SECONDS` (5) of the Deezer extract, cut by the Worker between MPEG frames with every ID3 tag and the Xing/Info frame dropped (`cutMp3`, `worker/src/hintAudio.ts`), at `GET /api/hint-audio/<token>`, a MAC under a key of its own (it opens neither the cover nor the whole extract, nor they it). A song Deezer has no track of refuses the reveal with a 404 (`NO_HINT_AUDIO`), spending nothing, and the card says "Pas d'extrait pour cette chanson."; Deezer not answering is a 503. It counts as a hint (the card counts out of `TOTAL_HINTS`), plays only on a press, as often as asked (`HintAudio.tsx`).
- **A first visit is offered a guided tour, never imposed one** (decided with the developer): the screen shows first, then an invitation slides in, in the guess dock's place (`TourInvite.tsx`), and slides back out once answered (`INVITE_LEAVE_MS`, at once under reduced motion), nothing dimmed, so it is always read but no word can be typed before an answer — "Faire la visite" or "Non merci, je joue", which gives the dock back. The tour itself (`ProductTour.tsx`, steps in `src/tour.ts`): the page dimmed but for one element at a time (the `data-tour` attribute naming it), a tip next to it, "Passer" on every step, Escape to skip. The rules' page offers it again whenever asked ("Revoir la visite guidée", `HowToPlay.tsx`): straight to the tour over today's song, won or not, no invitation. Offered unasked once, ever: marked seen (`lyrix:tour-seen`, `src/tourStorage.ts`) the moment the invitation shows, over a round still to find with no dialog open, and never to a player with a day already in the archives. A step whose element isn't on screen is left out. Its placement is written straight to the DOM, never through state, and it re-renders nothing behind it. Every e2e spec starts from a browser that has seen it (`TOUR_SEEN`, `playwright.config.ts`; give it to a context a spec makes itself), `tests/e2e/tour.spec.ts` from an empty one; a component test of `GameScreen` calls `markTourSeen()` in its `beforeEach` unless it is about the tour.
- **The Android app shows less than the site** (decided with the developer: Google Play takes apps down over unlicensed content): nothing of Deezer's, i.e. the victory panel's sleeve and record (not even asked for) and the extract hint, which goes unmentioned (`ExtractHint` "hidden", `src/game/hints.ts`: three hints, the card, dock, tour and a teammate's reveal included). The "Afficher tous les lyrics" checkbox stays there (the developer's decision, once hidden), and the site and the installed PWA keep it all. `src/androidApp.ts` tells the app from its own package's `android-app://` referrer or the `?app=android` that `LauncherActivity.java` adds (taken back off the address at once), and remembers it in sessionStorage, never localStorage, which the app shares with Chrome. The Worker answers both alike: this is a display rule, so anything new that uses Deezer checks `isAndroidApp()`.
- **Installing Lyrix is offered to engaged players only, in the victory panel** (decided with the developer: proposition A): a row under the panel's foot (`InstallOffer.tsx`), shown once a second song is found (`SONGS_FOUND_TO_OFFER`, counted from the archives' index plus the round just won), never in a room, never in the installed app (`display-mode: standalone`, or iOS's `navigator.standalone`), and never in a browser that can't install it. Chromium's `beforeinstallprompt` is kept from the first line of `main.tsx` (`captureInstallPrompt`, `src/install.ts`) and opened only from "Installer Lyrix"; Safari on an iPhone or iPad gets its two taps instead (Partager, Sur l'écran d'accueil) and a "C'est fait"; other iOS browsers and apps' own browsers get nothing. "Plus tard", or a no in the browser's dialog, hides it for `SNOOZE_DAYS`; the `MAX_DISMISSALS`th time, or "C'est fait", for good (`src/installStorage.ts`). The rules' page offers "Installer l'appli" to anyone whose browser can (`InstallAppAction.tsx`). Umami counts the offer shown, the dialog's answer and an install as `SIGNALS` (`signal()`, `src/analytics.ts`), the buttons as clicks.
- **The win is celebrated once, live** (#42): the title's words pop in turn, the victory panel comes in after them, and confetti (`Celebration.tsx`) bursts from the title — only when the answer to a guess of the player's own completes the title of the round on screen (`useGame`'s `celebration`), a room's winning word typed by a member after the group found it included. Never for a round that comes back won (storage, a room's round on connection), a teammate's win, or "Afficher la réponse". The confetti is portalled into `<body>` (the song card keeps a transform, and `position: fixed` inside it would be fixed to the card), lets every click through, is `aria-hidden`, and isn't rendered at all under reduced motion.
- **French text matching**: normalize both the guess and the stored lyrics before comparing (case/accent-insensitive, œ/æ spelled out) and account for elisions ("j'aime" vs "je aime", "qu'il", "l'amour"): the lyrics are tokenized with the elision apart, so a guess is keyed by `guessKey` (`src/game/normalize.ts`), which drops an elided word in front and the punctuation around it, on the Worker and the client alike — unless the song has that very elision glued to that word: then the guess is kept as its elided key (`songGuessKey`, "j'aime") and reveals the elided word in front of its word too, the word alone after it being a duplicate (`baseKey`). `LETTER_CLASS` (`src/game/tokenize.ts`) must cover every letter French lyrics use. A run of digits is a word too.
- **A guess that is no word is refused, never counted** (asked for by the developer, as Pedantix does): the Worker answers a word it doesn't know with a 422 (`UNKNOWN_WORD`, `src/game/unknownWord.ts`) whose `error` is the player's message, "Mot « … » inconnu." — so a tab running an older build still says why — and nothing moves: no try counted towards the hints, no state sealed, no event, nothing kept or sent to a room. The dock says it like any outcome (`Feedback.unknown`), and the word joins no list. Known (`isKnownWord`, `worker/src/lexicon.ts`): every word of the song (checked first, so a lyric no dictionary has, English included, is always found), a number, a word the song's similarity table scores (the model's vocabulary: names, English, slang), and the lexicon, by its base key (an elision in front dropped). The lexicon is embedded in the Worker, never sent to a browser: `worker/src/lexicon.txt`, a text module (as a string in a script, V8 had to scan its 3.6 MB at every cold start), generated by `npm run lexicon:build` from `an-array-of-french-words` (MIT, credited on the legal page) and the hand-curated `worker/lexicon/extra.txt` (glued elisions, slang, names, places, English songs use) — add a word there, never in the generated file (`tests/unit/scripts/buildLexicon.test.ts`). One sorted string searched in place, nothing built from it per isolate. The table not answering refuses nothing (a dependency that didn't answer is never a refusal). A test that needs misses takes real words that no test song holds (`KNOWN_MISSES`, `tests/unit/worker/knownMisses.ts`, e2e included), never made-up strings.
- **No consent banner, so nothing that would need one** (decided with the developer, ahead of the public launch): no cookie, nothing stored on the device but what the game itself needs, and nothing fetched from a third party, fonts included — they are the site's own (`src/styles/fonts.css`, `src/assets/fonts/`, under their OFL; Bricolage Grotesque only in 800 and 600, one file each, so a rule setting it says one of the two), since Google Fonts handed every visitor's IP address to Google (`docs/LEARNINGS.md`, 2026-10-20). The one exception is the developer's own Umami script (production builds only, `scripts/lib/umami.ts`; Do Not Track and the legal page's opt-out stop it, via `umami.disabled`). `tests/e2e/privacy.spec.ts` plays a round on the production build (without Umami: e2e names no API origin) and fails on a request to any other host. The legal notice and privacy policy (`/mentions-legales`, `LegalNotice.tsx`, `src/legal.ts`) describe what the code keeps, sends and loads: a change to any of those changes that page, and `LEGAL_UPDATED`, in the same commit. The publisher is a private individual who names only the host (LCEN). Its contact is `CONTACT_EMAIL` (mintymoon.app@gmail.com, given by the developer; Google Play requires the privacy policy to name one): set to `null`, the page would leave out the sentences that name it.
- **Statistics are counts, never people** (decided with the developer): the audience measurement stays within the CNIL's exemption from consent. No identifier is ever made, read or sent, so no two events can be linked; no IP address, User-Agent, pseudo, room code or typed word is recorded (the Worker keeps a device's kind and the country Cloudflare gives). A page sends one report when it is hidden (`src/stats.ts`, `POST /api/visit`, text/plain so there is no preflight: one Worker request per report on a plan that counts them), never when the player opted out on the legal page (`lyrix:no-stats`) or the browser sends Do Not Track or Global Privacy Control. Play is counted by the Worker on the requests it already answers: a solo round's first guess, a win, a hint, a room created or joined — never one data point per guess (100,000 a day on the free plan). Errors met in players' browsers are reported too (`src/errorReport.ts`, `POST /api/client-error`, `worker/src/clientError.ts`): only the game's own scripts' (never an extension's), each once, at most `MAX_REPORTS_PER_LOAD` per page load, addresses cut to their path and an invite link's code dropped (`scrubAddresses`); logged with their stack to Workers Logs and counted as an `error` event. A normal round reports none (`tests/e2e/errorReport.spec.ts`): a new report there is a bug to fix, not to silence. Fields are positional (`EVENT_FIELDS`): never reorder or rename one that has shipped, only add at the end; the stats script reads its columns from the same table (`columnOf`). Unbound, nothing is recorded and the game is unchanged.
- **Search and link previews**: `index.html` carries the description, canonical URL, Open Graph/Twitter tags and schema.org JSON-LD (`WebSite` + `VideoGame`), all as absolute `https://lyrix.mintymoon.app/` URLs, in step with `public/robots.txt`, `public/sitemap.xml` and `public/llms.txt`, the game summed up for language models (`tests/unit/ci/richSnippets.test.ts`). A page listed in the sitemap needs HTML of its own: served by the SPA fallback, it would carry the home page's canonical link and be dropped as a copy. Every other address a player can open is kept out of search results, never left a copy of the home page (Google once listed the legal notice first): `/mentions-legales`, `/archives` and `/jouer-a-plusieurs` are index.html under their own title, canonical link and `noindex, follow` (`scripts/lib/unlistedPages.ts`), a day of the archives is the archives' page (its canonical link `/archives`) and gets `X-Robots-Tag: noindex` too (`public/_headers`). A noindex page never has a canonical link naming another page that is listed (the invite page has none): a search engine may carry the noindex over to it. The project's `pages.dev` addresses get `X-Robots-Tag: noindex`. The round's h1 names the game (`roundHeading`, `src/routes.ts`), visually hidden, and the masked title is an h2: as the h1, it read "mot caché, N lettres…" to search engines and screen readers. Vite's hashed `/assets/*` are served `immutable` for a year (`public/_headers`). The home title starts with the site's name, then a phrase from a capital (`HOME_TITLE`), and the `WebSite` node has an `alternateName`. The rules' address is answered by `comment-jouer.html`, index.html under the rules' title, description, canonical link and FAQ as a `FAQPage` (`scripts/lib/rulesPage.ts`, emitted by the build like the invite page), their text shared with the page itself (`src/rules.ts`). Crawlers, AI ones above all, don't run the app: what they should know of a page is in its HTML, so `#root` holds a short text about the game (the rules and FAQ on their page), styled as a loading screen (`.lyrix-static`) and replaced by React on its first render. Never anything of a song in it. The tab's title names the screen (`routeTitle`, `src/routes.ts`), today's being index.html's. Never add a rating or review to the JSON-LD that no real player gave. If the production domain changes, change every one of them together.
- **Theming**: light and dark palettes, both in `src/styles/tokens.css` (dark under `:root[data-theme="dark"]`). The manifest's `theme_color` and `background_color` are the light `--color-page-bg`, like index.html's `theme-color` (`tests/unit/ci/manifest.test.ts`). Components use tokens only, never a raw colour, and a text token is never a surface: dark fills use `--color-solid*` and stay dark in both themes (text on them is `--color-on-ink*`), bright fills take `--color-on-bright` text. Samsung Internet's dark mode once turned a light fill under page-coloured text into a blank white shape (`tests/unit/ci/textTokenSurface.test.ts`); icons are drawn in a single `currentColor`. The theme follows the system until the player picks one with the header's toggle (`src/theme.ts`, stored in localStorage); `index.html`'s inline script applies it before first paint and must stay in step with `initialTheme()` (`tests/unit/theme.test.ts`).
- **Rooms** (#29): a room knows its code, its members, and its round. It is one storage value sent whole to every member, so nothing in it grows without bound: at most `MAX_ROOM_MEMBERS` members (a join beyond: 409, "complet") and `MAX_ROOM_GUESSES` words per day's song (beyond: 403). Its wire contract, codes (`ABCDEFGHJKMNPQRSTUVWXYZ23456789`, 6 characters) and pseudo sanitizing live in `src/game/room.ts`, shared by both sides. Two rules keep codes from being enumerated: every join attempt is rate-limited, and no other route may answer differently for a live code than for a dead one (an unknown token and an unknown room close the socket the same way, and get the same 404 from `/guess`; leave always answers 204). A pseudo is personal data: stored only in its room's Durable Object, deleted with the room, never logged. A player who leaves it empty is given a French-speaking singer's name at random by the room, one nobody there already goes by (`worker/src/singerNames.ts`: 50 men, 50 women; "Joueur N" only if all 100 are taken, "Toi" only for a member stored without a name).
- **Invite links** (`/salon/<code>`, `src/game/room.ts`): opening one offers to join that room with the code typed in (in the dialog from 880px, on the room's page, the « Salon » tab, below), through the same rate-limited join as a typed code — the link itself asks the server nothing. It is answered with the invite page, index.html under an invitation's link preview (`scripts/lib/invitePage.ts`, emitted by the build as `dist/salon/index.html`, served by `public/_redirects`; the dev server does it on the fly). That preview is the same for every code: never look the room up for it, nor show its host's pseudo.
- **A room's round lives in its Durable Object** (#30), never on a client: a member sends a word (`POST /api/rooms/:code/guess`), the object checks it with the same code as the solo route (`worker/src/round.ts`), keeps it, and sends every member the room's masked view plus its guess list — over the socket on (re)connection and after each guess. The song is pinned the first time the room needs it. Victory, and with it `revealHint`, is the room's, but only the member who completed the title (`RoomRound.winningKey`) sees it straight away. Everyone keeps playing the room's round after the title is found, to uncover the rest of the lyrics together (asked for by the developer: they used to be moved to a solo round of their own). The room never sends the answer to a member who neither completed the title, nor typed its winning word since (kept per day as the round's `solvers`: their own find, celebrated, but no second `win` event), nor pressed "Afficher la réponse" (`POST /api/rooms/:code/answer`, kept per day as the round's `answered`, remembered per room in `roomStorage`): they are sent it veiled (`RoomRound.veiled`, `knowsAnswer` in `worker/src/roomRecords.ts`): no winning guess, `winningKey` or `latest` naming it, the view and the days it won as they stood before the winning word (`RoomDaySummary.veiled`, which the archives follow), and `winner` naming who found it — the answer used to reach everyone and only be hidden on screen. Their words go to the room like anyone's, every member hears of everyone's finds, and they may still reveal a hint for the group (refused to a member who knows the answer, every hint being theirs then). `POST /api/rooms/:code/alone` (a solo round signed from the group's finds but the winning word) stays for tabs running an older build, until they reload. A teammate's close guesses are placed in everyone's lyrics. While in a room, the solo round (`roundStorage`) is set aside untouched; the room's round is never saved locally, only its sealed state and found words as a `GroupSnapshot` (per day and room). Once out of every room (left, expired, or on a later visit, after the day's round has loaded), each snapshot joins the player's own round of its day through `POST /api/round/resume`: the union of both, so nothing found alone or together is lost. A member the answer is hidden from keeps the veiled round's state, sealed without the winning word, so leaving never hands it to them (decided with the developer). An answer and a broadcast can cross: a view only replaces one with fewer guesses.
- **The service worker never answers the API or an invite link** (#79, `src/serviceWorker/routes.ts`): rounds, guesses and rooms always come from the Worker, `/salon/*` from Pages' invite page, and neither is ever cached. A page's address goes to the network first — the app shell kept at install answers only when the network fails or hangs past `NAVIGATION_TIMEOUT_MS` — so a deploy reaches players at their next visit; its install takes the hashed `/assets/*` from the browser's HTTP cache, everything else past it; a new worker takes over at once (`skipWaiting`, `claim`) and deletes every other version's caches. It is registered by production builds only (`src/pwa.ts`), served `no-cache` (`public/_headers`), and stays a classic script with no `import` (`tests/unit/ci/serviceWorker.test.ts`). Offline, the game says `OFFLINE_MESSAGE` ("Hors ligne — reconnecte-toi pour jouer.") instead of failing, keeps a round restored from storage readable, and reloads a round that failed once the network is back (`useOnline`). The page reaches under a notch and a home indicator (`viewport-fit=cover`): whatever sticks to a screen edge keeps its content within `env(safe-area-inset-*)` (`tests/unit/ci/safeArea.test.ts`). A phone's keyboard resizes the page itself (`interactive-widget=resizes-content`, `tests/unit/ci/virtualKeyboard.test.ts`): under Chrome's default, Android browsers placed the sticky dock off the keyboard by their own wrong reckoning of it (`docs/LEARNINGS.md`, 2026-10-19), so never drop it, and never compensate from `visualViewport` instead.
- **LRCLIB data isn't guaranteed clean**: `plainLyrics`/`syncedLyrics` are LRC-format text, not prose. Everything unsung is dropped before masking (`cleanLyrics`) — a player must never be asked to guess `[Refrain]`, `♪`, or the artist out of an `[ar:…]` tag — and a result too thin to be a puzzle is refused (`MIN_LYRIC_WORDS`) so the day's pick falls through to a spare (`SPARES`, `worker/src/catalog.ts`), never to another day's song, which would then be played twice. A result by another artist than the entry's is refused the same way (`bestMatch`, `worker/src/artist.ts`). The catalog is only as good as LRCLIB's copy of it and the suite mocks the network on purpose, so run `npm run catalog:check` after editing `worker/src/catalog.ts`, and whenever a day's round looks wrong. A song added to the catalog needs at least `SHORT_SONG_WORDS` (60) words, or `catalog:check` fails (#87, `scripts/lib/catalogAudit.ts`); the songs chosen up to `LAST_MONTH_BEFORE_MINIMUM` (2027-01) are only warned about, never swapped (decided with the developer), and the Worker itself never judges length, so no day already played can change song over it.
- **A dependency that didn't answer is never a refusal, an empty result, or a substitute** (twice an outage was read as one: `docs/LEARNINGS.md`, 2026-10-05 and 2026-10-18). LRCLIB not answering throws (`LrclibUnavailableError`), the Worker answers 503 with `Retry-After` (a room's socket closes with `ROOM_CLOSE_TRY_AGAIN`), and the client treats it like a network failure (`isTransientFailure`, `src/api/base.ts`): it tries again, and never starts a saved day afresh or drops a snapshot over it. Only an LRCLIB that *answered* with nothing usable moves the day's pick to a spare. Production never plays a stand-in song: `DEV_STANDIN_SONG` (the made-up "Le refuge de novembre") is wired only into `dev:worker`/`dev:all`/`test:e2e`/`dev:debug`, like `DEV_REVEAL_LYRICS`.
- **Songs are prepared a week ahead, never pinned ahead** (`worker/src/prepare.ts`, the Worker's scheduled run every 6 hours, `[triggers]` in `wrangler.toml`): today's song and the next 7 days' are resolved from LRCLIB into `SONGS`, so midnight never waits on LRCLIB, and a pick with no usable lyrics shows up days ahead (`console.warn`, a `prepare` event in `npm run stats`). Only today gets its `day:` pin: a day to come may still have its catalog entry fixed, and takes its rotation's song when played. A run stops at the first day LRCLIB can't be asked about; the next one tries again.
- **One song list per month, always a month ahead** (archives replay the last 30 days): `worker/src/catalog.ts`'s `months` maps each UTC month (`YYYY-MM`) to as many songs as it has days, the month's day N playing its Nth song, with no month missing. A song is played once, ever; a day whose song LRCLIB has no lyrics for plays one of `SPARES` instead, songs scheduled on no day (each with its facts, cover and similarity table like any catalog song). The month after the current one must be listed in full: `tests/unit/worker/catalog.test.ts` fails from the 1st of a month until it is (in production a missing month replays the last one listed instead of failing). A month already played is never edited and an id that has been played is never changed or removed; the days played are pinned in that test (only ever add rows). No song before `FIRST_SONG_DAY` (2026-10-01): the archives show those days as unavailable.
- **Archived days are played through the same round, keyed by day**: `GET /api/round?day=YYYY-MM-DD` serves any day `isPlayableDay` allows (the last `ARCHIVE_DAYS`, from `FIRST_SONG_DAY`, never one to come: tomorrow's song stays secret), on the song that day had. The day is sealed in the state and comes back as `RoundView.day` on every view, guesses and rooms included. With players spread over 30 songs, the Worker keeps that many songs and several similarity tables memoized (least recently used out): never back to one slot.
- **A past day is saved as its sealed state, not its view** (`roundStorage.ts`): a view is tens of kilobytes, thirty would crowd localStorage. Only today's view is kept, for an instant reload, and written only when it shows more words revealed (a miss rewrites the day's state alone; the view holds a revealed count, not a state, and is only resumed when the day's entry agrees with it); any other day is rebuilt by `POST /api/round/resume`, which takes one or more states of the same round (song and day) and merges their found words — only states the Worker sealed, so nothing found can be forged. Two tabs on one day never overwrite each other's finds: each hears the other's saves (`storage` events, `useGame`), merges one holding more through the same resume, and writes its own back over one holding less. The archives screen reads only the summary index (`loadArchive`), which never holds a hidden word's text.
- **The archives screen asks the server nothing** (`ArchivesScreen`): a day never played shows no shape of its title, a day before `FIRST_SONG_DAY` can't be opened, and a day of the archives joins them only once a word is tried on it. Addresses (`src/routes.ts`): `/archives/<day>` is answered with the archives' page, rewritten in `public/_redirects` to `archive-day/index.html` (`ARCHIVE_DAY_PAGE`, `scripts/lib/unlistedPages.ts`) as invite links are, never to an `.html` file nor through a `404.html` (`tests/unit/ci/spaFallback.test.ts`), the rules' `/comment-jouer`, `/archives`, `/jouer-a-plusieurs` and `/mentions-legales` by the pages the build emits for them; an address the archives don't serve becomes `/archives`. The archives and the rules are pages shown over the round (`isPageRoute`): their header button toggles them, and closing one, from that button or the rules' "C'est parti", always goes to today's song, wherever the player came from (decided with the developer); Back still reopens the page.
- **A room plays one day at a time, and everyone follows** (decided with the developer): `RoomSnapshot.day` names it, `POST /api/rooms/:code/day` takes the whole room to another playable day (`round:<day>` in its object, a round per day, kept until midnight; the old single `round` key is read as today's). On the client (`GameScreen`), a change of the room's day moves every member's screen there, and a member going to another day themselves (cover, day bar, "Jouer", Back) moves the room with them; browsing a page (the archives, the rules) moves nothing. Guesses and `/alone` name their day, and one crossing a move is refused (409). The room's round, its card, its news and its answer hidden (or shown, remembered per room and day) belong to the room's day only. Round messages carry a `RoomDaySummary` per day played, written with each guess (never rebuilt per broadcast): in a room, the archives screen shows each day as far as the player got alone or together, never the title of a day the group found without them unless they found its winning word since or asked for the answer (`groupEntry`, following `RoomDaySummary.veiled`). A day the player already won alone stays on their screen as their won round while the room plays it (`useGame`'s `wonAlone`; decided with the developer): the archives said "found", so opening it must too, and nothing of it reaches the others.

## Semantic Proximity Scoring

Cemantix-style hinting: a guess that isn't in the lyrics comes back with a 0-100 proximity score, and one close enough to a hidden word is shown in its place, on a bar shaded along the "Tes mots" chips' cold-to-hot ramp by its score (`proximityNearHeat`), its text always at 4.5:1 or more, until a closer guess or the word itself takes the slot back. The table is precomputed **offline** per song (`npm run similarity:build`); the guess-time path is one KV read plus a couple of lookups — never add runtime inference (including Workers AI) to it. **Only numbers ever cross the wire**: a missed guess's score plus the positions of hidden words it's close to, never their text. With no `SIMILARITY` namespace bound, every score is `null` and the game behaves exactly as before scoring existed — that must stay true.

Full pipeline, commands, scoring rules and model licensing: **`docs/SIMILARITY.md`**. Player-facing setup steps: `README.md`.

## Out of Scope (do not implement without an explicit request)

- Any 3D code or dependency (`three`, `@react-three/fiber`, `@react-three/drei`): dropped for good, not postponed.
- Word-usage counter (V2).
- Push notifications ("la chanson du jour est là"): left out of #79, an issue of their own.
- User accounts, authentication, leaderboard, Cloudflare D1 (V3).
- Monetization of any kind.

## Project Structure

```
/public                  # favicon.svg, favicon-48.png, apple-touch-icon.png, icon-192.png, icon-512.png,
                          # icon-maskable-512.png (the installed app's), og-image.png and og-invite.png
                          # (link previews) — generated from the logo mark + tokens.css by
                          # `npm run favicon:build`, never edited by hand, each PNG icon signed with its
                          # source (favicon.test.ts); manifest.webmanifest; robots.txt, sitemap.xml;
                          # llms.txt (the game summed up for language models);
                          # _redirects (Pages: invite links -> the invite page); _headers (sw.js no-cache, a day of the archives noindex)
/android                 # the Play Store's app: a Trusted Web Activity (Bubblewrap), twa-manifest.json, README.md
/src
  main.tsx               # entry: error reports, today's round asked for, visit, install prompt; then imports mount.tsx
  mount.tsx, App.tsx     # React DOM and the game, a chunk of their own (index.html preloads it); top-level render of GameScreen
  routes.ts              # the screens' addresses: / (today), /archives, /archives/<day>, /comment-jouer,
                          # /jouer-a-plusieurs (the room's page), /mentions-legales; each screen's tab title (routeTitle)
  rules.ts               # the rules' page: its title, description and FAQ (also in its built HTML)
  legal.ts               # the legal page's facts: contact (CONTACT_EMAIL), host, last update
  stats.ts               # the audience report: counts screens, sends it on hiding the tab; the opt-out
  analytics.ts           # the clicks Umami counts: event names, track() -> data-umami-event attributes;
                          # SIGNALS, what it counts that is no click (signal())
  errorReport.ts         # uncaught errors and rejections, reported to the Worker (a few per load, each once)
  roundPrefetch.ts       # today's round, asked for by main.tsx before React renders (fresh loads only)
  pwa.ts                 # registers the service worker (production builds only); OFFLINE_MESSAGE
  reducedMotion.ts       # prefersReducedMotion(), for motion decided in script (confetti, the logo's exit)
  /serviceWorker         # routes.ts: what the worker answers and how (shared with the build); sw.ts: the
                          # worker itself, type-checked by its own tsconfig.json (WebWorker lib)
  roundStorage.ts        # localStorage, one round per day of the archives: state + tried words per day,
                          # today's view (instant reload), a summary index for the archives screen;
                          # deferred/idle writes, flushed on tab hide/close
  roomStorage.ts          # the room the player is in (code, member token), so a reload reconnects;
                          # the answers shown, per room and day
  promoStorage.ts          # when the multiplayer card was closed (this month's count, last day)
  install.ts, installStorage.ts  # how Lyrix can be installed here (the kept prompt, Safari on iOS, installed);
                          # who is offered it, and when it was turned down
  androidApp.ts            # whether the page runs in the Play Store's app, which hides Deezer's content
  tour.ts, tourStorage.ts  # a first visit's guided tour: its steps, where a tip goes; whether it was shown
  tabs.ts                  # the tab bar's tabs in order, where each goes, the one a swipe goes to
  layout.ts                # the phone's and the computer's layout media queries (below 880px or any touch screen)
  historyEntries.ts        # what each history entry the game makes records: its place, the round's entry below
  theme.ts                 # light/dark: stored choice or system setting, applied as <html data-theme>
  /api                    # client.ts: fetchRound (today or a day), resumeRound, submitGuess;
                          # rooms.ts: create/join/leave/guess + socket URL;
                          # base.ts: the Worker's URL (VITE_API_BASE_URL in production)
  /components             # presentational React components (layout: "Lyrix v3" mockup)
    GameScreen.tsx        # top-level layout; wires useRoute(), useGame(day) and useRoom(); shows a page (the
                           # archives, the rules) or a round (today's, or a day's under DayBar); places close guesses
                           # onto the round (slots.ts), owns whether the multiplayer dialog is open, the input ref, and
                           # the "show all lyrics" checkbox's local, unsigned reveal-all toggle
    AppHeader.tsx, Logo.tsx, GroupIcon.tsx, CalendarIcon.tsx, ChevronIcon.tsx  # sticky top bar
                           # (logo: a link to today's song, leaving then coming back in on a click; multiplayer, archives, help, theme), CSS logo mark + wordmark, icons
    HeaderProgress.tsx     # below 880px, the round's progress in the header, in place of its buttons
    TabBar.tsx, NoteIcon.tsx, MoreIcon.tsx  # below 880px, the bar of tabs along the bottom edge: round, archives, room, "Plus" (the rules)
    RoomScreen.tsx         # the room's page (/jouer-a-plusieurs), the tab bar's "Salon": the dialog's forms or room, as a screen
    ArchivesScreen.tsx, ArchiveCover.tsx  # the last 30 days as covers, from loadArchive() only (no network)
    DayBar.tsx, RouteLink.tsx  # a day of the archives: its date, the days either side; an <a> that
                               # changes screen in place
    VictoryFoot.tsx        # under a won round: today's points to the archives, a day's to the next one
    InstallOffer.tsx, InstallAppAction.tsx, InstallIcons.tsx  # the victory panel's offer to install Lyrix; the
                           # rules' page's "Installer l'appli"; Safari's share and add icons, its two taps
    ThemeToggle.tsx         # header's sun/moon button; the theme is its own local state
    ThemePicker.tsx         # below 880px, the rules' page's "Apparence" card: light, dark, or Auto (the system's)
    GroupFoundBanner.tsx   # "X a trouvé la chanson pour le groupe" + "Afficher la réponse" (#30)
    NewSongNotice.tsx      # today's round still on screen past UTC midnight (and a 2-minute grace): says the
                           # song changed, "Jouer la nouvelle" reloads; never on a won round, a day, or in a room
    TitleGuess.tsx         # masked title, victory panel, and the "show all lyrics"
                           # checkbox once won (RoundView.victory), controlled by GameScreen;
                           # on a live win, its words pop in turn (`is-celebrating`, #42)
    Celebration.tsx, confetti.ts  # the win's confetti burst (portalled, fixed, aria-hidden), mounted
                                  # by TitleGuess on a live win only; none under reduced motion
    VictoryCover.tsx       # victory panel's album cover from the Worker, shown once loaded, nothing without one
    VictoryPreview.tsx     # the song's 30-second extract from the Worker, a record sliding out of the sleeve
    vinylSpin.ts           # the record's label turning: up to speed on play, slowing to a stop on pause
    NextSongCountdown.tsx  # victory panel's countdown to the next UTC midnight (local tick)
    LyricsBody.tsx          # masked lyrics, grouped by section; takes the reveal-all toggle
    TokenRun.tsx             # one line: keeps each word on one line with its punctuation
    WordToken.tsx           # one token: found word (last found highlighted), bar, close-guess
                            # bar, revealed-via-checkbox text (DisplayToken.revealHint), dev
                            # hint; a tapped or focused bar shows its letter count (local state);
                            # screen readers read "mot caché, N lettres", never the underscores
    heatStyle.ts             # inline --heat a chip, or a close guess's bar, is shaded with
    GuessForm.tsx             # sticky guess dock: input, feedback line, shake on a miss
    ProgressCard.tsx, TriedWords.tsx, plural.ts  # side column: % revealed + counts; past guesses,
                                      # sorted by score;
                                      # "Mots du groupe" in a room, a colour dot per chip
                                      # (below 880px, a sheet: `inSheet`)
    HintsCard.tsx, HintSheet.tsx, HintIcon.tsx  # "Indices" card under "Tes mots" (below 880px, a sheet,
                              # like it); the sheet the dock's "Choisir" opens on a phone; pictograms
    HintAudio.tsx             # the extract hint's player, once revealed: a press plays its 5 seconds
    DockShortcuts.tsx         # below 880px, atop the dock: "N mots" and "Indices", each opening its card as a sheet
    LegalNotice.tsx           # legal notice + privacy policy (/mentions-legales), linked from every screen's footer
                              # (below 880px, from the "Plus" tab's page alone, as asked for by the developer);
                              # the credits (lyrics source, fonts, the frWac2Vec model, CC BY 3.0)
    Modal.tsx, HowToPlay.tsx   # dialog shell (Escape/backdrop, exit animation; a bottom sheet below 880px
                              # as the "sheet" variant); the rules' page (/comment-jouer):
                              # a short summary with sample close-guess bars, and a FAQ (native <details>) beside it from 880px
    MultiplayerModal.tsx      # rooms (#29): "Créer un salon" / "Rejoindre" tabs, or the room once in one;
                              # opened on "Rejoindre" by an invite link (GameScreen reads the path)
    RoomCard.tsx, RoomMembers.tsx, CopyButton.tsx, playerColor.ts  # dark "Salon" card, member
                              # list/grid, code/invite link copy ("Copié !" flash; share sheet on
                              # a phone), a player's stable colour
    ProductTour.tsx            # a first visit's guided tour over the round (portalled; "Passer" on every step)
    TourInvite.tsx             # the invitation to it, in the guess dock's place until answered
    MultiplayerPromo.tsx       # "Chercher à plusieurs" card (side column: none below 880px), hidden while in a room, or once closed from
                               # its cross: for the UTC day, for the month after 5 times (promoStorage.ts)
  /hooks
    useGame.ts              # round/guess state machine; hydrates from roundStorage before network;
                            # in a room, plays the room's round instead (fed by useRoom, #30);
                            # `celebration`: a guess of the player's own just completed the title (#42)
    gameTypes.ts, gameState.ts  # what useGame shows (tried words, feedback, notices); its state and the pure
                                # questions asked of it (which round is on screen, merging word lists)
    sharedRound.ts, gameNotices.ts  # a room's round as useGame keeps it; the dock's lines about teammates and hints
    roundLoading.ts           # loading a day's round: saved state resumed, prefetch, the song-unavailable retry
    useRovingBlanks.ts       # one tab stop per title/lyrics, arrow keys move between bars (#33)
    useSwipeTabs.ts           # below 880px, a sideways swipe moves to the tab beside (passive touch listeners)
    useSheetDrag.ts           # below 880px, a sheet pulled down by its grip closes (written to the DOM, no state)
    useRoute.ts               # the screen shown, in step with the address bar (History API, no router)
    useOnline.ts              # whether the device is offline (only navigator.onLine === false is)
    keyboardDismiss.ts        # a phone's keyboard closed with a field still focused (Android's Back): blurs it
    stickyFit.ts              # the side column's height as a CSS variable, so it sticks by its bottom when taller
                              # than the screen (a ResizeObserver, no React state)
    useRoom.ts                # room state, its WebSocket (reconnect with backoff, keep-alive); room
                              # events reach the dock's feedback line through useGame's announce(),
                              # round messages go to useGame's receiveRoomRound()
  /game                       # masking/matching/normalization — framework-agnostic, unit-tested,
                               # imported by BOTH the frontend and the Worker
    types.ts, tokenize.ts, normalize.ts  # wire contract; word/non-word tokenizer (elisions,
                                          # digit runs); case/accent-insensitive matching key
    analyze.ts               # one tokenize+normalize pass per song, memoized (see "Performance")
    mask.ts                   # masked DisplayToken views + victory check
    progress.ts                # share of word occurrences revealed (progress card)
    daily.ts                    # UTC day keys, the archives' window (ARCHIVE_DAYS, FIRST_SONG_DAY),
                                 # time until the next song, countdown format
    similarity.ts, functionWords.ts, slots.ts  # 0-100 proximity scale; excluded function words;
                                                # addressing hidden words by position
    delta.ts                    # applying a guess's delta to the view, line by line; revealed counts
    hints.ts                    # the three hints and the extract (AUDIO_HINT): ids, labels, thresholds, what may be
                                 # revealed, the card's wording
    visit.ts                    # the audience report's contract: screens, campaign fields, cleaning them
    clientError.ts               # a browser's error report: its fields, addresses scrubbed, bounds
    unknownWord.ts              # a guess that is no word: the 422's code, body and the player's message
    room.ts                     # rooms' wire contract: codes, pseudos, close codes, room round, message
                                 # parsing; invite link paths
    archive.ts, frenchDates.ts  # the archives' days (status, what's left to find, a cover's title size);
                                 # days written in French, in UTC
  /assets/fonts              # the web fonts (woff2, latin + latin-ext) and their OFL texts
  /styles                    # fonts.css (@font-face, self-hosted), tokens.css (v3 light + dark palettes), global.css (keyframes), game.css
                             # (layout; breakpoints are CSS media queries, never JS)
/worker/src
  index.ts                  # Hono app: GET /api/round (?day= for an archived day), POST /api/round/resume
                            # (view from sealed states, merged), POST /api/guess, mounts /api/rooms; exports Room
  round.ts                    # checking a guess and building the masked view: shared by solo and rooms
  freshRound.ts               # GET /api/round's body per song, day and config, built once per isolate
  room.ts, roomRoutes.ts      # the Room Durable Object (members, its day, a round per day, expiry alarm);
                              # /api/rooms routes
  roomRecords.ts              # what a room stores (members, rounds) and the pure questions asked of it
  deezer.ts, covers.ts        # Deezer search client; a song's cover + track id (media:<id> in SONGS), cover tokens,
                              # GET /api/cover/<token>, the scheduled run's covers
  preview.ts                  # GET /api/preview/<token>: a won song's Deezer extract, fetched and served (byte ranges)
  hintAudio.ts                # GET /api/hint-audio/<token>: the extract hint, its first seconds cut (no tag); its token
  coverOverrides.ts           # generated (npm run covers:embed): covers supplied by hand, from worker/covers/*.jpg
  catalog.ts                  # curated {id, artist, title} lists, one per month -> deterministic daily pick
  lrclib.ts, lyrics.ts          # LRCLIB /api/search client; cleanLyrics (drops LRC markup: timestamps,
                                 # id tags, section headers, instrumental filler) + section parsing
  cache.ts                       # Workers Cache API wrapper, no-ops under plain-Node Vitest
  resolveSong.ts, songs.ts         # catalog entry -> playable Song (null below MIN_LYRIC_WORDS);
                                    # isolate memo, SONGS KV, day pins, fallback chain (only on an answer
                                    # with no lyrics), SongUnavailableError -> 503; dev stand-in song
  similarity.ts, sampleSimilarity.ts # reads the precomputed KV table per guess; dev/e2e placeholder
  lexicon.ts, lexicon.txt             # whether the game knows a guessed word; the word list, generated
                                      # (npm run lexicon:build), never edited by hand
  songFacts.ts                        # each song's decade, artist type and style: the hints' text, server-only
  prepare.ts                          # the scheduled run: the week's songs resolved ahead of their day
  events.ts, visit.ts                 # statistics: the events' fields (EVENT_FIELDS), recordEvent; POST /api/visit
  clientError.ts                      # POST /api/client-error: a browser's error, logged and counted
  state.ts                            # AES-GCM-sealed round state (songId + foundKeys + day + guess count +
                                      # hints revealed) via Web Crypto
/worker
  wrangler.toml              # Worker config: ROOMS Durable Object + migration, room rate limits,
                              # SIMILARITY and SONGS namespaces, EVENTS dataset, scheduled runs
  wrangler.debug.toml         # same Worker + a local-only SIMILARITY namespace (npm run dev:debug)
  lexicon/extra.txt           # words the game knows beyond the French word list, curated by hand
/scripts                     # Node tooling via tsx, never bundled into the Worker
  ensure-dev-vars.ts, check-catalog.ts, build-lexicon.ts, stats.ts, canary.ts, convert-embeddings.ts, build-similarity-table.ts,
  dev-debug.ts, inspect-similarity-table.ts, build-favicon.ts, graph-update.ts
  /lib/embeddings.ts, vocabulary.ts, similarityTable.ts, debugMode.ts, devVars.ts, catalogAudit.ts,
       favicon.ts, socialImage.ts, umami.ts (Vite plugin: Umami's script, production builds only), stats.ts (the stats script's queries and tables), canary.ts (the daily production checks), invitePage.ts (+ its Vite plugin),
       rulesPage.ts (Vite plugin: comment-jouer.html, the rules' title, canonical link and FAQPage),
       unlistedPages.ts (Vite plugin: mentions-legales.html and archives.html, own title, canonical link, noindex), htmlPage.ts (rewriting index.html's tags), apiPreconnect.ts (Vite plugin:
       index.html preconnects to the API's origin in production), appChunkPreload.ts (Vite plugin: index.html
       preloads the game's chunk, src/mount.tsx, alongside the entry), serviceWorker.ts (Vite plugin:
       /sw.js, bundled on its own as a classic script, with the build's file list), graphFixes.ts,
       graphSeed.ts
/tests
  /unit/game, /unit/worker, /unit/scripts, /unit/storage, /unit/components, /unit/api, /unit/ci,
  /unit/serviceWorker         # the worker's routes and handlers, against a fake scope (its tsconfig)
  /e2e                        # Playwright; fixtures/similarity-table.json stands in for a built table;
                              # pwa.spec.ts runs on the production build (`npm run preview`)
/docs
  LEARNINGS.md, SIMILARITY.md
```

**Anti-cheat shape**: the Worker is the only code that ever sees unmasked lyrics. Every response sends already-masked display tokens plus an opaque `state` string encoding the song and the words found so far, sealed with AES-GCM (key derived from `STATE_SECRET`); the client only echoes it back. This keeps the Worker stateless while making forged "already found" progress impossible. Sealed, not just signed, and `RoundView` carries no song id: catalog ids are slugs of the title (#40), so nothing a client receives may name the song before victory — pinned by `tests/unit/worker/titleLeak.ts`'s checks. A guess delta reveals exactly the tokens a full view would turn `revealed`, a found word's own occurrences, and nothing on a miss (`tests/unit/worker/guessDelta.test.ts`).

**Dev wiring**: `vite.config.ts` proxies `/api/*` (WebSockets included, for rooms) to the Worker at `localhost:8787`, so the frontend always calls a relative `/api/...` URL in dev and production. `src/game` is not a published package — the root and Worker `tsconfig.json` each `include` it by relative path, so Vite and Wrangler bundle it independently from the same source.

## Configuration

`STATE_SECRET` (the key the Worker signs round state with) is the only secret the app needs. Local dev reads it from `worker/.dev.vars` (created automatically by `predev:worker`), production from `wrangler secret put STATE_SECRET`. It is deliberately **not** in `wrangler.toml`: Cloudflare rejects a `var` and a `secret` sharing one binding name.

Two standing rules — a missing `worker/.dev.vars` has broken CI once and a developer's machine once, both times as an opaque Web Crypto `DataError`:

- **A gitignored config file is never a manual setup step.** Script its creation and hang the script off the command that needs it. A README step is a step someone will skip, and CI skips it every time.
- **Missing configuration must name itself.** Anything read from `env` is checked where it is read, with an error naming which variable is missing and how to set it, in both dev and production.

## Deployment

- Frontend to Cloudflare Pages, API to Cloudflare Workers, via Wrangler.
- GitHub Actions: run tests, then deploy on merge to `main`.
- The `Room` Durable Object ships with the Worker: its class and storage come from `[[migrations]]` in `worker/wrangler.toml`, applied by the deploy itself. Never edit or remove a migration that has shipped; renaming or deleting the class takes a new tag. `wrangler.debug.toml` repeats every binding but the KV one (`tests/unit/ci/debugMode.test.ts`).

## graphify

This project maintains a knowledge graph at `graphify-out/` (god nodes, community structure, cross-file relationships) via the `/graphify` skill. Only the semantic cache (`graphify-out/cache/semantic/`, the paid LLM extraction of the docs) is committed; the graph itself (`graph.json`, `graph.html`, `GRAPH_REPORT.md`, `manifest.json`) is rebuilt from it and the code, and is gitignored — committing it turned every code change into a diff of thousands of lines. `.graphifyignore` keeps the skill's own docs out of the graph.

- **Code changes**: `npm run graph:update` — seeds `graph.json` with the semantic cache, runs `graphify update .` (AST only: free, seconds), then drops the edges graphify is known to get wrong here (`scripts/lib/graphFixes.ts`; add one there, with its reason). Never run bare `graphify update .` on a fresh clone: it keeps only the doc nodes an existing `graph.json` already holds. In cloud sessions the SessionStart hook (`.claude/hooks/session-start.sh`) runs it on every start.
- **Doc changes** (`*.md`, `ci.yml`, `index.html`) need a semantic re-extraction: `/graphify . --update` in Claude Code, which costs tokens — batch it rather than running it per edit, and commit the new `cache/semantic/` entries (`🔧 chore(graphify): refresh the semantic cache`).
- `graphify update` re-clusters and names communities after their hub node; curated names don't survive it. Known graphify defects are logged in `docs/LEARNINGS.md` (2026-09-29, 2026-09-30).

- For codebase questions, first run `graphify query "<question>"` (build the graph with `npm run graph:update` if `graphify-out/graph.json` is missing); `graphify path "<A>" "<B>"` for relationships, `graphify explain "<concept>"` for focused concepts.
- If `graphify-out/wiki/index.md` exists, use it for broad navigation instead of raw source browsing.
- Read `graphify-out/GRAPH_REPORT.md` only for broad architecture review or when query/path/explain don't surface enough.
- After modifying code, run `npm run graph:update` (not bare `graphify update .`) to keep the graph current.

## Reference docs

- `docs/LEARNINGS.md` — dated log of gotchas and bug root causes; read before repeating past mistakes, write to after finding a new one.
- `docs/SIMILARITY.md` — full semantic proximity scoring pipeline, tuning constants, and rules; read before touching similarity/scoring code.
