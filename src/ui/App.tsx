/*
 * Renderer root.
 *
 * Wires the bridge event stream into the store on mount, shows the app shell
 * (Sidebar, ChatView/MemoryView, FilePane), global dialogs/panels, connection
 * recovery banner, developer-mode Ctrl+Shift+J toggle + red border/watermark
 * overlay, notices, onboarding and optional build watermark.
 */
import { useEffect, useState } from "react";
import { AgentSettingsDialog } from "./components/AgentSettingsDialog";
import { CommandPalette } from "./components/CommandPalette";
import { ConnectionBanner } from "./components/ConnectionBanner";
import { ChatView } from "./components/ChatView";
import { FilePane } from "./components/FilePane";
import { FileViewer } from "./components/FileViewer";
import { AudioToast } from "./components/AudioToast";
import { MemoryView } from "./components/MemoryView";
import { NewAgentDialog } from "./components/NewAgentDialog";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar } from "./components/Sidebar";
import { NoticeStack } from "./components/NoticeStack";
import { CommandConsole } from "./components/CommandConsole";
import { Onboarding } from "./components/Onboarding";
import { useAppStore } from "./store";
import { droppedFilePath } from "./lib/droppedFile";
import { playChime } from "./lib/chime";

/** Plays a chime for each new toast, once per id: the error clip for failures, the load clip otherwise. */
function useNoticeChime(): void {
  // The newest toast is always the last entry: a stack keeps arrival order.
  const latest = useAppStore((state) => state.notices[state.notices.length - 1]);
  const id = latest?.id;
  const kind = latest?.kind;
  const message = latest?.message ?? "";
  useEffect(() => {
    if (id === undefined || kind === undefined || kind === "progress") return;
    if (kind === "error") {
      void playChime("error");
      return;
    }
    if (/\bunloaded\b|stopped - model unloaded/i.test(message)) {
      void playChime("unload");
      return;
    }
    if (/\bloaded\b|strata ready/i.test(message)) {
      void playChime("load");
      return;
    }
    void playChime("notify");
  }, [id, kind, message]);
}
function DreamSendGate() {
  const prompt = useAppStore((state) => state.dreamPrompt);
  const dismissDreamPrompt = useAppStore((state) => state.dismissDreamPrompt);
  const pauseDreamAndSend = useAppStore((state) => state.pauseDreamAndSend);
  const [busy, setBusy] = useState(false);
  if (!prompt) return null;
  return (
    <div className="fixed inset-0 z-[160] flex items-center justify-center bg-black/55 p-4" role="dialog" aria-modal="true" aria-label="Dream is using the local model">
      <div className="w-full max-w-md rounded-xl border border-accent/40 bg-surface p-4 shadow-elevated">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
          <h2 className="text-sm font-semibold text-ink-900">Dream is using the local model/GPU</h2>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-ink-700">
          Dream is reviewing recent conversation and updating memory. This usually takes about a minute and uses the
          GPU/model at full speed. Sending another message now would compete with it and slow both down.
        </p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            className="chip justify-center"
            onClick={() => {
              dismissDreamPrompt();
              useAppStore.getState().setNotice(
                "Message not sent",
                "info",
                "Your draft is still in the composer. Send it after Dream finishes, or pause Dream next time.",
              );
            }}
          >
            Let Dream finish
          </button>
          <button
            type="button"
            className="chip justify-center border-warning/50 bg-warning/10 text-warning disabled:opacity-50"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void pauseDreamAndSend().finally(() => setBusy(false));
            }}
          >
            {busy ? "Pausing Dream..." : "Pause Dream & send now"}
          </button>
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-muted">
          Let Dream finish keeps your text in the composer. Pause stops this Dream pass and lets your message run;
          automatic Dream stays paused until your next turn ends.
        </p>
      </div>
    </div>
  );
}

