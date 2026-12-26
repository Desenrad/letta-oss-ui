/* Animated audio waveform bars driven by playback/analyser state. */
import { useEffect, useMemo, useState, type RefObject } from "react";
import { ensureAudioGraph, getAudioGraph } from "../lib/audioGraph";

type AudioLike = HTMLAudioElement | HTMLMediaElement;

/** Audio-reactive glowing bars: reads real frequency levels from the audio element. */
export function AudioWaveform({
  playing,
  audioRef,
  bars = 36,
  className = "",
}: {
  playing: boolean;
  audioRef?: RefObject<AudioLike | null>;
  bars?: number;
  className?: string;
}) {
  const base = useMemo(
    () =>
      Array.from({ length: bars }, (_, index) => {
        const center = 1 - Math.abs(index - (bars - 1) / 2) / Math.max(1, (bars - 1) / 2);
        const wave = 0.55 + 0.3 * Math.sin(index * 0.9) + 0.15 * Math.sin(index * 2.3 + 1.1);
        return Math.max(0.08, Math.min(1, center * 0.4 + wave * 0.35));
      }),
    [bars],
  );
  const [levels, setLevels] = useState<number[]>(base);

  useEffect(() => {
    setLevels(base);
  }, [base]);

  useEffect(() => {
    const element = audioRef?.current ?? null;
    if (!element || !playing) {
      setLevels(base);
      return;
    }
    const graph = getAudioGraph(element) ?? ensureAudioGraph(element);
    if (!graph) return;
    try {
      void graph.ctx.resume();
    } catch {
      // ignore
    }
    let cancelled = false;
    let raf = 0;
    const smoothed = [...base];
    const draw = () => {
      if (cancelled) return;
      graph.analyser.getByteFrequencyData(graph.data as unknown as Uint8Array<ArrayBuffer>);
      const binCount = graph.data.length;
      const next = smoothed.map((previous, index) => {
        const scaled = Math.pow(index / Math.max(1, bars - 1), 1.5);
        const bin = Math.min(binCount - 1, Math.floor(scaled * binCount * 0.7));
        const raw = (graph.data[bin] ?? 0) / 255;
        const shape = base[index] ?? 0.3;
        const target = Math.max(0.06, Math.min(1, shape * (0.35 + raw * 1.55)));
        return previous * 0.65 + target * 0.35;
      });
      for (let index = 0; index < next.length; index += 1) smoothed[index] = next[index] ?? 0.06;
      setLevels(next);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [playing, audioRef, bars, base]);

  return (
    <div className={`audio-wave ${playing ? "is-playing" : ""} ${className}`} aria-hidden="true">
      {levels.map((level, index) => (
        <span
          key={index}
          className="audio-wave__bar"
          style={{ height: `${Math.max(8, Math.round(level * 46))}px` }}
        />
      ))}
    </div>
  );
}
