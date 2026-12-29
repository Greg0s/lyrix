import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { isAndroidApp } from "../androidApp";
import { daysToFind, groupEntry, nextDayToFind, type ArchiveEntry } from "../game/archive";
import type { ExtractHint } from "../game/hints";
import { revealedPercent } from "../game/progress";
import { parseInvitePath } from "../game/room";
import { closestGuessBySlot, createNearPlacer } from "../game/slots";
import { unknownWordMessage } from "../game/unknownWord";
import { watchKeyboardDismiss } from "../hooks/keyboardDismiss";
import { trackStickyHeight } from "../hooks/stickyFit";
import { useGame } from "../hooks/useGame";
import type { Feedback } from "../hooks/gameTypes";
import { SONG_UNAVAILABLE_MESSAGE } from "../hooks/roundLoading";
import { useOnline } from "../hooks/useOnline";
import { useRoom } from "../hooks/useRoom";
import { useRoute } from "../hooks/useRoute";
import { SWIPE_MEDIA, useSwipeTabs } from "../hooks/useSwipeTabs";
import { OFFLINE_MESSAGE } from "../pwa";
import { isAnswerRevealed } from "../roomStorage";
import { loadArchive } from "../roundStorage";
import { isTourSeen, markTourSeen } from "../tourStorage";
import { utcDay } from "../game/daily";
import { baseKey } from "../game/normalize";
import { ARCHIVES, HELP, isPageRoute, LEGAL, ROOM, roundRoute, TODAY } from "../routes";
import { AppHeader } from "./AppHeader";
import { ArchivesScreen } from "./ArchivesScreen";
import { DayBar } from "./DayBar";
import { DockShortcuts } from "./DockShortcuts";
import { playerColor } from "./playerColor";
import { GroupFoundBanner } from "./GroupFoundBanner";
import { NewSongNotice } from "./NewSongNotice";
import { GuessForm, type GuessFeedback } from "./GuessForm";
import { HintSheet } from "./HintSheet";
import { HintsCard } from "./HintsCard";
import { HowToPlay } from "./HowToPlay";
import { LegalNotice } from "./LegalNotice";
import { LyricsBody } from "./LyricsBody";
import { MultiplayerModal, type Tab as MultiplayerTab } from "./MultiplayerModal";
import { Modal } from "./Modal";
import { MultiplayerPromo } from "./MultiplayerPromo";
import { ProductTour } from "./ProductTour";
import { ProgressCard } from "./ProgressCard";
import { RoomCard } from "./RoomCard";
import { RoomScreen } from "./RoomScreen";
import { RouteLink } from "./RouteLink";
import { TabBar } from "./TabBar";
import { TitleGuess } from "./TitleGuess";
import { TourInvite } from "./TourInvite";
import { TriedWords } from "./TriedWords";

function feedbackMessage({ word, found, duplicate, unknown, nearCount }: Feedback): string {
  if (duplicate) return `« ${word} » a déjà été proposé.`;
  if (unknown) return unknownWordMessage(word);
  if (found) return `« ${word} » trouvé !`;
  if (nearCount === 0) return `« ${word} » n’y est pas.`;
  // A close word can land far down the lyrics, out of sight: say so, or the hint goes unnoticed.
  const where = nearCount === 1 ? "d’un mot caché" : `de ${nearCount} mots cachés`;
  return `« ${word} » n’y est pas, mais il est proche ${where}.`;
}

/**
 * "hints": picking a hint the dock just offered (HintSheet). "words" and
 * "hint-list": the side column's cards as sheets, from the dock's buttons
 * below 880px, where the side column is out of the page.
 */
type Dialog = "multiplayer" | "hints" | "words" | "hint-list" | null;

