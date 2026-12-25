import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";

const SEEN_KEY = "oss-ui.onboarded.v1";
const STEP_KEY = "oss-ui.tour.step.v1";
// Development: show the tour every launch until the real walkthrough is finalized.
const ALWAYS_SHOW_IN_DEV = true;
const VOICE_PHOTO = new URL("../assets/tour-voice-feature.jpg", import.meta.url).href;
const TAILSCALE_DOWNLOAD = "https://tailscale.com/download";

type TourStep = {
  id: string;
  target: string | null;
  title: string;
  body: string;
  image?: string;
};

const STEPS: TourStep[] = [
  {
    id: "welcome",
    target: null,
    title: "Welcome to OSS-UI",
    body: "A local agent workspace on this computer. Your chats, memory files, notes and local models stay here unless you connect a cloud provider.",
  },
  {
    id: "settings",
    target: '[data-tour="providers-panel"]',
    title: "Providers: local vs API",
    body: "LOCAL providers (Ollama, LM Studio, Strata via OpenAI-compatible) run on this PC and have no per-token bill. API providers use your key and are billed by the provider. Connect keys here; the Usage tab tracks API spend against your budget.",
  },
  {
    id: "model",
    target: '[data-tour="model-picker"]',
    title: "Pick a model and engine",
    body: "The Cookbook lists local models. The Engine toggle switches llama.cpp (:8099) and Strata (:8091); both need the same GPU, so only one runs at a time. The chip shows the active model and engine.",
  },
  {
    id: "composer",
    target: '[data-tour="composer"]',
    title: "Start chatting",
    body: "Type or use the mic. You can also send a message while a turn is running (it queues as a mid-turn steer) and copy answers as formatted rich text.",
  },
  {
    id: "presets",
    target: '[data-tour="presets"]',
    title: "Presets are one-shot",
    body: "Pick a preset to add a way of working to one message: Deep Research, Critic, Code Review, Socratic Tutor and more. The instruction rides on that message only and clears after send. Templates, next to it, just insert a starting prompt into the draft.",
  },
  {
    id: "notes",
    target: '[data-tour="notes"]',
    title: "Chat notes: projects and next steps",
    body: "Notes are this chat's live working pad, sent with every turn. The agent updates them by section (replace_section / append_section) and never wipes the whole notepad; previous versions are backed up in notes-history. Research notepads belong in Memory instead.",
  },
  {
    id: "voice",
    target: '[data-tour="voice"]',
    title: "Voice mode",
    body: "Tap the mic to talk. Speech is transcribed and spoken through the local voice service; the same phone portal shows inline audio, live progress, and the voice orb (pictured). Voice speed is adjustable in Settings > Voice.",
    image: VOICE_PHOTO,
  },
  {
    id: "memory",
    target: '[data-tour="memory"]',
    title: "Why Letta memory is different",
    body: "Memory is not just chat history: the agent owns a durable, editable filesystem of facts, projects, skills and cue stubs that persists across chats, restarts and context compaction. The agent updates it deliberately, so it keeps context about you and your projects instead of relearning it every session. It is local unless you use a cloud provider; it is not a magic omniscient profile - it is only as good as the notes the agent keeps.",
  },
];

