/*
 * Top-right appearance controls: hardware panel, zoom -/+/reset, and theme
 * picker. Zoom is delegated to the Electron menu event path/main process and
 * remembered in localStorage; theme is applied as data-theme on the root.
 */
import { useEffect, useRef, useState } from "react";
import { HardwarePanel } from "./HardwarePanel";

const THEMES = ["default", "cyberpunk", "terminal", "amber", "breve", "fui"] as const;
type Theme = (typeof THEMES)[number];

const ZOOM_STEPS = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2];
const THEME_KEY = "oss-ui.theme";
const ZOOM_KEY = "oss-ui.zoom";

function stepZoom(current: number, direction: number): number {
  if (direction > 0) {
    return ZOOM_STEPS.find((value) => value > current + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!;
  }
  return [...ZOOM_STEPS].reverse().find((value) => value < current - 0.001) ?? ZOOM_STEPS[0]!;
}

function themeLabel(name: Theme): string {
  return name === "default" ? "Original" : name;
}
function readTheme(): Theme {
  const saved = localStorage.getItem(THEME_KEY);
  return THEMES.includes(saved as Theme) ? (saved as Theme) : "fui";
}
/** First launch: adapt text size to the display. OS scale is already in CSS px. */
function defaultZoomForScreen(): number {
  const width = window.screen?.width || window.innerWidth || 1920;
  const height = window.screen?.height || window.innerHeight || 1080;
  const area = width * height;
  if (width >= 2400 || area >= 3_000_000) return 1.25;
  if (width >= 1900 || area >= 2_000_000) return 1.15;
  if (width >= 1500) return 1.05;
  return 1;
}
function readZoom(): number {
  const saved = Number(localStorage.getItem(ZOOM_KEY));
  return Number.isFinite(saved) && saved >= 0.6 && saved <= 2.4 ? saved : defaultZoomForScreen();
}

/**
 * Zoom and theme controls. Zoom already existed inside Electron's default View menu,
 * which `autoHideMenuBar` hides on Windows, so this is the visible version plus
 * accelerators that route through the same menu events.
 */
export function AppearanceBar() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [zoom, setZoom] = useState<number>(readZoom);
  const [open, setOpen] = useState(false);
  const themeRef = useRef<HTMLDivElement>(null);

  // Electron's Ctrl+Plus accelerator only fires for the real plus key (Shift+=),
  // so the renderer owns zoom-in and the menu keeps the other two.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key === "=" || event.key === "+") {
        event.preventDefault();
        setZoom((value) => stepZoom(value, 1));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && themeRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (theme === "default") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    void window.bridge.setZoomFactor(zoom);
    localStorage.setItem(ZOOM_KEY, String(zoom));
  }, [zoom]);

  useEffect(
    () =>
      window.bridge.onEvent((event) => {
        if (event.type !== "menu") return;
        if (event.command === "zoom-in") setZoom((value) => stepZoom(value, 1));
        else if (event.command === "zoom-out") setZoom((value) => stepZoom(value, -1));
        else if (event.command === "zoom-reset") setZoom(1);
      }),
    [],
  );

  return (
    <div className="relative z-[120] flex items-center gap-1">
      <HardwarePanel />
      <div ref={themeRef} className="relative flex items-center gap-0.5 rounded-full border border-border bg-surface-secondary/90 px-1.5 py-1 text-[11px] text-ink-600 shadow-soft backdrop-blur">
      <button
        type="button"
        aria-label="Zoom out"
        className="grid h-5 w-5 place-items-center rounded-full hover:bg-surface-tertiary"
        onClick={() => setZoom((value) => stepZoom(value, -1))}
      >
        &minus;
      </button>
      <button
        type="button"
        title="Reset zoom"
        className="min-w-9 rounded-full px-1 py-0.5 tabular-nums hover:bg-surface-tertiary"
        onClick={() => setZoom(1)}
      >
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        aria-label="Zoom in"
        className="grid h-5 w-5 place-items-center rounded-full hover:bg-surface-tertiary"
        onClick={() => setZoom((value) => stepZoom(value, 1))}
      >
        +
      </button>
      <span className="mx-1 h-3.5 w-px bg-border" />
      <button
        type="button"
        className="rounded-full px-1.5 py-0.5 capitalize hover:bg-surface-tertiary"
        onClick={() => setOpen((value) => !value)}
        title="Choose a theme"
      >
        {themeLabel(theme)}
      </button>
      {open ? (
        <div className="absolute right-0 top-7 flex gap-1 rounded-lg border border-border bg-surface p-1 shadow-card">
          {THEMES.map((name) => (
            <button
              key={name}
              type="button"
              className={`rounded px-1.5 py-0.5 capitalize hover:bg-surface-tertiary ${
                name === theme ? "text-accent" : ""
              }`}
              onClick={() => {
                setTheme(name);
                setOpen(false);
              }}
            >
              {themeLabel(name)}
            </button>
          ))}
        </div>
      ) : null}
      </div>
    </div>
  );
}