/** A phone or tablet: its primary pointer is a finger, and focusing a text input opens its keyboard. */
function isTouchScreen(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

/** Below 880px: the phone's layout, where the room is a tab of its own rather than a dialog (game.css). */
function isPhoneLayout(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(SWIPE_MEDIA).matches;
}

export function GameScreen(): ReactElement | null {
  // `day`: the round played, null for today's song (see useRoute's gameDay).
  const { route, gameDay: day, navigate, navigateTab } = useRoute();
  // On a phone, a sideways swipe moves to the tab beside the one shown, as a tap on it does.
  useSwipeTabs(route, navigateTab);
  const game = useGame(day);
  // Room events ("X a rejoint le salon.", a teammate's guess) go to the guess
  // dock's feedback line; the room's round replaces the solo one (#30).
  const room = useRoom(game.announce, game.receiveRoomRound, game.setRoomSession);

  // On a phone, the tab bar hides while a field has focus (game.css): once the
  // keyboard goes down with the field still focused (Android's Back), the
  // field lets go, and the bar comes back.
  useEffect(() => (isTouchScreen() ? watchKeyboardDismiss() : undefined), []);
  // An invite link (/salon/<code>) offers to join that room, unless the player
  // is in it already: in the dialog from 880px, on the room's page (its tab)
  // below, where the room is a tab and not a dialog. It is only offered once:
  // closing the dialog, or leaving the room's page, drops it.
  const [invite, setInvite] = useState(() => parseInvitePath(window.location.pathname));
  const [inviteOnPage] = useState(() => invite !== null && invite !== room.view?.code && isPhoneLayout());
  const [dialog, setDialog] = useState<Dialog>(() =>
    invite !== null && invite !== room.view?.code && !inviteOnPage ? "multiplayer" : null
  );
  // The address goes back to the home page, or to the room's page, so a reload
  // doesn't offer the room again, and what the player copies from the address
  // bar is the game's URL. Before any dialog takes a history entry of its own.
  useLayoutEffect(() => {
    if (parseInvitePath(window.location.pathname) === null) return;
    if (inviteOnPage) navigate(ROOM, { replace: true, count: false });
    else window.history.replaceState(window.history.state, "", `/${window.location.search}${window.location.hash}`);
  }, [inviteOnPage, navigate]);
  const sawRoomPage = useRef(false);
  useEffect(() => {
    if (!inviteOnPage) return;
    if (route.name === "room") sawRoomPage.current = true;
    else if (sawRoomPage.current) setInvite(null);
  }, [inviteOnPage, route.name]);
  // A room plays one day's song at a time, and everyone in it follows (#B).
  // When the room's day changes, the screen goes there; a player on a page
  // (the archives, the rules) when the room first says where it is stays there.
  const { roomDay } = game;
  const lastRoomDay = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastRoomDay.current;
    lastRoomDay.current = roomDay;
    if (roomDay === null || previous === roomDay) return;
    if (isPageRoute(route) ? previous === null : (day ?? utcDay()) === roomDay) return;
    navigate(roundRoute(roomDay, utcDay()));
  }, [roomDay, route, day, navigate]);
  // From the room's page, after a join or "Chercher ensemble": the round the
  // room plays, so going there never takes the room elsewhere (today's song
  // until the room says where it is: the effect above follows it then).
  const playRoom = useCallback(() => {
    setInvite(null);
    navigate(roundRoute(roomDay, utcDay()));
  }, [roomDay, navigate]);
  // And when the player goes to another day themselves (a cover, the day
  // bar, "Jouer", Back), the whole room goes with them. Browsing a page moves nothing.
  const { moveTo } = room;
  const inRoom = room.view !== null;
  const lastDay = useRef(day);
  useEffect(() => {
    const moved = lastDay.current !== day;
    lastDay.current = day;
    if (!moved || !inRoom || roomDay === null || isPageRoute(route)) return;
    const target = day ?? utcDay();
    if (target !== roomDay) moveTo(target);
  }, [day, inRoom, roomDay, route, moveTo]);
  const inputRef = useRef<HTMLInputElement>(null);
  // Checked for one round: another day, another song, whose lyrics start hidden again.
  const [revealedDay, setRevealedDay] = useState<string | null | undefined>(undefined);
  const revealAllLyrics = revealedDay !== undefined && revealedDay === day;
  const openArchives = useCallback(() => navigate(ARCHIVES), [navigate]);
  // The header's page buttons toggle: pressed on their own page, they close it,
  // always to today's song, wherever the player came from (decided with the
  // developer). Back still reopens the page, as after any link.
  const goToday = useCallback(() => navigate(TODAY), [navigate]);
  const onArchivesPage = route.name === "archives";
  const onHelpPage = route.name === "help";
  const toggleArchives = useCallback(
    () => navigate(onArchivesPage ? TODAY : ARCHIVES),
    [onArchivesPage, navigate]
  );
  const toggleHelp = useCallback(() => navigate(onHelpPage ? TODAY : HELP), [onHelpPage, navigate]);
  const playDay = useCallback((target: string) => navigate({ name: "day", day: target }), [navigate]);
  // What had focus when a dialog opened (its button), to hand it back on a touch screen.
  const openerRef = useRef<HTMLElement | null>(null);
  const openDialog = useCallback((which: Exclude<Dialog, null>) => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDialog(which);
  }, []);
  // The tab the multiplayer dialog opens on: "Rejoindre" from the header, "Créer
  // un salon" from the side column's "Chercher à plusieurs" card, which offers it.
  const [multiplayerTab, setMultiplayerTab] = useState<MultiplayerTab>("join");
  const openMultiplayer = useCallback(() => {
    setMultiplayerTab("join");
    openDialog("multiplayer");
  }, [openDialog]);
  const openCreateRoom = useCallback(() => {
    setMultiplayerTab("create");
    openDialog("multiplayer");
  }, [openDialog]);
  const openHints = useCallback(() => openDialog("hints"), [openDialog]);
  const openWordsSheet = useCallback(() => openDialog("words"), [openDialog]);
  const openHintList = useCallback(() => openDialog("hint-list"), [openDialog]);
  // Once a dialog is gone, the player is back to guessing: give them the input.
  // Not on a touch screen, where focusing the input pops the on-screen keyboard
  // up over the page the player just came back to: focus goes back to the
  // button that opened the dialog, and the player taps the input when ready.
  const closeDialog = useCallback(() => {
    setDialog(null);
    setInvite(null);
    const opener = openerRef.current;
    openerRef.current = null;
    if (!isTouchScreen()) inputRef.current?.focus();
    else if (opener?.isConnected) opener.focus();
  }, []);
  const toggleRevealAllLyrics = useCallback(
    () => setRevealedDay((revealed) => (revealed === day ? undefined : day)),
    [day]
  );
  // The guided tour, for a first visit only (src/tourStorage.ts). Never for a
  // player with a day already in the archives: they played before it existed.
  const [tourPending, setTourPending] = useState(() => !isTourSeen() && Object.keys(loadArchive()).length === 0);
  // First offered in the dock's place (TourInvite), taken only if the player says so.
  const [tourStarted, setTourStarted] = useState(false);
  const startTour = useCallback(() => setTourStarted(true), []);
  // Asked for again from the rules' page ("Revoir la visite guidée"): the tour
  // itself, straight away, over today's song, won or not.
  const [tourReplay, setTourReplay] = useState(false);
  const replayTour = useCallback(() => {
    setTourReplay(true);
    navigate(TODAY);
  }, [navigate]);
  // Gone, the player is back to guessing, as after a dialog (see closeDialog).
  // After the commit: declined, the invitation still holds the input's place.
  const finishTour = useCallback(() => {
    setTourPending(false);
    setTourReplay(false);
  }, []);
  const tourOn = tourPending || tourReplay;
  const tourWasOn = useRef(tourOn);
  useEffect(() => {
    const done = tourWasOn.current && !tourOn;
    tourWasOn.current = tourOn;
    if (done && !isTouchScreen()) inputRef.current?.focus();
  }, [tourOn]);
  const { submit } = game;
  const onSubmit = useCallback(() => void submit(), [submit]);
  // A word of the player's own just won the round: on a phone, the keyboard
  // goes down, so the victory panel isn't left under it (nor the tab bar off screen).
  const { celebration } = game;
  useEffect(() => {
    if (celebration > 0 && isTouchScreen()) inputRef.current?.blur();
  }, [celebration]);

  // A round that couldn't load for want of a network loads by itself once
  // the network is back: the player was told to reconnect, not to retry.
  const online = useOnline();
  const wasOnline = useRef(online);
  const { loadRound } = game;
  const loadFailed = game.error !== null && game.round === null;
  useEffect(() => {
    const back = online && !wasOnline.current;
    wasOnline.current = online;
    if (back && loadFailed) void loadRound();
  }, [online, loadFailed, loadRound]);

  // Derived above the early returns below, so the hooks run on every render.
  // Each walks the whole round or the whole guess list, and each is memoized
  // on what it reads rather than recomputed per render: that is what keeps a
  // keystroke from re-rendering the lyrics, which have nothing to do with the
  // word being typed.
  const { round, triedWords } = game;
  // Every hidden word shows the closest miss so far; a revealed word always shows itself.
  // Handed the previous placement, so every line a guess didn't touch comes
  // back as the same array and its TokenRun skips rendering.
  const [placeNear] = useState(createNearPlacer);
  const slots = useMemo(
    () => (round ? placeNear(round, closestGuessBySlot(triedWords)) : null),
    [placeNear, round, triedWords]
  );
  const percent = useMemo(() => (round ? revealedPercent(round) : 0), [round]);
  const foundCount = useMemo(() => triedWords.filter((word) => word.found).length, [triedWords]);
  // Where the victory panel points next: read from storage once the round is
  // won, never per keystroke. The round on screen counts for neither, so a
  // write of it still pending makes no difference.
  const won = round?.victory === true;
  const archivesAhead = useMemo(() => {
    if (!won) return { daysLeft: 0, nextDay: null };
    const archive = loadArchive();
    return { daysLeft: daysToFind(archive).length, nextDay: day === null ? null : nextDayToFind(archive, day) };
  }, [won, day]);

  // Over a round still to find, once nothing else is open (an invite link's
  // dialog comes first). Marked seen the moment it shows: offered once, ever.
  const showTour =
    tourPending && (route.name === "today" || route.name === "day") && round !== null && !won && dialog === null;
  useEffect(() => {
    if (showTour) markTourSeen();
  }, [showTour]);
  const showReplay = tourReplay && route.name === "today" && round !== null && dialog === null;

  // In a room, its days as this player may see them, for the archives screen.
  const { roomDays, roomRevealed } = game;
  const roomCode = room.view?.code ?? null;
  const member = room.view?.you ?? null;
  const groupDays = useMemo(() => {
    if (roomCode === null || member === null || roomDays.length === 0) return null;
    const days: Record<string, ArchiveEntry> = {};
    for (const summary of roomDays) {
      // The room's day: the answer may have just been shown, before storage is read again.
      const revealed = (summary.day === roomDay && roomRevealed) || isAnswerRevealed(roomCode, summary.day);
      days[summary.day] = groupEntry(summary, revealed);
    }
    return days;
  }, [roomDays, roomCode, member, roomDay, roomRevealed]);

  // The room's round: who revealed which hint, named and coloured from the player's side.
  const { playingRoom, roomHints } = game;
  const hintGroup = useMemo(
    () => (playingRoom && member !== null ? { you: member, hints: roomHints } : null),
    [playingRoom, member, roomHints]
  );

  // A round on screen, loaded: the header shows its progress below 880px.
  const onRound = (route.name === "today" || route.name === "day") && round !== null;
  const roundHints = round?.hints;
  // The Android app never mentions the extract, whatever the song has.
  const extract: ExtractHint = isAndroidApp() ? "hidden" : game.noHintAudio ? "missing" : "offered";
  const roomGroup = useMemo(() => (playingRoom && member !== null ? { you: member } : null), [playingRoom, member]);
  const header = (
    <AppHeader
      roomPlayers={room.view ? room.view.members.length : null}
      onOpenMultiplayer={openMultiplayer}
      archivesOpen={onArchivesPage}
      onToggleArchives={toggleArchives}
      helpOpen={onHelpPage}
      onToggleHelp={toggleHelp}
      onNavigate={navigate}
      percent={onRound ? percent : null}
      foundCount={foundCount}
      triedCount={triedWords.length}
    />
  );
  const dialogs = (
    <>
      {dialog === "hints" && round?.hints ? (
        <HintSheet
          hints={round.hints}
          group={playingRoom}
          onReveal={game.revealHint}
          onClosed={closeDialog}
          extract={extract}
        />
      ) : null}
      {dialog === "words" ? (
        <Modal title={roomGroup ? "Mots du groupe" : "Tes mots"} onClosed={closeDialog} variant="sheet">
          {() => <TriedWords triedWords={triedWords} group={roomGroup} inSheet />}
        </Modal>
      ) : null}
      {dialog === "hint-list" && roundHints ? (
        <Modal title="Indices" onClosed={closeDialog} variant="sheet">
          {() => (
            <HintsCard
              hints={roundHints}
              victory={round?.victory === true}
              group={hintGroup}
              revealing={game.revealingHint}
              onReveal={game.revealHint}
              extract={extract}
              inSheet
            />
          )}
        </Modal>
      ) : null}
      {dialog === "multiplayer" ? (
        <MultiplayerModal
          room={room.view}
          invite={invite}
          tab={multiplayerTab}
          onCreate={room.create}
          onLeave={room.leave}
          onJoin={room.join}
          onClosed={closeDialog}
        />
      ) : null}
    </>
  );
  // Every screen links the legal notice but the notice itself. Below 880px,
  // only the "Plus" tab's page does (game.css; asked for by the developer).
  const footer =
    route.name === "legal" ? null : (
      <footer className={route.name === "help" ? "lyrix-footer is-more" : "lyrix-footer"}>
        <RouteLink to={LEGAL} onNavigate={navigate}>
          Mentions légales et confidentialité
        </RouteLink>
      </footer>
    );
  const shell = (content: ReactNode) => (
    <div className="lyrix-app">
      {header}
      {content}
      {footer}
      <TabBar route={route} roomPlayers={room.view ? room.view.members.length : null} onNavigate={navigateTab} />
      {dialogs}
    </div>
  );

  if (route.name === "archives") return shell(<ArchivesScreen onNavigate={navigate} group={groupDays} />);
  if (route.name === "help") return shell(<HowToPlay onClose={goToday} onReplayTour={replayTour} />);
  if (route.name === "legal") return shell(<LegalNotice onClose={goToday} />);
  if (route.name === "room") {
    return shell(
      <RoomScreen
        room={room.view}
        invite={inviteOnPage ? invite : null}
        onCreate={room.create}
        onJoin={room.join}
        onLeave={room.leave}
        onPlay={playRoom}
      />
    );
  }

  if (game.error && !round) {
    return shell(
      <main className="lyrix-main is-message">
        <div className="lyrix-card lyrix-message">
          <p role="alert">
            {!online
              ? OFFLINE_MESSAGE
              : game.songUnavailable
                ? SONG_UNAVAILABLE_MESSAGE
                : "Impossible de charger la partie."}
          </p>
          <button type="button" className="lyrix-button" onClick={() => void game.loadRound()}>
            Réessayer
          </button>
        </div>
      </main>
    );
  }

  if (!round || !slots) {
    return shell(
      <main className="lyrix-main is-message">
        <div className="lyrix-card lyrix-message">
          <p>Chargement de la partie…</p>
        </div>
      </main>
    );
  }

  const { feedback, notice } = game;
  // In a room, the dock's line carries the colour of whoever proposed the word.
  const you = room.view?.you ?? null;
  const group = game.playingRoom && you !== null ? { you } : null;
  // A teammate's find is highlighted like the player's own, while it is the latest news.
  // A found "j'aime" highlights its "aime" (the key the lyrics' words are compared by).
  const foundKey = notice ? (notice.foundKey ?? null) : feedback?.found ? feedback.key : null;
  const lastFoundKey = foundKey === null ? null : baseKey(foundKey);
  let guessFeedback: GuessFeedback | null = null;
  // No network: nothing the player sends can be checked, and nothing a room
  // sends arrives, so that is what the line says until it comes back.
  // Otherwise, whatever happened last: a notice is cleared by the next
  // guess's outcome (useGame), so while there is one, it is the newest thing
  // to say. Only the player's own misses shake the input: a teammate's is
  // just news.
  if (!online) {
    guessFeedback = { text: OFFLINE_MESSAGE, tone: "offline", seq: 0, shake: false };
  } else if (notice?.hint) {
    // A hint just became available: on a phone, the card is collapsed far
    // above, so the dock offers to pick it there and then.
    guessFeedback = {
      text: notice.text,
      tone: "hint",
      seq: notice.seq,
      shake: false,
      detail: "Choisis-le dans la carte Indices.",
      action: { label: "Choisir", onClick: openHints },
    };
  } else if (notice) {
    guessFeedback = {
      text: notice.text,
      tone: notice.outcome ?? "info",
      seq: notice.seq,
      shake: false,
      color: notice.by ? playerColor(notice.by, you) : undefined,
    };
  } else if (game.error) {
    guessFeedback = {
      text: "Le mot n'a pas pu être envoyé, réessaie.",
      tone: "error",
      seq: feedback?.seq ?? 0,
      shake: false,
    };
  } else if (feedback) {
    guessFeedback = {
      text: feedbackMessage(feedback),
      tone: feedback.found ? "found" : "missed",
      seq: feedback.seq,
      shake: !feedback.found,
      color: group && feedback.by ? playerColor(feedback.by, you) : undefined,
    };
  }

  return shell(
    <main className={day !== null ? "lyrix-main has-day-bar" : "lyrix-main"}>
      {day !== null ? <DayBar day={day} onNavigate={navigate} /> : null}
      <div className="lyrix-game-col">
        {game.aloneAfter && !round.victory ? (
          <GroupFoundBanner winner={game.aloneAfter} you={you} onReveal={game.revealAnswer} />
        ) : null}
        {/* A won round has its countdown's "Jouer"; a room expires at midnight anyway. */}
        {day === null && !game.playingRoom && !round.victory ? <NewSongNotice roundDay={round.day} /> : null}
        <article className="lyrix-card lyrix-song">
          <TitleGuess
            titleTokens={slots.title}
            victory={round.victory}
            group={group !== null}
            artist={round.artist}
            year={round.year}
            cover={round.cover}
            lastFoundKey={lastFoundKey}
            revealAllLyrics={revealAllLyrics}
            onToggleRevealAllLyrics={toggleRevealAllLyrics}
            celebration={game.celebration}
            archiveDay={day}
            tries={triedWords.length}
            daysLeft={archivesAhead.daysLeft}
            nextDay={archivesAhead.nextDay}
            onOpenArchives={openArchives}
            onPlayDay={playDay}
          />
          <LyricsBody sections={slots.sections} revealAll={revealAllLyrics} lastFoundKey={lastFoundKey} />
        </article>

        {showTour && !tourStarted && !tourReplay ? (
          <TourInvite onStart={startTour} onSkip={finishTour} />
        ) : (
          <GuessForm
            value={game.inputValue}
            onChange={game.setInputValue}
            onSubmit={onSubmit}
            submitting={game.submitting}
            feedback={guessFeedback}
            inputRef={inputRef}
            placeholder={group ? "Propose un mot au groupe…" : "Propose un mot…"}
            shortcuts={
              <DockShortcuts
                triedCount={triedWords.length}
                hints={round.hints}
                extract={extract}
                victory={round.victory}
                group={group !== null}
                onOpenWords={openWordsSheet}
                onOpenHints={openHintList}
              />
            }
          />
        )}
      </div>

      <aside className="lyrix-aside" ref={trackStickyHeight}>
        {/* The room's card goes with the room's day; another day is played alone meanwhile. */}
        {room.view && (roomDay === null ? day === null : (day ?? utcDay()) === roomDay) ? (
          <RoomCard room={room.view} onLeave={room.leave} />
        ) : null}
        <ProgressCard percent={percent} foundCount={foundCount} triedCount={triedWords.length} />
        <TriedWords triedWords={triedWords} group={group} />
        {/* Where it was before the hints card came: right under "Tes mots", not below the hints. */}
        {room.view || day !== null ? null : <MultiplayerPromo onOpen={openCreateRoom} />}
        {round.hints ? (
          <HintsCard
            hints={round.hints}
            victory={round.victory}
            group={hintGroup}
            revealing={game.revealingHint}
            onReveal={game.revealHint}
            extract={extract}
          />
        ) : null}
      </aside>
      {(showTour && tourStarted) || showReplay ? <ProductTour onDone={finishTour} /> : null}
    </main>
  );
}
