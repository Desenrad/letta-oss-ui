/*
 * Memory map shell and toolbar: Style/Look/Colors/Edit/Reset/Fullscreen/
 * Unreferenced controls, persisted map settings (localStorage + shared
 * map-settings.json for the phone portal), bucket offset editing/undo, and
 * the right-side appearance panel. Renders MemoryMap3D with the chosen
 * appearance, layout style and saved offsets.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../store";
import { DEFAULT_MAP_APPEARANCE, MemoryMap3D, type BucketOffsets, type MapAppearance } from "./MemoryMap3D";
import { MemoryStrata } from "./MemoryStrata";
import { MemoryCpu } from "./MemoryCpu";
import type { MemoryCommit } from "../types";
import type { MemoryLayoutStyle } from "./memoryLayout";

const EMPTY_MEMORY_FILES: never[] = [];

/**
 * How the memory hangs together: files as nodes, references as edges, in an
 * interactive 3D space. The layout math lives in memoryLayout.ts and the
 * drawing in MemoryMap3D.tsx; this file is the button and the modal around them.
 */
const ORPHANS_KEY = "oss-ui.map.orphans";
const APPEARANCE_KEY = "oss-ui.map.appearance";
const OFFSETS_KEY = "oss-ui.map.bucketOffsets";
const OFFSETS_BACKUP_KEY = "oss-ui.map.bucketOffsets.backup";

function readStored<T>(key: string, fallback: T, allowed: readonly string[] = []): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    if (typeof fallback === "boolean") return (raw === "1") as T;
    const parsed = JSON.parse(raw) as T;
    if (Array.isArray(allowed) && allowed.length > 0 && typeof parsed === "string") {
      return (allowed.includes(parsed) ? parsed : fallback) as T;
    }
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function saveStored(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, typeof value === "boolean" ? (value ? "1" : "0") : JSON.stringify(value));
  } catch {
    // storage unavailable
  }
}

type OrbTheme = "cosmic" | "iridescent";

