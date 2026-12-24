import { useMemo } from "react";

/** Glowing audio-level bars shared by the audio toast and the in-app audio viewer. */
export function AudioWaveform({
  playing,
  bars = 36,
  className = "",
}: {
  playing: boolean;
  bars?: number;
  className?: string;
}) {
  const heights = useMemo(
    () =>
      Array.from({ length: bars }, (_, index) => {
        const center = 1 - Math.abs(index - (bars - 1) / 2) / Math.max(1, (bars - 1) / 2);
        const wave = 0.55 + 0.3 * Math.sin(index * 0.9) + 0.15 * Math.sin(index * 2.3 + 1.1);
        return Math.max(14, Math.min(96, Math.round((center * 0.55 + wave * 0.45) * 100)));
      }),
    [bars],
  );
  return (
    <div className={`audio-wave ${playing ? "is-playing" : ""} ${className}`} aria-hidden="true">
      {heights.map((height, index) => (
        <span
          key={index}
          className="audio-wave__bar"
          style={{
            height: `${height}%`,
            animationDelay: `${(index % 11) * 55}ms`,
            animationDuration: `${620 + ((index * 97) % 380)}ms`,
          }}
        />
      ))}
    </div>
  );
}
