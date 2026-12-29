/*
 * The main chat screen.
 *
 * Lays out a full-width locked header (title, chat id, notes, tasks, tool
 * history, hardware/appearance controls and developer buttons) above a row of
 * the transcript + composer column and optional NotesPane. Owns transcript
 * grouping, scroll/follow behavior, context ring/turn progress, composer dock
 * and header popovers. Header height is h-12 everywhere (FilePane matches it).
 * Agent name above assistant messages comes from Transcript.tsx, passed here.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { EMPTY_CHAT, NEW_CHAT, selectCwd, selectModel, useAppStore } from "../store";
import { describeToolCallParts, formatDuration } from "../lib/format";
import { copyText } from "../lib/clipboard";
import type { ApprovalRequest, ChatRow, ChatToolRow } from "../types";
import { AppearanceBar } from "./AppearanceBar";
import { ApprovalPanel } from "./ApprovalPanel";
import { ArtifactsPanel } from "./ArtifactsPanel";
import { Composer, FolderMenu } from "./Composer";
import { DeveloperInspector } from "./DeveloperInspector";
import { ModelPicker } from "./ModelPicker";
import { NotesPane } from "./NotesPane";
import { DebugNoticeButton } from "./DebugNoticeButton";
import { TranscriptRow } from "./Transcript";
import { SupervisorBar } from "./SupervisorBar";
import { PerformanceBanner } from "./PerformanceBanner";
import { useDesignPreview } from "../lib/designPreview";
import { ArrowDownIcon, CloseIcon, Spinner } from "./icons";

const FOLLOW_THRESHOLD = 80;
const HISTORY_STEP = 500;

/** Seconds a turn has been running, so a long wait shows progress instead of a guess. */
function useElapsed(startedAt: number | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [running]);
  return startedAt && running ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0;
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center px-6 text-center">
      {children}
    </div>
  );
}

