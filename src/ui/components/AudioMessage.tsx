/* Inline audio message player with waveform, play/mute and seek controls. */
import { useRef, useState } from "react";
import { AudioWaveform } from "./AudioWaveform";
import { mediaFileUrl } from "../lib/attachments";
import { primeAudioPlayback } from "../lib/audioGraph";

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, "0")}`;
}

function PlayIcon({ paused }: { paused: boolean }) {
  return paused ? (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="currentColor" aria-hidden="true">
      <path d="M8 5v14l11-7z" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="currentColor" aria-hidden="true">
      <rect x="6" y="5" width="4" height="14" />
      <rect x="14" y="5" width="4" height="14" />
    </svg>
  );
}

function SpeakerIcon({ muted }: { muted: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4Z" />
      {muted ? (
        <>
          <path d="M16 9.5l5 5" />
          <path d="M21 9.5l-5 5" />
        </>
      ) : (
        <>
          <path d="M15.5 8.5a5 5 0 0 1 0 7" />
          <path d="M18 6a8.5 8.5 0 0 1 0 12" />
        </>
      )}
    </svg>
  );
}

/** Inline audio message: reactive waveform, playback row underneath, filename below. */
export function AudioMessage({ path, name }: { path: string; name: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [muted, setMuted] = useState(false);
  const seekingRef = useRef(false);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      if (duration > 0 && el.currentTime >= duration - 0.05) el.currentTime = 0;
      primeAudioPlayback(el);
      void el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    } else {
      el.pause();
      setPlaying(false);
    }
  };

  const seekTo = (seconds: number) => {
    const el = audioRef.current;
    if (!el) return;
    const next = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
    try {
      el.currentTime = next;
      setPosition(next);
    } catch {
      // ignore
    }
  };

  const shown = Math.min(position, duration || position);
  return (
    <div className="msg-audio-panel w-full max-w-[430px] rounded-2xl border border-border bg-surface-secondary/80 px-3 py-2.5 text-ink-800">
      <AudioWaveform playing={playing} audioRef={audioRef} bars={44} className="mb-2" />
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={playing ? "Pause audio" : "Play audio"}
          title={playing ? "Pause" : "Play"}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-accent/60 bg-accent/10 text-accent transition-colors hover:bg-accent/20"
        >
          <PlayIcon paused={!playing} />
        </button>
        <input
          type="range"
          min={0}
          max={Math.max(0.001, duration)}
          step={0.05}
          value={shown}
          aria-label="Playback position"
          onPointerDown={() => {
            seekingRef.current = true;
          }}
          onPointerUp={() => {
            seekingRef.current = false;
          }}
          onChange={(event) => seekTo(Number(event.target.value))}
          className="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--accent)]"
        />
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted">
          {formatClock(shown)} / {formatClock(duration)}
        </span>
        <button
          type="button"
          onClick={() => setMuted((value) => {
            const next = !value;
            if (audioRef.current) audioRef.current.muted = next;
            return next;
          })}
          aria-label={muted ? "Unmute audio" : "Mute audio"}
          title={muted ? "Unmute" : "Mute"}
          className="shrink-0 rounded p-1 text-muted hover:text-ink-800"
        >
          <SpeakerIcon muted={muted} />
        </button>
      </div>
      <div className="mt-1.5 truncate text-center text-[11px] text-muted" title={path}>
        {name}
      </div>
      <audio
        ref={audioRef}
        src={mediaFileUrl(path)}
        crossOrigin="anonymous"
        preload="metadata"
        muted={muted}
        onLoadedMetadata={(event) => {
          const total = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0;
          setDuration(total);
        }}
        onTimeUpdate={(event) => {
          if (!seekingRef.current) setPosition(event.currentTarget.currentTime);
        }}
        onEnded={() => {
          setPlaying(false);
          setPosition(duration);
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
    </div>
  );
}
