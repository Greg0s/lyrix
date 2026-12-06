import { useId, useState, type FormEvent, type ReactElement } from "react";
import { EVENTS, track } from "../analytics";
import type { RoomFailure } from "../api/rooms";
import {
  graphemes,
  inviteUrl,
  isRoomCode,
  MAX_ROOM_MEMBERS,
  normalizeRoomCodeInput,
  PSEUDO_MAX_LENGTH,
  ROOM_CODE_LENGTH,
} from "../game/room";
import type { RoomOutcome, RoomView } from "../hooks/useRoom";
import { CopyButton } from "./CopyButton";
import { Modal } from "./Modal";
import { RoomMembers } from "./RoomMembers";

interface MultiplayerModalProps {
  /** The room the player is in, if any: the dialog then shows it instead of the create/join forms. */
  room: RoomView | null;
  /**
   * The code of the invite link the page was opened with, if any: the dialog
   * opens on "Rejoindre" (as it always does) with it typed in — even in another room, which
   * joining it leaves.
   */
  invite: string | null;
  /**
   * The tab the forms open on: "Rejoindre" unless the dialog was opened to
   * create a room (the side column's "Chercher à plusieurs" card). An invite
   * link always opens on "Rejoindre".
   */
  tab?: Tab;
  onCreate: (pseudo: string) => Promise<RoomOutcome>;
  onJoin: (code: string, pseudo: string) => Promise<RoomOutcome>;
  onLeave: () => void;
  onClosed: () => void;
}

export type Tab = "create" | "join";

const CODE_LENGTH_ERROR = `Le code doit contenir ${ROOM_CODE_LENGTH} caractères.`;
const UNKNOWN_ROOM_ERROR = "Aucun salon ne porte ce code, ou il a expiré.";

function failureText(tab: Tab, failure: RoomFailure): string {
  if (failure === "rate-limited") return "Trop de tentatives : réessaie dans une minute.";
  if (tab === "join" && failure === "not-found") return UNKNOWN_ROOM_ERROR;
  if (failure === "full") return `Ce salon est complet (${MAX_ROOM_MEMBERS} joueurs).`;
  return tab === "create" ? "Le salon n’a pas pu être créé, réessaie." : "Impossible de rejoindre le salon, réessaie.";
}

interface FormError {
  text: string;
  /** The code field is what's wrong: it turns red and shakes. */
  onCode: boolean;
  /** Bumped on every failed attempt, so the shake replays (see global.css). */
  seq: number;
}

/**
 * "Jouer à plusieurs" (issue #29). Out of a room: the "Rejoindre" /
 * "Créer un salon" tabs. In one: its code and invite link to share, and who is
 * there. An invite link to another room shows the forms again. Creating a
 * room keeps the dialog open on the new room; joining one closes it, and the
 * guess dock says whose room it was (see useRoom).
 */
export function MultiplayerModal({ room, invite, tab = "join", onCreate, onJoin, onLeave, onClosed }: MultiplayerModalProps): ReactElement {
  // After a join the dialog closes; the form stays up while it animates out,
  // rather than flashing the in-room view on the way.
  const [joined, setJoined] = useState(false);
  // After leaving, the room just left stays up while the dialog animates out.
  const [left, setLeft] = useState<RoomView | null>(null);
  const shown = left ?? room;
  const inRoom = shown !== null && !joined && (left !== null || invite === null || invite === shown.code);

  return (
    <Modal title="Jouer à plusieurs" onClosed={onClosed} size="wide">
      {(requestClose) =>
        inRoom ? (
          <InRoom
            room={shown}
            onDone={requestClose}
            onLeave={() => {
              setLeft(shown);
              onLeave();
              requestClose();
            }}
          />
        ) : (
          <RoomForms
            invite={invite}
            initialTab={invite === null ? tab : "join"}
            currentRoom={room?.code ?? null}
            onCreate={onCreate}
            onJoin={onJoin}
            onJoined={() => {
              setJoined(true);
              requestClose();
            }}
          />
        )
      }
    </Modal>
  );
}

