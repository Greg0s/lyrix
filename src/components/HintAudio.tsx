import { memo, useRef, useState } from "react";
import { apiUrl } from "../api/base";
import { AUDIO_HINT_SECONDS } from "../game/hints";

type Status = "idle" | "playing" | "error";

/**
 * The extract hint, once revealed (src/game/hints.ts, AUDIO_HINT): its few
 * seconds from the Worker (GET /api/hint-audio/<token>, never Deezer's own
 * address), played only on a press and played again as often as asked.
 * Nothing loads before that first press. A plain button, not the victory's
 * record: this is a hint, the record is the reward.
 */
export const HintAudio = memo(function HintAudio({ token }: { token: string }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [status, setStatus] = useState<Status>("idle");

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (status === "playing") {
      audio.pause();
      return;
    }
    if (status === "error") audio.load();
    audio.currentTime = 0;
    audio.play().catch(() => setStatus("error"));
  };

  const playing = status === "playing";
  return (
    <span className="lyrix-hint-audio">
      <button
        type="button"
        className={`lyrix-hint-play${playing ? " is-playing" : ""}`}
        aria-pressed={playing}
        onClick={toggle}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          {playing ? <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /> : <path d="M8 5.5v13l10.5-6.5z" />}
        </svg>
        {playing ? "Pause" : `Écouter ${AUDIO_HINT_SECONDS} s`}
      </button>
      <span className="lyrix-hint-sound" aria-live="polite">
        {status === "error" ? "L'extrait n'a pas pu être lu, réessaie." : "Mets le son"}
      </span>
      <audio
        ref={audioRef}
        preload="none"
        src={apiUrl(`/api/hint-audio/${encodeURIComponent(token)}`).href}
        onPlaying={() => setStatus("playing")}
        onPause={() => setStatus((prev) => (prev === "playing" ? "idle" : prev))}
        onEnded={() => setStatus("idle")}
        onError={() => setStatus("error")}
      />
    </span>
  );
});