/** What fills the transcript area when there is no conversation to show. */
function SetupSteps({
  provider,
  agent,
  model,
}: {
  provider: boolean;
  agent: boolean;
  model: boolean;
}) {
  const rows: Array<[boolean, string]> = [
    [provider, "Model provider connected"],
    [agent, "Agent installed on this computer"],
    [model, "Model selected"],
  ];
  return (
    <ol className="mt-4 grid w-full max-w-sm gap-1 rounded-xl border border-border bg-surface-secondary p-3 text-left text-[11px]">
      {rows.map(([done, label]) => (
        <li key={label} className="flex items-center gap-2">
          <span
            className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border text-[9px] ${
              done ? "border-success/50 bg-success/15 text-success" : "border-border text-muted"
            }`}
            aria-hidden="true"
          >
            {done ? "\u2713" : "\u00b7"}
          </span>
          <span className={done ? "text-ink-800" : "text-muted"}>{label}</span>
        </li>
      ))}
    </ol>
  );
}

function Placeholder() {
  const connection = useAppStore((state) => state.connection);
  const agentsLoaded = useAppStore((state) => state.agentsLoaded);
  const agent = useAppStore(
    (state) =>
      state.agents.find((item) => item.id === state.agentId) ??
      state.subagents.find((item) => item.id === state.agentId),
  );
  const reconnect = useAppStore((state) => state.reconnect);
  const openSettings = useAppStore((state) => state.openSettings);
  const setNewAgentOpen = useAppStore((state) => state.setNewAgentOpen);
  const createAgent = useAppStore((state) => state.createAgent);
  const activeIdForModel = useAppStore((state) => state.activeId);
  const model = useAppStore((state) => selectModel(state, activeIdForModel ?? NEW_CHAT));
  // Known to have no provider connected (not merely still loading).
  const needsProvider = useAppStore(
    (state) =>
      state.providers !== null &&
      !state.providers.some((provider) => provider.connections.length > 0),
  );

  if (connection?.status === "error") {
    return (
      <Centered>
        <h2 className="text-lg font-semibold text-ink-900">Can't connect to Letta</h2>
        <p className="mt-2 max-w-md break-words text-sm text-muted">{connection.error}</p>
        <div className="mt-5 flex gap-2">
          <button type="button" className="button-primary" onClick={reconnect}>
            Try again
          </button>
          <button type="button" className="button-secondary" onClick={() => openSettings("connection")}>
            Open Settings
          </button>
        </div>
      </Centered>
    );
  }

  if (connection?.status !== "ready" || !agentsLoaded) {
    return (
      <Centered>
        <Spinner className="h-5 w-5 text-muted" />
        <p className="mt-3 text-sm text-muted">Starting Letta</p>
      </Centered>
    );
  }

  if (needsProvider) {
    return (
      <Centered>
        <h2 className="text-lg font-semibold text-ink-900">Connect a model provider</h2>
        <p className="mt-2 max-w-sm text-sm text-muted">
          Agents on this computer need a model to think with. Add an API key, or point to a local
          server such as Ollama or LM Studio.
        </p>
        <SetupSteps provider={false} agent={Boolean(agent)} model={Boolean(model)} />
        <button
          type="button"
          className="button-primary mt-5"
          onClick={() => openSettings("providers")}
        >
          Connect a provider
        </button>
      </Centered>
    );
  }

  if (!agent) {
    return (
      <Centered>
        <h2 className="text-lg font-semibold text-ink-900">Create your first agent</h2>
        <p className="mt-2 max-w-sm text-sm text-muted">
          An agent remembers what it learns across every chat, and works in the folders you point
          it at.
        </p>
        <SetupSteps provider={true} agent={false} model={Boolean(model)} />
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            className="button-primary"
            onClick={() => void createAgent({ name: "Tutor", personality: "tutorial" })}
          >
            Use Letta's tour agent
          </button>
          <button type="button" className="button-secondary" onClick={() => setNewAgentOpen(true, "create")}>
            Create blank agent
          </button>
          <button type="button" className="button-secondary" onClick={() => setNewAgentOpen(true, "import")}>
            Install existing agent
          </button>
        </div>
      </Centered>
    );
  }

  if (!model) {
    return (
      <Centered>
        <h2 className="text-lg font-semibold text-ink-900">Choose a model</h2>
        <p className="mt-2 max-w-sm text-sm text-muted">
          Pick a local model in the Cookbook, or connect an API model in Providers. You can switch
          models at any time from the chip below the composer.
        </p>
        <SetupSteps provider={true} agent={true} model={false} />
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            className="button-primary"
            onClick={() => window.dispatchEvent(new Event("oss-ui-open-model-picker"))}
          >
            Open Cookbook
          </button>
          <button type="button" className="button-secondary" onClick={() => openSettings("providers")}>
            Providers
          </button>
        </div>
      </Centered>
    );
  }

  return (
    <Centered>
      <h2 className="text-xl font-semibold text-ink-900">What should {agent.name} work on?</h2>
      <p className="mt-2 max-w-sm text-sm text-muted">
        Pick a folder below, then describe the task. The agent can read and edit files and run
        commands there.
      </p>
    </Centered>
  );
}

function inspectText(row: ChatRow): string {
  if (row.kind === "tool_call") {
    return JSON.stringify(
      {
        kind: row.kind,
        toolName: row.toolName,
        toolCallId: row.toolCallId,
        status: row.status,
        input: row.toolInput,
        result: row.result ?? null,
      },
      null,
      2,
    );
  }
  if (row.kind === "compaction") {
    return JSON.stringify({ kind: row.kind, summary: row.summary, stats: row.stats ?? null }, null, 2);
  }
  if (row.kind === "user") {
    return [
      `presets: ${row.presets?.length ? row.presets.join(", ") : "(none)"}`,
      "",
      row.raw ?? row.text,
    ].join("\n");
  }
  return row.raw ?? row.text;
}

/** Recover approximate token/duration stats for older turns from transcript rows. */
function recoverGroupStats(agents: ChatRow[]): { tokens: number; seconds: number } {
  let chars = 0;
  let minAt = Number.POSITIVE_INFINITY;
  let maxAt = 0;
  for (const row of agents) {
    if (row.kind === "tool_call") {
      chars += row.toolName.length + JSON.stringify(row.toolInput).length + (row.result?.content.length ?? 0);
    } else if (row.kind !== "compaction") {
      chars += row.text.length;
    }
    if ("at" in row && typeof row.at === "number" && row.at > 0) {
      minAt = Math.min(minAt, row.at);
      maxAt = Math.max(maxAt, row.at);
    }
  }
  const seconds = Number.isFinite(minAt) && maxAt > minAt ? Math.round(((maxAt - minAt) / 1000) * 10) / 10 : 0;
  return { tokens: Math.ceil(chars / 4), seconds };
}

type SubagentReplyNotice = {
  key: string;
  taskId: string;
  status: string;
  summary: string;
  agentId: string | null;
};

/** Task subagent completion notices arrive as hidden user rows; turn each into
 * a clickable reply card instead of swallowing them. */
type SubagentReplyRow = SubagentReplyNotice & { rowIndex: number };

function parseSubagentReplies(rows: ChatRow[]): SubagentReplyRow[] {
  const taskAgents = new Map<string, string>();
  for (const row of rows) {
    if (row.kind !== "tool_call") continue;
    const content = row.result?.content ?? "";
    if (!content.includes("Task running in background")) continue;
    const re = /Task running in background with task ID:\s*(task_\d+)[\s\S]*?Agent ID:\s*(agent-[\w-]+)/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(content))) {
      if (match[1] && match[2]) taskAgents.set(match[1], match[2]);
    }
  }
  const notices: SubagentReplyRow[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row || row.kind !== "user") continue;
    const text = row.text;
    if (!/^\s*<task-notification>/i.test(text)) continue;
    const taskId = /<task-id>\s*([^<]+?)\s*<\/task-id>/i.exec(text)?.[1]?.trim() ?? "";
    const status = /<status>\s*([^<]+?)\s*<\/status>/i.exec(text)?.[1]?.trim() ?? "completed";
    const summary =
      /<summary>\s*([\s\S]*?)\s*<\/summary>/i.exec(text)?.[1]?.replace(/\s+/g, " ").trim() ??
      "Sub-agent task completed";
    const agentId = /(?:^|\s)agent_id=([\w-]+)/i.exec(text)?.[1] ?? taskAgents.get(taskId) ?? null;
    notices.push({ key: `${row.key}:${taskId}`, taskId, status, summary, agentId, rowIndex });
  }
  return notices;
}

function groupChangeTotals(rows: ChatRow[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind !== "tool_call") continue;
    const parts = describeToolCallParts(row.toolName, row.toolInput, row.result?.content);
    added += parts.added;
    removed += parts.removed;
  }
  return { added, removed };
}

const PREVIEW_APPROVAL: ApprovalRequest = {
  requestId: "preview-approval",
  toolCallId: "preview-tool-call",
  toolName: "exec_command",
  input: { command: "npm run build", description: "Design preview approval prompt" },
  suggestions: [],
};

const PREVIEW_SUBAGENT_REPLIES: SubagentReplyRow[] = [
  {
    key: "preview:reply:1",
    taskId: "task_preview_1",
    status: "completed",
    summary: 'Agent "Redesign player ship model" completed',
    agentId: "preview-agent-1",
    rowIndex: 0,
  },
  {
    key: "preview:reply:2",
    taskId: "task_preview_2",
    status: "completed",
    summary: 'Agent "Redesign enemy ship models" completed',
    agentId: "preview-agent-2",
    rowIndex: 0,
  },
];

const PREVIEW_DREAM = { id: "preview-dream", name: "Neo" };

export function ChatView() {
  const activeId = useAppStore((state) => state.activeId);
  const [chatDisplay, setChatDisplay] = useState(() => {
    try {
      const show = JSON.parse(localStorage.getItem("oss-ui.chat.show") || "{}") as Record<string, boolean>;
      return {
        reasoning: show.reasoning !== false,
        token_usage: show.token_usage !== false,
        compactions: show.compactions !== false,
        textSize: localStorage.getItem("oss-ui.chat.textSize") || "medium",
      };
    } catch {
      return { reasoning: true, token_usage: true, compactions: true, textSize: "medium" };
    }
  });
  useEffect(() => {
    const onDisplay = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | { reasoning?: boolean; token_usage?: boolean; compactions?: boolean; textSize?: string }
        | undefined;
      if (!detail) return;
      setChatDisplay((current) => ({
        reasoning: detail.reasoning ?? current.reasoning,
        token_usage: detail.token_usage ?? current.token_usage,
        compactions: detail.compactions ?? current.compactions,
        textSize: detail.textSize ?? current.textSize,
      }));
    };
    window.addEventListener("oss-ui-chat-display", onDisplay);
    return () => window.removeEventListener("oss-ui-chat-display", onDisplay);
  }, []);
  const agent = useAppStore(
    (state) =>
      state.agents.find((item) => item.id === state.agentId) ??
      state.subagents.find((item) => item.id === state.agentId),
  );
  const isSubagent = Boolean(agent?.subagent);
  const [reflectionRunning, setReflectionRunning] = useState(false);
  const subagents = useAppStore((state) => state.subagents);
  const notesOpen = useAppStore((state) => (activeId ? (state.notesOpen[activeId] ?? false) : false));
  const developerMode = useAppStore((state) => state.developerMode);
  const toggleNotes = useAppStore((state) => state.toggleNotes);
  // Keep notes with the chat they belong to: open the panel's text on demand.
  const loadNotes = useAppStore((state) => state.loadNotes);
  useEffect(() => {
    if (activeId && notesOpen) void loadNotes(activeId);
  }, [activeId, notesOpen, loadNotes]);
  const chat = useAppStore((state) => (activeId ? state.chats[activeId] : undefined)) ?? EMPTY_CHAT;
  const pendingFirstMessage = useAppStore((state) => state.pendingFirstMessage);
  const title = useAppStore(
    (state) => state.conversations.find((item) => item.id === activeId)?.title,
  );
  const ready = useAppStore(
    (state) =>
      state.connection?.status === "ready" &&
      state.agentId !== null &&
      Boolean(selectModel(state, state.activeId ?? NEW_CHAT)),
  );
  const cwd = useAppStore((state) => selectCwd(state, activeId ?? NEW_CHAT));
  const loadHistory = useAppStore((state) => state.loadHistory);
  const syncHistory = useAppStore((state) => state.syncHistory);
  const respondApproval = useAppStore((state) => state.respondApproval);
  const model = useAppStore((state) => selectModel(state, activeId ?? NEW_CHAT));
  const models = useAppStore((state) => state.models);
  const setModel = useAppStore((state) => state.setModel);
  const [showTasks, setShowTasks] = useState(false);
  const [dismissedReplies, setDismissedReplies] = useState<Set<string>>(() => new Set());
  const [inspectMenu, setInspectMenu] = useState<{ row: ChatRow; x: number; y: number } | null>(null);
  const [inspected, setInspected] = useState<ChatRow | null>(null);

  // The app's own web search has no backend tool call to render, so it is shown
  // as the tool row it is: what was searched, and whether it found anything.
  const webSearch = useAppStore((state) => state.webSearch);
  const searchRow = useMemo<ChatToolRow | null>(
    () =>
      webSearch
        ? {
            kind: "tool_call",
            key: `web-search:${webSearch.query}`,
            toolCallId: `web-search:${webSearch.query}`,
            toolName: "web_search",
            toolInput: { query: webSearch.query },
            status: webSearch.done ? "complete" : "streaming",
            ...(webSearch.done
              ? {
                  result: {
                    content: webSearch.sources.length
                      ? `${webSearch.sources.length} source(s): ${webSearch.sources.join(", ")}`
                      : "No web results.",
                    isError: webSearch.sources.length === 0,
                  },
                }
              : {}),
          }
        : null,
    [webSearch],
  );
  const rows: ChatRow[] = useMemo(
    () =>
      activeId
        ? chat.rows
        : [...(pendingFirstMessage ? [pendingFirstMessage] : []), ...(searchRow ? [searchRow] : [])],
    [activeId, chat.rows, pendingFirstMessage, searchRow],
  );
  // Harness task notifications arrive as user-role messages. The model needs
  // them, but they are not something the user typed, so never draw them.
  const visibleRows = useMemo(
    () =>
      rows.filter((row) => {
        if (row.kind === "user" && /^\s*(?:<task-notification>|<skill_content)/i.test(row.text)) return false;
        if (row.kind === "reasoning" && !chatDisplay.reasoning) return false;
        if (row.kind === "compaction" && !chatDisplay.compactions) return false;
        return true;
      }),
    [rows, chatDisplay.reasoning, chatDisplay.compactions],
  );
  // Group each agent turn (all rows after a user message until the next one)
  // so one continuous spline rail, origin diamond, and terminal stats line up.
  const turnGroups = useMemo(() => {
    const groups: Array<{ key: string; user?: ChatRow; agents?: ChatRow[] }> = [];
    let agents: ChatRow[] = [];
    const flush = () => {
      if (agents.length > 0) {
        groups.push({ key: `turn:${agents[0]?.key ?? groups.length}`, agents });
        agents = [];
      }
    };
    for (const row of visibleRows) {
      // Supervisor auto-continuations are not a new user turn: keep them on
      // the same spline/turn group so the run's elapsed time and change totals
      // stay merged with no artificial seam.
      if (row.kind === "user" && !row.supervisorAuto) {
        flush();
        groups.push({ key: row.key, user: row });
      } else {
        agents.push(row);
      }
    }
    flush();
    return groups;
  }, [visibleRows]);

  const running = activeId ? chat.running : pendingFirstMessage !== null;
  const liveReflectionRunning = agent?.subagentType === "reflection" && reflectionRunning;
  // Background subagent turns run in their own local session; runtime infers
  // running from their transcript, and we poll that transcript while active.
  const liveSubagentRunning = Boolean(isSubagent && agent?.subagentStatus === "running");
  const displayRunning = running || liveReflectionRunning || liveSubagentRunning;
  const preview = useDesignPreview();
  const showRunning =
    displayRunning || preview.running || preview.warmup || preview.preloading;
  const liveChanges = groupChangeTotals(turnGroups[turnGroups.length - 1]?.agents ?? []);
  // Tasks the agent made this conversation: TaskCreate/TaskUpdate (Claude
  // toolset) or UpdatePlan (Codex/Letta toolsets, which local models use).
  const tasks = useMemo(() => {
    const byId = new Map<string, { id: string; subject: string; status: string }>();
    for (const row of chat.rows) {
      if (row.kind !== "tool_call") continue;
      const input = row.toolInput ?? {};
      if (row.toolName === "UpdatePlan") {
        const plan = Array.isArray(input.plan) ? input.plan : [];
        byId.clear();
        plan.forEach((raw, index) => {
          if (!raw || typeof raw !== "object") return;
          const item = raw as Record<string, unknown>;
          const subject = String(item.step ?? item.subject ?? "Untitled task");
          const status = String(item.status ?? "pending");
          byId.set(`plan-${index}`, { id: `plan-${index}`, subject, status });
        });
        continue;
      }
      if (row.toolName === "TaskCreate") {
        const assigned = row.result?.content.match(/task_\d+/)?.[0];
        const id = assigned ?? row.toolCallId;
        byId.set(id, { id, subject: String(input.subject ?? "Untitled task"), status: "pending" });
        if (assigned && assigned !== row.toolCallId) {
          const early = byId.get(row.toolCallId);
          if (early) byId.delete(row.toolCallId);
        }
      } else if (row.toolName === "TaskUpdate") {
        const id = String(input.taskId ?? "");
        if (!id) continue;
        const existing = byId.get(id);
        if (String(input.status ?? "") === "deleted") {
          byId.delete(id);
          continue;
        }
        byId.set(id, {
          id,
          subject: existing?.subject ?? String(input.subject ?? id),
          status: input.status ? String(input.status) : (existing?.status ?? "pending"),
        });
      }
    }
    return [...byId.values()];
  }, [chat.rows]);
  const activity = liveReflectionRunning
    ? "Dream is reviewing memory and using the local model/GPU..."
    : activeId
      ? chat.activity
      : pendingFirstMessage
        ? "Starting"
        : null;
  const approval = activeId ? chat.approvals[0] : undefined;
  const loadingFirstPage = Boolean(activeId) && !chat.loaded;
  const showPlaceholder = rows.length === 0 && !loadingFirstPage && !chat.error;

  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const [dockHeight, setDockHeight] = useState(160);
  const runningGroupRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const update = () => {
      const height = el.getBoundingClientRect().height;
      if (height > 0) setDockHeight(Math.round(height));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);
  // Place the active beam from the previous row icon down to the latest one.
  useEffect(() => {
    if (!displayRunning) return;
    const group = runningGroupRef.current;
    if (!group) return;
    const compute = () => {
      const rows = Array.from(group.querySelectorAll<HTMLElement>("[data-spline-row]"));
      if (rows.length === 0) return;
      const last = rows[rows.length - 1];
      const previous = rows.length > 1 ? rows[rows.length - 2] : null;
      const top = previous ? previous.offsetTop + 10 : 8;
      const bottom = (last ? last.offsetTop : top) + 10;
      group.style.setProperty("--beam-top", `${top}px`);
      group.style.setProperty("--beam-height", `${Math.max(8, bottom - top)}px`);
    };
    compute();
    const observer = new ResizeObserver(compute);
    observer.observe(group);
    return () => observer.disconnect();
  }, [displayRunning, rows, activeId]);

  const contentRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(true);
  const heightBeforeLoadRef = useRef<number | null>(null);
  const [following, setFollowing] = useState(true);

  const scrollToBottom = useCallback(() => {
    const container = scrollRef.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, []);

  const follow = useCallback(() => {
    followingRef.current = true;
    setFollowing(true);
    scrollToBottom();
  }, [scrollToBottom]);

  // Keep the newest output in view while the reader is at the bottom.
  // The viewport is watched too: it shrinks when an approval prompt appears.
  useEffect(() => {
    const content = contentRef.current;
    const container = scrollRef.current;
    if (!content || !container) return;
    const observer = new ResizeObserver(() => {
      if (followingRef.current) scrollToBottom();
    });
    observer.observe(content);
    observer.observe(container);
    return () => observer.disconnect();
  }, [scrollToBottom, showPlaceholder]);

  // A safety net for the observer: rows changing means new text arrived.
  useLayoutEffect(() => {
    if (followingRef.current) scrollToBottom();
  }, [rows, scrollToBottom]);

  // Switching chats or starting a turn returns to the latest message. The
  // scroll event this causes brings the `following` state back in line.
  useLayoutEffect(() => {
    followingRef.current = true;
    scrollToBottom();
  }, [activeId, running, scrollToBottom]);

  // Loading earlier messages must not move what the reader is looking at.
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container || heightBeforeLoadRef.current === null || chat.loading) return;
    container.scrollTop += container.scrollHeight - heightBeforeLoadRef.current;
    heightBeforeLoadRef.current = null;
  }, [chat.rows, chat.loading]);

  const elapsed = useElapsed(chat.startedAt, running);
  const turnHasOutput = useMemo(() => {
    const rows = chat.rows;
    let lastUser = -1;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const row = rows[index];
      if (row?.kind === "user" && !row.midTurn) {
        lastUser = index;
        break;
      }
    }
    const candidates = lastUser >= 0 ? rows.slice(lastUser + 1) : rows;
    return candidates.some((row) => row.kind !== "user" && row.kind !== "compaction");
  }, [chat.rows]);
  const warmupHint = (running && !turnHasOutput && elapsed >= 10) || preview.warmup;
  // When the user scrolls up, keep the latest completed turn's end marker and
  // totals docked above the composer instead of losing them above the viewport.
  const stickyTurn = useMemo(() => {
    if (turnGroups.length === 0) return null;
    let index = turnGroups.length - 1;
    if (running && index >= 0) index -= 1;
    while (index >= 0 && !(turnGroups[index]?.agents?.length)) index -= 1;
    if (index < 0) return null;
    const group = turnGroups[index]!;
    const agents = group.agents ?? [];
    const isLast = index === turnGroups.length - 1;
    const mergedRun = agents.some((row) => row.kind === "user" && row.supervisorAuto);
    const recovered = recoverGroupStats(agents);
    const stats =
      mergedRun && recovered
        ? recovered
        : isLast && chat.lastTurn
          ? chat.lastTurn
          : recovered.tokens > 0
            ? recovered
            : null;
    const changes = groupChangeTotals(agents);
    if (
      (!stats || (!stats.tokens && !stats.seconds)) &&
      changes.added === 0 &&
      changes.removed === 0
    ) {
      return null;
    }
    return { stats, changes, cancelled: isLast && Boolean(chat.lastTurnCancelled) };
  }, [turnGroups, running, chat.lastTurn, chat.lastTurnCancelled]);
  const subagentReplies = useMemo(() => {
    if (preview.subagentReplies) {
      return PREVIEW_SUBAGENT_REPLIES.filter((reply) => !dismissedReplies.has(reply.key));
    }
    if (isSubagent || running) return [];
    const parsed = parseSubagentReplies(chat.rows);
    return parsed
      .filter((reply) => Boolean(reply.agentId) && subagents.some((agent) => agent.id === reply.agentId))
      .filter((reply) => !dismissedReplies.has(reply.key))
      .slice(-3);
  }, [chat.rows, dismissedReplies, isSubagent, preview.subagentReplies, running, subagents]);
  const runningSubagents = useMemo(
    () =>
      isSubagent
        ? []
        : subagents.filter(
            (item) => item.subagentType !== "reflection" && item.subagentStatus === "running",
          ),
    [isSubagent, subagents],
  );
  const openSubagentReply = async (agentId: string | null) => {
    if (!agentId) return;
    const parentId = isSubagent ? (agent?.parentAgentId ?? null) : (agent?.id ?? null);
    if (parentId) await refreshSubagents(parentId);
    await selectAgent(agentId, { persist: false });
  };

  // Notify when a background subagent finishes, even if the parent keeps going.
  const previousRunningSubagentsRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (isSubagent) return;
    const current = new Map(runningSubagents.map((item) => [item.id, item.name]));
    for (const [id, name] of previousRunningSubagentsRef.current) {
      if (!current.has(id)) {
        useAppStore
          .getState()
          .setNotice(`${name} finished`, "done", "Open its transcript from the Sub-agents menu.");
      }
    }
    previousRunningSubagentsRef.current = current;
  }, [runningSubagents, isSubagent]);

  const activeReflection = isSubagent
    ? null
    : (subagents.find(
        (item) => item.subagentType === "reflection" && item.subagentStatus === "running",
      ) ?? null);
  const viewingReflectionRunning = agent?.subagentType === "reflection" && reflectionRunning;
  const dreamReflection = preview.dream
    ? PREVIEW_DREAM
    : activeReflection ?? (viewingReflectionRunning && agent ? { id: agent.id, name: agent.name } : null);

  useEffect(() => {
    if (agent?.subagentType !== "reflection") {
      setReflectionRunning(false);
      return;
    }
    const match = subagents.find((item) => item.id === agent.id);
    setReflectionRunning(match?.subagentStatus === "running");
  }, [agent?.id, agent?.subagentType, subagents]);

  useEffect(() => {
    const parentId = agent?.parentAgentId ?? (!isSubagent ? agent?.id : null);
    if (!parentId) return;
    void useAppStore.getState().refreshSubagents(parentId);
    const timer = window.setInterval(
      () => void useAppStore.getState().refreshSubagents(parentId),
      1_000,
    );
    return () => window.clearInterval(timer);
  }, [agent?.id, agent?.parentAgentId, isSubagent]);

  const previousDreamNoticeRef = useRef<string | null>(null);
  useEffect(() => {
    const id = preview.dream ? null : dreamReflection?.id ?? null;
    if (id && id !== previousDreamNoticeRef.current) {
      useAppStore.getState().setNotice(
        "Dream is using the local model/GPU",
        "info",
        "Dream is reviewing memory for about a minute. Sending a message will wait, or pause Dream until your next turn ends.",
      );
    }
    previousDreamNoticeRef.current = id;
  }, [dreamReflection?.id, preview.dream]);

  // Background Task subagents wake the harness conversation on their own; poll
  // an idle local transcript so their result (and any assistant follow-up)
  // appears without the user sending another message.
  useEffect(() => {
    if (!activeId || !chat.loaded || chat.running) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void syncHistory(activeId);
    }, liveReflectionRunning || liveSubagentRunning ? 500 : 2_500);
    return () => window.clearInterval(timer);
  }, [activeId, chat.loaded, chat.running, syncHistory, liveReflectionRunning, liveSubagentRunning]);
  const liveTps = useAppStore((state) => (state.activeId ? state.chats[state.activeId]?.liveTps : undefined));
  const turnProgress = useAppStore((state) => state.turnProgress);
  const preloading = useAppStore((state) => state.preloading);
  const lastSources = useAppStore((state) => state.lastSources);
  // The model/engine this chat runs on, for the per-model speed line in the footer.
  const chatModel = useAppStore((state) => {
    const base = state.activeId
      ? state.conversations.find((item) => item.id === state.activeId)?.model
      : undefined;
    return (
      state.modelOverrides[state.activeId ?? NEW_CHAT] ??
      state.settings?.lastModel ??
      base ??
      undefined
    );
  });
  const modelSpeeds = useAppStore((state) => state.modelSpeeds);
  const liveModelSpeeds = useAppStore((state) => state.liveModelSpeeds);
  const perModelSpeed = useMemo(() => {
    if (!chatModel) return null;
    const norm = (value: string) =>
      value.replace(/^(?:llama\.cpp|llama-cpp|ollama|openai-compatible)\//i, "").replace(/\.gguf$/i, "").toLowerCase();
    const target = norm(chatModel);
    const stored = Object.entries(modelSpeeds).find(([name]) => norm(name) === target)?.[1];
    const live = Object.entries(liveModelSpeeds).find(([name]) => norm(name) === target)?.[1];
    const tokens = (stored?.tokens ?? 0) + (live?.tokens ?? 0);
    const seconds = (stored?.seconds ?? 0) + (live?.seconds ?? 0);
    if (seconds <= 0 || tokens <= 0) return null;
    return { model: chatModel, tps: Math.round(tokens / seconds), live: Boolean(live) };
  }, [chatModel, modelSpeeds, liveModelSpeeds]);
  const memoryDisabled = useAppStore((state) => state.settings?.memoryDisabled ?? false);
  const providers = useAppStore((state) => state.providers);
  const noProvider = providers !== null && !providers.some((provider) => provider.connections.length > 0);
  const llamaCppConnection = providers?.find((provider) => provider.id === "llama-cpp");
  const llamaModelNeedsProvider =
    Boolean(model && /^llama[.-]cpp\//i.test(model)) &&
    Boolean(llamaCppConnection) &&
    llamaCppConnection!.connections.length === 0;
  const selectAgent = useAppStore((state) => state.selectAgent);
  const refreshSubagents = useAppStore((state) => state.refreshSubagents);
  const deleteSubagent = useAppStore((state) => state.deleteSubagent);
  const send = useAppStore((state) => state.send);
  const [migrationPending, setMigrationPending] = useState<{
    pending: boolean;
    prompt?: string;
    source?: string;
  } | null>(null);
  useEffect(() => {
    if (!agent?.id || isSubagent) {
      setMigrationPending(null);
      return;
    }
    let live = true;
    const load = () =>
      window.bridge
        .getMemoryMigrationStatus(agent.id)
        .then((status) => {
          if (live) setMigrationPending(status);
        })
        .catch(() => undefined);
    load();
    const timer = window.setInterval(load, 3000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [agent?.id, isSubagent, running]);
  const [confirmDeleteSubagent, setConfirmDeleteSubagent] = useState(false);
  useEffect(() => {
    setConfirmDeleteSubagent(false);
  }, [activeId, isSubagent]);
  const openSettings = useAppStore((state) => state.openSettings);
  const saveSettings = useAppStore((state) => state.saveSettings);
  const setNotice = useAppStore((state) => state.setNotice);
  const [copiedId, setCopiedId] = useState(false);
  useEffect(() => {
    if (!turnProgress?.done) return;
    const timer = setTimeout(() => useAppStore.setState({ turnProgress: null }), 1800);
    return () => clearTimeout(timer);
  }, [turnProgress?.done, turnProgress?.ts]);

  const lastScrollTopRef = useRef(0);
  const onScroll = () => {
    const container = scrollRef.current;
    if (!container) return;
    const top = container.scrollTop;
    const atBottom =
      container.scrollHeight - top - container.clientHeight < FOLLOW_THRESHOLD;
    // Only an upward scroll is the user asking to stop following. Content growth
    // moves scrollHeight, not scrollTop, so streaming output can never turn
    // following off the way a plain at-bottom check does.
    if (top < lastScrollTopRef.current - 4 && !atBottom) {
      followingRef.current = false;
      setFollowing(false);
    } else if (atBottom) {
      followingRef.current = true;
      setFollowing(true);
    }
    lastScrollTopRef.current = top;
    // Infinite history: reaching the top of the loaded page pulls the previous
    // page automatically (the button above the transcript still works too).
    if (top < 120 && activeId && chat.loaded && chat.hasMore && !chat.loading) {
      heightBeforeLoadRef.current = container.scrollHeight;
      followingRef.current = false;
      setFollowing(false);
      void useAppStore.getState().loadHistory(activeId, chat.limit + HISTORY_STEP);
    }
  };

  const loadEarlier = () => {
    if (!activeId || chat.loading) return;
    heightBeforeLoadRef.current = scrollRef.current?.scrollHeight ?? null;
    followingRef.current = false;
    setFollowing(false);
    void loadHistory(activeId, chat.limit + HISTORY_STEP);
  };

  return (
    <main
      className={`relative flex min-w-0 flex-1 flex-col bg-surface chat-text-${chatDisplay.textSize} ${chatDisplay.token_usage ? "" : "hide-token-usage"}`}
      style={{ "--agent-name": JSON.stringify(agent?.name || "Dev") } as CSSProperties}
    >
      <header className="app-drag relative flex h-12 shrink-0 items-center justify-center gap-2 border-b border-border px-6">
        <div className="absolute left-3 top-0 flex h-12 items-center gap-2">
          {dreamReflection ? (
            <div className="flex max-w-[42vw] items-center gap-1.5 rounded-full border border-accent/35 bg-accent/10 px-2.5 py-1 text-[11px] text-ink-800 shadow-[0_0_12px_rgba(154,245,220,0.12)]">
              <Spinner className="h-3 w-3 shrink-0 text-accent" />
              <span className="truncate font-medium text-accent">Dream is using the model/GPU (~1 min)</span>
              <button
                type="button"
                onClick={() => {
                  if (preview.dream) {
                    setNotice("Dream preview only", "info", "Toggle it off in Developer -> Preview UI.");
                  } else {
                    void openSubagentReply(dreamReflection.id);
                  }
                }}
                className="shrink-0 rounded-full border border-accent/45 bg-accent/15 px-2 py-0.5 text-[10px] font-medium text-accent hover:bg-accent/25"
              >
                View Dream
              </button>
              {!preview.dream && agent?.id ? (
                <button
                  type="button"
                  onClick={() => {
                    void window.bridge.pauseDream(agent.id).then((result) => {
                      if (result.ok) {
                        useAppStore.setState({ dreamPausedUntilTurnEnd: true });
                        setNotice("Dream paused", "info", "Dream stopped using the model and will resume after your next turn ends.");
                        void refreshSubagents(agent.id);
                      } else {
                        setNotice("Could not pause Dream", "error", result.error);
                      }
                    });
                  }}
                  className="shrink-0 rounded-full border border-warning/45 bg-warning/10 px-2 py-0.5 text-[10px] font-medium text-warning hover:bg-warning/20"
                >
                  Pause
                </button>
              ) : null}
            </div>
          ) : null}
          <DeveloperInspector />
        </div>
        <div className="absolute right-3 top-0 flex h-12 items-center gap-2">
          <ArtifactsPanel rows={rows} />
          <AppearanceBar />
        </div>
        <div className="flex min-w-0 items-center justify-center gap-2">
        <span className="inline-flex h-5 min-w-0 items-center truncate text-sm font-medium leading-none text-ink-700">
          {activeId ? title || "New chat" : "New chat"}
        </span>
        {activeId ? (
          <button
            type="button"
            title={`Copy chat id: ${activeId}`}
            onClick={() => {
              void (async () => {
                let ok: boolean;
                try {
                  ok = await window.bridge.copyText(activeId);
                } catch {
                  ok = false;
                }
                if (!ok) ok = await copyText(activeId);
                if (!ok) return;
                setCopiedId(true);
                window.setTimeout(() => setCopiedId(false), 1_200);
              })();
            }}
            className="inline-flex h-5 shrink-0 items-center rounded border border-border bg-surface-secondary px-1.5 font-mono text-[10px] leading-none text-muted hover:text-ink-800"
          >
            {copiedId ? "copied" : activeId.length <= 18 ? activeId : `${activeId.slice(0, 8)}...${activeId.slice(-4)}`}
          </button>
        ) : null}
        <button
          type="button"
          data-tour="notes"
          disabled={!activeId}
          onClick={() => {
            if (activeId) void toggleNotes(activeId);
          }}
          title={
            activeId
              ? "Notes for this chat: kept per conversation and sent to the agent every turn"
              : "Chat notes are saved per chat - send the first message to start notes"
          }
          className={`inline-flex h-6 shrink-0 items-center rounded-full border px-2.5 text-[11px] font-medium transition-all disabled:cursor-default ${
            notesOpen
              ? "border-accent bg-accent/15 text-accent shadow-[0_0_10px_rgba(154,245,220,0.25)]"
              : "border-border bg-surface-secondary/90 text-muted hover:border-accent/50 hover:text-ink-800 hover:shadow-[0_0_10px_rgba(154,245,220,0.18)] disabled:opacity-80 disabled:hover:border-border disabled:hover:text-muted disabled:hover:shadow-none"
          }`}
        >
          notes
        </button>
        <div className="relative flex h-5 shrink-0 items-center">
          <button
            type="button"
            onClick={() => setShowTasks((open) => !open)}
            title="Plan items from UpdatePlan/TaskCreate (no fixed cap; up to 25 small steps recommended)"
            className={`inline-flex h-6 shrink-0 items-center rounded-full border px-2.5 text-[11px] font-medium transition-all ${
              showTasks
                ? "border-accent bg-accent/15 text-accent shadow-[0_0_10px_rgba(154,245,220,0.25)]"
                : "border-border bg-surface-secondary/90 text-muted hover:border-accent/50 hover:text-ink-800 hover:shadow-[0_0_10px_rgba(154,245,220,0.18)]"
            }`}
          >
            tasks{tasks.length > 0 ? ` ${tasks.length}` : ""}
          </button>
          {showTasks ? (
            <>
              {/* Click anywhere outside the list to dismiss it. */}
              <button
                type="button"
                aria-label="Close tasks"
                className="fixed inset-0 z-40 cursor-default"
                onClick={() => setShowTasks(false)}
              />
              <div
                className="absolute right-0 top-full z-50 mt-2 flex max-h-[min(60vh,520px)] w-72 flex-col overflow-hidden rounded-xl border border-border shadow-elevated"
                style={{
                  background: "color-mix(in srgb, var(--color-surface) 72%, transparent)",
                  backdropFilter: "blur(16px) saturate(140%)",
                  WebkitBackdropFilter: "blur(16px) saturate(140%)",
                }}
              >
                <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
                  <span
                    className="text-[11px] font-semibold uppercase tracking-wide text-muted"
                    title="Read from the TaskCreate/TaskUpdate calls in this conversation, so only tasks still in context are listed"
                  >
                    Tasks
                  </span>
                  <button
                    type="button"
                    className="rounded p-0.5 text-muted hover:text-ink-800"
                    onClick={() => setShowTasks(false)}
                    aria-label="Close tasks"
                  >
                    <CloseIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
                {tasks.length === 0 ? (
                  <p className="px-3 py-4 text-[11px] text-muted">No tasks yet in this conversation.</p>
                ) : (
                  <ul className="min-h-0 flex-1 overflow-y-auto py-1">
                    {tasks.map((task) => (
                      <li key={task.id} className="flex items-start gap-2 px-3 py-1.5">
                        <span
                          className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                            task.status === "completed"
                              ? "bg-success"
                              : task.status === "in_progress"
                                ? "bg-accent"
                                : "bg-muted-light"
                          }`}
                        />
                        <span
                          className={`min-w-0 flex-1 text-[11px] leading-4 ${
                            task.status === "completed" ? "text-muted line-through" : "text-ink-700"
                          }`}
                        >
                          {task.subject}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-muted">
                          {task.status.replace("_", " ")}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          ) : null}
        </div>
        </div>
      </header>

      <SupervisorBar conversationId={activeId} />
      <PerformanceBanner />

      {!isSubagent && runningSubagents.length > 0 ? (
        <div className="shrink-0 border-b border-border bg-surface/95">
          <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-1 px-6 py-2">
            {runningSubagents.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => void openSubagentReply(item.id)}
                title="Open this sub-agent's live transcript"
                className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-accent/35 bg-accent/10 px-3 py-1.5 text-left text-xs text-ink-800 transition-colors hover:border-accent/60 hover:bg-accent/15"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Spinner className="h-3.5 w-3.5 shrink-0 text-accent" />
                  <span className="truncate">
                    <strong>{item.name}</strong> is working...
                  </span>
                </span>
                <span className="shrink-0 text-[11px] font-medium text-accent">Open transcript</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {!isSubagent && subagentReplies.length > 0 ? (
        <div className="shrink-0 border-b border-border bg-surface/95">
          {!isSubagent && subagentReplies.length > 0 ? (
            <div className="mx-auto flex w-full max-w-[1400px] flex-col gap-1 px-6 py-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">Sub-agent replies</div>
              {subagentReplies.map((reply) => {
                const ok = /completed|success|done/i.test(reply.status);
                return (
                  <div key={reply.key} className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!reply.agentId}
                      onClick={() => void openSubagentReply(reply.agentId)}
                      title={reply.agentId ? "Open this sub-agent's chat" : "Sub-agent no longer exists"}
                      className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-xl border border-border bg-surface-secondary/95 px-3 py-2 text-left text-xs text-ink-800 transition-colors hover:border-accent/50 hover:bg-surface-tertiary disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${ok ? "bg-success" : "bg-error"}`}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          <strong>Sub-agent replied:</strong> {reply.summary}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] font-medium text-accent">Open sub-agent chat</span>
                    </button>
                    <button
                      type="button"
                      aria-label="Dismiss sub-agent reply notification"
                      title="Dismiss notification"
                      onClick={() =>
                        setDismissedReplies((current) => {
                          const next = new Set(current);
                          next.add(reply.key);
                          return next;
                        })
                      }
                      className="shrink-0 rounded-md border border-border p-1.5 text-muted hover:bg-surface-tertiary hover:text-ink-800"
                    >
                      <CloseIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1">
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
      {noProvider ? (
        <div className="absolute inset-x-0 top-0 z-30 flex items-center gap-2 border-b border-warning/40 bg-warning/10 px-4 py-1.5 text-xs text-ink-800">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
          <span className="min-w-0 flex-1 truncate">No model provider is connected - add an API key or local server to chat.</span>
          <button
            type="button"
            onClick={() => openSettings("providers")}
            className="shrink-0 rounded-md border border-warning/50 px-2 py-0.5 text-[11px] font-medium text-warning hover:bg-warning/15"
          >
            Open Providers
          </button>
        </div>
      ) : null}
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="absolute inset-x-0 bottom-0 top-0 overflow-y-auto overflow-x-hidden"
      >
        {showPlaceholder ? (
          <Placeholder />
        ) : (
          <div
            ref={contentRef}
            style={{ paddingBottom: `${Math.max(96, dockHeight + 4)}px` }}
            className="md-body mx-auto grid w-full min-w-0 max-w-[1400px] gap-4 px-6 pt-6"
          >
            {loadingFirstPage && (
              <div className="flex justify-center py-8">
                <Spinner className="h-5 w-5 text-muted" />
              </div>
            )}
            {chat.loaded && chat.hasMore && (
              <button
                type="button"
                onClick={loadEarlier}
                disabled={chat.loading}
                className="mx-auto flex items-center gap-2 rounded-full px-3 py-1 text-xs text-muted hover:bg-surface-tertiary hover:text-ink-800 transition-colors"
              >
                {chat.loading && <Spinner className="h-3 w-3" />}
                Load earlier messages
              </button>
            )}
            {turnGroups.map((group) => {
              if (group.user) {
                const row = group.user;
                return (
                  <div
                    key={group.key}
                    data-row-key={row.key}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setInspectMenu({ row, x: event.clientX, y: event.clientY });
                    }}
                  >
                    <TranscriptRow row={row} running={running} active={false} agentName={agent?.name || "Dev"} />
                  </div>
                );
              }
              const agents = group.agents ?? [];
              const isLastGroup = group.key === turnGroups[turnGroups.length - 1]?.key;
              const runningGroup = displayRunning && isLastGroup;
              const mergedRun = agents.some((row) => row.kind === "user" && row.supervisorAuto);
              const recovered = !runningGroup || mergedRun ? recoverGroupStats(agents) : null;
              const terminalStats =
                mergedRun && recovered
                  ? recovered
                  : isLastGroup && chat.lastTurn
                    ? chat.lastTurn
                    : recovered && recovered.tokens > 0
                      ? recovered
                      : null;
              const changes = groupChangeTotals(agents);
              return (
                <div
                  key={group.key}
                  ref={isLastGroup ? runningGroupRef : undefined}
                  className={`turn-spline relative pl-7 ${runningGroup ? "is-running" : ""}`}
                >
                  <span className="turn-origin" aria-hidden="true" />
                  {runningGroup ? <span className="turn-beam" aria-hidden="true" /> : null}
                  {agents.map((row) => (
                    <div
                      key={row.key}
                      data-spline-row="1"
                      data-row-key={row.key}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        setInspectMenu({ row, x: event.clientX, y: event.clientY });
                      }}
                    >
                      <TranscriptRow
                        row={row}
                        running={displayRunning}
                        agentName={agent?.name || "Dev"}
                        active={displayRunning && row.key === visibleRows[visibleRows.length - 1]?.key}
                      />
                    </div>
                  ))}
                  {!runningGroup ? (
                    <>
                      <span
                        className={`turn-terminal-check ${isLastGroup && chat.lastTurnCancelled ? "is-error" : ""}`}
                        aria-label={isLastGroup && chat.lastTurnCancelled ? "Turn cancelled" : "Turn complete"}
                      >
                        {isLastGroup && chat.lastTurnCancelled ? "\u2717" : "\u2713"}
                      </span>
                      {(terminalStats && (terminalStats.tokens || terminalStats.seconds)) ||
                      changes.added > 0 ||
                      changes.removed > 0 ? (
                        <span
                          className="turn-terminal-total inline-flex items-center gap-1"
                          title={
                            isLastGroup
                              ? "Turn changed lines, duration and total tokens generated"
                              : "Estimated from the saved transcript for this older turn"
                          }
                        >
                          {terminalStats && (terminalStats.tokens || terminalStats.seconds) ? (
                            <>
                              {terminalStats.seconds ? `${formatDuration(terminalStats.seconds)} - ` : ""}
                              Turn tok - {Math.round(terminalStats.tokens ?? 0).toLocaleString()}
                            </>
                          ) : null}
                          {(changes.added > 0 || changes.removed > 0) &&
                          terminalStats &&
                          (terminalStats.tokens || terminalStats.seconds)
                            ? " - "
                            : ""}
                          {changes.removed > 0 ? (
                            <span className="tabular-nums text-error">-{changes.removed}</span>
                          ) : null}
                          {changes.added > 0 ? (
                            <span className="tabular-nums text-success">+{changes.added}</span>
                          ) : null}
                        </span>
                      ) : null}
                    </>
                  ) : null}
                </div>
              );
            })}
            {showRunning && (activity || preloading?.active || preview.running || preview.warmup || preview.preloading) && (
              <div className="turn-status relative flex items-center gap-2 pl-[30px] text-sm text-muted" role="status">
                {!(turnGroups.length > 0 && (turnGroups[turnGroups.length - 1]?.agents?.length ?? 0) > 0) ? (
                  <span className="turn-status-origin" aria-hidden="true" />
                ) : null}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-[12px] top-[-16px] h-[calc(50%+16px)] w-px -translate-x-1/2"
                  style={{ background: "linear-gradient(to bottom, rgba(154,245,220,0.16), rgba(154,245,220,0.58))" }}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-[12px] top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 animate-pulse rounded-full"
                  style={{ background: "#9af5dc", boxShadow: "0 0 8px rgba(154,245,220,0.72)" }}
                />
                <span className="shrink-0">
                  {preview.preloading
                    ? "Booting up model..."
                    : preview.running || preview.warmup
                      ? "Responding"
                      : preloading?.active
                        ? "Booting up model..."
                        : activity}
                </span>
                {warmupHint ? (
                  <span
                    className="min-w-0 truncate text-xs text-muted-light"
                    title="First response is warming up - a large local model can take 1-2 minutes to load before its first reply; nothing is stuck."
                  >
                    - First response is warming up (large model loading; timer keeps running)
                  </span>
                ) : null}
                {(elapsed > 0 || preview.running || preview.warmup || preview.preloading) ? (
                  <span className="tabular-nums text-xs text-muted-light">
                    {formatDuration(preview.running || preview.warmup || preview.preloading ? 14 : elapsed)}
                  </span>
                ) : null}
                {liveTps ? (
                  <span
                    className="tabular-nums text-xs text-muted-light"
                    title="Measured generation speed for the running turn (generated tokens over active streaming time; prefill and tool waits excluded)"
                  >
                    ~{liveTps} tok/s
                  </span>
                ) : null}
                {liveChanges.removed > 0 || liveChanges.added > 0 ? (
                  <span
                    className="inline-flex items-center gap-1 tabular-nums text-xs"
                    title="File line changes so far in this turn/run; updates as files are written or edited"
                  >
                    {liveChanges.removed > 0 ? (
                      <span className="text-error">-{liveChanges.removed}</span>
                    ) : null}
                    {liveChanges.added > 0 ? (
                      <span className="text-success">+{liveChanges.added}</span>
                    ) : null}
                  </span>
                ) : null}
              </div>
            )}
            {(chat.error || preview.error) && (
              <div
                role="alert"
                className="whitespace-pre-wrap break-words rounded-xl border border-error/20 bg-error-light px-3.5 py-2.5 text-sm text-error"
              >
                {preview.error
                  ? "Design preview: Could not reach the model provider. Check the connection settings and try again."
                  : chat.error === "Stream ended without finish_reason"
                    ? "The model's stream ended before it finished, which usually follows a failed tool call. Send again and it will continue from here."
                    : chat.error}
              </div>
            )}
          </div>
        )}
      </div>

      {!following && visibleRows.length > 0 && !stickyTurn && (
        <div className="pointer-events-none absolute inset-x-0 bottom-[180px] z-30 flex justify-center">
          <button
            type="button"
            onClick={follow}
            aria-label="Jump to latest"
            className="pointer-events-auto flex h-8 w-8 items-center justify-center rounded-full border border-border bg-surface text-ink-700 shadow-card hover:bg-surface-tertiary"
          >
            <ArrowDownIcon className="h-4 w-4" />
          </button>
        </div>
      )}


      {(preview.progress || (turnProgress && !turnProgress.done)) ? (
        <div className="px-6 pb-1">
          <div className="mx-auto w-full max-w-[1400px] rounded-xl border border-border bg-surface-secondary/90 px-3 py-2 backdrop-blur">
            <div className="mb-1.5 flex items-center justify-between gap-3 text-[10px] uppercase tracking-wide text-muted">
              <span className="truncate text-accent">
                Waiting for {String((preview.progress ? "thinking" : turnProgress?.label) || "work").toLowerCase()}{" "}
                {Math.round(preview.progress ? 62 : turnProgress?.percent ?? 0)}%
              </span>
              <span className="truncate text-muted-light">
                {preview.progress ? "Design preview - turn progress bar" : turnProgress?.message || ""}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-surface-tertiary">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-300"
                style={{ width: `${Math.max(0, Math.min(100, preview.progress ? 62 : turnProgress?.percent ?? 0))}%` }}
              />
            </div>
          </div>
        </div>
      ) : null}
      <div ref={composerRef} className="composer-dock pointer-events-none absolute inset-x-0 bottom-0 z-30 flex flex-col">
        <div className="composer-blur" aria-hidden="true" />
        <div className="relative z-10 flex flex-col">
          {llamaModelNeedsProvider ? (
            <div className="pointer-events-auto mx-auto mb-2 w-full max-w-[1400px] px-6">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/45 bg-warning/10 px-3 py-2 text-xs text-ink-800">
                <span>
                  This model is served by <strong>llama.cpp</strong>, but the llama.cpp provider is not connected.
                </span>
                <button
                  type="button"
                  className="button-primary h-7 shrink-0 px-2.5 text-xs"
                  onClick={() => openSettings("providers")}
                >
                  Click here to open Providers and connect llama.cpp
                </button>
              </div>
            </div>
          ) : null}
          {migrationPending?.pending && !isSubagent ? (
            <div className="pointer-events-auto mx-auto mb-2 w-full max-w-[1400px] px-6">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/40 bg-accent/10 px-3 py-2 text-xs text-ink-800">
                <span className="min-w-0 flex-1">
                  <strong>Imported memory is ready to organize.</strong> Run this first so your agent turns the raw{" "}
                  {migrationPending.source ?? "AI"} memory into proper Letta memory files instead of leaving it in
                  core/system memory.
                </span>
                <button
                  type="button"
                  className="button-primary h-7 shrink-0 px-2.5 text-xs"
                  disabled={running || !migrationPending.prompt}
                  onClick={() =>
                    void send(
                      "Organize my imported memory into proper Letta memory files.",
                      migrationPending.prompt,
                    )
                  }
                >
                  Organize imported memory
                </button>
              </div>
            </div>
          ) : null}

          {(approval || preview.approval) && (
            <div className="pointer-events-auto">
              <ApprovalPanel
                request={preview.approval ? PREVIEW_APPROVAL : approval!}
                queued={preview.approval ? 1 : chat.approvals.length - 1}
                cwd={cwd}
                onDecide={(decision) => {
                  if (preview.approval) {
                    setNotice("Approval preview only", "info", "Toggle it off in Developer -> Preview UI.");
                  } else if (approval) {
                    respondApproval(approval.requestId, decision);
                  }
                }}
              />
            </div>
          )}
          {!following && stickyTurn ? (
            <div className="pointer-events-auto mx-auto mb-1.5 w-full max-w-[1400px] px-6">
              <button
                type="button"
                onClick={follow}
                className="ml-auto flex items-center gap-1.5 rounded-full border border-border bg-surface/95 px-3 py-1 text-[11px] text-ink-800 shadow-card backdrop-blur transition-colors hover:bg-surface-tertiary"
                title="Jump to latest - latest turn end check and totals"
                aria-label="Jump to latest and show turn end stats"
              >
                <span
                  className={`inline-grid h-[17px] w-[17px] shrink-0 place-items-center rounded-full border bg-[#090e16] text-[10px] leading-none ${
                    stickyTurn.cancelled
                      ? "border-error/65 text-error shadow-[0_0_9px_rgba(255,107,107,0.35)]"
                      : "border-accent/40 text-accent shadow-[0_0_9px_rgba(154,245,220,0.35)]"
                  }`}
                  aria-hidden="true"
                >
                  {stickyTurn.cancelled ? "\u2717" : "\u2713"}
                </span>
                {stickyTurn.stats && (stickyTurn.stats.tokens || stickyTurn.stats.seconds) ? (
                  <span className="inline-flex items-center gap-1 tabular-nums text-[11px] text-muted">
                    {stickyTurn.stats.seconds ? `${formatDuration(stickyTurn.stats.seconds)} - ` : ""}
                    Turn tok - {Math.round(stickyTurn.stats.tokens ?? 0).toLocaleString()}
                  </span>
                ) : null}
                {(stickyTurn.changes.added > 0 || stickyTurn.changes.removed > 0) &&
                stickyTurn.stats &&
                (stickyTurn.stats.tokens || stickyTurn.stats.seconds)
                  ? <span className="text-muted-light">-</span>
                  : null}
                {stickyTurn.changes.removed > 0 ? (
                  <span className="tabular-nums text-[11px] text-error">-{stickyTurn.changes.removed}</span>
                ) : null}
                {stickyTurn.changes.added > 0 ? (
                  <span className="tabular-nums text-[11px] text-success">+{stickyTurn.changes.added}</span>
                ) : null}
                <ArrowDownIcon className="h-3 w-3 text-muted" />
              </button>
            </div>
          ) : null}
          {isSubagent ? (
            <div className="pointer-events-auto mx-auto flex w-full max-w-[1400px] items-center justify-between gap-2 px-6 pb-1 pt-1">
              <span className="inline-flex min-w-0 items-center gap-2 rounded-full border border-border bg-surface-secondary/90 px-3 py-1 text-[11px] text-muted shadow-card backdrop-blur">
                {displayRunning ? (
                  <Spinner className="h-3 w-3 shrink-0 text-accent" />
                ) : (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-light" />
                )}
                <span className="truncate">
                  <strong className="font-medium text-ink-700">{agent?.name || "Sub-agent"}</strong>
                  {" - "}
                  {displayRunning ? "working" : "complete"}
                  {" - view only"}
                </span>
              </span>
              {agent?.id || preview.subagentBanner ? (
                <span className="flex shrink-0 items-center gap-1.5">
                  {confirmDeleteSubagent ? (
                    <>
                      <button
                        type="button"
                        className="rounded-md border border-error/60 bg-error/15 px-2 py-0.5 text-[11px] font-medium text-error hover:bg-error/25"
                        onClick={() => {
                          if (preview.subagentBanner) {
                            setNotice("Sub-agent status preview only", "info", "Toggle it off in Developer -> Preview UI.");
                            setConfirmDeleteSubagent(false);
                          } else if (agent?.id) {
                            void deleteSubagent(agent.id).finally(() => setConfirmDeleteSubagent(false));
                          }
                        }}
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        className="rounded-md border border-border px-2 py-0.5 text-[11px] text-muted hover:text-ink-800"
                        onClick={() => setConfirmDeleteSubagent(false)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={!preview.subagentBanner && agent?.subagentStatus === "running"}
                      title={
                        !preview.subagentBanner && agent?.subagentStatus === "running"
                          ? "Stop the sub-agent before deleting it"
                          : "Delete this sub-agent and its transcript"
                      }
                      className="rounded-md border border-error/40 px-2 py-0.5 text-[11px] font-medium text-error hover:bg-error/10 disabled:cursor-not-allowed disabled:opacity-40"
                      onClick={() => setConfirmDeleteSubagent(true)}
                    >
                      Delete sub-agent
                    </button>
                  )}
                </span>
              ) : null}
            </div>
          ) : (
            <div className="pointer-events-auto">
              <Composer disabled={!ready} />
            </div>
          )}
      {!isSubagent ? (
      <>
      {/* The model selector lives under the composer, centered on the chat
          column: the side groups take equal flexible width so the middle chip
          stays on the center line however the pane is resized. */}
      <div className="pointer-events-auto mx-auto flex w-full max-w-[1400px] shrink-0 items-center gap-2 px-6 pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <FolderMenu cwd={cwd} />
          {perModelSpeed ? (
            <span
              className="text-[10px] tabular-nums text-muted"
              title={`${perModelSpeed.live ? "Rolling average including the current turn" : "Average of turns run on this model/engine"} (${perModelSpeed.model})`}
            >
              ~{perModelSpeed.tps} tok/s avg
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ModelPicker value={model} models={models} onChange={setModel} running={running} className="shrink-0" />
          {memoryDisabled ? (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-error/40 bg-surface-secondary px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-white shadow-[0_0_8px_rgba(239,68,68,0.45)]"
              style={{ textShadow: "0 0 6px rgba(239,68,68,0.85)" }}
            >
              memory off
              <button
                type="button"
                title="Memory is off - click to enable memory"
                aria-label="Enable memory"
                onClick={() => {
                  void saveSettings({ memoryDisabled: false }).then(() => {
                    setNotice("Memory enabled - new turns can use memory files and skills again.", "info");
                  });
                }}
                className="grid h-3.5 w-3.5 place-items-center rounded-full text-white/80 hover:text-white"
              >
                <CloseIcon className="h-3 w-3" />
              </button>
            </span>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
          {lastSources.length > 0 ? (
            <span className="min-w-0 truncate text-[10px] text-muted">
              search gave:{" "}
              {lastSources.slice(0, 3).map((url) => (
                <a
                  key={url}
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  className="mr-1.5 text-accent underline underline-offset-2"
                  title={url}
                >
                  {url.replace(/^https?:\/\//, "").split("/")[0]}
                </a>
              ))}
            </span>
          ) : null}
          {developerMode ? <DebugNoticeButton /> : null}
        </div>
      </div>
      </>
      ) : null}
        </div>
      </div>
      </div>
      {inspectMenu ? (
        <div
          className="fixed inset-0 z-50"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setInspectMenu(null);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            setInspectMenu(null);
          }}
        >
          <div
            className="absolute flex flex-col overflow-hidden rounded-md border border-border bg-surface text-xs text-ink-800 shadow-elevated"
            style={{ left: inspectMenu.x, top: inspectMenu.y }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="px-3 py-1.5 text-left hover:bg-surface-tertiary"
              onClick={() => {
                setInspected(inspectMenu.row);
                setInspectMenu(null);
              }}
            >
              Inspect message
            </button>
            <button
              type="button"
              className="border-t border-border px-3 py-1.5 text-left hover:bg-surface-tertiary"
              onClick={() => {
                const row = inspectMenu.row;
                const messageId =
                  row.kind === "compaction"
                    ? row.key
                    : row.messageId ?? (row.kind === "tool_call" ? row.toolCallId : row.key);
                void (async () => {
                  const text = `chat: ${activeId ?? ""}\nmessage: ${messageId}`;
                  let ok: boolean;
                  try {
                    ok = await window.bridge.copyText(text);
                  } catch {
                    ok = false;
                  }
                  if (!ok) {
                    try {
                      await navigator.clipboard.writeText(text);
                      ok = true;
                    } catch {
                      ok = false;
                    }
                  }
                  setNotice(
                    ok ? "Copied chat ID + message ID" : "Could not copy chat ID + message ID",
                    ok ? "done" : "error",
                  );
                })();
                setInspectMenu(null);
              }}
            >
              Copy chat ID + message ID
            </button>
          </div>
        </div>
      ) : null}

      {inspected ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setInspected(null);
          }}
        >
          <div className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-elevated">
            <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2.5">
              <span className="text-sm font-medium text-ink-800">Inspect message</span>
              <button
                type="button"
                aria-label="Close inspect"
                className="rounded-md p-1 text-muted hover:bg-surface-tertiary hover:text-ink-800"
                onClick={() => setInspected(null)}
              >
                <CloseIcon className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-4">
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-ink-700">
                {inspectText(inspected)}
              </pre>
            </div>
          </div>
        </div>
      ) : null}
      {/* Right of the chat, like the file pane: half its width, per chat. */}
      {activeId && notesOpen ? <NotesPane key={activeId} conversationId={activeId} /> : null}
      </div>
    </main>
  );
}
