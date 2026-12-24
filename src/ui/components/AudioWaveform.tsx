import { useEffect, useMemo, useRef, useState, type RefObject } from "react";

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
  const graphRef = useRef<{
    ctx: AudioContext;
    analyser: AnalyserNode;
    source: MediaElementAudioSourceNode;
    data: Uint8Array;
  } | null>(null);

  useEffect(() => {
    setLevels(base);
  }, [base]);

  useEffect(() => {
    const element = audioRef?.current ?? null;
    if (!element) {
      setLevels(base);
      return;
    }
    if (!playing) {
      setLevels(base);
      return;
    }
    let cancelled = false;
    let raf = 0;
    try {
      if (!graphRef.current) {
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        const ctx = new Ctor();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        const source = ctx.createMediaElementSource(element);
        source.connect(analyser);
        analyser.connect(ctx.destination);
        graphRef.current = { ctx, analyser, source, data: new Uint8Array(analyser.frequencyBinCount) };
      }
      void graphRef.current.ctx.resume().catch(() => {});
    } catch {
      // Element already connected elsewhere (or Web Audio blocked): keep a static silhouette.
      return;
    }
    const smoothed = [...base];
    const draw = () => {
      if (cancelled || !graphRef.current) return;
      const graph = graphRef.current;
      graph.analyser.getByteFrequencyData(graph.data as unknown as Uint8Array<ArrayBuffer>);
      const binCount = graph.data.length;
      const next = smoothed.map((previous, index) => {
        const scaled = Math.pow(index / Math.max(1, bars - 1), 1.5);
        const bin = Math.min(binCount - 1, Math.floor(scaled * binCount * 0.7));
        const raw = (graph.data[bin] ?? 0) / 255;
        const center = 1 - Math.abs(index - (bars - 1) / 2) / Math.max(1, (bars - 1) / 2);
        const target = Math.max(0.06, Math.min(1, raw * (0.55 + 0.45 * center) * 1.15));
        return previous * 0.68 + target * 0.32;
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
