import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { AudioWaveform } from "./AudioWaveform";
import { mediaFileUrl } from "../lib/attachments";
import { CloseIcon } from "./icons";

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, "0")}`;
}

/** Middle-right toast audio player, opened by the Play button on Chat Media. */
export function AudioToast() {
  const toast = useAppStore((state) => state.audioToast);
  const close = useAppStore((state) => state.closeAudioToast);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [muted, setMuted] = useState(false);
  const seekingRef = useRef(false);

  useEffect(() => {
    setPlaying(false);
    setDuration(0);
    setPosition(0);
    seekingRef.current = false;
  }, [toast?.path]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !toast) return;
    el.muted = muted;
  }, [muted, toast]);

  if (!toast) return null;

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      if (duration > 0 && el.currentTime >= duration - 0.05) el.currentTime = 0;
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
      // ignore unseekable streams
    }
  };

  const shown = Math.min(position, duration || position);

  return (
    <div
      className="fixed right-5 top-1/2 z-[70] w-[330px] max-w-[calc(100vw-2rem)] -translate-y-1/2 rounded-2xl border border-border bg-surface/90 p-3 shadow-elevated backdrop-blur-xl"
      role="dialog"
      aria-label={`Audio player: ${toast.name}`}
    >
      <div className="mb-2 flex items-center gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-accent">AUDIO</span>
        <span className="min-w-0 flex-1 truncate text-xs text-ink-800" title={toast.path}>
          {toast.name}
        </span>
        <button type="button" className="rounded p-1 text-muted hover:text-ink-800" onClick={close} aria-label="Close audio player">
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      </div>
      <audio
        ref={audioRef}
        src={mediaFileUrl(toast.path)}
        preload="metadata"
        onLoadedMetadata={(event) => {
          const total = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0;
          setDuration(total);
          event.currentTarget
            .play()
            .then(() => setPlaying(true))
            .catch(() => setPlaying(false));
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
      <AudioWaveform playing={playing} bars={38} className="mb-3" />
      <div className="flex items-center gap-2">
        <button type="button" className="chip min-w-[62px]" onClick={togglePlay}>
          {playing ? "Pause" : "Play"}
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
        <button type="button" className="chip min-w-[66px]" onClick={() => setMuted((value) => !value)}>
          {muted ? "Muted" : "Sound"}
        </button>
      </div>
    </div>
  );
}
