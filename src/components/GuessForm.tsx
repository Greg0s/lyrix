import type { CSSProperties, FormEvent, MouseEvent, ReactElement, ReactNode, RefObject } from "react";
import { BulbIcon } from "./HintIcon";

export interface GuessFeedback {
  text: string;
  /**
   * "info": something from outside the round, e.g. a player joining the room.
   * "offline": the device has no network, so no guess can be checked.
   * "hint": a hint just became available (src/game/hints.ts).
   */
  tone: "found" | "missed" | "error" | "info" | "offline" | "hint";
  /** Bumped on every new guess: a new message is a new element, so its entrance replays, and the shake alternates. */
  seq: number;
  /** A guess of the player's own that missed: the input row shakes. */
  shake: boolean;
  /** In a room: the colour of the player who proposed the word, shown as a dot before the text. */
  color?: string;
  /** More of the text, where there is room for it: from 880px only (game.css). */
  detail?: string;
  /** A button after the text, below 880px only: the hints card is out of sight there. */
  action?: { label: string; onClick: () => void };
}

interface GuessFormProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** A guess is in flight: "Valider" is inert until it lands. */
  submitting: boolean;
  feedback: GuessFeedback | null;
  /** Owned by GameScreen, which puts focus back here when a dialog closes. */
  inputRef: RefObject<HTMLInputElement | null>;
  /** "Propose un mot…", or "Propose un mot au groupe…" in a room. */
  placeholder: string;
  /** Over the input, below 880px only: the words tried and the hints (DockShortcuts). */
  shortcuts?: ReactNode;
}

/** The dark dock pinned to the bottom of the game column: the guess input, "Valider", and the latest feedback. */
export function GuessForm({
  value,
  onChange,
  onSubmit,
  submitting,
  feedback,
  inputRef,
  placeholder,
  shortcuts,
}: GuessFormProps): ReactElement {
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!submitting) onSubmit();
    // Activating "Valider" from the keyboard moves focus to the button;
    // bring it back so the player can keep typing without reclicking.
    inputRef.current?.focus();
  };

  // A tap or click on "Valider" must never take focus from the input: on a
  // phone, the input losing focus closes the on-screen keyboard, and handing
  // focus back in handleSubmit reopens it — a flicker on every guess.
  const keepInputFocus = (event: MouseEvent<HTMLButtonElement>) => event.preventDefault();

  // Two identical shake animations, alternated, so two misses in a row both shake (see global.css).
  const parity = feedback && feedback.seq % 2 ? "a" : "b";

  return (
    <div className="lyrix-dock" data-tour="guess">
      <form className="lyrix-form" onSubmit={handleSubmit}>
        {shortcuts}
        <div className={`lyrix-form-row${feedback?.shake ? ` is-shake-${parity}` : ""}`}>
          <input
            ref={inputRef}
            type="text"
            className="lyrix-input"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
            // iOS would otherwise swap the typed word for its own on "Valider" (autocorrect), and
            // capitalize it: a guess is sent as the player typed it.
            autoCorrect="off"
            autoCapitalize="none"
            // A phone's keyboard labels its return key "Envoyer": it sends the word, it adds no line.
            enterKeyHint="send"
          />
          {/* Never `disabled`, on the input or the button: disabling the
              focused input blurs it (closing a phone's keyboard), and a
              disabled button can't cancel the mousedown that moves focus. */}
          <button
            type="submit"
            className="lyrix-submit"
            aria-disabled={submitting}
            onMouseDown={keepInputFocus}
          >
            Valider
          </button>
        </div>
        {feedback ? (
          <div className="lyrix-feedback-line">
            <p
              key={`${feedback.tone}-${feedback.seq}`}
              className={`lyrix-feedback is-${feedback.tone}`}
              role={feedback.tone === "error" || feedback.tone === "offline" ? "alert" : "status"}
            >
              {feedback.color ? (
                <span className="lyrix-player-dot" style={{ "--player": feedback.color } as CSSProperties} aria-hidden="true" />
              ) : null}
              {feedback.tone === "hint" ? (
                <span className="lyrix-feedback-icon">
                  <BulbIcon />
                </span>
              ) : null}
              {feedback.text}
              {feedback.detail ? <span className="lyrix-feedback-detail"> {feedback.detail}</span> : null}
            </p>
            {feedback.action ? (
              <button
                type="button"
                className="lyrix-feedback-action"
                onClick={feedback.action.onClick}
                // Like "Valider": the keyboard up, a blur would move the dock under the finger.
                onMouseDown={keepInputFocus}
              >
                {feedback.action.label}
              </button>
            ) : null}
          </div>
        ) : null}
      </form>
    </div>
  );
}
