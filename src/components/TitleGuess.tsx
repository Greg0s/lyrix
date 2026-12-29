import { memo, type CSSProperties } from "react";
import { EVENTS, track } from "../analytics";
import { isAndroidApp } from "../androidApp";
import { useRovingBlanks } from "../hooks/useRovingBlanks";
import { triesLabel } from "../game/archive";
import { utcDay } from "../game/daily";
import { longDayLabel } from "../game/frenchDates";
import { roundHeading } from "../routes";
import type { SlotToken } from "../game/slots";
import { Celebration } from "./Celebration";
import { InstallOffer } from "./InstallOffer";
import { NextSongCountdown } from "./NextSongCountdown";
import { VictoryFoot } from "./VictoryFoot";
import { TokenRun } from "./TokenRun";
import { VictoryCover } from "./VictoryCover";
import { VictoryPreview } from "./VictoryPreview";

interface TitleGuessProps {
  titleTokens: SlotToken[];
  victory: boolean;
  /** Playing in a room: the group found it, not the player alone. */
  group: boolean;
  artist?: string;
  /** The song's release year (RoundView.year). */
  year?: number;
  /** The song's cover token (RoundView.cover). */
  cover?: string;
  /** See WordToken: highlights every occurrence of the word the latest guess found. */
  lastFoundKey: string | null;
  /** True once the player has checked "show all lyrics" - see GameScreen. */
  revealAllLyrics: boolean;
  onToggleRevealAllLyrics: () => void;
  /**
   * Non-zero once a guess of the player's own has completed the title, and
   * new for each such win (useGame): the win is celebrated. Zero for a round
   * that came back already won, which is only shown.
   */
  celebration: number;
  /** The day of the archives this round is the song of; null for today's song. */
  archiveDay: string | null;
  /** Words tried on the round: a day of the archives, once won, says how many it took. */
  tries: number;
  /** How many past days of the archives are still to find: today's victory points to them. */
  daysLeft: number;
  /** The day the archives suggest next, once a day of them is won. */
  nextDay: string | null;
  onOpenArchives: () => void;
  onPlayDay: (day: string) => void;
}

/**
 * The masked title, then the victory panel once it is found. Where the v3
 * mockup offers "Rejouer avec une autre chanson", the panel keeps the daily
 * model instead: one song a day for everyone, so it counts down to tomorrow's
 * and offers the "show all lyrics" checkbox (see CLAUDE.md's domain rules).
 * Below, the archives: today's victory points to the days still to find, a
 * day of the archives won says when it was and offers the next one.
 *
 * The moment a guess completes the title (#42), the title's words pop one
 * after another before the panel comes in (game.css, `is-celebrating`), and
 * confetti bursts from the title (Celebration). A reload of the won round
 * does none of it.
 *
 * In the Android app, the panel has neither sleeve, extract nor checkbox
 * (src/androidApp.ts): the cover is never even asked for.
 */
export const TitleGuess = memo(function TitleGuess({
  titleTokens,
  victory,
  group,
  artist,
  year,
  cover,
  lastFoundKey,
  revealAllLyrics,
  onToggleRevealAllLyrics,
  celebration,
  archiveDay,
  tries,
  daysLeft,
  nextDay,
  onOpenArchives,
  onPlayDay,
}: TitleGuessProps) {
  // One tab stop into the title's bars, like the lyrics' (see useRovingBlanks).
  const roving = useRovingBlanks<HTMLHeadingElement>();
  const inAndroidApp = isAndroidApp();
  const title = titleTokens.map((token) => token.text).join("");
  // How many words pop before the panel comes in.
  const style = celebration
    ? ({ "--words": titleTokens.filter((token) => token.isWord).length } as CSSProperties)
    : undefined;
  return (
    <div className={`lyrix-title-block${celebration ? " is-celebrating" : ""}`} style={style} data-tour="title">
      {/*
        The round's page heading names the game: the song's title is still
        hidden, so as the h1 it read "mot caché, 5 lettres…" to a search
        engine rendering the page and to a screen reader listing headings
        (tests/unit/components/gameScreen.test.tsx).
      */}
      <h1 className="sr-only">{roundHeading(archiveDay)}</h1>
      <p className="lyrix-eyebrow">Titre de chanson à deviner</p>
      <h2 className="lyrix-title-line" ref={roving.ref} onFocus={roving.onFocus} onKeyDown={roving.onKeyDown}>
        <TokenRun tokens={titleTokens} lastFoundKey={lastFoundKey} rankWords={celebration > 0} />
      </h2>

      {victory ? (
        <div className="lyrix-victory">
          <div className="lyrix-victory-main">
            {/* The sleeve, and the extract's record sliding out of it (VictoryPreview). */}
            {inAndroidApp ? null : (
              <div className="lyrix-sleeve">
                {cover !== undefined ? <VictoryPreview cover={cover} /> : null}
                <VictoryCover cover={cover} />
              </div>
            )}
            <div className="lyrix-victory-text">
              <p className="lyrix-victory-eyebrow">
                {group ? "Bravo, le groupe l'a trouvée\u00a0!" : "Bravo, tu l'as trouvée\u00a0!"}
              </p>
              <p className="lyrix-victory-song">{title}</p>
              {artist || year !== undefined ? (
                <dl className="lyrix-victory-facts">
                  {artist ? (
                    <div>
                      <dt>Artiste</dt>
                      <dd>{artist}</dd>
                    </div>
                  ) : null}
                  {year !== undefined ? (
                    <div>
                      <dt>Année</dt>
                      <dd>{year}</dd>
                    </div>
                  ) : null}
                </dl>
              ) : null}
              {archiveDay === null ? (
                <>
                  <p className="lyrix-victory-note">Reviens demain pour une nouvelle chanson&nbsp;!</p>
                  <NextSongCountdown />
                </>
              ) : (
                <p className="lyrix-victory-note">
                  Chanson du {longDayLabel(archiveDay)}, trouvée en {triesLabel(tries)}.
                </p>
              )}
            </div>
          </div>
          {inAndroidApp ? null : (
            <label className="lyrix-reveal-all">
              <input
                type="checkbox"
                checked={revealAllLyrics}
                onChange={onToggleRevealAllLyrics}
                {...track(EVENTS.showAllLyrics)}
              />
              Afficher tous les lyrics
            </label>
          )}
          <VictoryFoot
            archiveDay={archiveDay}
            daysLeft={daysLeft}
            nextDay={nextDay}
            onOpenArchives={onOpenArchives}
            onPlayDay={onPlayDay}
          />
          {/* A room's win is the group's: the offer waits for the player's own. */}
          {group ? null : <InstallOffer wonDay={archiveDay ?? utcDay()} />}
        </div>
      ) : null}

      {/* Keyed by the win, so a new one bursts anew; the title line is what it bursts from. */}
      {celebration ? <Celebration key={celebration} from={roving.ref} /> : null}
    </div>
  );
});