export default function App() {
  const view = useAppStore((state) => state.view);
  const sidebarHidden = useAppStore((state) => state.sidebarHidden);
  const toggleSidebar = useAppStore((state) => state.toggleSidebar);
  // Keyed by agent so switching agents starts the memory view fresh.
  const agentId = useAppStore((state) => state.agentId);
  const activeId = useAppStore((state) => state.activeId);
  const agents = useAppStore((state) => state.agents);
  const buildLabel = window.bridge?.buildLabel || "";
  const connectionStatus = useAppStore((state) => state.connection?.status);
  const developerMode = useAppStore((state) => state.developerMode);
  const toggleDeveloperMode = useAppStore((state) => state.toggleDeveloperMode);
  useNoticeChime();

  // Ctrl+Shift+J toggles Developer mode (same shortcut as Letta web).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return;
      if (event.key.toLowerCase() !== "j") return;
      event.preventDefault();
      toggleDeveloperMode();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleDeveloperMode]);

  // Replace the main-process splash once the renderer has bootstrapped and the
  // backend connection settled (ready or error); main also has a fallback timer.
  useEffect(() => {
    if (connectionStatus === "ready" || connectionStatus === "error") {
      window.bridge?.rendererReady?.();
    }
  }, [connectionStatus]);

  useEffect(() => {
    const { handleEvent, bootstrap, setNotice } = useAppStore.getState();
    // Subscribe before the first fetch so no state change is missed.
    const unsubscribe = window.bridge.onEvent(handleEvent);
    bootstrap().catch((error: unknown) => {
      setNotice(error instanceof Error ? error.message : String(error), "error");
    });
    return unsubscribe;
  }, []);

  // Keep the phone portal pointed at the same agent and open chat as the desktop.
  useEffect(() => {
    const name = agents.find((item) => item.id === agentId)?.name ?? null;
    void window.bridge?.setPortalContext?.({ agentId: agentId ?? null, conversationId: activeId ?? null, agentName: name });
  }, [agentId, activeId, agents]);

  return (
    <div
      className={`flex h-screen overflow-hidden bg-surface text-ink-900 ${developerMode ? "dev-mode" : ""}`}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        const file = event.dataTransfer.files[0];
        if (!file) return;
        event.preventDefault();
        // The composer stops propagation, so anything reaching here means
        // "just show me the file". It also joins this chat's media list.
        const path = droppedFilePath(file);
        if (!path) return;
        const { openDroppedFile, addMedia, activeId } = useAppStore.getState();
        void openDroppedFile(path);
        if (activeId) void addMedia(activeId, path);
      }}
    >
      {!sidebarHidden ? <Sidebar /> : null}
      <button
        type="button"
        onClick={toggleSidebar}
        title={sidebarHidden ? "Show chat list" : "Hide chat list"}
        aria-label={sidebarHidden ? "Show chat list" : "Hide chat list"}
        className="fixed top-1/2 z-20 flex -translate-y-1/2 items-center justify-center rounded-r-lg border border-l-0 border-border bg-surface-secondary/95 px-1.5 py-4 text-muted shadow-card transition-colors hover:text-accent"
        style={{ left: sidebarHidden ? 0 : 272 }}
      >
        <span className="font-mono text-sm leading-none">{sidebarHidden ? "\u203a" : "\u2039"}</span>
      </button>
      <div key={`${view}-${agentId ?? "none"}`} className="ui-view-fade flex min-w-0 flex-1">
        {view === "memory" ? <MemoryView key={agentId} /> : <ChatView />}
        <FilePane />
      </div>
      <ConnectionBanner />
      <SettingsDialog />
      <NewAgentDialog />
      <AgentSettingsDialog />
      <CommandPalette />
      <FileViewer />
      <AudioToast />
      <NoticeStack />
      <CommandConsole />
      <DreamSendGate />
      {developerMode ? (
        <button
          type="button"
          data-dev-ignore="true"
          className="fixed bottom-3 left-3 z-[150] rounded-md border border-border bg-surface-secondary/95 px-2.5 py-1.5 text-[11px] font-medium text-ink-700 shadow-soft backdrop-blur hover:border-accent/50 hover:text-accent"
          title="Relaunch the app cleanly"
          onClick={() => {
            void window.bridge.cleanRestart();
          }}
        >
          Clean restart
        </button>
      ) : null}
      <Onboarding />
      {developerMode ? (
        <div
          aria-hidden="true"
          data-dev-ignore="true"
          className="pointer-events-none fixed inset-0 z-[140] flex select-none items-center justify-center overflow-hidden"
        >
          {/* Soft red inner glow only; no hard border line. */}
          <div className="absolute inset-0 shadow-[inset_0_0_36px_rgba(255,40,40,0.30),inset_0_0_90px_rgba(255,25,25,0.15)]" />
          {/* Full-window watermark: never pushed by the code pane. */}
          <span
            className="rotate-[-8deg] whitespace-nowrap text-[12vw] font-black uppercase tracking-[0.16em]"
            style={{ color: "rgba(255, 70, 70, 0.05)" }}
          >
            Dev Mode
          </span>
        </div>
      ) : null}
      {buildLabel ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[100] flex select-none items-center justify-center overflow-hidden"
        >
          <span className="rotate-[-24deg] whitespace-nowrap text-[7.5vw] font-black uppercase tracking-[0.14em] text-ink-900 opacity-[0.055]">
            {buildLabel}
          </span>
          <span className="absolute right-3 top-1 rounded bg-warning/15 px-1.5 py-0.5 text-[8px] font-semibold uppercase tracking-wider text-warning">
            {buildLabel}
          </span>
        </div>
      ) : null}
    </div>
  );
}
