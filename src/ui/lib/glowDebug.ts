/* Lightweight debug registry for change-glow highlights (Developer tools). */
export type GlowDebugEvent = {
  at: number;
  source: "file" | "notes";
  phase: "show" | "update" | "fade" | "clear";
  added: number;
  removed: number;
  active: boolean;
  target?: string;
};

let enabled = false;
try {
  enabled = globalThis.localStorage?.getItem("oss-ui.debug.glow") === "1";
} catch {
  enabled = false;
}
let events: GlowDebugEvent[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function isGlowDebugEnabled(): boolean {
  return enabled;
}

export function setGlowDebugEnabled(next: boolean): void {
  enabled = next;
  try {
    if (next) globalThis.localStorage?.setItem("oss-ui.debug.glow", "1");
    else globalThis.localStorage?.removeItem("oss-ui.debug.glow");
  } catch {
    // best effort; the in-memory flag still works for this session
  }
  notify();
}

export function subscribeGlowDebug(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getGlowDebugEvents(): GlowDebugEvent[] {
  return events;
}

export function reportGlow(event: Omit<GlowDebugEvent, "at">): void {
  events = [...events.slice(-19), { ...event, at: Date.now() }];
  try {
    console.debug(
      `[glow:${event.source}] ${event.phase} added=${event.added} removed=${event.removed} active=${event.active}${event.target ? ` target=${event.target}` : ""}`,
    );
  } catch {
    // console unavailable in tests
  }
  notify();
}

if (typeof window !== "undefined") {
  (window as unknown as { __ossUiGlowDebug?: unknown }).__ossUiGlowDebug = {
    enabled: () => enabled,
    events: () => events,
    setEnabled: setGlowDebugEnabled,
    report: reportGlow,
  };
}
