/* Visible status/banner while game-aware Performance mode has yielded local models. */
import { useAppStore } from "../store";
import { useDesignPreview } from "../lib/designPreview";

export function PerformanceBanner() {
  const status = useAppStore((state) => state.performanceStatus);
  const saveSettings = useAppStore((state) => state.saveSettings);
  const previewActive = useDesignPreview((state) => state.performance);
  if (!status?.active && !previewActive) return null;
  const detail = previewActive
    ? "Call of Duty: Modern Warfare is running"
    : status?.game
      ? `${status.game} is running`
      : (status?.reason ?? "").replace(/^startup:\s*/, "") || "heavy GPU workload detected";
  return (
    <div className="shrink-0 border-b border-warning/35 bg-warning/10">
      <div className="mx-auto flex w-full max-w-[1400px] flex-wrap items-center gap-2 px-6 py-2 text-xs text-ink-800">
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-warning/50 bg-warning/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-warning">
          <span className="h-1.5 w-1.5 rounded-full bg-warning" />
          Performance mode
        </span>
        <span className="min-w-0 flex-1">
          Local model paused{previewActive || status?.game ? ` - ${detail}` : ` (${detail})`}. VRAM freed for your game
          {status?.startupHold ? "; waiting for the machine to free up before loading." : "."}
        </span>
        <button
          type="button"
          className="shrink-0 rounded-md border border-warning/50 px-2 py-0.5 text-[11px] font-medium text-warning hover:bg-warning/15"
          title="Turn off automatic game performance mode for this session and onward"
          onClick={() => void saveSettings({ performanceMode: "off" })}
        >
          Turn off
        </button>
      </div>
    </div>
  );
}
