/*
 * Message composer and its small menus.
 *
 * FolderMenu picks the working directory; TemplateMenu inserts starting prompt
 * text into the draft; PresetPicker toggles per-chat one-shot preset chips;
 * PermissionMenu sets tool permission mode. The composer owns draft, model,
 * attachments, context ring, search mode (off/auto/always), voice controls and
 * send/stop behavior, including queued mid-turn sends.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { droppedFilePath } from "../lib/droppedFile";
import { contextFill, isContextWatchdogTripped, shouldAutoCompact } from "../lib/context";
import { VoiceMic } from "./VoiceMic";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { folderName, shortPath } from "../lib/format";
import { NEW_CHAT, selectModel, useAppStore, type SearchMode } from "../store";
import type { ModelOption, PermissionMode, Preset } from "../types";
import { ArrowUpIcon, CheckIcon, ChevronDownIcon, FolderIcon, ShieldIcon, StopIcon } from "./icons";

/** Stable empty list, so the selector for a chat with no presets does not re-render. */
const EMPTY_PRESETS: string[] = [];

const MAX_HEIGHT = 240;
// A stable reference: a selector must not return a fresh array on every call.
const NO_FOLDERS: string[] = [];

const PERMISSION_MODES: Array<{ mode: PermissionMode; label: string; detail: string }> = [
  { mode: "standard", label: "Ask first", detail: "Asks before commands and edits; file tools stay in the working folder" },
  { mode: "acceptEdits", label: "Accept edits", detail: "Edits files freely, asks before commands" },
  { mode: "unrestricted", label: "Full access", detail: "Runs everything without asking; file tools still stay in the working folder" },
];

const menuContent =
  "z-50 min-w-[240px] rounded-xl border border-border bg-surface p-1 shadow-elevated";