export interface RoomFormsProps {
  invite: string | null;
  initialTab: Tab;
  /** The room the player is in while an invite offers another one. */
  currentRoom: string | null;
  onCreate: (pseudo: string) => Promise<RoomOutcome>;
  onJoin: (code: string, pseudo: string) => Promise<RoomOutcome>;
  onJoined: () => void;
}

/** "Rejoindre" / "Créer un salon": the dialog's, and the room's page's out of a room (RoomScreen). */
export function RoomForms({ invite, initialTab, currentRoom, onCreate, onJoin, onJoined }: RoomFormsProps): ReactElement | null {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [pseudo, setPseudo] = useState("");
  const [code, setCode] = useState(invite ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const errorId = useId();

  const fail = (text: string, onCode: boolean) =>
    setError((previous) => ({ text, onCode, seq: (previous?.seq ?? 0) + 1 }));

  const switchTab = (next: Tab) => {
    setTab(next);
    setError(null);
  };

  // One form for both tabs, so Enter in "Ton pseudo" does what the open tab offers.
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    if (tab === "join" && code.length !== ROOM_CODE_LENGTH) return fail(CODE_LENGTH_ERROR, true);
    // A code that can't exist can't be joined: no need to ask the server.
    if (tab === "join" && !isRoomCode(code)) return fail(UNKNOWN_ROOM_ERROR, true);

    setPending(true);
    setError(null);
    const outcome = tab === "create" ? await onCreate(pseudo) : await onJoin(code, pseudo);
    setPending(false);
    if (!outcome.ok) return fail(failureText(tab, outcome.failure), tab === "join" && outcome.failure === "not-found");
    // On a create, the parent now has a room and renders it in place of this form.
    if (tab === "join") onJoined();
  };

  const shake = error?.onCode ? ` is-invalid is-shake-${error.seq % 2 ? "a" : "b"}` : "";

  return (
    <div className="lyrix-mp">
      {/* "Rejoindre" comes first, on the left, and is open by default: most players open this dialog to
          join a friend's room. */}
      <div className={`lyrix-tabs${tab === "create" ? " is-second" : ""}`} role="tablist">
        <span className="lyrix-tabs-indicator" aria-hidden="true" />
        <button
          type="button"
          role="tab"
          aria-selected={tab === "join"}
          className={tab === "join" ? "is-active" : undefined}
          onClick={() => switchTab("join")}
        >
          Rejoindre
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "create"}
          className={tab === "create" ? "is-active" : undefined}
          onClick={() => switchTab("create")}
        >
          Créer un salon
        </button>
      </div>

      <form className="lyrix-mp-form" onSubmit={(event) => void submit(event)} noValidate>
        <div className="lyrix-field">
          <label className="lyrix-field">
            <span>Ton pseudo</span>
            <input
              type="text"
              className="lyrix-field-input"
              value={pseudo}
              // Capped in characters as seen, not maxLength's UTF-16 units: an emoji can take up to 20 of those.
              onChange={(event) => setPseudo(graphemes(event.target.value).slice(0, PSEUDO_MAX_LENGTH).join(""))}
              placeholder="Ex. Camille"
              autoComplete="nickname"
              spellCheck={false}
              autoCorrect="off"
              aria-describedby="lyrix-pseudo-hint"
            />
          </label>
          <small id="lyrix-pseudo-hint" className="lyrix-field-hint">
            Visible des seuls membres du salon, effacé avec lui au changement de chanson. Sans pseudo, tu auras
            le nom d’un chanteur ou d’une chanteuse.
          </small>
        </div>

        {/* Both panes stay laid out, stacked in one cell, so the dialog is as tall as the taller one
            whichever tab is open: switching tabs never resizes it, and so never moves it. */}
        <div className="lyrix-mp-panes">
            <div
              className={`lyrix-mp-pane is-create${tab === "create" ? " is-active" : ""}`}
              inert={tab !== "create"}
              aria-hidden={tab !== "create"}
            >
              <p className="lyrix-mp-text">
                Tu deviens l'hôte. Un code de salon et un lien d'invitation sont générés&nbsp;: partage-les aux autres
                joueurs pour qu'ils te rejoignent. Le salon n'a pas de limite de joueurs.
              </p>
              {error && tab === "create" ? (
                <p className="lyrix-mp-error" role="alert">
                  {error.text}
                </p>
              ) : null}
              <button type="submit" className="lyrix-button is-block" aria-disabled={pending} {...track(EVENTS.createRoom)}>
                {pending ? "Création du salon…" : "Créer le salon"}
              </button>
            </div>
            <div
              className={`lyrix-mp-pane is-join${tab === "join" ? " is-active" : ""}`}
              inert={tab !== "join"}
              aria-hidden={tab !== "join"}
            >
              <label className="lyrix-field">
                <span>Code du salon</span>
                <input
                  type="text"
                  className={`lyrix-field-input is-code${shake}`}
                  value={code}
                  onChange={(event) => {
                    setCode(normalizeRoomCodeInput(event.target.value));
                    setError(null);
                  }}
                  placeholder={`${ROOM_CODE_LENGTH} caractères`}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  autoCorrect="off"
                  aria-invalid={error?.onCode ?? false}
                  aria-describedby={error ? errorId : undefined}
                />
              </label>
              {invite !== null && code === invite ? (
                <p className="lyrix-mp-text">
                  {currentRoom !== null
                    ? `On t’invite dans ce salon. Le rejoindre te fera quitter le salon ${currentRoom}.`
                    : "On t’invite dans ce salon : choisis un pseudo et rejoins-le."}
                </p>
              ) : null}
              {error && tab === "join" ? (
                <p className="lyrix-mp-error" id={errorId} role="alert">
                  {error.text}
                </p>
              ) : null}
              <button
                type="submit"
                className="lyrix-button is-accent is-block"
                aria-disabled={pending}
                {...track(EVENTS.joinRoom)}
              >
                {pending ? "Connexion au salon…" : "Rejoindre le salon"}
              </button>
            </div>
        </div>
      </form>
    </div>
  );
}