export function MemoryMap({
  onOpen,
  expanded = false,
  onToggleExpand,
}: {
  onOpen: (path: string) => void;
  expanded?: boolean;
  onToggleExpand?: () => void;
}) {
  const allFiles = useAppStore((state) => state.memory?.files ?? EMPTY_MEMORY_FILES);
  const agentId = useAppStore((state) => state.agentId);
  // MEMORY.md files are folder indexes, not content; keep them out of the graph.
  const files = useMemo(
    () => allFiles.filter((file) => !/(^|\/)MEMORY\.md$/i.test(file.path)),
    [allFiles],
  );
  const [mapMode, setMapMode] = useState<"orbital" | "strata" | "cpu">(() =>
    readStored<"orbital" | "strata" | "cpu">("oss-ui.map.mode", "orbital", ["orbital", "strata", "cpu"]),
  );
  const [commits, setCommits] = useState<MemoryCommit[]>([]);
  const [showOrphans, setShowOrphans] = useState(() => readStored<boolean>(ORPHANS_KEY, false));
  const [layoutStyle, setLayoutStyle] = useState<MemoryLayoutStyle>(() =>
    readStored<MemoryLayoutStyle>("oss-ui.map.style", "clusters", ["orbital", "sphere", "clusters"]),
  );
  const [orbTheme, setOrbTheme] = useState<OrbTheme>(() =>
    readStored<OrbTheme>("oss-ui.map.look", "cosmic", ["cosmic", "iridescent"]),
  );
  const [appearance, setAppearance] = useState<MapAppearance>(() => {
    const stored = readStored<Partial<MapAppearance>>(APPEARANCE_KEY, {});
    // The old initial value (0.01) hid the spline lines; migrate that exact
    // default to the new visible baseline while preserving explicit user values.
    if (stored.splineOpacity === 0.01) stored.splineOpacity = DEFAULT_MAP_APPEARANCE.splineOpacity;
    return { ...DEFAULT_MAP_APPEARANCE, ...stored };
  });
  const [offsets, setOffsets] = useState<BucketOffsets>(() =>
    readStored<BucketOffsets>(OFFSETS_KEY, {}),
  );
  const [backupOffsets, setBackupOffsets] = useState<BucketOffsets>(() =>
    readStored<BucketOffsets>(OFFSETS_BACKUP_KEY, {}),
  );
  const [resetArmed, setResetArmed] = useState(false);
  const resetTimerRef = useRef<number | undefined>(undefined);
  const [offsetsVersion, setOffsetsVersion] = useState(0);
  const [editing, setEditing] = useState(false);
  const [showColors, setShowColors] = useState(false);
  const [stats, setStats] = useState<{ fps: number; nodes: number } | null>(null);

  useEffect(() => saveStored("oss-ui.map.mode", mapMode), [mapMode]);
  useEffect(() => {
    if (mapMode === "orbital" || !agentId) return;
    let cancelled = false;
    window.bridge
      .listMemoryLog(agentId, 300)
      .then((log) => {
        if (!cancelled) setCommits(Array.isArray(log) ? log : []);
      })
      .catch(() => {
        if (!cancelled) setCommits([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mapMode, agentId, files.length]);
  useEffect(() => saveStored(ORPHANS_KEY, showOrphans), [showOrphans]);
  useEffect(() => saveStored("oss-ui.map.style", layoutStyle), [layoutStyle]);
  useEffect(() => saveStored("oss-ui.map.look", orbTheme), [orbTheme]);
  useEffect(() => saveStored(APPEARANCE_KEY, appearance), [appearance]);
  useEffect(() => saveStored(OFFSETS_KEY, offsets), [offsets]);
  useEffect(() => {
    if (Object.keys(backupOffsets).length > 0) saveStored(OFFSETS_BACKUP_KEY, backupOffsets);
    else {
      try {
        window.localStorage.removeItem(OFFSETS_BACKUP_KEY);
      } catch {
        // ignore
      }
    }
  }, [backupOffsets]);
  // Mirror map styling to the shared file so the phone portal's 3D map uses the
  // same palette, orb look, sizes, opacities, style and bucket positions.
  useEffect(() => {
    void window.bridge?.saveMapSettings?.({
      appearance,
      layoutStyle,
      orbTheme,
      offsets,
      showOrphans,
    }).catch(() => undefined);
  }, [appearance, layoutStyle, orbTheme, offsets, showOrphans]);

  if (files.length < 2) {
    return (
      <p className="px-3 py-8 text-center text-xs text-muted">
        Not enough memory files to map yet.
      </p>
    );
  }

  const setLook = (patch: Partial<MapAppearance>) => setAppearance((current) => ({ ...current, ...patch }));
  const percent = (value: number) => Math.round(value * 100);

  return (
    <div className="flex h-full w-full flex-col">
      <div className="flex h-[50px] shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap border-b border-border px-3 text-xs">
        <label className="inline-flex shrink-0 items-center gap-1 text-muted">
          <span>Mode</span>
          <select
            value={mapMode}
            onChange={(event) => setMapMode(event.target.value as "orbital" | "strata" | "cpu")}
            className="field h-7 w-auto min-w-[166px] py-0 text-xs"
            title="Map visualizer"
          >
            <option value="orbital">Orbital 3D map</option>
            <option value="cpu">CPU Die (cyberpunk)</option>
            <option value="strata">Strata (time column)</option>
          </select>
        </label>
        {mapMode === "orbital" ? (
          <>
            <label className="inline-flex shrink-0 items-center gap-1 text-muted">
              <span>Style</span>
              <select
                value={layoutStyle}
                onChange={(event) => setLayoutStyle(event.target.value as MemoryLayoutStyle)}
                className="field h-7 w-auto min-w-[136px] py-0 text-xs"
                title="Placement preset"
              >
                <option value="orbital">Solar orbits (flat)</option>
                <option value="sphere">3D sphere shells</option>
                <option value="clusters">Folder clusters (3D)</option>
              </select>
            </label>
            <label className="inline-flex shrink-0 items-center gap-1 text-muted">
              <span>Look</span>
              <select
                value={orbTheme}
                onChange={(event) => setOrbTheme(event.target.value as OrbTheme)}
                className="field h-7 w-auto min-w-[124px] py-0 text-xs"
                title="Orb shader style"
              >
                <option value="cosmic">Cosmic orbs</option>
                <option value="iridescent">Iridescent orbs</option>
              </select>
            </label>
          </>
        ) : null}
        {mapMode === "orbital" && stats ? (
          <span className="hidden shrink-0 text-[10px] tabular-nums text-muted-light lg:inline" title="Live renderer rate and visible memory dots">
            {stats.fps} fps / {stats.nodes} dots
          </span>
        ) : null}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {onToggleExpand ? (
            <button
              type="button"
              className="chip h-7"
              onClick={onToggleExpand}
              title={expanded ? "Return to split view" : "Full-window memory map"}
            >
              {expanded ? "Exit full" : "Full screen"}
            </button>
          ) : null}
        </div>
      </div>

      {mapMode === "orbital" && editing ? (
        <div className="shrink-0 border-b border-border bg-surface-secondary/40 px-3 py-1.5 text-[11px] text-muted">
          Drag groups to move them around the map. Positions are saved automatically; Reset restores the default layout.
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1" style={{ backgroundColor: "var(--color-surface)" }}>
        {mapMode === "strata" ? (
          <MemoryStrata files={files} commits={commits} onOpen={onOpen} />
        ) : mapMode === "cpu" ? (
          <MemoryCpu files={files} commits={commits} onOpen={onOpen} />
        ) : (
          <>
        <div className="pointer-events-auto absolute left-3 top-3 z-30 flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-surface/85 p-1.5 text-[11px] shadow-card backdrop-blur">
          <label
            className="inline-flex cursor-pointer items-center gap-1.5 px-1 text-muted transition-colors hover:text-ink-800"
            title="Files not linked or mentioned by any other memory file (orphans). Hidden/shown in place without resetting the view."
          >
            <input
              type="checkbox"
              className="accent-[var(--color-accent)]"
              checked={showOrphans}
              onChange={(event) => setShowOrphans(event.target.checked)}
            />
            <span>Unreferenced</span>
          </label>
          <button
            type="button"
            className={`chip h-7 ${showColors ? "bg-accent text-brand-content" : ""}`}
            onClick={() => setShowColors((value) => !value)}
            title="Colors and opacity for map elements"
          >
            Colors
          </button>
          <button
            type="button"
            className={`chip h-7 ${editing ? "bg-accent text-brand-content" : ""}`}
            onClick={() => setEditing((value) => !value)}
            title="Edit memory map layout"
          >
            {editing ? "Done" : "Edit"}
          </button>
          {Object.keys(backupOffsets).length > 0 ? (
            <button
              type="button"
              className="chip h-7"
              onClick={() => {
                const previous = backupOffsets;
                setOffsets(previous);
                setOffsetsVersion((value) => value + 1);
                setBackupOffsets({});
                setResetArmed(false);
              }}
              title="Restore the bucket positions from before the last Reset"
            >
              Undo reset
            </button>
          ) : null}
          {editing || Object.keys(offsets).length > 0 ? (
            <button
              type="button"
              className={`chip h-7 ${resetArmed ? "border-error/60 bg-error/15 text-error" : ""}`}
              onClick={() => {
                if (!resetArmed) {
                  setResetArmed(true);
                  if (resetTimerRef.current !== undefined) window.clearTimeout(resetTimerRef.current);
                  resetTimerRef.current = window.setTimeout(() => setResetArmed(false), 3500);
                  return;
                }
                if (resetTimerRef.current !== undefined) window.clearTimeout(resetTimerRef.current);
                setResetArmed(false);
                if (Object.keys(offsets).length > 0) setBackupOffsets(offsets);
                setOffsets({});
                setOffsetsVersion((value) => value + 1);
                try {
                  window.localStorage.removeItem(OFFSETS_KEY);
                } catch {
                  // ignore
                }
              }}
              title={resetArmed ? "Click again to confirm resetting all moved buckets" : "Reset all moved buckets to the default layout (asks to confirm)"}
            >
              {resetArmed ? "Confirm reset" : "Reset"}
            </button>
          ) : null}
        </div>
        <MemoryMap3D
          files={files}
          onOpen={onOpen}
          showOrphans={showOrphans}
          layoutStyle={layoutStyle}
          orbTheme={orbTheme}
          appearance={appearance}
          editing={editing}
          savedOffsets={offsets}
          offsetsVersion={offsetsVersion}
          onOffsetsChange={(next) => {
            // Persist while dragging; do not bump offsetsVersion here or the
            // 3D scene tears down/recreates and flashes the map.
            setOffsets(next);
          }}
          onStats={setStats}
        />
        {showColors ? (
          <div className="absolute bottom-3 right-3 top-3 z-20 w-[300px] overflow-y-auto bg-transparent px-1 py-1 text-xs [text-shadow:0_1px_3px_rgba(0,0,0,0.95)]">
            <div className="grid gap-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-700">Map appearance</span>
                <button type="button" className="text-[11px] text-muted hover:text-ink-900" onClick={() => setShowColors(false)}>
                  Close
                </button>
              </div>
              <label className="grid gap-1">
                <span className="text-[11px] font-medium text-ink-700">Bucket palette</span>
                <select
                  value={appearance.palette}
                  onChange={(event) => setLook({ palette: event.target.value as MapAppearance["palette"] })}
                  className="field h-7 py-0 text-xs"
                >
                  <option value="cosmic">Cosmic</option>
                  <option value="solar">Solar</option>
                  <option value="ocean">Ocean</option>
                  <option value="neon">Neon</option>
                  <option value="mono">Mono</option>
                </select>
              </label>
              <div className="grid gap-2">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">Orbs</div>
                <label className="grid gap-1">
                  <span className="flex justify-between text-[11px] text-muted"><span>Orb size</span><span className="tabular-nums">{percent(appearance.orbScale)}%</span></span>
                  <input type="range" min={45} max={220} value={percent(appearance.orbScale)} onChange={(event) => setLook({ orbScale: Number(event.target.value) / 100 })} className="w-full accent-[var(--color-accent)]" />
                </label>
                <label className="grid gap-1">
                  <span className="flex justify-between text-[11px] text-muted"><span>Outer glow</span><span className="tabular-nums">{percent(appearance.orbGlow)}%</span></span>
                  <input type="range" min={0} max={200} value={percent(appearance.orbGlow)} onChange={(event) => setLook({ orbGlow: Number(event.target.value) / 100 })} className="w-full accent-[var(--color-accent)]" />
                </label>
                <label className="grid gap-1" title="Soft inner glow from the center of every orb; visible even when orbs are fully opaque.">
                  <span className="flex justify-between text-[11px] text-muted"><span>Inner glow (aura)</span><span className="tabular-nums">{percent(appearance.auraOpacity)}%</span></span>
                  <input type="range" min={0} max={100} value={percent(appearance.auraOpacity)} onChange={(event) => setLook({ auraOpacity: Number(event.target.value) / 100 })} className="w-full accent-[var(--color-accent)]" />
                </label>
                <label className="grid gap-1">
                  <span className="flex justify-between text-[11px] text-muted"><span>Orb opacity</span><span className="tabular-nums">{percent(appearance.orbOpacity)}%</span></span>
                  <input type="range" min={0} max={100} value={percent(appearance.orbOpacity)} onChange={(event) => setLook({ orbOpacity: Number(event.target.value) / 100 })} className="w-full accent-[var(--color-accent)]" />
                </label>
              </div>
              <div className="grid gap-2">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">Spline lines</div>
                <label className="grid gap-1">
                  <span className="text-[11px] text-muted">Color and opacity</span>
                  <div className="flex items-center gap-2">
                    <input type="color" value={appearance.splineColor} onChange={(event) => setLook({ splineColor: event.target.value })} className="h-7 w-9 cursor-pointer rounded border border-border bg-surface" />
                    <input type="range" min={0} max={100} value={percent(appearance.splineOpacity)} onChange={(event) => setLook({ splineOpacity: Number(event.target.value) / 100 })} className="min-w-0 flex-1 accent-[var(--color-accent)]" />
                    <span className="w-8 shrink-0 text-right tabular-nums text-muted-light">{percent(appearance.splineOpacity)}%</span>
                  </div>
                </label>
              </div>
              <div className="grid gap-2">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">Spline dots</div>
                <label className="grid gap-1">
                  <span className="text-[11px] text-muted">Color and opacity</span>
                  <div className="flex items-center gap-2">
                    <input type="color" value={appearance.dotColor} onChange={(event) => setLook({ dotColor: event.target.value })} className="h-7 w-9 cursor-pointer rounded border border-border bg-surface" />
                    <input type="range" min={0} max={100} value={percent(appearance.dotOpacity)} onChange={(event) => setLook({ dotOpacity: Number(event.target.value) / 100 })} className="min-w-0 flex-1 accent-[var(--color-accent)]" />
                    <span className="w-8 shrink-0 text-right tabular-nums text-muted-light">{percent(appearance.dotOpacity)}%</span>
                  </div>
                </label>
                <label className="grid gap-1">
                  <span className="flex justify-between text-[11px] text-muted"><span>Speed</span><span className="tabular-nums">{percent(appearance.dotSpeed)}%</span></span>
                  <input type="range" min={25} max={300} value={percent(appearance.dotSpeed)} onChange={(event) => setLook({ dotSpeed: Number(event.target.value) / 100 })} className="w-full accent-[var(--color-accent)]" />
                </label>
                <label className="grid gap-1">
                  <span className="flex justify-between text-[11px] text-muted"><span>Amount</span><span className="tabular-nums">{percent(appearance.dotAmount)}%</span></span>
                  <input type="range" min={20} max={300} value={percent(appearance.dotAmount)} onChange={(event) => setLook({ dotAmount: Number(event.target.value) / 100 })} className="w-full accent-[var(--color-accent)]" />
                </label>
              </div>
              <div className="grid gap-2">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">Group labels</div>
                <label className="grid gap-1">
                  <span className="text-[11px] text-muted">Color and opacity</span>
                  <div className="flex items-center gap-2">
                    <input type="color" value={appearance.labelColor || "#63e6d6"} onChange={(event) => setLook({ labelColor: event.target.value })} className="h-7 w-9 cursor-pointer rounded border border-border bg-surface" title="Custom group-label color" />
                    <button type="button" className="chip h-7" onClick={() => setLook({ labelColor: "" })} title="Match each bucket's dot color">Match</button>
                    <input type="range" min={0} max={100} value={percent(appearance.labelOpacity)} onChange={(event) => setLook({ labelOpacity: Number(event.target.value) / 100 })} className="min-w-0 flex-1 accent-[var(--color-accent)]" />
                    <span className="w-8 shrink-0 text-right tabular-nums text-muted-light">{percent(appearance.labelOpacity)}%</span>
                  </div>
                </label>
              </div>
              <div className="grid gap-2">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">Space</div>
                <label className="grid gap-1" title="Controls the outer accretion ring only; the black hole shadow stays visible.">
                  <span className="flex justify-between text-[11px] text-muted"><span>Outer ring</span><span className="tabular-nums">{percent(appearance.blackHoleOpacity)}%</span></span>
                  <input type="range" min={0} max={100} value={percent(appearance.blackHoleOpacity)} onChange={(event) => setLook({ blackHoleOpacity: Number(event.target.value) / 100 })} className="w-full accent-[var(--color-accent)]" />
                </label>
                <label className="grid gap-1">
                  <span className="flex justify-between text-[11px] text-muted"><span>Stars</span><span className="tabular-nums">{percent(appearance.starOpacity)}%</span></span>
                  <input type="range" min={0} max={100} value={percent(appearance.starOpacity)} onChange={(event) => setLook({ starOpacity: Number(event.target.value) / 100 })} className="w-full accent-[var(--color-accent)]" />
                </label>
              </div>
            </div>
          </div>
        ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/** Button plus modal, so the memory view only has to render one element. */
export function MemoryMapButton({ onOpen }: { onOpen: (path: string) => void }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        title="How these files reference each other"
        className="rounded-lg px-2 py-2 text-xs text-muted transition-colors hover:bg-ink-900/8 hover:text-ink-800"
        onClick={() => setOpen(true)}
      >
        Map
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[17px]"
          onClick={() => setOpen(false)}
        >
          <div
            className="flex h-[min(86vh,900px)] w-[min(92vw,900px)] flex-col gap-2 rounded-xl border border-border bg-surface p-5 shadow-elevated"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-sm font-semibold">Memory map</h2>
              <button
                type="button"
                className="text-xs text-ink-600 hover:text-accent"
                onClick={() => setOpen(false)}
              >
                close
              </button>
            </div>
            <div className="min-h-0 flex-1">
              <MemoryMap
                onOpen={(path) => {
                  setOpen(false);
                  onOpen(path);
                }}
              />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}