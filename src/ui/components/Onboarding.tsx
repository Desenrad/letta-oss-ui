import { useCallback, useEffect, useRef, useState } from "react";

const SEEN_KEY = "oss-ui.onboarded.v1";
const STEP_KEY = "oss-ui.tour.step.v1";
// Development: show the tour every launch until the real walkthrough is finalized.
const ALWAYS_SHOW_IN_DEV = true;

type TourStep = {
  id: string;
  target: string | null;
  title: string;
  body: string;
};

const STEPS: TourStep[] = [
  {
    id: "welcome",
    target: null,
    title: "Welcome to OSS-UI",
    body: "A local agent workspace on this computer. Your chats, memory files, notes and models stay here unless you connect a cloud provider.",
  },
  {
    id: "settings",
    target: '[data-tour="settings"]',
    title: "Connect models and providers",
    body: "Open Settings to connect providers. LOCAL providers (Ollama, LM Studio, Strata/OpenAI-compatible) run on this PC with no per-token bill; API providers use your key and are billed by the provider.",
  },
  {
    id: "model",
    target: '[data-tour="model-picker"]',
    title: "Pick a model and engine",
    body: "The Cookbook lists local models. The Engine toggle switches llama.cpp (:8099) and Strata (:8091). Both need the same GPU, so only one runs at a time. The chip shows which model is active.",
  },
  {
    id: "composer",
    target: '[data-tour="composer"]',
    title: "Start chatting",
    body: "Type or use the mic. Presets add a one-shot way of working to a message (Deep Research, Critic, Code Review) and clear after sending. Notes track projects for this chat; Memory holds long-term files.",
  },
];

const FEATURE_MAP = [
  ["Presets", "One-shot ways of working applied to a single message, then cleared."],
  ["Notes", "Per-chat projects and next steps. One section per project; sent every turn."],
  ["Memory", "Long-term agent files: durable facts, research notepads, skills."],
  ["Files and artifacts", "Click files in chat to preview; drag or paste attachments into the composer."],
  ["Voice", "Mic button in the composer; speech uses the local voice service."],
  ["iPhone access", "Tailscale Serve exposes this portal on your private tailnet. Settings > Connection has the details."],
  ["Usage and budget", "Settings > Usage tracks billed API turns against your monthly budget."],
];

function visibleTarget(selector: string): HTMLElement | null {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector));
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.width > 4 && rect.height > 4 && rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth) {
      return node;
    }
  }
  return null;
}

