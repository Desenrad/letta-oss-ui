/* Floating diagnostics shown when Developer -> Glow debug overlay is enabled. */
import { useEffect, useState } from "react";
import { getGlowDebugEvents, isGlowDebugEnabled, subscribeGlowDebug, type GlowDebugEvent } from "../lib/glowDebug";

export function GlowDebugHud() {
  const [enabled, setEnabled] = useState(isGlowDebugEnabled());
  const [events, setEvents] = useState<GlowDebugEvent[]>(getGlowDebugEvents());
  useEffect(() => {
    const refresh = () => {
      setEnabled(isGlowDebugEnabled());
      setEvents(getGlowDebugEvents());
    };
    refresh();
    return subscribeGlowDebug(refresh);
  }, []);
  if (!enabled) return null;
  const last = events.at(-1);
  return (
    <div
      data-glow-debug-hud
      className="pointer-events-none fixed bottom-3 left-16 z-[150] max-w-sm rounded-lg border border-cyan-300/35 bg-[#04101a]/95 px-3 py-2 font-mono text-[10px] leading-relaxed text-cyan-100 shadow-[0_0_24px_rgba(0,0,0,0.6)]"
    >
      <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-cyan-300">
        <span className="h-1.5 w-1.5 rounded-full bg-cyan-300" />
        Glow debug
        <span className="font-normal normal-case text-slate-400">{events.length} events</span>
      </div>
      {last ? (
        <div className="mt-1">
          {last.phase} {last.source}
          {last.target ? ` ? ${last.target}` : ""} ? +{last.added} -{last.removed} ?{" "}
          {last.active ? "ACTIVE" : "faded"} ?{" "}
          {new Date(last.at).toLocaleTimeString()}
        </div>
      ) : (
        <div className="mt-1 text-slate-400">No glow events yet ? edit an open file or let notes update.</div>
      )}
      {events.length > 1 ? (
        <div className="mt-1 space-y-0.5 text-slate-400">
          {events.slice(-3, -1).reverse().map((event, index) => (
            <div key={`${event.at}-${index}`} className="truncate">
              {event.phase} {event.source} {event.target ? `? ${event.target}` : ""} ?{" "}
              {new Date(event.at).toLocaleTimeString()}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
