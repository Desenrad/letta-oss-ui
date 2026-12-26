/* Floating audio player opened from Chat Media's Play action. */
import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { AudioWaveform } from "./AudioWaveform";
import { mediaFileUrl } from "../lib/attachments";
import { primeAudioPlayback } from "../lib/audioGraph";
import { CloseIcon } from "./icons";

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${(total % 60).toString().padStart(2, "0")}`;
}

function SpeakerIcon({ muted }: { muted: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5H4Z" />
      {muted ? (
        <><path d="M16 9.5l5 5" /><path d="M21 9.5l-5 5" /></>
      ) : (
        <><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18 6a8.5 8.5 0 0 1 0 12" /></>
      )}
    </svg>
  );
}

/** Middle-right toast audio player, opened by the Play button on Chat Media. */
export function AudioToast() {
  const toast = useAppStore((state) => state.audioToast);
  const close = useAppStore((state) => state.closeAudioToast);
  const setToastPlaying = useAppStore((state) => state.setAudioToastPlaying);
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
    setToastPlaying(false);
  }, [toast?.path, setToastPlaying]);

  useEffect(() => {
    setToastPlaying(playing);
  }, [playing, setToastPlaying]);

  useEffect(() => {
    const el = audioRef.current;
    if (el) el.muted = muted;
  }, [muted, toast]);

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

  useEffect(() => {
    const onToggle = () => togglePlay();
    window.addEventListener("audio-toast-toggle", onToggle);
    return () => window.removeEventListener("audio-toast-toggle", onToggle);
  });

  if (!toast) return null;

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
      className="fixed right-5 top-1/2 z-[70] w-[340px] max-w-[calc(100vw-2rem)] -translate-y-1/2 rounded-2xl border border-border bg-surface/90 p-3 shadow-elevated backdrop-blur-xl"
      role="dialog"
      aria-label={`Audio player: ${toast.name}`}
    >
      <button
        type="button"
        className="absolute right-2 top-2 rounded p-1 text-muted hover:text-ink-800"
        onClick={close}
        aria-label="Close audio player"
      >
        <CloseIcon className="h-3.5 w-3.5" />
      </button>
      <AudioWaveform playing={playing} audioRef={audioRef} bars={40} className="mb-2 mt-1" />
      <audio
        ref={audioRef}
        src={mediaFileUrl(toast.path)}
        crossOrigin="anonymous"
        preload="metadata"
        muted={muted}
        onLoadedMetadata={(event) => {
          const total = Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0;
          setDuration(total);
          primeAudioPlayback(event.currentTarget);
          event.currentTarget.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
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
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={togglePlay}
          aria-label={playing ? "Pause audio" : "Play audio"}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-accent/60 bg-accent/10 text-accent hover:bg-accent/20"
        >
          {playing ? (
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="currentColor"><rect x="6" y="5" width="4" height="14" /><rect x="14" y="5" width="4" height="14" /></svg>
          ) : (
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
          )}
        </button>
        <input
          type="range"
          min={0}
          max={Math.max(0.001, duration)}
          step={0.05}
          value={shown}
          aria-label="Playback position"
          onPointerDown={() => { seekingRef.current = true; }}
          onPointerUp={() => { seekingRef.current = false; }}
          onChange={(event) => seekTo(Number(event.target.value))}
          className="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--accent)]"
        />
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted">
          {formatClock(shown)} / {formatClock(duration)}
        </span>
        <button
          type="button"
          onClick={() => setMuted((value) => !value)}
          aria-label={muted ? "Unmute audio" : "Mute audio"}
          className="shrink-0 rounded p-1 text-muted hover:text-ink-800"
        >
          <SpeakerIcon muted={muted} />
        </button>
      </div>
      <div className="mt-1.5 truncate text-center text-[11px] text-muted" title={toast.path}>
        {toast.name}
      </div>
    </div>
  );
}