const menuItem =
  "flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink-800 outline-none data-[highlighted]:bg-surface-tertiary";

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function FolderMenu({ cwd }: { cwd: string }) {
  const recentCwds = useAppStore((state) => state.settings?.recentCwds ?? NO_FOLDERS);
  const setCwd = useAppStore((state) => state.setCwd);
  const pickCwd = useAppStore((state) => state.pickCwd);
  const others = recentCwds.filter((path) => path !== cwd);

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger data-tour="folder-menu" className="chip" title={`Working folder: ${cwd}`}>
        <FolderIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{folderName(cwd) || "Choose folder"}</span>
        <ChevronDownIcon className="h-3 w-3 shrink-0" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={menuContent} side="top" align="start" sideOffset={8}>
          <DropdownMenu.Label className="px-3 pb-1 pt-2 text-xs text-muted">
            Working folder: file tools stay here; commands start here
          </DropdownMenu.Label>
          <DropdownMenu.Item className={menuItem} disabled>
            <CheckIcon className="h-4 w-4 shrink-0 text-accent" />
            <span className="truncate font-mono text-xs">{shortPath(cwd)}</span>
          </DropdownMenu.Item>
          {others.map((path) => (
            <DropdownMenu.Item key={path} className={menuItem} onSelect={() => setCwd(path)}>
              <span className="w-4 shrink-0" />
              <span className="truncate font-mono text-xs" title={path}>
                {shortPath(path)}
              </span>
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          <DropdownMenu.Item className={menuItem} onSelect={() => void pickCwd()}>
            <FolderIcon className="h-4 w-4 shrink-0 text-muted" />
            Choose folder...
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function PermissionMenu() {
  const current = useAppStore((state) => state.settings?.permissionMode ?? "standard");
  const saveSettings = useAppStore((state) => state.saveSettings);
  const label = PERMISSION_MODES.find((item) => item.mode === current)?.label ?? current;

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger data-tour="permissions" className="chip" title="What the agent may do without asking">
        <ShieldIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{label}</span>
        <ChevronDownIcon className="h-3 w-3 shrink-0" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={menuContent} side="top" align="start" sideOffset={8}>
          {PERMISSION_MODES.map((item) => (
            <DropdownMenu.Item
              key={item.mode}
              className={menuItem}
              onSelect={() => void saveSettings({ permissionMode: item.mode })}
            >
              <span className="w-4 shrink-0">
                {item.mode === current && <CheckIcon className="h-4 w-4 text-accent" />}
              </span>
              <span>
                <span className="block">{item.label}</span>
                <span className="block text-xs text-muted">{item.detail}</span>
              </span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const TEMPLATES: Array<{ label: string; description: string; text: string }> = [
  {
    label: "Review this",
    description: "Insert a review request for pasted code or text into the draft.",
    text: "Review the following and tell me what is wrong, in order of severity.\n\n",
  },
  {
    label: "Explain",
    description: "Insert a step-by-step explanation prompt into the draft.",
    text: "Explain this step by step, assuming I know the basics.\n\n",
  },
  {
    label: "Find the bug",
    description: "Insert a bug-finding prompt: cause before fix.",
    text: "Find the bug here. State the cause before the fix.\n\n",
  },
  {
    label: "Write tests",
    description: "Insert a regression-test writing prompt into the draft.",
    text: "Write tests for this that would fail if the behaviour regressed.\n\n",
  },
  {
    label: "Summarise",
    description: "Insert a summary + action-items prompt into the draft.",
    text: "Summarise the following in a few sentences, then list anything I would need to act on.\n\n",
  },
];

const REASONING_SUFFIXES = ["-minimal", "-low", "-medium", "-high", "-xhigh", "-max", "-none"];

/** `deepseek-v4.1-flash-low` and its siblings share this base. */
function baseHandle(handle: string): string {
  for (const suffix of REASONING_SUFFIXES) {
    if (handle.endsWith(suffix)) return handle.slice(0, -suffix.length);
  }
  return handle;
}

function effortLabel(handle: string): string {
  for (const suffix of REASONING_SUFFIXES) {
    if (handle.endsWith(suffix)) return suffix.slice(1);
  }
  return "default";
}

/**
 * Reasoning effort. For catalog models it switches to the model's own variant
 * (`-low`, `-max`), which is an honest control. Local models have no variants:
 * their level is stored in settings and passed to llama-server when it starts,
 * so changing it while a model is loaded reloads the server.
 */
function ThinkingMenu({
  value,
  models,
  onChange,
  apiReasoning,
}: {
  value: string | null;
  models: ModelOption[];
  onChange: (handle: string) => void;
  apiReasoning?: {
    supportsReasoning: boolean;
    efforts: string[];
    defaultEffort?: string | null;
  } | null;
}) {
  const savedLevel = useAppStore((state) => state.settings?.reasoningLevel ?? "");
  const savedApiLevel = useAppStore((state) => state.settings?.apiReasoningLevel ?? "");
  const saveSettings = useAppStore((state) => state.saveSettings);
  const setNotice = useAppStore((state) => state.setNotice);
  const [applying, setApplying] = useState<string | null>(null);
  // A level is "applied" only when the served model was started with it. The
  // stored value is the request; the model has to be reloaded to honor it.
  const localLevel = savedLevel || null;
  if (!value) return null;
  const base = baseHandle(value);
  const localHandle = /^(ollama|llama[.-]?cpp|openai-compatible|lmstudio)\//i;
  const isLocal = localHandle.test(base) || localHandle.test(value);
  const variants = models.filter((model) => baseHandle(model.handle) === base);
  const apiEfforts = apiReasoning?.supportsReasoning
    ? apiReasoning.efforts.length
      ? apiReasoning.efforts
      : ["none", "low", "medium", "high"]
    : [];
  const apiMenu = !isLocal && variants.length < 2 && apiEfforts.length > 0;
  // Local models ship no per-level variants; they take a reasoning effort instead.
  // API models take reasoningEffort from the provider's catalog tiers.
  if (!isLocal && variants.length < 2 && !apiMenu) return null;
  const localLevels = ["none", "minimal", "low", "medium", "high"];
  const applyApiLevel = async (level: string) => {
    setApplying(level);
    try {
      await saveSettings({ apiReasoningLevel: level === "default" ? "" : level });
      setNotice(
        `Thinking level set: ${level}`,
        "info",
        "API reasoning effort applies to messages from your next send.",
      );
    } catch (failure) {
      setNotice("Could not save thinking level", "error", failure instanceof Error ? failure.message : String(failure));
    } finally {
      setApplying(null);
    }
  };
  const applyLevel = async (level: string) => {
    setApplying(level);
    // Tell the user immediately via a notification; the selector itself keeps
    // showing the chosen level rather than replacing its label with reload text.
    setNotice(`Reloading model to apply thinking level: ${level}...`, "info", "This can take a moment while the engine restarts.");
    try {
      await saveSettings({ reasoningLevel: level });
      const result = await window.bridge.applyReasoningLevel();
      if (result.ok) {
        setNotice(`Thinking ${level} applied - ${result.detail ?? "model reloaded"}`, "done");
      } else {
        setNotice("Thinking level saved, but the model reload failed", "error", result.error);
      }
    } catch (failure) {
      setNotice("Could not apply thinking level", "error", failure instanceof Error ? failure.message : String(failure));
    } finally {
      setApplying(null);
    }
  };

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger data-tour="thinking-menu" className="chip" title="Reasoning effort. For local llama.cpp/Strata models this saves the level and reloads the model to apply it">
        <span className="truncate">
          Thinking:{" "}
          {isLocal
            ? (applying ?? localLevel ?? "default")
            : apiMenu
              ? (applying ?? (savedApiLevel || "default"))
              : effortLabel(value)}
        </span>
        <ChevronDownIcon className="h-3 w-3 shrink-0" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={menuContent} side="top" align="start" sideOffset={8}>
          {isLocal ? (
            <div className="border-b border-border px-3 py-2 text-[10px] leading-snug text-muted">
              Changing the thinking level reloads the local LLM to apply it.
            </div>
          ) : apiMenu ? (
            <div className="border-b border-border px-3 py-2 text-[10px] leading-snug text-muted">
              API reasoning effort is sent to the provider on your next message.
            </div>
          ) : null}
          {apiMenu
            ? ["default", ...apiEfforts].map((level) => (
                <DropdownMenu.Item
                  key={level}
                  className={menuItem}
                  onSelect={() => void applyApiLevel(level)}
                >
                  <span className="w-4 shrink-0">
                    {(level === "default" ? savedApiLevel === "" : savedApiLevel === level) ? (
                      <CheckIcon className="h-4 w-4 text-accent" />
                    ) : null}
                  </span>
                  <span className="block">
                    {level}
                    {level === "default" && apiReasoning?.defaultEffort
                      ? ` (provider default: ${apiReasoning.defaultEffort})`
                      : ""}
                  </span>
                </DropdownMenu.Item>
              ))
            : null}
          {isLocal
            ? localLevels.map((level) => (
                <DropdownMenu.Item
                  key={level}
                  className={menuItem}
                  onSelect={() => void applyLevel(level)}
                >
                  <span className="w-4 shrink-0">
                    {localLevel === level ? <CheckIcon className="h-4 w-4 text-accent" /> : null}
                  </span>
                  <span className="block">{level}</span>
                </DropdownMenu.Item>
              ))
            : null}
          {!apiMenu
            ? variants.map((variant) => (
                <DropdownMenu.Item
                  key={variant.handle}
                  className={menuItem}
                  onSelect={() => onChange(variant.handle)}
                >
                  <span className="w-4 shrink-0">
                    {variant.handle === value ? <CheckIcon className="h-4 w-4 text-accent" /> : null}
                  </span>
                  <span className="min-w-0">
                    <span className="block">{effortLabel(variant.handle)}</span>
                    <span className="block truncate font-mono text-[11px] text-muted">
                      {variant.handle}
                    </span>
                  </span>
                </DropdownMenu.Item>
              ))
            : null}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Prompt templates: a starting shape for a common request, not a system prompt. */
function TemplateMenu({ onPick }: { onPick: (text: string) => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="chip" title="Insert a starting prompt into the draft (unlike Presets, which change how the agent works for one message)">
        Templates
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="z-50 min-w-[180px] rounded-xl border border-border bg-surface p-1 shadow-elevated"
          align="start"
          sideOffset={6}
        >
          <div className="border-b border-border px-3 py-2 text-[10px] leading-snug text-muted">
            Templates insert a starting prompt into your draft. You can edit it before sending.
          </div>
          {TEMPLATES.map((template) => (
            <DropdownMenu.Item
              key={template.label}
              className="flex cursor-pointer items-center rounded-lg px-3 py-2 text-sm text-ink-800 outline-none data-[highlighted]:bg-surface-tertiary"
              onSelect={() => onPick(template.text)}
            >
              <span className="flex min-w-0 flex-col">
                <span className="text-sm">{template.label}</span>
                <span className="block text-[10px] text-muted">{template.description}</span>
              </span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Saved presets: named bundles applied on top of the draft. */
/**
 * The preset menu. Picking a preset toggles it rather than inserting text: the
 * instructions go to the agent as a harness block, and what the user sees is
 * the glowing chip next to the search chip.
 */
function PresetPicker({
  presets,
  active,
  onToggle,
}: {
  presets: Preset[];
  active: string[];
  onToggle: (preset: Preset) => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || contentRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open]);
  return (
    <DropdownMenu.Root open={open} onOpenChange={setOpen}>
      <DropdownMenu.Trigger
        ref={triggerRef}
        className={`chip ${active.length > 0 ? "bg-accent text-brand-content" : ""}`}
        data-tour="presets"
        title="One-shot ways of working applied to your next message (Deep Research, Critic, ...); cleared after send"
      >
        Presets{active.length > 0 ? ` ${active.length}` : ""}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          ref={contentRef}
          className="z-50 min-w-[200px] rounded-xl border border-border bg-surface p-1 shadow-elevated"
          align="start"
          sideOffset={6}
        >
          <div className="border-b border-border px-3 py-2 text-[10px] leading-snug text-muted">
            Presets add one-shot instructions to your next message only, then clear after send.
          </div>
          {presets.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-muted">No presets yet.</div>
          ) : null}
          {presets.map((preset) => {
            const on = active.includes(preset.name);
            return (
              <DropdownMenu.Item
                key={preset.name}
                // Keep the menu open: picking several presets in a row is normal.
                onSelect={(event) => {
                  event.preventDefault();
                  onToggle(preset);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink-800 outline-none data-[highlighted]:bg-surface-tertiary"
              >
                <span className="w-3 shrink-0 text-accent">{on ? <CheckIcon className="h-3 w-3" /> : null}</span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{preset.name}</span>
                  {preset.description ? <span className="block text-[10px] leading-snug text-muted">{preset.description}</span> : null}
                </span>
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * Context usage as a filling ring: the arc is the share of the window used and
 * the number in the middle is that share. Color steps from quiet to accent to
 * warning as it fills, so a nearly-full context reads at a glance. Clicking it
 * opens the window slider: the served context is the lever on how often a
 * conversation compacts, so it is adjusted beside the evidence of the fill.
 */
function ContextRing({
  used,
  window: windowSize,
  ceiling,
  autoWindow,
  onSetWindow,
  fullWindow,
  reserve,
  modelMax,
  onCompact,
  compacting = false,
  apiContext = false,
}: {
  used: number;
  window: number;
  fullWindow?: number | null;
  reserve?: number;
  modelMax?: number | null;
  /** The largest context that makes sense here: what the GPU can serve. */
  ceiling: number;
  /** API model: provider manages the window; no local load slider. */
  apiContext?: boolean;
  /** What the automatic fit would serve, shown when nothing is pinned. */
  autoWindow: number | null;
  onSetWindow: (next: number | null) => void;
  onCompact?: () => void;
  compacting?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<number | null>(null);
  // While the handle is held the slider moves a local draft; only letting go
  // commits, so one drag is one settings write instead of one per step.
  const [draft, setDraft] = useState<number | null>(null);
  const ratio = windowSize > 0 ? Math.min(used / windowSize, 1) : 0;
  const percent = Math.floor(ratio * 100);
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const tone =
    ratio >= 0.9 ? "text-error" : ratio >= 0.7 ? "text-warning" : "text-accent";
  // The slider works in whole k steps; the ceiling is the GPU's real limit.
  const step = 1024;
  const max = Math.max(step, Math.floor(ceiling / step) * step);
  const min = Math.min(max, 8 * 1024);
  // What the slider shows before it is touched: the pinned value or the auto fit.
  const shown = windowSize;
  const value = Math.min(Math.max(draft ?? shown, min), max);
  const commit = () => {
    if (draft !== null && draft !== shown) onSetWindow(draft);
    setDraft(null);
  };
  const reference = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!reference.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    },
    [],
  );
  const cancelClose = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setOpen(false);
    }, 180);
  };
  const openAt = () => {
    cancelClose();
    setOpen(true);
  };
  return (
    <div ref={reference} className="relative shrink-0">
      <button
        type="button"
        data-tour="context-ring"
        onMouseEnter={() => openAt()}
        onMouseLeave={scheduleClose}
        onFocus={() => openAt()}
        onBlur={scheduleClose}
        onClick={() => openAt()}
        aria-label={
          compacting
            ? `Context window - compacting (${percent}% used). Open status.`
            : apiContext
              ? `Context window: ${formatTokens(used)} of ${formatTokens(windowSize)} tokens used (${percent}%). Open API context details.`
              : `Context window: ${formatTokens(used)} of ${formatTokens(windowSize)} tokens used (${percent}%). Open context details.`
        }
        aria-expanded={open}
        aria-busy={compacting}
        className={`relative grid h-7 w-7 place-items-center rounded-full hover:bg-surface-tertiary ${compacting ? "text-accent" : ""}`}
      >
        {compacting ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -inset-0.5 animate-spin rounded-full border-2 border-accent/20 border-t-accent shadow-[0_0_10px_rgba(154,245,220,0.35)]"
          />
        ) : null}
        <svg viewBox="0 0 20 20" className="h-7 w-7 -rotate-90">
          <circle cx="10" cy="10" r={radius} fill="none" strokeWidth="2" className="stroke-border" />
          <circle
            cx="10"
            cy="10"
            r={radius}
            fill="none"
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={circumference * (1 - ratio)}
            className={`${tone} stroke-current transition-[stroke-dashoffset] duration-500`}
          />
        </svg>
        <span className="absolute text-[8px] font-medium tabular-nums text-ink-700">{percent}%</span>
      </button>
      {open ? (
        <div
          className="absolute bottom-full right-0 z-[170] mb-2 w-[min(92vw,340px)] rounded-2xl border border-border bg-surface p-4 shadow-2xl outline-none"
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-accent">
                {apiContext ? "API context" : "Local context"}
              </span>
              <h2 className="mt-1 text-base font-semibold text-ink-900">Context window</h2>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-[11px] tabular-nums text-accent">
                {formatTokens(used)} / {formatTokens(windowSize)}
              </span>
              <button
                type="button"
                className="text-xs text-muted hover:text-ink-800"
                onClick={() => setOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
          {compacting ? (
            <p className="mt-2 flex items-center gap-2 rounded-md border border-accent/30 bg-accent/10 px-2 py-1.5 text-[10px] font-medium text-accent">
              <span aria-hidden="true" className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-accent/25 border-t-accent" />
              Compacting context - summarizing earlier messages...
            </p>
          ) : null}
          {apiContext ? (
            <div className="mt-2 grid gap-1.5 rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-2 text-[10px] text-ink-800">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-muted">API model context</span>
                <span className="font-mono font-semibold text-ink-900">
                  {formatTokens(fullWindow ?? modelMax ?? windowSize)} tokens
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-muted">Output reserve</span>
                <span className="font-mono font-semibold text-ink-900">
                  {reserve ? formatTokens(reserve) : "-"}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-muted">Prompt budget</span>
                <span className="font-mono font-semibold text-ink-900">{formatTokens(windowSize)}</span>
              </div>
              <p className="mt-0.5 text-[10px] leading-snug text-muted">
                API mode: the provider sets the context window and output limit. Compaction still summarizes earlier
                messages to free prompt budget.
              </p>
            </div>
          ) : (
            <>
              {reserve && fullWindow ? (
                <p className="mt-1 text-[10px] text-muted-light">
                  Prompt budget {formatTokens(windowSize)} = {formatTokens(fullWindow)} context - {formatTokens(reserve)} reserved for output.
                </p>
              ) : null}
              {modelMax ? (
                <p className={`mt-1 text-[10px] ${fullWindow && fullWindow > modelMax ? "text-warning" : "text-muted-light"}`}>
                  {fullWindow && fullWindow > modelMax
                    ? `Above this model's native max (${formatTokens(modelMax)}): experimental scaling, answers may be less reliable.`
                    : fullWindow && fullWindow < modelMax
                      ? `This model supports up to ${formatTokens(modelMax)}; raise the context in Cookbook to use more.`
                      : `Using the model's native context limit (${formatTokens(modelMax)}).`}
                </p>
              ) : null}
              <input
                type="range"
                min={min}
                max={max}
                step={step}
                value={value}
                onChange={(event) => setDraft(Number.parseInt(event.target.value, 10))}
                onPointerUp={commit}
                onKeyUp={commit}
                onBlur={commit}
                className="mt-2 w-full accent-[var(--color-accent)]"
                aria-label="Context window size"
              />
              <div className="flex justify-between text-[10px] text-muted-light">
                <span>{formatTokens(min)}</span>
                <span title="The most this GPU can serve">{formatTokens(max)} (GPU max)</span>
              </div>
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-[10px] text-muted">
                  {autoWindow
                    ? `Auto fit: ${formatTokens(autoWindow)}`
                    : "Auto fit: from the model and GPU"}
                </span>
                <button
                  type="button"
                  onClick={() => onSetWindow(null)}
                  className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-tertiary hover:text-ink-800"
                  title="Forget the pinned value and use the automatic fit"
                >
                  Auto
                </button>
              </div>
            </>
          )}
          <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2">
            <span className="text-[10px] leading-snug text-muted">
              Compact summarizes earlier messages to free context.
            </span>
            <button
              type="button"
              onClick={onCompact}
              disabled={!onCompact || compacting}
              title={!onCompact ? "Wait for the current turn to finish" : "Summarize earlier messages and shrink the context"}
              className="shrink-0 rounded-md border border-border px-2 py-0.5 text-[10px] font-medium text-ink-800 hover:border-accent/50 hover:bg-surface-tertiary disabled:cursor-not-allowed disabled:opacity-40"
            >
              {compacting ? "Compacting..." : "Compact context"}
            </button>
          </div>
          <p className="mt-2 text-[10px] leading-snug text-muted-light">
            {apiContext
              ? "Provider-managed API context - no local model loading applies."
              : "Applies the next time the model is loaded. The ring and the agent's context are capped by what llama-server is actually serving."}
          </p>
        </div>
      ) : null}
    </div>
  );
}

type PendingAttachment = { path: string; name: string };

function fileNameOf(path: string): string {
  return path.replace(/\\/g, "/").split("/").pop() || path;
}

function pastedFileName(file: File, index: number): string {
  if (file.name && file.name.trim()) return file.name;
  const ext = (file.type.split("/")[1] || "bin").replace(/[^a-z0-9]+/gi, "");
  return `pasted-${Date.now()}-${index}.${ext}`;
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("could not read pasted file"));
    reader.readAsDataURL(file);
  });
}

function fileUrlToPath(value: string): string {
  try {
    const url = new URL(value);
    let path = decodeURIComponent(url.pathname);
    if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
    return path.replace(/\//g, "\\");
  } catch {
    return "";
  }
}

function ChatSettingsMenu() {
  const openSettings = useAppStore((state) => state.openSettings);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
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
  const [show, setShow] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("oss-ui.chat.show") || "{}") as Record<string, boolean>;
    } catch {
      return {} as Record<string, boolean>;
    }
  });
  const [textSize, setTextSize] = useState(() => localStorage.getItem("oss-ui.chat.textSize") || "medium");
  const values = { reasoning: show.reasoning !== false, token_usage: show.token_usage !== false, compactions: show.compactions !== false };
  const persist = (next: Record<string, boolean>, size = textSize) => {
    setShow(next);
    setTextSize(size);
    try {
      localStorage.setItem("oss-ui.chat.show", JSON.stringify(next));
      localStorage.setItem("oss-ui.chat.textSize", size);
    } catch {
      // ignore storage failures
    }
    window.dispatchEvent(new CustomEvent("oss-ui-chat-display", { detail: { ...next, textSize: size } }));
  };
  const toggle = (key: keyof typeof values) => persist({ ...values, [key]: !values[key] });
  return (
    <div className="relative" ref={menuRef}>
      <button
        type="button"
        aria-label="Chat settings"
        title="Chat settings"
        onClick={() => setOpen((value) => !value)}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface-secondary text-muted hover:text-ink-800"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06-2.83 2.83-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21h-4v-.08A1.7 1.7 0 0 0 8.96 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3v-4h.04A1.7 1.7 0 0 0 4.6 8.94a1.7 1.7 0 0 0-.34-1.87l-.06-.06 2.83-2.83.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1.03-1.56V3h4v.02A1.7 1.7 0 0 0 15.06 4.6a1.7 1.7 0 0 0 1.87-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 8.94a1.7 1.7 0 0 0 1.56 1.02H21v4h-.04A1.7 1.7 0 0 0 19.4 15Z" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <>
          <button type="button" aria-label="Close chat settings" className="fixed inset-0 z-40 cursor-default" onClick={() => setOpen(false)} />
          <div className="absolute bottom-10 right-0 z-50 w-64 rounded-xl border border-border bg-surface p-2 text-xs shadow-elevated">
            <div className="px-2 pb-1 pt-1 text-[10px] uppercase tracking-wide text-muted">Show</div>
            {[
              ["reasoning", "Reasoning"],
              ["token_usage", "Token usage"],
              ["compactions", "Compactions"],
            ].map(([key, label]) => (
              <label key={key} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-surface-tertiary">
                <input type="checkbox" className="accent-[var(--color-accent)]" checked={values[key as keyof typeof values]} onChange={() => toggle(key as keyof typeof values)} />
                <span className="text-ink-800">{label}</span>
              </label>
            ))}
            <div className="mt-2 border-t border-border px-2 pb-1 pt-2 text-[10px] uppercase tracking-wide text-muted">Text size</div>
            <div className="flex items-center gap-1 px-1 py-1">
              {["small", "medium", "large"].map((size) => (
                <button key={size} type="button" onClick={() => persist(values, size)} className={`flex-1 rounded px-2 py-1 capitalize ${textSize === size ? "bg-surface-tertiary text-ink-900" : "text-muted hover:bg-surface-tertiary"}`}>
                  {size}
                </button>
              ))}
            </div>
            <div className="mt-2 border-t border-border pt-1">
              <button type="button" className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-ink-800 hover:bg-surface-tertiary" onClick={() => { setOpen(false); openSettings("dream"); }}>
                Dreaming <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 text-muted" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m6 3 5 5-5 5" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
              <button type="button" className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-ink-800 hover:bg-surface-tertiary" onClick={() => { setOpen(false); openSettings("toolset"); }}>
                Toolset <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 text-muted" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m6 3 5 5-5 5" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

export function Composer({
  disabled,
  disabledReason,
}: {
  disabled: boolean;
  disabledReason?: string;
}) {
  const activeId = useAppStore((state) => state.activeId);
  const compacting = useAppStore((state) => (activeId ? Boolean(state.compacting[activeId]) : false));
  const key = activeId ?? NEW_CHAT;
  const draft = useAppStore((state) => state.drafts[key] ?? "");
  const running = useAppStore((state) =>
    activeId ? (state.chats[activeId]?.running ?? false) : state.pendingFirstMessage !== null,
  );
  const openDroppedFile = useAppStore((state) => state.openDroppedFile);
  const references = useAppStore((state) => state.references);
  const clearReferences = useAppStore((state) => state.clearReferences);
  const [attached, setAttached] = useState<PendingAttachment[]>([]);
  useEffect(() => {
    setAttached([]);
  }, [key]);

  const appendAttachment = (path: string) => {
    const name = fileNameOf(path).replace(/^\d{13}-/, "");
    setAttached((list) => (list.some((item) => item.path === path) ? list : [...list, { path, name }]));
  };

  const attachPaths = async (paths: string[], alreadyImported = false) => {
    for (const rawPath of paths) {
      if (!rawPath) continue;
      if (alreadyImported) {
        appendAttachment(rawPath);
        continue;
      }
      const imported = await window.bridge.importMedia(rawPath);
      if (imported.ok && imported.path) appendAttachment(imported.path);
      else if (imported.error) useAppStore.getState().setNotice(imported.error, "error");
    }
  };

  const attachFileObjects = async (files: File[]) => {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      if (!file) continue;
      const path = droppedFilePath(file);
      if (path) {
        await attachPaths([path]);
        continue;
      }
      try {
        const base64 = await readFileBase64(file);
        const saved = await window.bridge.saveMediaData(pastedFileName(file, index), base64);
        if (saved.ok && saved.path) appendAttachment(saved.path);
        else if (saved.error) useAppStore.getState().setNotice(saved.error, "error");
      } catch (error) {
        useAppStore.getState().setNotice(error instanceof Error ? error.message : String(error), "error");
      }
    }
  };

  const pickAttachments = async () => {
    const paths = await window.bridge.pickFiles();
    await attachPaths(paths);
  };

  /** Dropping files onto the composer attaches them to the next message. */
  const dropOnComposer = (event: React.DragEvent) => {
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void (async () => {
      const paths: string[] = [];
      for (const file of files) {
        const path = droppedFilePath(file);
        if (path) paths.push(path);
      }
      if (paths.length > 0) await attachPaths(paths);
      const remaining = files.filter((file) => !droppedFilePath(file));
      if (remaining.length > 0) await attachFileObjects(remaining);
    })();
  };

  const onComposerPaste = (event: React.ClipboardEvent) => {
    const data = event.clipboardData;
    if (!data) return;
    const files: File[] = [];
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
    if (files.length === 0 && data.files) files.push(...Array.from(data.files));
    if (files.length > 0) {
      event.preventDefault();
      void attachFileObjects(files);
      return;
    }
    const uriList = data.getData("text/uri-list") || "";
    const paths = uriList
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("file://"))
      .map(fileUrlToPath)
      .filter(Boolean);
    if (paths.length > 0) {
      event.preventDefault();
      void attachPaths(paths);
    }
  };
  const model = useAppStore((state) => selectModel(state, key));
  const models = useAppStore((state) => state.models);
  const apiModel = Boolean(
    model &&
      model.includes("/") &&
      !["llama.cpp", "llama-cpp", "ollama", "lmstudio", "openai-compatible"].includes(
        model.slice(0, model.indexOf("/")),
      ),
  );
  const settings = useAppStore((state) => state.settings);
  const saveSettings = useAppStore((state) => state.saveSettings);
  const presets = useMemo(() => settings?.presets ?? [], [settings?.presets]);
  const setDraft = useAppStore((state) => state.setDraft);
  const setModel = useAppStore((state) => state.setModel);
  const send = useAppStore((state) => state.send);
  const compactConversation = useAppStore((state) => state.compactConversation);
  const stop = useAppStore((state) => state.stop);
  // Every row of this conversation: what has actually gone into the context.
  const rows = useAppStore((state) => (activeId ? state.chats[activeId]?.rows : undefined));
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, MAX_HEIGHT)}px`;
    input.style.overflowY = input.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  }, [draft]);

  useEffect(() => {
    if (!disabled) inputRef.current?.focus();
  }, [key, disabled]);

  // Sending is allowed while a turn runs: the store queues it mid-turn through the
  // active session so the agent can adapt before finishing.
  const canSend = !disabled && (draft.trim().length > 0 || attached.length > 0);
  const searchMode = useAppStore((state) => state.searchMode);
  const setSearchMode = useAppStore((state) => state.setSearchMode);
  // Presets are per chat: the unsent chat keeps its own set until it is sent.
  const activePresets = useAppStore((state) => state.activePresets[key] ?? EMPTY_PRESETS);
  const togglePreset = useAppStore((state) => state.togglePreset);
  // The real window of the selected model, when the backend can say: a served
  // llama-server reports the size it was started with, which is the truth the
  // settings limit only overrides.
  // Last known window, also kept in localStorage so a freshly started app shows
  // the ring immediately for the chat it reopens, before capabilities resolve.
  const [modelWindow, setModelWindow] = useState<number | null>(null);
  // The largest context this model can be served with on this machine: the
  // architecture's own maximum, capped by what the GPU can hold. The slider
  // never offers more, so it cannot be dragged into a configuration that
  // spills or refuses to load.
  const [windowCeiling, setWindowCeiling] = useState<number | null>(null);
  // What the automatic fit would serve, shown beside the slider as the value
  // the Auto button returns to.
  const [autoWindow, setAutoWindow] = useState<number | null>(null);
  const [apiReasoning, setApiReasoning] = useState<{
    supportsReasoning: boolean;
    efforts: string[];
    defaultEffort?: string | null;
  } | null>(null);
  useEffect(() => {
    let live = true;
    if (apiModel) {
      void window.bridge
        .getApiModelLimits(model!)
        .then((limits) => {
          if (!live) return;
          setModelWindow(limits?.contextWindowLimit ?? null);
          setWindowCeiling(limits?.contextWindowLimit ?? null);
          setAutoWindow(null);
          setApiReasoning(
            limits?.supportsReasoning
              ? {
                  supportsReasoning: true,
                  efforts: limits.reasoningEfforts ?? [],
                  defaultEffort: limits.reasoningDefaultEffort ?? null,
                }
              : null,
          );
        })
        .catch(() => {
          if (live) {
            setModelWindow(null);
            setWindowCeiling(null);
          }
        });
      return () => {
        live = false;
      };
    }
    void window.bridge
      .getModelCapabilities()
      .then((caps) => {
        if (!live) return;
        const info = model ? caps[model.replace(/^[^/]+\//, "")] : undefined;
        setModelWindow(info?.window ?? info?.nativeWindow ?? null);
        setWindowCeiling(info?.nativeWindow ?? info?.window ?? null);
        setApiReasoning(null);
      })
      .catch(() => {
        if (live) {
          setModelWindow(null);
          setWindowCeiling(null);
        }
      });
    return () => {
      live = false;
    };
    // models is a dependency on purpose: capabilities can be empty while a
    // model is still loading, and a refresh after it is served brings the
    // window back (the ring used to stay hidden until the app restarted).
  }, [model, models, apiModel]);
  useEffect(() => {
    if (!model || model.startsWith("ollama/") || apiModel) return;
    let live = true;
    window.bridge
      .plannedContextWindow(model)
      .then((planned) => {
        if (live) setAutoWindow(planned);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [model]);
  // An Ollama model has no GGUF fit to plan, so the stale value is dropped at
  // render time rather than from inside an effect.
  const shownAutoWindow = model && !model.startsWith("ollama/") && !apiModel ? autoWindow : null;

  /**
   * Save the pinned window and say so. The value only takes effect when the
   * model is next loaded, so the toast names the number and the moment rather
   * than letting the ring look changed when nothing has.
   */
  const setContextWindow = (next: number | null) => {
    void (async () => {
      const state = useAppStore.getState();
      if (activeId && state.chats[activeId]?.running) {
        state.setNotice(
          "Wait for the current turn to finish before changing the context window",
          "info",
          "The model restarts automatically to apply the new context size.",
        );
        return;
      }
      const label = next ? formatTokens(next) : "automatic fit";
      state.setNotice(
        `Restarting local model with ${label} context...`,
        "info",
        "Finishing the current model load first; this can take a minute.",
      );
      try {
        await saveSettings({ contextWindowLimit: next });
        const result = await window.bridge.applyContextWindow();
        if (result.ok) {
          useAppStore
            .getState()
            .setNotice(`Context window updated: ${label}`, "done", result.detail);
          const latest = useAppStore.getState();
          if (latest.activeId) {
            const chat = latest.chats[latest.activeId];
            await latest.loadHistory(latest.activeId, chat?.limit ?? 250);
          }
          void latest.refreshModels(true);
        } else {
          useAppStore
            .getState()
            .setNotice(
              `Context window saved as ${label}, but the model reload failed`,
              "error",
              result.error,
            );
        }
      } catch (error) {
        useAppStore
          .getState()
          .setNotice(
            "Could not change the context window",
            "error",
            error instanceof Error ? error.message : String(error),
          );
      }
    })();
  };

  /**
   * Searching is the agent's job, not the app's: no silent pre-search and no
   * injected result pile. The mode only shapes the instruction sent with the
   * turn, wrapped as a harness preset so the user's bubble keeps their words.
   */
  const searchInstruction = (): string => {
    if (searchMode === "always") {
      return "Search the web using your own web search tools before answering. Cite the sources you used.";
    }
    return "";
  };
  const SLASH_COMMANDS = [
    { name: "/compact", description: "Summarize earlier messages and shrink the conversation context" },
    { name: "/dream", description: "Start a Dream reflection pass, optionally with a preference/instruction" },
    { name: "/remember", description: "Ask the agent to save something from this chat into memory" },
    { name: "/research", description: "Start a harness-supervised long research run" },
    { name: "/longrun", description: "Start a harness-supervised long task run" },
    { name: "/help", description: "Show available slash commands" },
  ];
  const slashQuery = draft.startsWith("/") && !draft.includes("\n") ? draft.trim().toLowerCase() : "";
  const slashMatches = slashQuery
    ? SLASH_COMMANDS.filter((command) => command.name.startsWith(slashQuery.split(" ")[0] ?? ""))
    : [];
  const runCompact = async () => {
    if (!activeId || running || compacting) return;
    await compactConversation(activeId);
  };
  const runSlashCommand = async (raw: string) => {
    const name = raw.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    if (name === "/compact") {
      if (!activeId) {
        useAppStore.getState().setNotice("Open a chat before running /compact", "info");
        return;
      }
      setDraft("");
      setAttached([]);
      await runCompact();
      return;
    }
    if (name === "/dream") {
      if (!activeId) {
        useAppStore.getState().setNotice("Open a chat before running /dream", "info");
        return;
      }
      const agentId = useAppStore.getState().agentId;
      if (!agentId) {
        useAppStore.getState().setNotice("No agent selected for /dream", "error");
        return;
      }
      const rest = raw.trim().slice(name.length).trim();
      // /dream <plain preference> becomes --instruction so the harness accepts
      // it; explicit --instruction/-- flags pass through unchanged.
      const reflectArgs = rest && !rest.startsWith("-") ? `-- ${rest}` : rest;
      setDraft("");
      setAttached([]);
      const result = await useAppStore.getState().requestDream(agentId, activeId, reflectArgs);
      if (!result.ok) {
        useAppStore.getState().setNotice("Could not start Dream", "error", result.error);
      }
      return;
    }
    if (name === "/remember") {
      const memoryText = raw.trim().slice(name.length).trim();
      if (!memoryText) {
        setDraft("");
        useAppStore.getState().setNotice("Usage: /remember <what you want remembered>", "info");
        return;
      }
      setDraft("");
      setAttached([]);
      const visible = `Remember this: ${memoryText}`;
      const outbound = `The user explicitly asked you to remember this permanently for future conversations:\n\n${memoryText}\n\nSave it in the right place in your memory filesystem and commit the change: use core memory only for stable identity, preferences, or behavior rules; put detailed facts, project context, and references into deferred memory directories with proper frontmatter and MEMORY.md indexes. Do not put secrets in memory. Then reply briefly confirming what you saved and where.`;
      await send(visible, outbound);
      return;
    }
    if (name === "/research" || name === "/longrun") {
      const task = raw.trim().slice(name.length).trim();
      if (!task) {
        setDraft("");
        useAppStore
          .getState()
          .setNotice(`Usage: ${name} <what to research or build>`, "info");
        return;
      }
      setDraft("");
      setAttached([]);
      await send(task, task, undefined, name === "/research" ? "research" : "long");
      return;
    }
    if (name === "/help") {
      setDraft("");
      useAppStore
        .getState()
        .setNotice("Available commands: /compact, /dream [preference], /remember <text>, /research <task>, /longrun <task>, /help", "info");
      return;
    }
  };
  const submit = async () => {
    const trimmedDraft = draft.trim();
    if (trimmedDraft.startsWith("/")) {
      const name = trimmedDraft.split(/\s+/)[0]?.toLowerCase() ?? "";
      if (
        name === "/compact" ||
        name === "/dream" ||
        name === "/remember" ||
        name === "/research" ||
        name === "/longrun" ||
        name === "/help"
      ) {
        await runSlashCommand(trimmedDraft);
        return;
      }
    }
    const grounded = draft;
    if (!grounded.trim() && attached.length === 0) return;
    const marker =
      attached.length > 0
        ? `${grounded.trim() ? "\n\n" : ""}Attached files (saved on the host):\n${attached
            .map((item) => `- ${item.path}`)
            .join("\n")}`
        : "";
    const raw = `${grounded}${marker}`;
    const instruction = searchInstruction();
    const composed = instruction
      ? `${grounded}${marker}\n\n<harness-preset>\n${instruction}\n</harness-preset>`
      : raw;
    const paths = attached.map((item) => item.path);
    await send(raw, composed, paths);
    if (!useAppStore.getState().dreamPrompt) setAttached([]);
  };
  const windowLimit = apiModel ? modelWindow : (settings?.contextWindowLimit ?? modelWindow ?? null);
  const activeChatLimits = useAppStore((state) => (state.activeId ? state.chats[state.activeId] : undefined));
  const backendWindow = activeChatLimits?.contextWindowLimit ?? null;
  const backendOutputReserve = activeChatLimits?.maxTokens ?? 0;
  // API models advertise their window in catalog metadata; use it immediately
  // instead of waiting for the conversation's stored backend limit to sync.
  const API_OUTPUT_RESERVE = 32 * 1024;
  // Switching a conversation from an API model (e.g. 1M window) to a local
  // model leaves the old backendWindow in chat state until the next sync.
  // Never show or auto-compact against a window larger than the local model
  // actually serves; use the smallest known real limit.
  const localWindowCap =
    [modelWindow, autoWindow, windowLimit].find(
      (value): value is number => typeof value === "number" && value > 0,
    ) ?? null;
  const effectiveFullWindow = apiModel
    ? (modelWindow ?? backendWindow)
    : (() => {
        const candidates = [backendWindow, localWindowCap].filter(
          (value): value is number => typeof value === "number" && value > 0,
        );
        return candidates.length > 0 ? Math.min(...candidates) : null;
      })();
  const effectiveOutputReserve = apiModel
    ? backendOutputReserve > 0
      ? Math.min(backendOutputReserve, API_OUTPUT_RESERVE)
      : API_OUTPUT_RESERVE
    : backendOutputReserve;
  const effectivePromptBudget =
    effectiveFullWindow !== null
      ? Math.max(1024, effectiveFullWindow - effectiveOutputReserve)
      : null;
  // Keep the last known window around: while a model is loading (or the model
  // list is being refreshed) capabilities can briefly come back empty, and the
  // ring should not vanish from the composer in the meantime.
  const [stickyWindow, setStickyWindow] = useState<number | null>(() => {
    try {
      const stored = Number(globalThis.localStorage?.getItem("oss-ui.contextWindow"));
      return Number.isFinite(stored) && stored > 0 ? stored : null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (!windowLimit) return;
    setStickyWindow(windowLimit);
    try {
      globalThis.localStorage?.setItem("oss-ui.contextWindow", String(windowLimit));
    } catch {
      // Storage unavailable: the in-memory sticky value still covers this run.
    }
  }, [windowLimit]);
  const shownWindowLimit = effectivePromptBudget ?? windowLimit ?? stickyWindow;
  // Approximate how full the context is: rows since the last compaction plus
  // the draft (see contextFill). The model's own count comes back in usage,
  // which the stream does not expose here, so the ring is an estimate.
  const contextTokens = useMemo(() => contextFill(rows ?? [], draft), [rows, draft]);
  const autoCompactAttemptRef = useRef<{
    conversationId: string;
    signature: string;
    at: number;
  } | null>(null);
  // Proactive compaction starts at 85%. The 90%+ safety watchdog retries if
  // context is still at or above 90% with no compaction running. Both wait for
  // an active turn to finish; the next effect run catches it.
  useEffect(() => {
    if (!activeId || !shownWindowLimit) return;
    if (!shouldAutoCompact(contextTokens, shownWindowLimit)) {
      if (autoCompactAttemptRef.current?.conversationId === activeId) {
        autoCompactAttemptRef.current = null;
      }
      return;
    }
    if (running || compacting) return;
    const watchdog = isContextWatchdogTripped(contextTokens, shownWindowLimit);
    const signature = `${rows?.length ?? 0}:${Math.round(contextTokens / 500)}`;
    const prior = autoCompactAttemptRef.current;
    if (prior?.conversationId === activeId && prior.signature === signature) {
      if (!watchdog || Date.now() - prior.at < 15_000) return;
    }
    autoCompactAttemptRef.current = { conversationId: activeId, signature, at: Date.now() };
    const percent = Math.floor((contextTokens / shownWindowLimit) * 100);
    useAppStore.getState().setNotice(
      watchdog
        ? "Context is 90%+ without compaction - starting compaction now"
        : "Context reached 85% - compacting automatically",
      "info",
      `${percent}% of the prompt budget used (~${formatTokens(contextTokens)} tokens).`,
    );
    void compactConversation(activeId);
  }, [activeId, compacting, compactConversation, contextTokens, rows?.length, running, shownWindowLimit]);

  return (
    <div
      className="mx-auto w-full max-w-[1400px] px-6 pb-5"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={dropOnComposer}
      onPaste={onComposerPaste}
    >
      <div
        data-tour="composer-box"
        className="rounded-2xl border border-border shadow-card transition-colors focus-within:border-border-hover"
        style={{
          background: "color-mix(in srgb, var(--color-surface) 66%, transparent)",
          backdropFilter: "blur(16px) saturate(125%)",
          WebkitBackdropFilter: "blur(16px) saturate(125%)",
        }}
      >
        {attached.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2">
            <span className="text-[11px] text-muted">Attached:</span>
            {attached.map((item) => (
              <span
                key={item.path}
                className="inline-flex max-w-[240px] items-center gap-1 rounded-full bg-surface-tertiary px-2 py-0.5 font-mono text-[10px] text-ink-700"
                title={item.path}
              >
                <button type="button" className="min-w-0 truncate" onClick={() => void openDroppedFile(item.path)}>
                  {item.name}
                </button>
                <button
                  type="button"
                  className="text-muted hover:text-ink-900"
                  aria-label={`Remove ${item.name}`}
                  onClick={() => setAttached((list) => list.filter((entry) => entry.path !== item.path))}
                >
                  x
                </button>
              </span>
            ))}
          </div>
        ) : null}
        {references.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2">
            <span className="text-[11px] text-muted">Referencing:</span>
            {references.map((reference, index) => (
              <span
                key={`${reference.path}-${index}`}
                className="rounded-full bg-surface-tertiary px-2 py-0.5 font-mono text-[10px] text-ink-700"
                title={reference.text.slice(0, 400)}
              >
                {reference.path.split(/[\\/]/).pop()} L{reference.fromLine}-{reference.toLine}
              </span>
            ))}
            <button type="button" className="text-[11px] text-muted hover:text-ink-800" onClick={clearReferences}>
              clear
            </button>
          </div>
        ) : null}
        {slashMatches.length > 0 ? (
          <div className="mx-3 mt-2 overflow-hidden rounded-lg border border-border bg-surface shadow-card">
            <div className="border-b border-border px-2.5 py-1 text-[10px] uppercase tracking-wide text-muted">
              Commands
            </div>
            {slashMatches.map((command) => (
              <button
                key={command.name}
                type="button"
                className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-surface-tertiary"
                onClick={() => {
                  if (command.name === "/help") void runSlashCommand("/help");
                  else setDraft(`${command.name} `);
                  inputRef.current?.focus();
                }}
              >
                <span className="font-mono font-semibold text-accent">{command.name}</span>
                <span className="min-w-0 truncate text-[11px] text-muted">{command.description}</span>
              </button>
            ))}
          </div>
        ) : null}
        <textarea
          ref={inputRef}
          rows={1}
          value={draft}
          disabled={disabled}
          data-tour="composer"
          placeholder={
            disabled
              ? disabledReason ?? "Connect to Letta to start"
              : running
                ? "Send a mid-turn message to steer the agent..."
                : "Ask your agent to do something"
          }
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends; Shift+Enter and IME composition insert a newline.
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (canSend) void submit();
          }}
          className="block w-full resize-none bg-transparent px-4 pt-3.5 text-[15px] leading-relaxed text-ink-900 placeholder:text-muted focus:outline-none disabled:cursor-not-allowed"
        />
        <div className="flex items-center gap-1.5 px-2.5 pb-2.5 pt-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button
              type="button"
              className="rounded p-1.5 text-muted transition-colors hover:bg-surface-tertiary hover:text-ink-800"
              title="Attach files to this message"
              aria-label="Attach files"
              onClick={() => void pickAttachments()}
            >
              <FolderIcon className="h-4 w-4" />
            </button>
            <TemplateMenu
              onPick={(text) => {
                setDraft(`${text}${draft}`);
                window.requestAnimationFrame(() => {
                  const input = inputRef.current;
                  if (!input) return;
                  const end = text.length + draft.length;
                  input.focus();
                  input.setSelectionRange(end, end);
                });
              }}
            />
            <ThinkingMenu value={model} models={models} onChange={setModel} apiReasoning={apiReasoning} />
            <PermissionMenu />
            <PresetPicker
              presets={presets}
              active={activePresets}
              onToggle={(preset) => togglePreset(key, preset.name)}
            />
            <button
              type="button"
              onClick={() => {
                const next: SearchMode =
                  searchMode === "auto" ? "always" : searchMode === "always" ? "off" : "auto";
                setSearchMode(next);
                const explanation =
                  next === "off"
                    ? "Search: off - the agent will not search the web for this message."
                    : next === "always"
                      ? "Search: always - the agent will search the web before answering."
                      : "Search: auto - the agent decides when a web search is needed.";
                useAppStore.getState().setNotice(explanation, "info");
              }}
              title="Search mode: Off (never search), Auto (agent decides), Always (search before answering). Deep research lives in Presets."
              className={`chip ${
                searchMode === "off"
                  ? "text-muted-light"
                  : searchMode === "always"
                    ? "bg-accent text-brand-content"
                    : ""
              }`}
            >
              {`Search: ${searchMode}`}
            </button>
            {/* What is shaping this chat, right of the search chip. Each chip is
                removable on its own; the glow is the same breathing accent the
                primary button uses, so an active preset reads as "live". */}
            {activePresets.map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => togglePreset(key, name)}
                title={`${name} is on for this chat. Click to turn it off.`}
                className="chip preset-chip max-w-[180px] gap-1"
              >
                <span className="min-w-0 truncate">{name}</span>
                <span aria-hidden className="shrink-0 text-[10px] opacity-70">
                  ×
                </span>
              </button>
            ))}
          </div>
          {shownWindowLimit ? (
            <ContextRing
              used={contextTokens}
              window={shownWindowLimit}
              ceiling={windowCeiling ?? shownWindowLimit}
              autoWindow={shownAutoWindow}
              fullWindow={effectiveFullWindow}
              reserve={effectiveOutputReserve}
              modelMax={windowCeiling}
              onSetWindow={setContextWindow}
              onCompact={activeId && !running ? () => void runCompact() : undefined}
              compacting={compacting}
              apiContext={apiModel}
            />
          ) : null}
          <ChatSettingsMenu />
          <VoiceMic disabled={disabled} />
          {running && activeId ? (
            <button
              type="button"
              onClick={stop}
              aria-label="Stop"
              title="Stop (End turn)"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ink-900 text-surface hover:opacity-80 transition-opacity"
            >
              <StopIcon className="h-4 w-4" />
            </button>
          ) : null}
          {(!running || !activeId || draft.trim().length > 0 || attached.length > 0) ? (
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!canSend}
              aria-label="Send"
              title={running && activeId ? "Send mid-turn (Enter) ? agent gets it while working" : "Send (Enter)"}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-brand-content transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-30"
            >
              <ArrowUpIcon className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