/** Short non-blocking spotlight tour; feature map is skippable; Esc closes. */
export function Onboarding() {
  const [open, setOpen] = useState(() => {
    if (ALWAYS_SHOW_IN_DEV) return true;
    try {
      return localStorage.getItem(SEEN_KEY) !== "1";
    } catch {
      return true;
    }
  });
  const [step, setStep] = useState(() => {
    if (ALWAYS_SHOW_IN_DEV) return 0;
    try {
      return Math.max(0, Math.min(STEPS.length, Number(localStorage.getItem(STEP_KEY)) || 0));
    } catch {
      return 0;
    }
  });
  const [rect, setRect] = useState<{ top: number; left: number; width: number; height: number } | null>(null);
  const [showMap, setShowMap] = useState(false);
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const reopen = () => {
      setShowMap(false);
      setStep(0);
      setOpen(true);
    };
    window.addEventListener("oss-ui-onboarding", reopen);
    return () => window.removeEventListener("oss-ui-onboarding", reopen);
  }, []);

  const measure = useCallback(() => {
    if (!open || showMap) {
      setRect(null);
      return;
    }
    const current = STEPS[step];
    const node = current?.target ? visibleTarget(current.target) : null;
    if (!node) {
      setRect(null);
      return;
    }
    const r = node.getBoundingClientRect();
    setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
  }, [open, showMap, step]);

  useEffect(() => {
    measure();
    const onResize = () => measure();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    const timer = window.setInterval(measure, 400);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
      window.clearInterval(timer);
    };
  }, [measure]);

  useEffect(() => {
    if (open) tipRef.current?.focus();
  }, [open, step, showMap]);

  const close = () => {
    try {
      localStorage.setItem(SEEN_KEY, "1");
      localStorage.removeItem(STEP_KEY);
    } catch {
      // storage unavailable
    }
    setOpen(false);
  };

  const go = (next: number) => {
    if (next < 0) return;
    if (next >= STEPS.length) {
      setShowMap(true);
      return;
    }
    setStep(next);
    try {
      localStorage.setItem(STEP_KEY, String(next));
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        go(step + 1);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        go(step - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!open) return null;

  if (showMap) {
    return (
      <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/65 p-6">
        <div role="dialog" aria-label="Feature map" className="w-full max-w-2xl rounded-2xl border border-border bg-surface p-6 shadow-2xl">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-accent">Tour complete</div>
              <h1 className="mt-1 text-xl font-bold text-ink-900">What else is available</h1>
              <p className="mt-1 text-sm text-muted">A quick map; open any of these when you need them.</p>
            </div>
            <button type="button" className="button-secondary" onClick={close}>Close</button>
          </div>
          <div className="mt-4 grid max-h-[55vh] gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
            {FEATURE_MAP.map(([name, text]) => (
              <div key={name} className="rounded-xl border border-border bg-surface-secondary p-3">
                <div className="text-xs font-semibold text-ink-900">{name}</div>
                <p className="mt-1 text-xs leading-relaxed text-muted">{text}</p>
              </div>
            ))}
          </div>
          <div className="mt-5 flex items-center justify-between gap-3">
            <span className="text-[11px] text-muted">Reopen this tour any time from Settings &gt; Connection.</span>
            <button type="button" className="button-primary" onClick={close}>Done</button>
          </div>
        </div>
      </div>
    );
  }

  const current = STEPS[step]!;
  const pad = 6;
  const tipWidth = 360;
  const anchorRight = rect ? rect.left + rect.width + pad : 0;
  const roomRight = window.innerWidth - anchorRight;
  const tipStyle: React.CSSProperties = rect
    ? {
        width: tipWidth,
        left: roomRight > tipWidth + 16 ? anchorRight + 8 : Math.max(12, Math.min(window.innerWidth - tipWidth - 12, rect.left)),
        top: Math.max(12, Math.min(window.innerHeight - 230, rect.top)),
      }
    : { width: tipWidth, left: "50%", top: "50%", transform: "translate(-50%, -50%)" };

  return (
    <div className="fixed inset-0 z-[95]" role="dialog" aria-modal="false" aria-label="Welcome tour">
      <div className="pointer-events-none absolute inset-0">
        {rect ? (
          <div
            className="absolute rounded-xl border-2 border-accent shadow-[0_0_0_9999px_rgba(0,0,0,0.62)] transition-all duration-150"
            style={{
              top: rect.top - pad,
              left: rect.left - pad,
              width: rect.width + pad * 2,
              height: rect.height + pad * 2,
            }}
          />
        ) : (
          <div className="absolute inset-0 bg-black/62" />
        )}
      </div>
      <div
        ref={tipRef}
        tabIndex={-1}
        aria-live="polite"
        className="absolute rounded-2xl border border-border bg-surface p-4 shadow-2xl outline-none"
        style={tipStyle}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-accent">Step {step + 1} of {STEPS.length}</span>
          <button type="button" className="text-xs text-muted hover:text-ink-800" onClick={close}>Skip</button>
        </div>
        <h2 className="mt-2 text-base font-semibold text-ink-900">{current.title}</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted">{current.body}</p>
        <div className="mt-4 flex items-center justify-between gap-2">
          <button type="button" className="button-secondary" disabled={step === 0} onClick={() => go(step - 1)}>Back</button>
          <div className="flex items-center gap-2">
            <button type="button" className="text-xs text-muted hover:text-ink-800" onClick={() => setShowMap(true)}>Feature map</button>
            <button type="button" className="button-primary" onClick={() => go(step + 1)}>
              {step === STEPS.length - 1 ? "See feature map" : "Next"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}