const FEATURE_MAP: Array<[string, string]> = [
  ["Local engines: llama.cpp + Strata", "Toggle between llama.cpp (:8099, prompt-cache flags) and Strata (:8091, tuned Qwen4 preset with conversation cache) from the Cookbook. One GPU at a time."],
  ["Memory files + reflection", "Durable agent memory files with cue stubs, sectioned notes, history backups, memory map/timeline views, and background reflection turns that consolidate what was learned."],
  ["Chat notes", "Per-chat projects and next steps, one section per project, sent every turn and safely updated by section."],
  ["Presets (one-shot)", "Deep Research (forces the deep-research skill + notepad), Critic, Socratic Tutor, Devil's Advocate, Brainstorm, Code Review, Explain Simply, Concise Executor - applied to one message then cleared."],
  ["Templates", "Quick prompt starters dropped into the draft (review, explain, find bug, write tests, summarize). Unlike presets they are just text in your message, not a behavior mode."],
  ["Rich copy + artifacts", "Copy answers as formatted HTML/plain text; click files to preview images/PDFs/text/audio; optional artifacts panel for generated files."],
  ["Files, photos and audio", "Drag/paste/attach any file, inline images, audio messages with waveforms, PDF/text previews and an 80% media viewer."],
  ["Voice desktop + phone", "Mic in the composer, voice mode, synthesized speech, voice test in Settings > Voice, and a full phone voice orb via LettaRemote over Tailscale."],
  ["Phone portal (Tailscale)", "Private HTTPS on your *.ts.net tailnet address: chat, uploads, notifications, live tail and host pairing. No port forwarding; device approval and key expiry are the important settings."],
  ["Search providers", "Google (hidden browser), Bing RSS, DuckDuckGo, Mojeek, SearXNG and Brave API, with per-provider settings and a test button."],
  ["Usage and budget", "Track billed API turns against a monthly budget with 70/85/95/over warnings, projected spend and per-model costs. Local models are free."],
  ["Harness previews and guardrails", "Preview clone with watermark and isolated state, architecture pre-commit guard, automated tests, Wire mailbox between Dev Cloud and Dev Local."],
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

/** Short non-blocking spotlight tour; phone setup prompt + skippable map; Esc closes. */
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
  const [phase, setPhase] = useState<"steps" | "phone-ask" | "phone-guide" | "map">("steps");
  const tipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const reopen = () => {
      setPhase("steps");
      setStep(0);
      setOpen(true);
    };
    window.addEventListener("oss-ui-onboarding", reopen);
    return () => window.removeEventListener("oss-ui-onboarding", reopen);
  }, []);

  const measure = useCallback(() => {
    if (!open || phase !== "steps") {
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
  }, [open, phase, step]);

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

  // Open the real UI element each step is talking about so the spotlight lands on it.
  useEffect(() => {
    if (!open || phase !== "steps") return;
    const state = useAppStore.getState();
    const id = STEPS[step]?.id;
    if (id === "settings") {
      state.openSettings("providers");
    } else if (id === "memory") {
      state.openMemory();
    } else if (id === "notes") {
      if (state.view === "memory") state.openChat(state.activeId);
      if (state.activeId && !state.notesOpen[state.activeId]) void state.toggleNotes(state.activeId);
    } else {
      if (state.settingsOpen) state.setSettingsOpen(false);
      if (state.view === "memory") state.openChat(state.activeId);
    }
    return () => {
      if (id === "settings") useAppStore.getState().setSettingsOpen(false);
      if (id === "memory" && useAppStore.getState().view === "memory") {
        const current = useAppStore.getState();
        current.openChat(current.activeId);
      }
    };
  }, [open, phase, step]);

  useEffect(() => {
    if (open) tipRef.current?.focus();
  }, [open, step, phase]);

  const close = () => {
    try {
      localStorage.setItem(SEEN_KEY, "1");
      localStorage.removeItem(STEP_KEY);
    } catch {
      // storage unavailable
    }
    const state = useAppStore.getState();
    if (state.settingsOpen) state.setSettingsOpen(false);
    if (state.view === "memory") state.openChat(state.activeId);
    setOpen(false);
  };

  const go = (next: number) => {
    if (next < 0) return;
    if (next >= STEPS.length) {
      setPhase("phone-ask");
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
    if (!open || phase !== "steps") return;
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

  if (phase === "phone-ask" || phase === "phone-guide") {
    return (
      <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/65 p-6">
        <div role="dialog" aria-modal="false" aria-label="Phone access" className="w-full max-w-lg rounded-2xl border border-border bg-surface p-6 shadow-2xl">
          {phase === "phone-ask" ? (
            <>
              <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-accent">One more thing</div>
              <h1 className="mt-1 text-lg font-bold text-ink-900">Want to use OSS-UI from your phone?</h1>
              <p className="mt-2 text-sm text-muted">
                The portal on this PC can be reached privately from an iPhone or Android with Tailscale. No router port forwarding is needed.
              </p>
              <div className="mt-5 flex items-center justify-between gap-3">
                <button type="button" className="button-secondary" onClick={() => setPhase("map")}>No thanks</button>
                <button type="button" className="button-primary" onClick={() => setPhase("phone-guide")}>Yes, show me how</button>
              </div>
            </>
          ) : (
            <>
              <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-accent">Phone access in 4 steps</div>
              <h1 className="mt-1 text-lg font-bold text-ink-900">Connect your iPhone or Android</h1>
              <ol className="mt-3 grid gap-2 text-xs leading-relaxed text-ink-800">
                <li><strong>1. PC:</strong> install Tailscale on this PC and sign in (<a className="text-accent underline" href={TAILSCALE_DOWNLOAD} target="_blank" rel="noreferrer">tailscale.com/download</a>). In the Tailscale admin console disable key expiry for this PC.</li>
                <li><strong>2. Phone:</strong> install the Tailscale app from the App Store or Play Store and sign in to the same account. Turn on VPN On Demand if available.</li>
                <li><strong>3. Expose the portal:</strong> on the PC enable Tailscale Serve for local port 9880; the app will be at <span className="font-mono">https://your-pc.your-tailnet.ts.net</span>. No router port forwarding.</li>
                <li><strong>4. Install as an app:</strong> open that address in Safari or Chrome, sign in to LettaRemote, then use Add to Home Screen. Trigger the mic with a tap.</li>
              </ol>
              <div className="mt-4 flex items-center justify-between gap-3">
                <a className="text-xs text-accent underline" href={TAILSCALE_DOWNLOAD} target="_blank" rel="noreferrer">Download Tailscale</a>
                <button type="button" className="button-primary" onClick={() => setPhase("map")}>Continue to features</button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  if (phase === "map") {
    return (
      <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/65 p-6">
        <div role="dialog" aria-modal="false" aria-label="Feature map" className="w-full max-w-3xl rounded-2xl border border-border bg-surface p-6 shadow-2xl">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-accent">Tour complete</div>
              <h1 className="mt-1 text-xl font-bold text-ink-900">What else is available</h1>
              <p className="mt-1 text-sm text-muted">A map of the features; open any of them when you need them.</p>
            </div>
            <button type="button" className="button-secondary" onClick={close}>Close</button>
          </div>
          <div className="mt-4 grid max-h-[58vh] gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
            {FEATURE_MAP.map(([name, text]) => (
              <div key={name} className="rounded-xl border border-border bg-surface-secondary p-3">
                <div className="text-xs font-semibold text-ink-900">{name}</div>
                <p className="mt-1 text-[11px] leading-relaxed text-muted">{text}</p>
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
  const tipWidth = 380;
  const anchorRight = rect ? rect.left + rect.width + pad : 0;
  const roomRight = window.innerWidth - anchorRight;
  const tipStyle: React.CSSProperties = rect
    ? {
        width: tipWidth,
        left: roomRight > tipWidth + 16 ? anchorRight + 8 : Math.max(12, Math.min(window.innerWidth - tipWidth - 12, rect.left)),
        top: Math.max(12, Math.min(window.innerHeight - (current.image ? 420 : 250), rect.top)),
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
        {current.image ? (
          <img src={current.image} alt="Phone voice mode preview" className="mt-3 max-h-48 w-full rounded-lg border border-border object-cover" />
        ) : null}
        <div className="mt-4 flex items-center justify-between gap-2">
          <button type="button" className="button-secondary" disabled={step === 0} onClick={() => go(step - 1)}>Back</button>
          <button type="button" className="button-primary" onClick={() => go(step + 1)}>
            {step === STEPS.length - 1 ? "Next: phone setup?" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}