/* Temporary in-app console for hidden commands: transparent, left-center, latest 15 lines, fades after 5s. */
import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { useDesignPreview } from "../lib/designPreview";
import { CloseIcon, Spinner } from "./icons";
import type { ChatToolRow } from "../types";

const SAMPLE_LINES = Array.from({ length: 18 }, (_, index) => `[build] step ${index + 1}/18 - compiling module ${index + 1}`).concat(
  "[build] bundle written",
  "Command completed in 4.2s",
);

type ConsoleView = {
  key: string;
  label: string;
  command: string;
  output: string;
  running: boolean;
  error?: boolean;
};

function commandText(input: Record<string, unknown>): string {
  const raw = input.command ?? input.cmd ?? input.script ?? input.input ?? JSON.stringify(input);
  return String(raw ?? "").trim();
}

export function CommandConsole() {
  const activeId = useAppStore((state) => state.activeId);
  const chat = useAppStore((state) => (state.activeId ? state.chats[state.activeId] : undefined));
  const backgroundConsole = useAppStore((state) => state.commandConsole);
  const showConsole = useAppStore((state) => state.settings?.showCommandConsole ?? false);
  const previewConsole = useDesignPreview((state) => state.commandConsole);
  const [view, setView] = useState<ConsoleView | null>(null);
  const [fading, setFading] = useState(false);
  const [dismissedKey, setDismissedKey] = useState("");
  const fadeTimerRef = useRef<number | undefined>(undefined);
  const removeTimerRef = useRef<number | undefined>(undefined);

  const toolRows = (chat?.rows ?? []).filter(
    (row): row is ChatToolRow =>
      row.kind === "tool_call" && /^(bash|exec_command|shell|powershell)$/i.test(row.toolName),
  );
  const lastTool = toolRows[toolRows.length - 1];

  const clearTimers = () => {
    window.clearTimeout(fadeTimerRef.current);
    window.clearTimeout(removeTimerRef.current);
  };

  const scheduleFade = (key: string) => {
    clearTimers();
    setFading(false);
    fadeTimerRef.current = window.setTimeout(() => {
      setFading(true);
      removeTimerRef.current = window.setTimeout(() => {
        setView((current) => (current?.key === key ? null : current));
        setFading(false);
        if (key.startsWith("strata-")) useAppStore.setState({ commandConsole: null });
      }, 550);
    }, 5_000);
  };

  // Debug preview: a 20-line sample that follows the real 5s fade behavior.
  useEffect(() => {
    clearTimers();
    if (!previewConsole) return;
    setFading(false);
    setView({
      key: "preview-console",
      label: "Command preview",
      command: "npm run build -- --mode preview",
      output: SAMPLE_LINES.join("\n"),
      running: false,
    });
    scheduleFade("preview-console");
    return () => clearTimers();
  }, [previewConsole]);

  // Output of hidden background commands (e.g. Strata launcher / engine load).
  useEffect(() => {
    if (!showConsole || previewConsole || !backgroundConsole || backgroundConsole.id === dismissedKey) return;
    setFading(false);
    setView({
      key: backgroundConsole.id,
      label: backgroundConsole.label,
      command: backgroundConsole.command,
      output: backgroundConsole.text,
      running: backgroundConsole.running,
      error: backgroundConsole.error,
    });
    if (backgroundConsole.running) clearTimers();
    else scheduleFade(backgroundConsole.id);
    return () => clearTimers();
  }, [backgroundConsole, dismissedKey, previewConsole, showConsole]);

  // Shell tool commands from the active chat.
  useEffect(() => {
    if (!showConsole || previewConsole || backgroundConsole || !activeId || !lastTool || lastTool.key === dismissedKey) return;
    const running = !lastTool.result || lastTool.status === "streaming";
    setFading(false);
    setView({
      key: lastTool.key,
      label: lastTool.toolName,
      command: commandText(lastTool.toolInput),
      output: String(lastTool.result?.content ?? (running ? "Running..." : "")),
      running,
      error: lastTool.result?.isError,
    });
    if (running) clearTimers();
    else scheduleFade(lastTool.key);
    return () => clearTimers();
  }, [activeId, backgroundConsole, dismissedKey, lastTool, previewConsole, showConsole]);

  // Turning the setting off clears any console already on screen.
  useEffect(() => {
    if (showConsole || previewConsole) return;
    clearTimers();
    setView(null);
  }, [showConsole, previewConsole]);

  useEffect(() => () => clearTimers(), []);

  if (!view || (!showConsole && !previewConsole)) return null;
  const allLines = view.output.replace(/\r/g, "").split("\n");
  while (allLines.length > 0 && allLines[allLines.length - 1] === "") allLines.pop();
  const hiddenCount = Math.max(0, allLines.length - 15);
  const visibleLines = allLines.slice(-15);

  return (
    <div
      data-preview-console="true"
      className={`pointer-events-none fixed left-4 top-1/2 z-[95] w-[min(460px,42vw)] -translate-y-1/2 font-mono text-[11px] leading-relaxed transition-opacity duration-500 ${
        fading ? "opacity-0" : "opacity-100"
      }`}
      style={{ textShadow: "0 1px 3px rgba(0,0,0,0.98), 0 0 8px rgba(0,0,0,0.9)" }}
    >
      <div className="mb-1 flex items-center gap-2 text-[#b9f5e6]">
        <span className={`h-2 w-2 rounded-full ${view.running ? "bg-warning" : view.error ? "bg-error" : "bg-success"}`} />
        <span className="font-semibold tracking-wide">{view.label}</span>
        {view.running ? <Spinner className="h-3 w-3 text-warning" /> : null}
        <span className="text-[10px] text-muted">{view.running ? "running" : "hiding in 5s"}</span>
        <button
          type="button"
          aria-label="Dismiss command console"
          className="pointer-events-auto ml-1 rounded p-0.5 text-muted hover:text-white"
          onClick={() => {
            clearTimers();
            if (!previewConsole) setDismissedKey(view.key);
            if (view.key.startsWith("strata-")) useAppStore.setState({ commandConsole: null });
            setView(null);
          }}
        >
          <CloseIcon className="h-3 w-3" />
        </button>
      </div>
      <div className="text-[#9af5dc]">&gt; {view.command}</div>
      {hiddenCount > 0 ? (
        <div className="text-[10px] text-muted">... {hiddenCount} earlier line{hiddenCount === 1 ? "" : "s"} hidden - showing latest 15</div>
      ) : null}
      <div className={view.error ? "text-error" : "text-[#d7e5e2]"}>
        {visibleLines.map((line, index) => (
          <div key={index} className="whitespace-pre-wrap break-words">{line || " "}</div>
        ))}
      </div>
    </div>
  );
}
