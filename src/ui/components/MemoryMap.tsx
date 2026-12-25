import { useEffect, useMemo, useState } from "react";
import { useAppStore } from "../store";
import { MemoryMap3D } from "./MemoryMap3D";
import type { MemoryLayoutStyle } from "./memoryLayout";

/**
 * How the memory hangs together: files as nodes, references as edges, in an
 * interactive 3D space. The layout math lives in memoryLayout.ts and the
 * drawing in MemoryMap3D.tsx; this file is the button and the modal around them.
 */
const STYLE_KEY = "oss-ui.map.style";
const LOOK_KEY = "oss-ui.map.look";
type OrbTheme = "cosmic" | "iridescent";

function readStored<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const stored = window.localStorage.getItem(key) as T | null;
    return stored && allowed.includes(stored) ? stored : fallback;
  } catch {
    return fallback;
  }
}

export function MemoryMap({
  onOpen,
  expanded = false,
  onToggleExpand,
}: {
  onOpen: (path: string) => void;
  expanded?: boolean;
  onToggleExpand?: () => void;
}) {
  const allFiles = useAppStore((state) => state.memory?.files ?? []);
  // MEMORY.md files are folder indexes, not content; keep them out of the graph.
  const files = useMemo(
    () => allFiles.filter((file) => !/(^|\/)MEMORY\.md$/i.test(file.path)),
    [allFiles],
  );
  const [showOrphans, setShowOrphans] = useState(true);
  const [layoutStyle, setLayoutStyle] = useState<MemoryLayoutStyle>(() =>
    readStored<MemoryLayoutStyle>(STYLE_KEY, "orbital", ["orbital", "sphere", "clusters"]),
  );
  const [orbTheme, setOrbTheme] = useState<OrbTheme>(() =>
    readStored<OrbTheme>(LOOK_KEY, "cosmic", ["cosmic", "iridescent"]),
  );
  useEffect(() => {
    try {
      window.localStorage.setItem(STYLE_KEY, layoutStyle);
    } catch {
      // storage unavailable
    }
  }, [layoutStyle]);
  useEffect(() => {
    try {
      window.localStorage.setItem(LOOK_KEY, orbTheme);
    } catch {
      // storage unavailable
    }
  }, [orbTheme]);
  const [stats, setStats] = useState<{ fps: number; nodes: number } | null>(null);

  if (files.length < 2) {
    return (
      <p className="px-3 py-8 text-center text-xs text-muted">
        Not enough memory files to map yet.
      </p>
    );
  }

  return (
    <div className="flex h-full w-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-3 py-2 text-xs">
        <label
          className="inline-flex cursor-pointer items-center gap-1.5 text-muted transition-colors hover:text-ink-800"
          title="Files not linked or mentioned by any other memory file (orphans). They sit on the outer ring; hiding them keeps your current map view."
        >
          <input
            type="checkbox"
            className="accent-[var(--color-accent)]"
            checked={showOrphans}
            onChange={(event) => setShowOrphans(event.target.checked)}
          />
          <span>Show unreferenced</span>
        </label>
        <span className="hidden text-[11px] text-muted-light lg:inline">
          persona center - folder hubs - lines are references
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {stats ? (
            <span className="text-[10px] tabular-nums text-muted-light" title="Live renderer rate and visible memory dots">
              {stats.fps} fps / {stats.nodes} dots
            </span>
          ) : null}
          <label className="inline-flex items-center gap-1.5 text-muted">
            <span className="whitespace-nowrap">Map style</span>
            <select
              value={layoutStyle}
              onChange={(event) => setLayoutStyle(event.target.value as MemoryLayoutStyle)}
              className="field h-7 w-auto min-w-[150px] py-0.5 text-xs"
              title="Try different 3D placement presets"
            >
              <option value="orbital">Solar orbits (flat)</option>
              <option value="sphere">3D sphere shells</option>
              <option value="clusters">Folder clusters (3D)</option>
            </select>
          </label>
          <label className="inline-flex items-center gap-1.5 text-muted">
            <span className="whitespace-nowrap">Look</span>
            <select
              value={orbTheme}
              onChange={(event) => setOrbTheme(event.target.value as OrbTheme)}
              className="field h-7 w-auto min-w-[135px] py-0.5 text-xs"
              title="Orb shader style; remembered between launches"
            >
              <option value="cosmic">Cosmic orbs (fresnel)</option>
              <option value="iridescent">Iridescent orbs</option>
            </select>
          </label>
          {onToggleExpand ? (
            <button
              type="button"
              className="chip h-7 whitespace-nowrap"
              onClick={onToggleExpand}
              title={expanded ? "Return to split view" : "Full-window memory map"}
            >
              {expanded ? "Exit full screen" : "Full screen"}
            </button>
          ) : null}
        </div>
      </div>
      <div className="min-h-0 flex-1 pt-2">
        <MemoryMap3D
          files={files}
          onOpen={onOpen}
          showOrphans={showOrphans}
          layoutStyle={layoutStyle}
          orbTheme={orbTheme}
          onStats={setStats}
        />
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
