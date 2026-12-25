import { useEffect, useState } from "react";

const SEEN_KEY = "oss-ui.onboarded.v1";
// Development: keep showing the tour every launch until the real walkthrough is built.
// Flip to false (or remove this override) for first-run-only behavior.
const ALWAYS_SHOW_IN_DEV = true;

/** First-run tour; also reopenable from Settings via the oss-ui-onboarding event. */
export function Onboarding() {
  const [open, setOpen] = useState(() => {
    if (ALWAYS_SHOW_IN_DEV) return true;
    try {
      return localStorage.getItem(SEEN_KEY) !== "1";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    const reopen = () => setOpen(true);
    window.addEventListener("oss-ui-onboarding", reopen);
    return () => window.removeEventListener("oss-ui-onboarding", reopen);
  }, []);
  if (!open) return null;
  const close = () => {
    try {
      localStorage.setItem(SEEN_KEY, "1");
    } catch {
      // storage unavailable: closing still works for this session
    }
    setOpen(false);
  };
  return (
    <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/65 p-6">
      <div role="dialog" aria-label="Welcome to OSS-UI" className="w-full max-w-2xl rounded-2xl border border-border bg-surface p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-accent">Local agent workspace</div>
            <h1 className="mt-1 text-xl font-bold text-ink-900">Welcome to OSS-UI</h1>
            <p className="mt-1 text-sm text-muted">A quick map of what this app can do before you start.</p>
          </div>
          <button type="button" className="button-secondary" onClick={close}>Skip</button>
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-border bg-surface-secondary p-3.5">
            <div className="text-sm font-semibold text-ink-900">Chat and local models</div>
            <p className="mt-1 text-xs leading-relaxed text-muted">Pick a model in the Cookbook. The Engine toggle switches between llama.cpp (:8099) and Strata (:8091); both use the same GPU, so only one runs at a time.</p>
          </div>
          <div className="rounded-xl border border-border bg-surface-secondary p-3.5">
            <div className="text-sm font-semibold text-ink-900">Notes and memory</div>
            <p className="mt-1 text-xs leading-relaxed text-muted">Chat notes track current projects and next steps (one section per project, sent every turn). Long-term facts and research notepads live in the agent's memory files.</p>
          </div>
          <div className="rounded-xl border border-border bg-surface-secondary p-3.5">
            <div className="text-sm font-semibold text-ink-900">Presets are one-shot</div>
            <p className="mt-1 text-xs leading-relaxed text-muted">Presets add a way of working to one message (Deep Research, Critic, Code Review and more) and clear after sending so they cannot leak into the next turn.</p>
          </div>
          <div className="rounded-xl border border-border bg-surface-secondary p-3.5">
            <div className="text-sm font-semibold text-ink-900">Use it from your iPhone</div>
            <p className="mt-1 text-xs leading-relaxed text-muted">Keep Tailscale on for your PC and phone, then open this computer's https://*.ts.net address in Safari and Add to Home Screen. No router port forwarding is needed.</p>
          </div>
        </div>
        <div className="mt-5 flex items-center justify-between gap-3">
          <span className="text-[11px] text-muted">You can reopen this from Settings &gt; Connection.</span>
          <button type="button" className="button-primary" onClick={close}>Got it - start chatting</button>
        </div>
      </div>
    </div>
  );
}