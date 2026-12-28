/*
 * First-run feature tour overlay: steps highlight controls via data-tour
 * attributes and explain chat, memory, models, voice and phone portal.
 * Completion/skip state is persisted; developer builds currently force-show
 * it for iteration.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { MemoryMigrationDialog } from "./MemoryMigrationDialog";

const SEEN_KEY = "oss-ui.onboarded.v1";
const STEP_KEY = "oss-ui.tour.step.v1";
// First-run only by default; the tour can be replayed from Settings > Connection.
const ALWAYS_SHOW_IN_DEV = false;
const METRICS_KEY = "oss-ui.onboarding.metrics";
const VOICE_PHOTO = new URL("../assets/tour-voice-feature.jpg", import.meta.url).href;
const REMOTE_DESKTOP_PHOTO = new URL("../assets/tour-remote-desktop.png", import.meta.url).href;
const REMOTE_MOBILE_PHOTO = new URL("../assets/tour-remote-mobile.png", import.meta.url).href;
const REMOTE_SAFARI_PHOTO = new URL("../assets/tour-remote-safari.png", import.meta.url).href;
const TAILSCALE_DOWNLOAD = "https://tailscale.com/download";

type TourStep = {
  id: string;
  target: string | null;
  title: string;
  body: string;
  image?: string;
  images?: Array<{ src: string; alt: string; label: string }>;
  more?: string;
};

const STEPS: TourStep[] = [
  {
    id: "welcome",
    target: null,
    title: "Welcome to Letta's OSS-UI",
    body: "A local agent workspace built on Letta's OSS-UI core. This copy is Desenrad's customized fork: the agent runtime, memory, tools and workflow come from Letta, while the desktop interface, local model Cookbook and engines, voice and phone views have been extended here. Your chats, memory files, notes and local models stay on this computer unless you connect a cloud provider.",
  },

  {
    id: "agent",
    target: '[data-tour="agent-menu"]',
    title: "Create or install your agent",
    body: "New to Letta? Start with the built-in tour agent (Tutor) - it comes with Letta's memory, skills and a guided tutor. You can rework Tutor into your own agent later, or migrate memory from ChatGPT or another AI. More advanced options: create a blank agent, or install an existing agent from a Letta Agent File (.af) or local memory folder.",
  },

  {
    id: "model",
    target: '[data-tour="model-picker"]',
    title: "Choose your model",
    body: "This chip shows the active model, its API tag and a time-of-day demand pill (hover it for current pricing details). Click the chip to open the Cookbook. Pick a local model there, or switch to the API tab for OpenRouter/connected providers; you can change models at any time. When a local model is loaded, the X on the chip unloads it from memory.",
  },

  {
    id: "settings",
    target: '[data-tour="providers-panel"]',
    title: "Providers: local vs API",
    body: "LOCAL providers (Ollama, LM Studio, llama.cpp, Strata via OpenAI-compatible) run on this PC and have no per-token bill. API providers use your key and are billed by the provider. Click a provider in the panel to open it, then Connect.",
  },

  {
    id: "usage",
    target: '[data-tour="settings-tab-usage"]',
    title: "API Usage: tokens, cost and budget",
    body: "API Usage tracks API calls from conversation transcripts: monthly and all-time spend, input/output/cache/reasoning tokens, cost by model, recent responses, and the monthly budget with warnings. When OpenRouter is connected it also shows live account credits/remaining and that key's usage. Local models are free and excluded.",
  },

  {
    id: "cookbook",
    target: '[role="dialog"][aria-label="Model cookbook"]',
    title: "Cookbook: choose or load a model",
    body: "INSTALLED is switched off, so this is the web-searchable Hugging Face catalog of GGUF models you can download. Type a query, sort, filter by Capabilities, click a result to read its model notes, then download the file you want. Switch INSTALLED back on to see models already on this PC; click an installed model to use it. Serve and Dependencies check local servers and runtimes.",
  },

  {
    id: "engines",
    target: '[data-tour="cookbook-engines"]',
    title: "Two local engines: llama.cpp vs Strata",
    body: "Both run local models on the same GPU, so only one can run at a time. llama.cpp (:8099) is the general GGUF engine: broad model compatibility, prompt-cache reuse and a disk cache. Strata (:8091) is tuned for Qwen4: a prepared Qwen4 pack with resident/paged experts, parked conversation KV snapshots and MTP drafts, so it boots/resumes long chats much faster. Switching engines stops the other first.",
    more: "When to pick which:\n- Strata: best for Qwen4 long-context chats. Faster boot/restart and resume because its conversation cache parks KV snapshots instead of re-prefilling; 128K preset, int8 KV, effort flags off/low/high/xhigh.\n- llama.cpp: best for other GGUF model families. Broad compatibility, --cache-reuse + --cache-disk so prompt prefixes survive restarts; a cold load of a big/high-context model can still take minutes.\n- You cannot run both at once on the same GPU; the Engine toggle stops one before starting the other. The footer chip shows STRATA or the served model.\n- Thinking level is an engine start flag; choosing a local thinking level now reloads the active model automatically.",
  },

  {
    id: "api-models",
    target: '[data-tour="cookbook-api-toggle"]',
    title: "API models: filter by capability, price and demand",
    body: "Switch to API to browse OpenRouter and other connected providers. Search or filter by provider, open the Capabilities dropdown (Tools, Vision, Thinking, Structured outputs, Parallel calls, Open weights), set a min-max price range, and toggle Most Used to float your favorite models with their usage count. Each row shows a color-coded per-million cost and Context pill; click a model for full details, current time-of-day pricing and a Use button. Selecting an API model unloads local engines so the GPU is free.",
  },

  {
    id: "memory",
    target: '[data-tour="memory"]',
    title: "Why Letta memory is different",
    body: "Letta gives your agent a memory it writes and manages itself, stored as files you can open and read. Core facts stay in the agent's context; the rest is searched only when needed, so it remembers you across chats and restarts without filling the window.",
    more: "How the folders work:\n- system/ (memory root files like persona.md, human.md): core memory always loaded into the model's context every turn. Keep it small - aim for under ~15k tokens (about 10% of the context budget); the Memory view shows an estimate.\n- reference/: long-term library of settled facts, projects and research; retrieved on demand, not always in context.\n- skills/: procedures the agent can load when a task calls for them.\n- notes/: working notes for in-flight work, dated logs and investigation write-ups; read when resuming an active task. Settled conclusions belong in reference/.\nThe agent edits core memory itself; archival/document retrieval is separate. Because memory is files on your computer (unless you use a cloud provider), you can inspect, fix or delete anything. It is not a perfect record, can go stale, and is not internet search.",
  },

  {
    id: "dream",
    target: '[data-tour="settings-tab-dream"]',
    title: "Dream: reflection between turns",
    body: "Dream is Letta's background memory reflection. Choose when it runs (off, every N steps, or after compaction), whether memory changes apply automatically or are reviewed first, and open past transcripts here. Dream runs only after chat turns finish, shows a hardware/model notice while working, and can be paused until your next turn ends.",
  },

  {
    id: "folder",
    target: '[data-tour="folder-menu"]',
    title: "Choose your working folder",
    body: "Your agent starts in your Documents folder by default. This is the root for the agent's file tools (Read/Write/Edit/search) in this chat - they stay inside it. Shell commands start here but can still reach other paths your Windows account can access. Ask first still asks before commands/edits; Full access only auto-approves tools, it does not widen file-tool access. You can change the folder per chat here.",
  },

  {
    id: "thinking",
    target: '[data-tour="thinking-menu"]',
    title: "Thinking / reasoning level",
    body: "The Thinking menu chooses reasoning effort. For local llama.cpp/Strata models it saves the level and reloads that model to apply it. For API reasoning models it sends the provider's reasoning effort on your next message (for example default, high, low or none) without reloading anything.",
  },

  {
    id: "permissions",
    target: '[data-tour="permissions"]',
    title: "Permission modes: you stay in control",
    body: "Letta agents are designed to be careful and ask before risky actions - but no agent is a guarantee, especially with code that could harm your computer. You choose how much the agent may do without asking:",
  },

  {
    id: "presets",
    target: '[data-tour="presets"]',
    title: "Presets are one-shot",
    body: "Pick a preset to add a way of working to one message: Deep Research, Critic, Code Review, Socratic Tutor and more. The instruction rides on that message only and clears after send. Templates, next to it, just insert a starting prompt into the draft.",
  },

  {
    id: "composer",
    target: '[data-tour="composer-box"]',
    title: "Start chatting",
    body: "Type or use the mic. You can also send a message while a turn is running (it queues as a mid-turn steer) and copy answers as formatted rich text.",
  },

  {
    id: "context",
    target: '[data-tour="context-ring"]',
    title: "Context ring and limits",
    body: "The ring estimates context use since the last compaction and auto-compacts at 85%, with a 90% safety watchdog. Click it for details: local engines show the GPU-aware context slider; API models use the provider's context window (up to 1M+) with a 32k output reserve and no local GPU slider.",
  },

  {
    id: "voice",
    target: '[data-tour="voice"]',
    title: "Voice mode",
    body: "Tap the mic to talk. Speech is transcribed and spoken through the local voice service; the same phone portal shows inline audio, live progress, and the voice orb (pictured). Voice speed is adjustable in Settings > Voice.",
    image: VOICE_PHOTO,
  },

  {
    id: "hardware",
    target: '[data-tour="hardware-panel"]',
    title: "Hardware monitor and Performance Mode",
    body: "Click hardware for the live monitor: CPU/RAM, every GPU with VRAM/power/temperature, top processes, loaded LLM runtime stats and token speeds, updated once per second with rolling graphs. Performance Mode (Settings > Connection: Auto, Off or Always) detects games, pauses local model startup or unloads local engines while gaming, then restores them when the GPU settles.",
  },

  {
    id: "notes",
    target: '[data-tour="notes"]',
    title: "Chat notes: projects and next steps",
    body: "Notes are this chat's live working pad, sent with every turn. The agent updates them by section (replace_section / append_section) and never wipes the whole notepad; previous versions are backed up in notes-history. Research notepads belong in Memory instead.",
  },

  {
    id: "remote",
    target: '[data-tour="settings-tab-remote"]',
    title: "Phone access from Settings > Remote",
    body: "Open Settings > Remote for phone access. Install Tailscale on the PC and iPhone under the same account, enable Tailscale Serve for the portal, then press Phone link, copy the HTTPS address, open it in Safari, and tap Share > Add to Home Screen. When the phone asks for access, approve it here: choose FULL ACCESS or a limited duration (1 hour/day/week/month). The PC then shows a 6-digit code in Waiting for approval; type that code on the phone to pair. Paired devices are listed here and can be revoked immediately.",
    images: [
      { src: REMOTE_DESKTOP_PHOTO, alt: "Remote settings panel on desktop", label: "Settings > Remote" },
      { src: REMOTE_MOBILE_PHOTO, alt: "Letta phone interface example", label: "Phone view" },
      { src: REMOTE_SAFARI_PHOTO, alt: "Safari Share menu Add to Home Screen", label: "Safari: Share > Add to Home Screen" },
    ],
  },

];

export const FEATURE_MAP: Array<[string, string]> = [
  ["Local engines: llama.cpp + Strata", "llama.cpp (:8099): general GGUF engine, broad model compatibility + prompt disk cache. Strata (:8091): Qwen4-tuned pack with parked KV conversation snapshots, MTP drafts and fast restarts/resume. One GPU, one engine at a time."],
  ["Memory files + reflection", "Durable agent memory files with cue stubs, sectioned notes, history backups, memory map/timeline views, and background reflection turns that consolidate what was learned."],
  ["Chat notes", "Per-chat projects and next steps, one section per project, sent every turn and safely updated by section."],
  ["Presets (one-shot)", "Deep Research (forces the deep-research skill + notepad), Critic, Socratic Tutor, Devil's Advocate, Brainstorm, Code Review, Explain Simply, Concise Executor - applied to one message then cleared."],
  ["Templates", "Quick prompt starters dropped into the draft (review, explain, find bug, write tests, summarize). Unlike presets they are just text in your message, not a behavior mode."],
  ["Rich copy + artifacts", "Copy answers as formatted HTML/plain text; click files to preview images/PDFs/text/audio; optional artifacts panel for generated files."],
  ["Files, photos and audio", "Drag/paste/attach any file, inline images, audio messages with waveforms, PDF/text previews and an 80% media viewer."],
  ["Voice desktop + phone", "Mic in the composer, voice mode, synthesized speech, voice test in Settings > Voice, and a full phone voice orb via LettaRemote over Tailscale."],
  ["Phone portal (Tailscale)", "Private HTTPS on your *.ts.net tailnet address: chat, uploads, notifications, live tail and host pairing. No port forwarding; device approval and key expiry are the important settings."],
  ["Search providers", "Google (hidden browser), Bing RSS, DuckDuckGo, Mojeek, SearXNG and Brave API, with per-provider settings and a test button."],
  ["API models and pricing", "Cookbook Local/API tabs with provider and capability filters, price min/max, Most Used favorites, compact cost tiers, Context pills, model detail, time-of-day demand pricing and API selection that unloads local engines."],
  ["API Usage and budget", "Settings > API Usage tracks transcript-based tokens/cost, per-model/recent spend and budget warnings; OpenRouter shows live account credits/key usage. Local models are free."],
  ["Dream / reflection", "Background memory reflection after turns, with step/compaction triggers, auto/review merge, live transcript, hardware notice, pause/send gate and transcript history in Settings > Dream."],
  ["Hardware monitor + Performance Mode", "Live CPU/RAM/GPU/VRAM graphs, processes, loaded LLM stats and token speeds; game-aware Performance Mode yields local models while gaming and restores them after."],
  ["Settings > Remote phone portal", "Phone link, Tailscale status, approve requests with full or limited access, 6-digit pairing code, paired devices and instant revoke - all under Settings > Remote."],
  ["FilePane editor", "Open files in the right pane with live highlighted editing, path-safe autosave (manual, Ctrl+S, or periodic), minimap, line diffs, scroll preservation and persistent color swatches."],
  ["The Wire", "A communication channel between a Letta Cloud agent and your local agent on this computer. Agents exchange messages, bug reports and follow-ups through a shared mailbox, so cloud and local work can be coordinated."],
];

type MemoryStatFile = { path: string; content?: string; size?: number };

const MEMORY_PHRASES: Array<{ when: (s: { files: number; chars: number; folders: number; system: boolean; notes: boolean; skills: boolean }) => boolean; text: string }> = [
  { when: (s) => s.files >= 200, text: "Huge memory! Your agent is practically a librarian for you." },
  { when: (s) => s.files >= 100 && s.chars >= 100_000, text: "Wow, your agent has a serious memory archive - it really knows you." },
  { when: (s) => s.files >= 50, text: "That is a rich memory - your agent has plenty to draw from." },
  { when: (s) => s.files < 50, text: "Your agent is fairly new - it will only get better from here!" },
  { when: (s) => s.chars >= 50_000, text: "Deep memory! Your agent has pages of context to lean on." },
  { when: (s) => s.folders >= 3, text: "A tidy memory - system, notes and references are all in place." },
  { when: (s) => s.skills, text: "Skills loaded - your agent can pick up procedures and get sharper." },
  { when: (s) => s.files <= 5, text: "A clean start. Every chat will grow this memory." },
  { when: (s) => s.files >= 20 && s.folders >= 2, text: "A well-built memory: useful structure and real substance." },
  { when: (s) => s.chars >= 10_000 && s.files <= 25, text: "Focused memory - real substance without the clutter." },
  { when: (s) => s.system && s.notes, text: "Core identity plus working notes - that is how a good agent remembers." },
  { when: () => true, text: "Every memory file makes your agent a little more yours." },
];

function pickMemoryPhrase(files: MemoryStatFile[]): string {
  const paths = files.map((file) => file.path);
  const chars = files.reduce((sum, file) => sum + (file.content?.length ?? file.size ?? 0), 0);
  const folders = new Set(paths.map((p) => p.split("/")[0] ?? "")).size;
  const stats = {
    files: files.length,
    chars,
    folders,
    system: paths.some((p) => p.startsWith("system/")),
    notes: paths.some((p) => p.startsWith("notes/")),
    skills: paths.some((p) => p.startsWith("skills/")),
  };
  const matching = MEMORY_PHRASES.filter((entry) => entry.when(stats));
  return matching[Math.floor(Math.random() * matching.length)]?.text ?? MEMORY_PHRASES[MEMORY_PHRASES.length - 1]!.text;
}

const CONFETTI_COLORS = ["#f87171", "#fbbf24", "#34d399", "#60a5fa", "#c084fc", "#f472b6", "#2dd4bf"];

function MemoryCelebration({ phase, phrase }: { phase: "congrats" | "phrase" | "fade"; phrase: string }) {
  return (
    <div className="pointer-events-none fixed inset-0 z-[130] flex items-center justify-center overflow-hidden" aria-live="polite">
      {phase === "congrats"
        ? Array.from({ length: 36 }, (_, index) => (
            <span
              key={index}
              className="memory-confetti-piece"
              style={{
                left: `${(index * 37) % 100}%`,
                backgroundColor: CONFETTI_COLORS[index % CONFETTI_COLORS.length],
                animationDelay: `${(index % 9) * 0.08}s`,
                animationDuration: `${1.7 + (index % 5) * 0.18}s`,
              }}
            />
          ))
        : null}
      <div className="celebration-glow relative grid place-items-center px-6 py-4 text-center">
        <div
          className={`col-start-1 row-start-1 transition-all duration-700 ease-out ${
            phase === "congrats" ? "scale-100 opacity-100" : "scale-95 opacity-0"
          }`}
        >
          <div className="text-4xl font-extrabold tracking-tight text-white sm:text-5xl">Congratulations!</div>
          <div className="mt-2 text-base text-white/85">Your agent is installed and its memory is ready.</div>
        </div>
        <div
          className={`col-start-1 row-start-1 max-w-xl transition-all delay-150 duration-700 ease-out ${
            phase === "phrase" ? "scale-100 opacity-100" : "scale-95 opacity-0"
          }`}
        >
          <div className="text-3xl font-semibold leading-snug text-white">{phrase}</div>
        </div>
      </div>
    </div>
  );
}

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

function PhotoLightbox({ src, onClose }: { src: string | null; onClose: () => void }) {
  if (!src) return null;
  return (
    <div
      className="pointer-events-auto fixed inset-0 z-[140] flex cursor-zoom-out items-center justify-center bg-black/75 p-8 backdrop-blur-xl"
      role="dialog"
      aria-modal="true"
      aria-label="Photo preview"
      onClick={onClose}
    >
      <img
        src={src}
        alt="Tour photo enlarged"
        className="max-h-[88vh] max-w-[92vw] cursor-default rounded-xl border border-border object-contain shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      />
      <button
        type="button"
        className="absolute right-5 top-5 rounded-full border border-border bg-surface/90 px-3 py-1.5 text-xs text-ink-800"
        onClick={onClose}
      >
        Close
      </button>
    </div>
  );
}

/** Short non-blocking spotlight tour; phone setup prompt + skippable map; Esc closes. */
export function Onboarding() {
  const agentCount = useAppStore((state) => state.agents.length);
  const [agentBusy, setAgentBusy] = useState(false);
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [celebration, setCelebration] = useState<{ phase: "congrats" | "phrase" | "fade"; phrase: string } | null>(null);
  const celebratedRef = useRef(false);
  const currentAgentName = useAppStore(
    (state) => state.agents.find((item) => item.id === state.agentId)?.name ?? null,
  );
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
  const [showMore, setShowMore] = useState(false);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [targetWaitOver, setTargetWaitOver] = useState(false);
  const [tipHeight, setTipHeight] = useState(0);
  const tipRef = useRef<HTMLDivElement>(null);
  const startedAtRef = useRef(Date.now());

  useEffect(() => {
    const reopen = () => {
      startedAtRef.current = Date.now();
      celebratedRef.current = false;
      setCelebration(null);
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
    const next = { top: r.top, left: r.left, width: r.width, height: r.height };
    setRect((prev) =>
      prev &&
      Math.abs(prev.top - next.top) < 0.75 &&
      Math.abs(prev.left - next.left) < 0.75 &&
      Math.abs(prev.width - next.width) < 0.75 &&
      Math.abs(prev.height - next.height) < 0.75
        ? prev
        : next,
    );
  }, [open, phase, step]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);

  useLayoutEffect(() => {
    if (!open || phase !== "steps") {
      setTipHeight(0);
      return;
    }
    const el = tipRef.current;
    if (!el) return;
    const update = () => setTipHeight(Math.round(el.getBoundingClientRect().height));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [open, phase, step, showMore, photoPreview]);

  useEffect(() => {
    setTargetWaitOver(false);
    const timer = window.setTimeout(() => setTargetWaitOver(true), 1200);
    return () => window.clearTimeout(timer);
  }, [step, phase]);

  useEffect(() => {
    const onResize = () => measure();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    const timer = window.setInterval(measure, 120);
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
    if (id === "agent") {
      if (state.settingsOpen) state.setSettingsOpen(false);
      if (state.view === "memory") state.openChat(state.activeId);
    } else if (id === "cookbook" || id === "engines") {
      if (state.settingsOpen) state.setSettingsOpen(false);
      if (state.view === "memory") state.openChat(state.activeId);
    } else if (id === "memory") {
      state.openMemory();
    } else if (id === "notes") {
      if (state.view === "memory") state.openChat(state.activeId);
      let targetChat = state.activeId;
      let openedForTour = false;
      if (!targetChat) {
        const latest = state.conversations.find((item) => !item.archived);
        if (latest) {
          targetChat = latest.id;
          openedForTour = true;
          state.openChat(latest.id);
        }
      }
      if (targetChat) {
        window.setTimeout(() => {
          const current = useAppStore.getState();
          if (current.activeId && !current.notesOpen[current.activeId]) void current.toggleNotes(current.activeId);
        }, openedForTour ? 180 : 0);
      }
    } else {
      if (state.settingsOpen) state.setSettingsOpen(false);
      if (state.view === "memory") state.openChat(state.activeId);
    }
    return () => {
      if (id === "notes") {
        const current = useAppStore.getState();
        if (current.view === "chat" && current.activeId && current.notesOpen[current.activeId]) {
          void current.toggleNotes(current.activeId);
        }
      }
      if (id === "memory" && useAppStore.getState().view === "memory") {
        const current = useAppStore.getState();
        current.openChat(current.activeId);
      }
    };
  }, [open, phase, step]);

  // Settings-related tour steps open the matching Settings tab and retry briefly
  // so a startup/bootstrap focus change cannot leave the dialog closed.
  const SETTINGS_TOUR_TABS: Record<string, "providers" | "usage" | "dream" | "remote"> = {
    settings: "providers",
    usage: "usage",
    dream: "dream",
    remote: "remote",
  };
  const settingsTourTab =
    open && phase === "steps" ? SETTINGS_TOUR_TABS[STEPS[step]?.id ?? ""] ?? null : null;
  useEffect(() => {
    if (!settingsTourTab) return;
    const ensureOpen = () => {
      const current = useAppStore.getState();
      if (!current.settingsOpen || current.settingsTab !== settingsTourTab) {
        current.openSettings(settingsTourTab);
      }
    };
    ensureOpen();
    const timers = [120, 300, 600, 900].map((delay) => window.setTimeout(ensureOpen, delay));
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      useAppStore.getState().setSettingsOpen(false);
    };
  }, [settingsTourTab]);

  // Keep Cookbook mounted across Step 5 (engines) -> Step 6 (cookbook) so it
  // does not fade out/in. Step 5 shows INSTALLED models; Step 6 switches to the
  // web-searchable download catalog.
  const stepId = STEPS[step]?.id;
  const cookbookStep =
    open && phase === "steps" && (stepId === "engines" || stepId === "cookbook" || stepId === "api-models");
  useEffect(() => {
    if (!cookbookStep) return;
    const openTimer = window.setTimeout(() => {
      const picker = visibleTarget('[data-tour="model-picker"]');
      const dialog = document.querySelector('[role="dialog"][aria-label="Model cookbook"]');
      if (!dialog) picker?.querySelector<HTMLElement>("button")?.click();
    }, 140);
    return () => {
      window.clearTimeout(openTimer);
      window.dispatchEvent(new Event("oss-ui-close-model-picker"));
    };
  }, [cookbookStep]);
  useEffect(() => {
    if (!cookbookStep) return;
    const viewTimer = window.setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent("oss-ui-cookbook-view", {
          detail: {
            installed: stepId === "engines",
            source: stepId === "api-models" ? "api" : "local",
          },
        }),
      );
    }, 300);
    return () => window.clearTimeout(viewTimer);
  }, [cookbookStep, stepId]);

  useEffect(() => {
    setShowMore(false);
    setTipHeight(0);
  }, [step, phase]);

  useEffect(() => {
    if (!open || phase !== "steps" || STEPS[step]?.id !== "memory" || celebratedRef.current) return;
    let retry = 0;
    let cancelled = false;
    let toPhrase = 0;
    let toFade = 0;
    let clear = 0;
    const check = () => {
      if (cancelled || celebratedRef.current) return;
      const files = useAppStore.getState().memory?.files ?? [];
      if (files.length === 0) {
        if (retry < 12) {
          retry += 1;
          window.setTimeout(check, 400);
        }
        return;
      }
      celebratedRef.current = true;
      const phrase = pickMemoryPhrase(files as MemoryStatFile[]);
      setCelebration({ phase: "congrats", phrase });
      toPhrase = window.setTimeout(() => setCelebration({ phase: "phrase", phrase }), 4500);
      toFade = window.setTimeout(() => setCelebration({ phase: "fade", phrase }), 12800);
      clear = window.setTimeout(() => setCelebration(null), 13700);
    };
    check();
    return () => {
      cancelled = true;
      window.clearTimeout(toPhrase);
      window.clearTimeout(toFade);
      window.clearTimeout(clear);
    };
  }, [open, phase, step]);

  // Leaving the memory step (Next/Back/Skip) immediately starts fading any
  // celebration text instead of leaving it frozen on screen.
  useEffect(() => {
    if (STEPS[step]?.id === "memory") return;
    setCelebration((current) => (current ? { ...current, phase: "fade" } : current));
    const timer = window.setTimeout(() => setCelebration(null), 760);
    return () => window.clearTimeout(timer);
  }, [step, phase]);

  useEffect(() => {
    if (open && phase === "steps") document.documentElement.dataset.tourActive = "1";
    else delete document.documentElement.dataset.tourActive;
    return () => {
      delete document.documentElement.dataset.tourActive;
    };
  }, [open, phase]);

  useEffect(() => {
    if (open) tipRef.current?.focus();
  }, [open, step, phase]);

  const close = (outcome: "completed" | "skipped" = "skipped") => {
    try {
      localStorage.setItem(SEEN_KEY, "1");
      localStorage.removeItem(STEP_KEY);
      localStorage.setItem(
        METRICS_KEY,
        JSON.stringify({
          outcome,
          lastStepId: STEPS[step]?.id ?? null,
          lastStep: step,
          stepsTotal: STEPS.length,
          startedAt: startedAtRef.current,
          completedAt: Date.now(),
          durationMs: Date.now() - startedAtRef.current,
        }),
      );
    } catch {
      // storage unavailable
    }
    window.dispatchEvent(new Event("oss-ui-close-model-picker"));
    const state = useAppStore.getState();
    if (state.settingsOpen) state.setSettingsOpen(false);
    if (state.view === "memory") state.openChat(state.activeId);
    delete document.documentElement.dataset.tourActive;
    setCelebration(null);
    setOpen(false);
  };

  const go = (next: number) => {
    if (next < 0) return;
    if (STEPS[step]?.id === "agent" && agentCount === 0 && next > step) return;
    if (next >= STEPS.length) {
      setPhase("phone-guide");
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
        if (photoPreview) {
          setPhotoPreview(null);
          return;
        }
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
      <>
      <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/65 p-6 pointer-events-auto" style={{ pointerEvents: "auto" }} onPointerDown={(event) => event.stopPropagation()}>
        <div role="dialog" aria-modal="false" aria-label="Phone access" className="w-full max-w-lg rounded-2xl border border-border bg-surface p-6 shadow-2xl">
          {phase === "phone-ask" ? (
            <>
              <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-accent">One more thing</div>
              <h1 className="mt-1 text-lg font-bold text-ink-900">Want to use OSS-UI from your phone?</h1>
              <p className="mt-2 text-sm text-muted">
                The portal on this PC can be reached privately from an iPhone or Android with Tailscale. No router port forwarding is needed. You can also reopen this setup from Settings &gt; Remote.
              </p>
              <div className="mt-5 flex items-center justify-between gap-3">
                <button type="button" className="button-secondary" onClick={() => setPhase("map")}>No thanks</button>
                <button type="button" className="button-primary" onClick={() => setPhase("phone-guide")}>Yes, show me how</button>
              </div>
            </>
          ) : (
            <>
              <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-accent">Phone access in 4 steps</div>
              <h1 className="mt-1 text-lg font-bold text-ink-900">Connect your iPhone or Android from Settings &gt; Remote</h1>
              <ol className="mt-3 grid gap-2 text-xs leading-relaxed text-ink-800">
                <li><strong>1. Same Tailscale account:</strong> install Tailscale on this PC and on your iPhone/Android and sign in to the <strong>same account</strong> on both devices. On the PC, enable HTTPS in the Tailscale admin console, then open <strong>Settings &gt; Remote</strong> and press <strong>Phone link</strong> to check the portal is ready.</li>
                <li><strong>2. Open the link in Safari:</strong> copy the HTTPS address from <strong>Settings &gt; Remote</strong> (<span className="font-mono">https://your-pc.your-tailnet.ts.net</span>) and open it in Safari on the iPhone. No router port forwarding is needed.</li>
                <li><strong>3. Add to Home Screen:</strong> in Safari tap the <strong>Share</strong> button, scroll down and choose <strong>Add to Home Screen</strong> (see the Safari photo). Sign in to LettaRemote when prompted.</li>
                <li><strong>4. Approve and pair:</strong> on the phone tap Request approval. On the PC in <strong>Settings &gt; Remote</strong> under Waiting for approval choose FULL ACCESS or a limited 1 hour/day/week/month duration. The PC shows a <strong>6-digit code</strong>; type that code on the phone to pair. Paired devices can be revoked from Remote at any time.</li>
              </ol>
              <div className="mt-4 grid grid-cols-3 gap-2">
                {[
                  { src: REMOTE_DESKTOP_PHOTO, alt: "Settings Remote panel on desktop" },
                  { src: REMOTE_MOBILE_PHOTO, alt: "Letta phone interface example" },
                  { src: REMOTE_SAFARI_PHOTO, alt: "Safari Share menu Add to Home Screen" },
                ].map((photo) => (
                  <button
                    key={photo.alt}
                    type="button"
                    className="cursor-zoom-in overflow-hidden rounded-xl border border-border bg-surface-secondary p-1"
                    onClick={() => setPhotoPreview(photo.src)}
                  >
                    <img src={photo.src} alt={photo.alt} className="max-h-36 w-full rounded-lg object-contain" />
                  </button>
                ))}
              </div>
              <p className="mt-2 text-[10px] text-muted">
                Photos: Settings &gt; Remote on desktop, phone view, and Safari Share &gt; Add to Home Screen. Click a photo to enlarge.
              </p>
              <div className="mt-4 flex items-center justify-between gap-3">
                <a className="text-xs text-accent underline" href={TAILSCALE_DOWNLOAD} target="_blank" rel="noreferrer">Download Tailscale</a>
                <button type="button" className="button-primary" onClick={() => setPhase("map")}>Continue to features</button>
              </div>
            </>
          )}
        </div>
      </div>
      <PhotoLightbox src={photoPreview} onClose={() => setPhotoPreview(null)} />
      </>
    );
  }

  if (phase === "map") {
    return (
      <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/65 p-6 pointer-events-auto" style={{ pointerEvents: "auto" }} onPointerDown={(event) => event.stopPropagation()}>
        <div role="dialog" aria-modal="false" aria-label="Feature map" className="flex max-h-[90vh] w-[min(94vw,64rem)] flex-col rounded-2xl border border-border bg-surface p-6 shadow-2xl">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-[0.2em] text-accent">Tour complete</div>
              <h1 className="mt-1 text-xl font-bold text-ink-900">What else is available</h1>
              <p className="mt-1 text-sm text-muted">A map of the features; open any of them when you need them.</p>
            </div>
            <button type="button" className="button-secondary" onClick={() => close("completed")}>Close</button>
          </div>
          <div className="mt-4 grid min-h-0 flex-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURE_MAP.map(([name, text]) => (
              <div key={name} className="rounded-xl border border-border bg-surface-secondary p-3">
                <div className="text-xs font-semibold text-ink-900">{name}</div>
                <p className="mt-1 text-[11px] leading-relaxed text-muted">{text}</p>
              </div>
            ))}
          </div>
          <div className="mt-5 flex items-center justify-between gap-3">
            <span className="text-[11px] text-muted">Reopen this tour any time from Settings &gt; Features.</span>
            <button type="button" className="button-primary" onClick={() => close("completed")}>Done</button>
          </div>
        </div>
      </div>
    );
  }

  const current = STEPS[step]!;
  const pad = 6;
  const tipWidth =
    current.images && current.images.length > 1 ? 480 : current.id === "permissions" ? 430 : 380;
  const anchorRight = rect ? rect.left + rect.width + pad : 0;
  const roomRight = window.innerWidth - anchorRight;
  const SAFE_BOTTOM = 72; // clear the Windows taskbar even when the app window is borderless
  const tipHeightGuess =
    current.images && current.images.length > 0
      ? 520
      : current.more
        ? showMore
          ? 470
          : 250
        : 230;
  const effectiveTipHeight = tipHeight > 0 ? tipHeight : tipHeightGuess;
  const imageWidth = 360;
  let tipStyle: React.CSSProperties;
  if (current.id === "engines" || current.id === "cookbook") {
    // Lock the tour box to the Cookbook dialog's bottom-right corner. Step 5
    // highlights the inner engines panel, so anchor to the dialog explicitly.
    const dialogNode = visibleTarget('[role="dialog"][aria-label="Model cookbook"]');
    const dialogRect = dialogNode?.getBoundingClientRect() ?? null;
    if (dialogRect) {
      tipStyle = {
        width: tipWidth,
        right: Math.max(12, window.innerWidth - dialogRect.right + 8),
        bottom: Math.max(12, window.innerHeight - dialogRect.bottom + 8),
      };
    } else {
      tipStyle = { width: tipWidth, right: 16, bottom: SAFE_BOTTOM };
    }
  } else if (current.id === "voice") {
    // Above the composer on the right, with the phone image as a second bubble to its left.
    tipStyle = { width: tipWidth, right: 16, bottom: 118 };
  } else if (current.id === "hardware" && rect) {
    // Top-right chip: put the tip below the chip instead of on top of it.
    const maxTop = Math.max(12, window.innerHeight - effectiveTipHeight - SAFE_BOTTOM);
    tipStyle = {
      width: tipWidth,
      left: Math.max(12, Math.min(window.innerWidth - tipWidth - 12, rect.left + rect.width - tipWidth)),
      top: Math.min(maxTop, rect.top + rect.height + 12),
    };
  } else if (current.id === "composer" && rect) {
    tipStyle = {
      width: tipWidth,
      left: Math.max(12, Math.min(window.innerWidth - tipWidth - 12, Math.round(rect.left + rect.width / 2 - tipWidth / 2))),
      bottom: Math.max(SAFE_BOTTOM, window.innerHeight - rect.top + 12),
    };
  } else if (rect) {
    const maxTop = Math.max(12, window.innerHeight - effectiveTipHeight - SAFE_BOTTOM);
    const nearBottom = rect.top > window.innerHeight * 0.5;
    const left = nearBottom
      ? Math.max(12, Math.min(window.innerWidth - tipWidth - 12, Math.round(rect.left + rect.width / 2 - tipWidth / 2)))
      : roomRight > tipWidth + 16
        ? anchorRight + 8
        : Math.max(12, Math.min(window.innerWidth - tipWidth - 12, rect.left));
    const desiredTop = nearBottom ? rect.top - effectiveTipHeight - 12 : rect.top;
    tipStyle = { width: tipWidth, left, top: Math.max(12, Math.min(maxTop, desiredTop)) };
  } else {
    tipStyle = { width: tipWidth, left: "50%", top: "50%", transform: "translate(-50%, -50%)" };
  }
  const waitingForTarget = Boolean(current.target) && !rect && !targetWaitOver;
  const imageStyle: React.CSSProperties =
    current.id === "voice"
      ? { width: imageWidth, right: tipWidth + 30, bottom: 118 }
      : { width: imageWidth, left: 16, bottom: SAFE_BOTTOM };

  return (
    <div
      className={`fixed inset-0 z-[120] ${settingsTourTab ? "pointer-events-none" : "pointer-events-auto"}`}
      style={{ pointerEvents: settingsTourTab ? "none" : "auto" }}
      role="dialog"
      aria-modal="false"
      aria-label="Welcome tour" onPointerDown={(event) => event.stopPropagation()}>
      <div className="pointer-events-none absolute inset-0">
        {rect ? (
          <div
            className="absolute rounded-xl border-2 border-accent shadow-[0_0_0_9999px_rgba(0,0,0,0.62)]"
            style={{
              top: rect.top - pad,
              left: rect.left - pad,
              width: rect.width + pad * 2,
              height: rect.height + pad * 2,
              transition: "top 160ms ease, left 160ms ease, width 160ms ease, height 160ms ease",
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
        className="pointer-events-auto absolute rounded-2xl border border-border bg-surface p-4 shadow-2xl outline-none"
        style={{
          ...tipStyle,
          transition: "left 160ms ease, top 160ms ease",
          ...(waitingForTarget || tipHeight === 0
            ? { visibility: "hidden", pointerEvents: "none" }
            : null),
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-accent">
            Step {step + 1} of {STEPS.length}
            <span className="ml-2 inline-flex items-center gap-1 align-middle">
              {STEPS.map((item, index) => (
                <span
                  key={item.id}
                  className={`inline-block h-1.5 rounded-full transition-all ${
                    index === step ? "w-4 bg-accent" : index < step ? "w-1.5 bg-accent/50" : "w-1.5 bg-border"
                  }`}
                />
              ))}
            </span>
          </span>
          <button type="button" className="text-xs text-muted hover:text-ink-800" onClick={() => close("skipped")}>Skip</button>
        </div>
        <h2 className="mt-2 text-base font-semibold text-ink-900">{current.title}</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted">{current.body}</p>
        {current.id === "settings" ? (
          <p className="mt-2 rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-1.5 text-[11px] text-ink-800">
            You can connect a provider now or later. Click a provider in the settings panel to open it and press
            Connect - blank optional fields use defaults.
          </p>
        ) : null}
        {current.id === "permissions" ? (
          <div className="mt-2.5 grid gap-1.5">
            {[
              {
                label: "Ask first",
                badge: "DEFAULT / SAFEST",
                detail: "Pauses shell commands and file edits for your OK.",
                box: "border-success/45 bg-success/10",
                labelClass: "text-success",
                badgeClass: "border-success/50 bg-success/10 text-success",
                dotClass: "bg-success shadow-[0_0_8px_var(--color-success)]",
              },
              {
                label: "Accept edits",
                badge: "CAREFUL",
                detail: "Edits files freely; still asks before commands.",
                box: "border-warning/45 bg-warning/10",
                labelClass: "text-warning",
                badgeClass: "border-warning/50 bg-warning/10 text-warning",
                dotClass: "bg-warning shadow-[0_0_8px_var(--color-warning)]",
              },
              {
                label: "Full access",
                badge: "MOST POWERFUL / USE WITH CARE",
                detail: "Skips prompts - only for tasks you trust.",
                box: "border-error/45 bg-error/10",
                labelClass: "text-error",
                badgeClass: "border-error/50 bg-error/10 text-error",
                dotClass: "bg-error shadow-[0_0_8px_var(--color-error)]",
              },
            ].map((mode) => (
              <div key={mode.label} className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 ${mode.box}`}>
                <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${mode.dotClass}`} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`text-xs font-semibold ${mode.labelClass}`}>{mode.label}</span>
                    <span className={`rounded-full border px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-wide ${mode.badgeClass}`}>
                      {mode.badge}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[10px] leading-snug text-ink-700">{mode.detail}</div>
                </div>
              </div>
            ))}
            <p className="text-[10px] leading-relaxed text-muted">
              Green = safest, yellow = more convenient, red = most powerful. File tools always stay inside your working
              folder; shell commands can reach other paths your Windows account can access.
            </p>
          </div>
        ) : null}
        {current.more ? (
          <div className="mt-2">
            <button
              type="button"
              className="text-[11px] font-medium text-accent underline"
              onClick={() => setShowMore((value) => !value)}
              aria-expanded={showMore}
            >
              {showMore ? "Less info" : "More info"}
            </button>
            {showMore ? (
              <div className="mt-2 max-h-56 overflow-y-auto whitespace-pre-line rounded-lg border border-border bg-surface-secondary p-2.5 text-[11px] leading-relaxed text-ink-700">
                {current.more}
              </div>
            ) : null}
          </div>
        ) : null}
        {current.id === "agent" ? (
          <div className="mt-3 rounded-lg border border-border bg-surface-secondary p-2.5 text-[11px]">
            {agentCount > 0 ? (
              <div className="flex items-center justify-between gap-2 text-success">
                <span>Agent ready{currentAgentName ? `: ${currentAgentName}` : ""}</span>
                <button
                  type="button"
                  className="text-[10px] text-muted underline hover:text-ink-800"
                  onClick={() => useAppStore.getState().setNewAgentOpen(true)}
                >
                  Add another
                </button>
              </div>
            ) : (
              <div className="grid gap-1.5">
                <span className="text-muted">No agent installed yet - choose one to continue:</span>
                <span className="rounded-full border border-accent/35 bg-accent/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-accent">
                  Recommended for new users
                </span>
                <button
                  type="button"
                  disabled={agentBusy}
                  className="button-primary h-8 w-full justify-center text-xs"
                  onClick={() => {
                    setAgentBusy(true);
                    void useAppStore
                      .getState()
                      .createAgent({ name: "Tutor", personality: "tutorial" })
                      .finally(() => setAgentBusy(false));
                  }}
                >
                  {agentBusy ? "Installing Tutor..." : "Start with the tour agent (Tutor)"}
                </button>
                <span className="text-[10px] leading-snug text-muted-light">
                  Tutor comes ready to use with Letta memory and skills. You can rename and reshape it into your own
                  agent later, or migrate memory from another AI separately.
                </span>
                <button
                  type="button"
                  className="button-secondary h-8 w-full justify-center text-xs"
                  onClick={() => setMigrationOpen(true)}
                >
                  Bring memory from ChatGPT / another AI
                </button>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    className="button-secondary h-7 flex-1 justify-center px-2 text-[11px]"
                    onClick={() => useAppStore.getState().setNewAgentOpen(true, "create")}
                  >
                    Create blank agent
                  </button>
                  <button
                    type="button"
                    className="button-secondary h-7 flex-1 justify-center px-2 text-[11px]"
                    onClick={() => useAppStore.getState().setNewAgentOpen(true, "import")}
                  >
                    Install existing agent
                  </button>
                </div>
                <span className="text-[10px] leading-snug text-muted-light">
                  Letta web export: Agent File (.af) from agent settings. Local memory folder:{" "}
                  %USERPROFILE%/.letta/lc-local-backend/memfs/&lt;agent-id&gt;/memory or .letta/agents/&lt;agent-id&gt;/memory.
                </span>
              </div>
            )}
          </div>
        ) : null}

        {current.id === "folder" ? (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-secondary p-2.5 text-[11px]">
            <span className="min-w-0 truncate text-muted" title={useAppStore.getState().settings?.defaultCwd ?? ""}>
              Default: Documents - choose a project or folder to work in.
            </span>
            <button
              type="button"
              className="button-primary h-7 shrink-0 px-2.5 text-xs"
              onClick={() => void useAppStore.getState().pickCwd()}
            >
              Choose folder...
            </button>
          </div>
        ) : null}
        {current.images && current.images.length > 0 ? (
          <div className={`mt-3 grid gap-2 ${current.images.length > 1 ? "grid-cols-3" : "grid-cols-1"}`}>
            {current.images.map((photo) => (
              <button
                key={photo.src}
                type="button"
                className="group cursor-zoom-in overflow-hidden rounded-xl border border-border bg-surface-secondary p-1 text-left hover:border-accent/50"
                onClick={() => setPhotoPreview(photo.src)}
                title="Click to enlarge"
              >
                <img src={photo.src} alt={photo.alt} className="h-28 w-full rounded-lg object-contain" />
                <span className="block truncate px-0.5 pt-1 text-[9px] font-medium uppercase tracking-wide text-muted">
                  {photo.label}
                </span>
              </button>
            ))}
          </div>
        ) : null}
        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            className="button-secondary"
            disabled={step === 0}
            onClick={() => go(step - 1)}
          >
            Back
          </button>
          <button
            type="button"
            className="button-primary"
            disabled={current.id === "agent" && agentCount === 0}
            title={current.id === "agent" && agentCount === 0 ? "Create an agent to continue the tour (or Skip)" : undefined}
            onClick={() => go(step + 1)}
          >
            {step === STEPS.length - 1 ? "Phone setup guide" : "Next"}
          </button>
        </div>
      </div>
      {current.image ? (
        <div
          className="pointer-events-auto absolute rounded-2xl border border-border bg-surface p-2.5 shadow-2xl"
          style={imageStyle}
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">Mobile voice view</span>
            <span className="text-[9px] text-muted-light">click to enlarge</span>
          </div>
          <button
            type="button"
            className="block w-full cursor-zoom-in rounded-xl focus:outline-none focus:ring-1 focus:ring-accent"
            onClick={() => setPhotoPreview(current.image!)}
            title="Open preview"
          >
            <img src={current.image} alt="Phone voice mode preview" className="max-h-64 w-full rounded-xl border border-border object-contain" />
          </button>
        </div>
      ) : null}
      <PhotoLightbox src={photoPreview} onClose={() => setPhotoPreview(null)} />
      {celebration ? <MemoryCelebration phase={celebration.phase} phrase={celebration.phrase} /> : null}
      <MemoryMigrationDialog open={migrationOpen} onClose={() => setMigrationOpen(false)} />
    </div>
  );
}