export interface InRoomProps {
  room: RoomView;
  onDone: () => void;
  onLeave: () => void;
}

/** The room the player is in: its code and invite link, who is there. The dialog's, and the room's page's. */
export function InRoom({ room, onDone, onLeave }: InRoomProps): ReactElement {
  return (
    <div className="lyrix-mp">
      <div className="lyrix-room-code-block">
        <p className="lyrix-eyebrow">Code du salon</p>
        <p className="lyrix-room-code is-large">{room.code}</p>
        <div className="lyrix-room-share">
          <CopyButton
            value={inviteUrl(room.code, window.location.origin)}
            label="Copier le lien"
            shareLabel="Partager le lien"
            tone="light"
            trackAs={EVENTS.shareInvite}
          />
          <CopyButton value={room.code} label="Copier le code" tone="light" trackAs={EVENTS.copyRoomCode} />
        </div>
      </div>
      <p className="lyrix-mp-text">
        Partage le lien, ou ce code à saisir dans «&nbsp;Rejoindre&nbsp;»&nbsp;: chaque joueur qui l'ouvre arrive dans
        ce salon, jusqu'à minuit (heure UTC), quand la chanson du jour change.
      </p>
      <p className="lyrix-mp-text">Chaque mot trouvé par un joueur se dévoile pour tous.</p>
      <section className="lyrix-mp-members" aria-label="Joueurs">
        <h3 className="lyrix-mp-members-title">Joueurs · {room.members.length}</h3>
        <RoomMembers room={room} variant="list" waiting />
      </section>
      <button type="button" className="lyrix-button is-accent is-block" onClick={onDone}>
        Chercher ensemble
      </button>
      <button type="button" className="lyrix-button is-block" onClick={onLeave} {...track(EVENTS.leaveRoom)}>
        Quitter le salon
      </button>
    </div>
  );
}
