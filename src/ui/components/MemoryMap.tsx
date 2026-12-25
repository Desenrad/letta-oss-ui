import { useState } from "react";
import { useAppStore } from "../store";
import { MemoryMap3D } from "./MemoryMap3D";
import type { MemoryLayoutStyle } from "./memoryLayout";

/**
 * How the memory hangs together: files as nodes, references as edges, in an
 * interactive 3D space. The layout math lives in memoryLayout.ts and the
 * drawing in MemoryMap3D.tsx; this file is the button and the modal around them.
 */
export function MemoryMap({ onOpen }: { onOpen: (path: string) => void }) {
  const files = useAppStore((state) => state.memory?.files ?? []);
  const [showOrphans, setShowOrphans] = useState(true);
  const [layoutStyle, setLayoutStyle] = useState<MemoryLayoutStyle>("orbital");

  if (files.length < 2) {
    return (
      <p className="px-3 py-8 text-center text-xs text-muted">
        Not enough memory files to map yet.
      </p>
    );
  }

  return (
    <div className="flex h-full w-full flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-600">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={showOrphans}
            onChange={(event) => setShowOrphans(event.target.checked)}
          />
          show unreferenced files
        </label>
        <span className="text-muted">persona at center - folder hubs - accent lines are references</span>
        <label className="ml-auto flex items-center gap-1.5 text-muted">
          <span>Map style</span>
          <select
            value={layoutStyle}
            onChange={(event) => setLayoutStyle(event.target.value as MemoryLayoutStyle)}
            className="field py-0.5 text-[11px]"
            title="Try different 3D placement presets"
          >
            <option value="orbital">Solar orbits (flat)</option>
            <option value="sphere">3D sphere shells</option>
            <option value="clusters">Folder clusters (3D)</option>
          </select>
        </label>
      </div>
      <div className="min-h-0 flex-1">
        <MemoryMap3D files={files} onOpen={onOpen} showOrphans={showOrphans} layoutStyle={layoutStyle} />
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
