/**
 * The agent as a small status badge beside the model selector: the robot icon
 * keeps its base color whenever a model is loaded, dims grey when no model is
 * loaded, and glows/pulses in the icon's dominant color while the agent works.
 * Right-click opens a small menu: Select from disk / Restore default. The glow
 * color is derived from the most common colorful pixel cluster in the icon.
 */
import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";

async function prepareAgentIcon(dataUrl: string): Promise<{ src: string; glow: string }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      try {
        const size = 128;
        const scale = Math.min(size / image.width, size / image.height);
        const w = Math.max(1, Math.round(image.width * scale));
        const h = Math.max(1, Math.round(image.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("canvas unavailable");
        ctx.drawImage(image, Math.round((size - w) / 2), Math.round((size - h) / 2), w, h);
        const out = canvas.toDataURL("image/png");

        // Dominant colorful color from a 32px sample of the original.
        const sample = document.createElement("canvas");
        sample.width = 32;
        sample.height = 32;
        const sctx = sample.getContext("2d");
        if (!sctx) throw new Error("canvas unavailable");
        sctx.drawImage(image, 0, 0, 32, 32);
        const data = sctx.getImageData(0, 0, 32, 32).data;
        const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i]!;
          const g = data[i + 1]!;
          const b = data[i + 2]!;
          const a = data[i + 3]!;
          if (a < 128) continue;
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          if (max - min < 24) continue; // skip greys/white/black
          const key = `${r >> 4},${g >> 4},${b >> 4}`;
          const dot = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
          dot.count += 1;
          dot.r += r;
          dot.g += g;
          dot.b += b;
          buckets.set(key, dot);
        }
        let best = { count: 0, r: 0, g: 255, b: 255 };
        for (const bucket of buckets.values()) {
          if (bucket.count > best.count) {
            best = {
              count: bucket.count,
              r: Math.round(bucket.r / bucket.count),
              g: Math.round(bucket.g / bucket.count),
              b: Math.round(bucket.b / bucket.count),
            };
          }
        }
        const glow = best.count > 0 ? `${best.r}, ${best.g}, ${best.b}` : "0, 255, 255";
        resolve({ src: out, glow });
      } catch (error) {
        reject(error);
      }
    };
    image.onerror = () => reject(new Error("Could not read image"));
    image.src = dataUrl;
  });
}

export function AgentStatusIcon({ running, loaded }: { running: boolean; loaded: boolean }) {
  const icon = useAppStore((state) => state.agentIcon);
  const setAgentIcon = useAppStore((state) => state.setAgentIcon);
  const connectionStatus = useAppStore((state) => state.connection?.status);
  const offline = connectionStatus === "error";
  const state = offline ? "is-offline" : running ? "is-running" : loaded ? "is-loaded" : "is-unloaded";
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const openMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 190)),
      top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 96)),
    });
  };

  const choose = async () => {
    try {
      const paths = await window.bridge.pickFiles();
      const path = paths[0];
      if (!path) return;
      const preview = await window.bridge.previewFile(path);
      if (!preview.ok || !preview.dataUrl) {
        useAppStore.getState().setNotice(preview.error ?? "Could not read that image", "error");
        return;
      }
      const prepared = await prepareAgentIcon(preview.dataUrl);
      setAgentIcon(prepared);
      useAppStore.getState().setNotice("Agent icon updated", "done");
    } catch (error) {
      useAppStore
        .getState()
        .setNotice(error instanceof Error ? error.message : String(error), "error");
    }
  };

  const restoreDefault = () => {
    setAgentIcon(null);
    useAppStore.getState().setNotice("Agent icon restored to default", "done");
  };

  return (
    <>
      <button
        type="button"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onContextMenu={openMenu}
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        title={`${offline ? "Offline" : running ? "Agent working" : loaded ? "Model loaded - agent idle" : "No model loaded"} - right-click for icon options`}
        className="shrink-0 rounded-full"
      >
        <img
          src={icon?.src ?? "/tool-icons/agent.png"}
          alt={offline ? "Offline" : running ? "Agent working" : loaded ? "Model loaded, agent idle" : "No model loaded"}
          draggable={false}
          className={`agent-status-icon h-9 w-9 shrink-0 select-none ${state}`}
        />
      </button>
      {menu ? (
        <div
          ref={menuRef}
          role="menu"
          className="fixed z-[170] min-w-[170px] rounded-lg border border-border bg-surface p-1 text-xs shadow-elevated"
          style={{ left: menu.left, top: menu.top }}
        >
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center rounded px-2 py-1.5 text-left text-ink-800 hover:bg-surface-tertiary"
            onClick={() => {
              setMenu(null);
              void choose();
            }}
          >
            Select from disk
          </button>
          <button
            type="button"
            role="menuitem"
            className="flex w-full items-center rounded px-2 py-1.5 text-left text-ink-800 hover:bg-surface-tertiary"
            onClick={() => {
              setMenu(null);
              restoreDefault();
            }}
          >
            Restore default
          </button>
        </div>
      ) : null}
    </>
  );
}
