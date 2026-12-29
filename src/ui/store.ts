/*
 * Renderer state and behavior hub (Zustand).
 *
 * Everything the React UI reads lives here: connection/settings, agents,
 * conversations and transcript rows, running turns, notices, presets, notes,
 * media and the right-hand file pane. Native work goes through `window.bridge`
 * (see preload.cts / ipc.ts); events arrive in `handleEvent` and are reduced
 * into state. LocalStorage persistence helpers live at the top of their
 * sections. Keep side effects out of components when the state is shared, and
 * keep the AppRequests/AppEvents types in sync with src/electron/types.ts.
 */
import { create } from "zustand";
import { addModelSpeed,
  readModelSpeeds,
} from "./lib/format";
import { DEFAULT_PRESETS, presetBlock, upgradePresets } from "./lib/presets";
import { parseAttachments } from "./lib/attachments";
import { mergeHistory, optimisticUserRow, rowIdentity, upsertRows } from "./lib/rows";
import { withStyle } from "./lib/reply-style";
import type {
  AgentSummary,
  AgentUpdate,
  AppEvent,
  AppNotice,
  AppSettings,
  ApprovalDecision,
  ApprovalRequest,
  ChatRow,
  ChatTextRow,
  ConnectionState,
  ConversationMedia,
  ConversationSummary,
  MemoryFile,
  ModelOption,
  PerformanceStatus,
  ProviderSummary,
  SettingsUpdate,
  SupervisorMode,
  SupervisorState,
} from "./types";

const api = window.bridge;

/** Key for the chat that has not been sent yet. */
export const NEW_CHAT = "new";
const HISTORY_PAGE = 250;

function friendlyMediaName(name: string): string {
  return name.replace(/^\d{13}-/, "");
}

function attachmentPathsFromRows(rows: ChatRow[]): string[] {
  const paths: string[] = [];
  for (const row of rows) {
    if (row.kind !== "user") continue;
    for (const att of parseAttachments(row.text).attachments) paths.push(att.path);
  }
  return paths;
}

export type ChatState = {
  rows: ChatRow[];
  loaded: boolean;
  loading: boolean;
  hasMore: boolean;
  limit: number;
  /** Backend conversation window and reserved output tokens (authoritative). */
  contextWindowLimit?: number;
  maxTokens?: number;
  running: boolean;
  /** When the current turn started, for the job ledger's elapsed time. */
  startedAt?: number;
  /** Tokens, seconds and tool calls of the most recently finished turn. */
  lastTurn?: { tokens: number; seconds: number; tools: number };
  /** Live decode rate for the running turn (generated tokens / active streaming time). */
  liveTps?: number;
  /** True when the latest turn was cancelled (or errored): terminal marker is an X. */
  lastTurnCancelled?: boolean;
  activity: string | null;
  error: string | null;
  approvals: ApprovalRequest[];
};

export type MemoryState = {
  loading: boolean;
  error: string | null;
  /** False for agents that do not use file-based memory. */
  enabled: boolean;
  files: MemoryFile[];
};

export type SettingsTab = "connection" | "providers" | "presets" | "permissions" | "toolset" | "voice" | "wire" | "remote" | "usage" | "dream" | "features" | "developer";
export type SearchMode = "auto" | "always" | "off";

const EMPTY_CHAT: ChatState = {
  rows: [],
  loaded: false,
  loading: false,
  hasMore: false,
  limit: HISTORY_PAGE,
  running: false,
  activity: null,
  error: null,
  approvals: [],
};

/** A span of a file the user pointed at, quoted into the next message. */
export type FileRef = {
  path: string;
  text: string;
  fromLine: number;
  toLine: number;
};

type AppState = {
  settings: AppSettings | null;
  connection: ConnectionState | null;
  connectionRecovering: boolean;
  connectionAttempts: number;
  agents: AgentSummary[];
  subagents: AgentSummary[];
  agentsLoaded: boolean;
  agentId: string | null;
  models: ModelOption[];
  /** null until loaded, or when the backend manages providers itself. */
  providers: ProviderSummary[] | null;
  /** What the main area shows for the selected agent. */
  view: "chat" | "memory";
  memory: MemoryState | null;
  conversations: ConversationSummary[];
  conversationsLoaded: boolean;
  /** null is the new, unsent chat. */
  activeId: string | null;
  chats: Record<string, ChatState>;
  /** Unsent composer text per chat. */
  drafts: Record<string, string>;
  /** Messages typed while a turn was running, sent when it finishes. */
  pendingSends: Record<string, string[]>;
  /** The file showing in the right pane, if any. */
  rightPane: { path: string; text: string; line?: number; lineTick?: number; source?: "dev" | "user" } | null;
  /** Session-only Developer mode. Never persisted; always starts off. */
  developerMode: boolean;
  /** Custom agent icon + dominant glow color (persisted in localStorage). */
  agentIcon: { src: string; glow: string } | null;
  setAgentIcon: (icon: { src: string; glow: string } | null) => void;
  setDeveloperMode: (on: boolean) => void;
  toggleDeveloperMode: () => void;
  /** Width of the right pane, as a fraction of the window, dragged by the user. */
  paneWidth: number;
  setPaneWidth: (width: number) => void;
  /**
   * The per-chat notes panel: open per conversation (pinned across restarts),
   * with the text kept locally so typing does not round-trip to disk per key.
   */
  notesOpen: Record<string, boolean>;
  notes: Record<string, string>;
  /** Width of the notes panel, as a fraction of the chat area, dragged by the user. */
  notesWidth: number;
  /** DOM slot in the sidebar where MemoryView portals its file tree/search controls. */
  memorySidebarSlot: HTMLElement | null;
  setMemorySidebarSlot: (slot: HTMLElement | null) => void;
  setNotesWidth: (width: number) => void;
  /** Open or close the notes panel for a chat, remembering the choice. */
  toggleNotes: (conversationId: string) => Promise<void>;
  loadNotes: (conversationId: string, force?: boolean) => Promise<void>;
  /** Save the notepad's text for a chat (the panel calls this on a debounce). */
  saveNotes: (conversationId: string, text: string) => Promise<void>;
  /** Files dropped into each chat, persisted per conversation. */
  media: Record<string, ConversationMedia[]>;
  loadMedia: (conversationId: string) => Promise<void>;
  addMedia: (conversationId: string, path: string) => Promise<void>;
  /** Mirror files uploaded through the phone into the desktop Chat Media list. */
  syncPortalMedia: (conversationId: string, paths: string[]) => Promise<void>;
  removeMedia: (conversationId: string, path: string) => Promise<void>;
  /** Selections the user pointed at, to be quoted in the next message. */
  references: FileRef[];
  /** Pick a file and open it in the right pane. */
  attachFiles: () => Promise<void>;
  /** Open a file dropped anywhere in the app, given its path. */
  openDroppedFile: (path: string, line?: number, source?: "dev" | "user") => Promise<void>;
  /** Remove the highlighted target line from the open code pane. */
  clearPaneLine: () => void;
  closePane: () => void;
  savePane: (text: string, path?: string, silent?: boolean) => Promise<void>;
  /** Adopt text that changed on disk without writing it back. */
  setPaneText: (text: string) => void;
  addReference: (reference: FileRef) => void;
  clearReferences: () => void;
  /** Working directory and model picked in the composer but not yet sent. */
  cwdOverrides: Record<string, string>;
  modelOverrides: Record<string, string>;
  /** The first message of a new chat, shown while its conversation is created. */
  pendingFirstMessage: ChatTextRow | null;
  /**
   * Transient toasts, newest last. A stack rather than one slot: a model load
   * and a finished turn can overlap, and the older message used to vanish.
   */
  notices: AppNotice[];
  /** Session history of error/warning notices, kept after toasts expire. */
  diagnostics: AppNotice[];
  clearDiagnostics: () => void;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  newAgentOpen: boolean;
  newAgentMode: "create" | "import";
  agentSettingsOpen: boolean;
  /** Conversation ids pinned to the top of the sidebar. */
  pinned: string[];
  /**
   * Tools the user allowed for the rest of this session. Held in memory only:
   * a restart asks again, which is the safe default for a permission grant.
   */
  sessionGrants: string[];

  bootstrap: () => Promise<void>;
  /**
   * Fill an empty preset list with the built-in presets, once. An empty list is
   * also what a user gets after deleting them all, so the seed is remembered in
   * local storage: deleting every preset must not bring them back.
   */
  seedPresets: (settings: AppSettings) => Promise<AppSettings>;
  handleEvent: (event: AppEvent) => void;
  refreshAgents: () => Promise<void>;
  refreshSubagents: (parentAgentId: string) => Promise<void>;
  refreshModels: (force?: boolean) => Promise<void>;
  selectAgent: (agentId: string, options?: { persist?: boolean }) => Promise<void>;
  createAgent: (input: { name?: string; model?: string; personality?: string; description?: string }) => Promise<void>;
  importAgent: (input: {
    path: string;
    name?: string;
    model?: string;
  }) => Promise<{ agent: AgentSummary; importedFiles: number; totalFiles: number; warnings: string[] }>;
  migrateMemory: (input: { name: string; source: string; text: string }) => Promise<{
    agent: AgentSummary;
    files: string[];
    prompt: string;
  }>;
  updateAgent: (update: AgentUpdate) => Promise<AgentSummary>;
  deleteAgent: () => Promise<void>;
  deleteSubagent: (agentId: string) => Promise<void>;
  openChat: (conversationId: string | null) => void;
  /** The attached local file shown in the in-app viewer, if any. */
  fileViewer: { path: string; name: string; kind: string } | null;
  openFileViewer: (file: { path: string; name: string; kind: string }) => void;
  closeFileViewer: () => void;
  /** Middle-right toast audio player opened from Chat Media's Play button. */
  audioToast: { path: string; name: string } | null;
  audioToastPlaying: boolean;
  openAudioToast: (path: string, name: string) => void;
  closeAudioToast: () => void;
  setAudioToastPlaying: (playing: boolean) => void;
  togglePin: (conversationId: string) => void;
  loadHistory: (conversationId: string, limit?: number) => Promise<void>;
  /** Re-read an idle local conversation so background subagent wakes appear live. */
  syncHistory: (conversationId: string) => Promise<void>;
  /** URLs the app handed the model for the most recent search, so the sources are visible. */
  lastSources: string[];
  setLastSources: (urls: string[]) => void;
  /** The app-side web search for the message being sent, shown as a tool row. */
  webSearch: { query: string; sources: string[]; done: boolean } | null;
  setWebSearch: (search: { query: string; sources: string[]; done: boolean } | null) => void;
  /** How web search is chosen: auto lets the agent decide, the others force it. */
  searchMode: SearchMode;
  setSearchMode: (mode: SearchMode) => void;
  /**
   * Presets picked in the composer, per conversation (NEW_CHAT for the unsent
   * one). They shape how the agent works, so they belong to the chat, never to
   * the app: a preset picked in one chat must not leak into another.
   */
  activePresets: Record<string, string[]>;
  togglePreset: (conversationId: string, name: string) => void;
  clearPresets: (conversationId: string) => void;
  preloading: { active: boolean; message: string; detail?: string } | null;
  performanceStatus: PerformanceStatus | null;
  turnProgress: { conversationId: string; percent: number; label: string; message?: string; done?: boolean; ts?: number } | null;
  commandConsole: {
    id: string;
    label: string;
    command: string;
    text: string;
    running: boolean;
    error?: boolean;
    updatedAt: number;
  } | null;
  sidebarHidden: boolean;
  toggleSidebar: () => void;
  turnSpeeds: Record<string, { tokens: number; seconds: number }>;
  modelSpeeds: Record<string, { tokens: number; seconds: number; turns?: number }>;
  /** Current-turn live sample per model, folded into the footer average while a turn runs. */
  liveModelSpeeds: Record<string, { tokens: number; seconds: number }>;
  /** Per-final-output turn stats, keyed `${conversationId}:${rowKey}`, persisted. */
  messageStats: Record<string, { tokens: number; seconds: number; tps?: number }>;
  recordTurnSpeed: (conversationId: string, tokens: number, seconds: number) => void;
  send: (
    text: string,
    outbound?: string,
    attachments?: string[],
    supervisor?: SupervisorMode,
    bypassDream?: boolean,
  ) => Promise<void>;
  /** Harness-level long research/task supervisor state per chat. */
  supervisors: Record<string, SupervisorState>;
  /** Resume requested while a turn was still running; fire when it ends. */
  pendingSupervisorResumes: Record<string, boolean>;
  refreshSupervisor: (conversationId: string) => Promise<void>;
  stopSupervisor: (conversationId: string) => Promise<void>;
  resumeSupervisor: (conversationId: string) => Promise<void>;
  dismissSupervisor: (conversationId: string) => Promise<void>;
  stop: () => void;
  respondApproval: (requestId: string, decision: ApprovalDecision) => void;
  /** Remember a tool for the rest of the session, and allow this call. */
  grantTool: (requestId: string, toolName: string) => void;
  revokeGrants: () => void;
  renameConversation: (conversationId: string, title: string) => Promise<void>;
  archiveConversation: (conversationId: string) => Promise<void>;
  unarchiveConversation: (conversationId: string) => Promise<void>;
  deleteConversation: (conversationId: string) => Promise<void>;
  /** Copy a chat into a new one so it can be taken in another direction. */
  branchChat: (conversationId: string) => Promise<void>;
  /** Copy a chat up to and including one message, then open the copy. */
  branchFrom: (conversationId: string, messageId: string) => Promise<void>;
  saveSettings: (update: SettingsUpdate) => Promise<void>;
  compactConversation: (conversationId: string) => Promise<void>;
  /** Conversation IDs with a manual compaction in flight. */
  compacting: Record<string, boolean>;
  loadProviders: () => Promise<void>;
  connectProvider: (input: {
    providerId: string;
    authMethodId?: string;
    fields: Record<string, string>;
  }) => Promise<void>;
  disconnectProvider: (input: { providerId: string; providerName?: string }) => Promise<void>;
  openMemory: () => void;
  loadMemory: () => Promise<void>;
  saveMemoryFile: (path: string, content: string) => Promise<void>;
  deleteMemoryFile: (path: string) => Promise<void>;
  openSettings: (tab: SettingsTab) => void;
  reconnect: () => void;
  pickCwd: () => Promise<void>;
  setCwd: (cwd: string) => void;
  setModel: (handle: string) => void;
  setDraft: (text: string) => void;
  setNotice: (message: string | null, kind?: AppNotice["kind"], detail?: string) => void;
  /**
   * Post a long-running job's toast and get back the handle to update it:
   * `update(progress, message?)` while it runs, `finish(...)` to turn it into
   * the outcome. Removes itself once finished, or after `dismissNotice`.
   */
  startNotice: (message: string, detail?: string) => {
    id: number;
    update: (progress: number, message?: string) => void;
    finish: (message: string, kind: AppNotice["kind"], detail?: string) => void;
  };
  dismissNotice: (id: number) => void;
  setSettingsOpen: (open: boolean) => void;
  setNewAgentOpen: (open: boolean, mode?: "create" | "import") => void;
  setAgentSettingsOpen: (open: boolean) => void;
  /** A send held while Dream is using the local model; resolved by the user. */
  dreamPrompt: {
    rawText: string;
    outboundText?: string;
    attachments?: string[];
    supervisor?: SupervisorMode;
  } | null;
  /** Manual Dream request deferred until active turns finish. */
  pendingDream: { agentId: string; conversationId: string; args?: string } | null;
  /** While true, auto/manual Dream waits until the user's next turn ends. */
  dreamPausedUntilTurnEnd: boolean;
  dismissDreamPrompt: () => void;
  pauseDreamAndSend: () => Promise<void>;
  requestDream: (
    agentId: string,
    conversationId: string,
    args?: string,
  ) => Promise<{ ok: boolean; output?: string; error?: string; queued?: boolean }>;
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** How many toasts stay on screen; older ones fall off the top of the stack. */
const MAX_NOTICES = 4;

/**
 * Ids only need to be unique within a session (they key the toast list), so a
 * counter is enough and two notices in the same millisecond cannot collide the
 * way Date.now() ids did.
 */
let noticeCounter = 0;
function nextNoticeId(): number {
  noticeCounter += 1;
  return noticeCounter;
}

/**
 * Append one toast to a list, collapsing a repeat of the same message and tone
 * into a single entry: a retry loop should not stack five identical errors.
 */
function pushNotice(
  list: AppNotice[],
  message: string,
  kind: AppNotice["kind"],
  detail?: string,
  progress?: number,
): AppNotice[] {
  return [
    ...list.filter((item) => !(item.message === message && item.kind === kind)),
    { id: nextNoticeId(), message, kind, detail, progress },
  ].slice(-MAX_NOTICES);
}

function patchChat(
  state: AppState,
  conversationId: string,
  patch: (chat: ChatState) => Partial<ChatState>,
): Pick<AppState, "chats"> {
  const chat = state.chats[conversationId] ?? EMPTY_CHAT;
  return { chats: { ...state.chats, [conversationId]: { ...chat, ...patch(chat) } } };
}

function upsertConversation(
  list: ConversationSummary[],
  conversation: ConversationSummary,
): ConversationSummary[] {
  return [conversation, ...list.filter((item) => item.id !== conversation.id)].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
}

/**
 * The tools that may change this machine or spend money. Everything else runs
 * without a prompt: reading a file or sending a message is not a decision that
 * needs a human, and asking about it trains the user to approve blindly.
 */
const CRITICAL_TOOL =
  /^(Bash|Write|Edit|MultiEdit|NotebookEdit|KillShell|Agent|Task)$|mcp__.*(write|edit|delete|remove|exec|run|shell|kill|move|rename|upload|post|put|patch)/i;

export function isCriticalTool(toolName: string): boolean {
  return CRITICAL_TOOL.test(toolName);
}

const CLEARED = {
  compacting: {},
  supervisors: {},
  agents: [],
  subagents: [],
  agentsLoaded: false,
  agentId: null,
  models: [],
  providers: null,
  view: "chat",
  memory: null,
  conversations: [],
  conversationsLoaded: false,
  activeId: null,
  chats: {},
  pendingFirstMessage: null,
  sessionGrants: [],
} satisfies Partial<AppState>;

const PINS_KEY = "oss-ui.pins";
const SPEED_KEY = "oss-ui.turnSpeed";

/** The last model picked anywhere, so a new chat starts on it instead of the agent default. */
const MODEL_KEY = "oss-ui.model";

/** The last model the user picked, if any. */
function readLastModel(): string | null {
  try {
    return globalThis.localStorage?.getItem(MODEL_KEY) || null;
  } catch {
    return null;
  }
}

/** Totals per conversation, so a chat remembers how fast it actually ran. */
function readTurnSpeeds(): Record<string, { tokens: number; seconds: number }> {  try {
    const raw = window.localStorage.getItem(SPEED_KEY) ?? "{}";
    return JSON.parse(raw) as Record<string, { tokens: number; seconds: number }>;
  } catch {
    return {};
  }
}

const MESSAGE_STATS_KEY = "letta.messageStats";
function readMessageStats(): Record<string, { tokens: number; seconds: number }> {
  try {
    return JSON.parse(window.localStorage.getItem(MESSAGE_STATS_KEY) ?? "{}") as Record<
      string,
      { tokens: number; seconds: number }
    >;
  } catch {
    return {};
  }
}
function messageStatKey(conversationId: string, row: ChatTextRow): string {
  return `${conversationId}:${row.messageId ? `m:${row.messageId}` : `k:${row.key}`}`;
}
function saveMessageStats(stats: Record<string, { tokens: number; seconds: number }>): void {
  try {
    window.localStorage.setItem(MESSAGE_STATS_KEY, JSON.stringify(stats));
  } catch {
    // storage is best-effort
  }
}

const LAST_TURNS_KEY = "letta.lastTurns";
type SavedTurnStats = { lastTurn?: ChatState["lastTurn"]; lastTurnCancelled?: boolean };
let savedTurns: Record<string, SavedTurnStats> = (() => {
  try {
    return JSON.parse(window.localStorage.getItem(LAST_TURNS_KEY) ?? "{}") as Record<string, SavedTurnStats>;
  } catch {
    return {};
  }
})();

function saveLastTurn(conversationId: string, stats: SavedTurnStats): void {
  savedTurns = { ...savedTurns, [conversationId]: stats };
  try {
    window.localStorage.setItem(LAST_TURNS_KEY, JSON.stringify(savedTurns));
  } catch {
    // storage is best-effort
  }
}

/** Chats pinned to the top of the sidebar, newest pin first. */
function readPinned(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(PINS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function writePinned(pinned: string[]): void {
  try {
    globalThis.localStorage?.setItem(PINS_KEY, JSON.stringify(pinned));
  } catch {
    // Nothing pinned is better than a broken store.
  }
  // The phone portal orders its conversation switcher from this mirror.
  try {
    void window.bridge?.savePinnedChats?.(pinned);
  } catch {
    // The portal mirror is optional; localStorage stays the source of truth here.
  }
}

// Push the current pins to the main process on startup as well, so the mirror
// exists before the first pin/unpin of the session.
if (typeof window !== "undefined") {
  queueMicrotask(() => writePinned(readPinned()));
}

const DRAFTS_KEY = "oss-ui.drafts";

/** Unsent composer text per chat (NEW_CHAT included), restored after a restart. */
function readDrafts(): Record<string, string> {
  try {
    const raw = globalThis.localStorage?.getItem(DRAFTS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

function writeDrafts(drafts: Record<string, string>): void {
  try {
    // Empty drafts are dropped so the map does not grow with dead chats.
    const kept = Object.fromEntries(Object.entries(drafts).filter(([, value]) => value.trim().length > 0));
    globalThis.localStorage?.setItem(DRAFTS_KEY, JSON.stringify(kept));
  } catch {
    // A full or blocked storage just means the draft is not carried across restarts.
  }
}

const lastChatKey = (agentId: string) => `oss-ui.lastChat.${agentId}`;

/** How wide the right pane was last left, clamped to what the layout allows. */
const PANE_WIDTH_KEY = "oss-ui.paneWidth";
const DEFAULT_PANE_WIDTH = 0.44;
const MIN_PANE_WIDTH = 0.2;
const MAX_PANE_WIDTH = 0.75;

const NOTES_WIDTH_KEY = "oss-ui.notesWidth";
let paneWidthSaveTimer: ReturnType<typeof setTimeout> | undefined;
let notesWidthSaveTimer: ReturnType<typeof setTimeout> | undefined;
function saveWidthSoon(key: string, value: number, which: "pane" | "notes"): void {
  if (which === "pane") clearTimeout(paneWidthSaveTimer);
  else clearTimeout(notesWidthSaveTimer);
  const timer = setTimeout(() => {
    try { globalThis.localStorage?.setItem(key, String(value)); } catch { /* width still applies this session */ }
  }, 120);
  if (which === "pane") paneWidthSaveTimer = timer;
  else notesWidthSaveTimer = timer;
}
const DEFAULT_NOTES_WIDTH = 0.5;
const MIN_NOTES_WIDTH = 0.2;
const MAX_NOTES_WIDTH = 0.8;

function readPaneWidth(): number {
  try {
    const raw = Number(globalThis.localStorage?.getItem(PANE_WIDTH_KEY));
    if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_PANE_WIDTH;
    return Math.min(MAX_PANE_WIDTH, Math.max(MIN_PANE_WIDTH, raw));
  } catch {
    return DEFAULT_PANE_WIDTH;
  }
}

function readNotesWidth(): number {
  try {
    const raw = Number(globalThis.localStorage?.getItem(NOTES_WIDTH_KEY));
    if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_NOTES_WIDTH;
    return Math.min(MAX_NOTES_WIDTH, Math.max(MIN_NOTES_WIDTH, raw));
  } catch {
    return DEFAULT_NOTES_WIDTH;
  }
}

/** Reopen the conversation that was on screen when the app last closed. */
function readLastChat(agentId: string): string | null {
  try {
    return globalThis.localStorage?.getItem(lastChatKey(agentId)) ?? null;
  } catch {
    return null;
  }
}

function writeLastChat(agentId: string, conversationId: string): void {
  try {
    globalThis.localStorage?.setItem(lastChatKey(agentId), conversationId);
  } catch {
    // Private mode or a cleared store: remember nothing rather than fail.
  }
}

type StreamMeter = { chars: number; baseline: number; countedChars: number; last: number; lastDeltaAt: number; activeMs: number; tps: number };
const streamMeters = new Map<string, StreamMeter>();

/** Model-generated characters only: assistant/reasoning text + tool call arguments. */
function generatedChars(rows: ChatRow[]): number {
  let chars = 0;
  for (const row of rows) {
    if (row.kind === "assistant" || row.kind === "reasoning") chars += row.text.length;
    else if (row.kind === "tool_call") {
      try {
        chars += JSON.stringify(row.toolInput ?? {}).length;
      } catch {
        // non-serializable tool input is not generated text we can count
      }
    }
  }
  return chars;
}

/** Generated chars belonging to the current turn only (skips mid-turn user rows). */
function generatedTurnChars(rows: ChatRow[]): number {
  let chars = 0;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (!row) continue;
    if (row.kind === "user") {
      if (row.midTurn) continue;
      break;
    }
    if (row.kind === "assistant" || row.kind === "reasoning") chars += row.text.length;
    else if (row.kind === "tool_call") {
      try {
        chars += JSON.stringify(row.toolInput ?? {}).length;
      } catch {
        // ignore
      }
    }
  }
  return chars;
}

const contextSyncRetries = new Map<string, number>();
let connectionRetryTimer: ReturnType<typeof setTimeout> | undefined;
let connectionRetryAttempt = 0;
function clearConnectionRetry(): void {
  if (connectionRetryTimer !== undefined) {
    clearTimeout(connectionRetryTimer);
    connectionRetryTimer = undefined;
  }
}

export const useAppStore = create<AppState>((set, get) => ({
  settings: null,
  pinned: readPinned(),
  connection: null,
  connectionRecovering: false,
  connectionAttempts: 0,
  ...CLEARED,
  drafts: readDrafts(),
  cwdOverrides: {},
  modelOverrides: {},
  pendingSends: {},
  fileViewer: null,
  audioToast: null,
  audioToastPlaying: false,
  rightPane: null,
  developerMode: false,
  agentIcon: (() => {
    try {
      const raw = localStorage.getItem("oss-ui.agent.icon");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { src?: string; glow?: string };
      return parsed.src && parsed.glow ? { src: parsed.src, glow: parsed.glow } : null;
    } catch {
      return null;
    }
  })(),
  paneWidth: readPaneWidth(),
  notesOpen: {},
  notes: {},
  notesWidth: readNotesWidth(),
  memorySidebarSlot: null,
  media: {},
  lastSources: [],
  preloading: null,
  performanceStatus: null,
  pendingSupervisorResumes: {},
  turnProgress: null,
  sidebarHidden: (() => {
    try {
      return window.localStorage.getItem("oss-ui.sidebarHidden") === "1";
    } catch {
      return false;
    }
  })(),
  turnSpeeds: readTurnSpeeds(),
  modelSpeeds: readModelSpeeds(),
  liveModelSpeeds: {},
  messageStats: readMessageStats(),
  references: [],
  notices: [],
  diagnostics: [],
  commandConsole: null,
  settingsOpen: false,
  settingsTab: "connection",
  newAgentOpen: false,
  newAgentMode: "create",
  agentSettingsOpen: false,

  bootstrap: async () => {
    const [loaded, connection, pins] = await Promise.all([
      api.getSettings(),
      api.getConnection(),
      api.getNotesPins(),
    ]);
    let settings = await get().seedPresets(loaded);
    const upgraded = upgradePresets(settings.presets ?? []);
    if (upgraded.changed) {
      try {
        settings = await api.updateSettings({ presets: upgraded.presets });
      } catch {
        settings = { ...settings, presets: upgraded.presets };
      }
    }
    // Pinned notepads reopen with their chat, from the last session's choice.
    const savedSearch = settings.searchMode === "auto" || settings.searchMode === "always" ? settings.searchMode : "off";
    set({ settings, notesOpen: pins.open, searchMode: savedSearch });
    try {
      window.bridge?.setPortalSearchMode?.(savedSearch);
    } catch {
      // best effort
    }
    get().handleEvent({ type: "connection", state: connection });
  },

  seedPresets: async (settings) => {
    if ((settings.presets?.length ?? 0) > 0) return settings;
    // The marker lives in settings.json, not localStorage: a fresh profile with
    // an old localStorage marker could otherwise wipe every built-in preset.
    if (settings.presetsSeeded) return settings;
    try {
      return await api.updateSettings({ presets: DEFAULT_PRESETS });
    } catch {
      // A settings write that fails leaves the app usable with no presets.
      return settings;
    }
  },

  // ---- Main-process event reducer -----------------------------------------
  // Every AppEvent lands here: connection state/auto-retry, turn lifecycle,
  // streamed rows/activity/progress, approvals, model preloading, notices and
  // portal mirroring. Components only dispatch actions; state mutation lives here.
  handleEvent: (event) => {
    switch (event.type) {
      case "performance.updated": {
        set({ performanceStatus: event.status });
        break;
      }
      case "command.console": {
        set((state) => {
          const current =
            state.commandConsole && state.commandConsole.id === event.id
              ? state.commandConsole
              : { id: event.id, label: event.label, command: event.command, text: "", running: true, error: false, updatedAt: Date.now() };
          const text = `${current.text}${event.text || ""}`.slice(-12_000);
          return {
            commandConsole: {
              ...current,
              text,
              running: !event.done,
              error: event.error ?? current.error,
              updatedAt: Date.now(),
            },
          };
        });
        break;
      }
      case "connection": {
        const previous = get().connection;
        const state = event.state;
        if (state.status === "ready") {
          clearConnectionRetry();
          connectionRetryAttempt = 0;
          set({ connection: state, connectionRecovering: false, connectionAttempts: 0 });
          if (previous?.status !== "ready") void get().refreshAgents();
          break;
        }
        const lostAfterReady = previous?.status === "ready";
        if (lostAfterReady) {
          // Agents and conversations belong to the backend that just went away.
          set(CLEARED);
          if (state.status === "error") {
            get().setNotice("Lost the connection to the backend - retrying automatically", "error", state.error);
          }
        }
        if (state.status === "error") {
          const attempt = connectionRetryAttempt;
          const willRetry = attempt < 3;
          clearConnectionRetry();
          if (willRetry) {
            const delay = [1500, 3500, 7000][attempt] ?? 7000;
            connectionRetryAttempt = attempt + 1;
            connectionRetryTimer = setTimeout(() => {
              connectionRetryTimer = undefined;
              void Promise.resolve(api.reconnect()).catch(() => undefined);
            }, delay);
          }
          set({
            connection: state,
            connectionRecovering: willRetry,
            connectionAttempts: willRetry ? attempt + 1 : attempt,
          });
          break;
        }
        set({ connection: state, connectionRecovering: true });
        break;
      }
      case "turn.started":
        {
          const base = generatedChars(get().chats[event.conversationId]?.rows ?? []);
          streamMeters.set(event.conversationId, { chars: base, baseline: base, countedChars: 0, last: Date.now(), lastDeltaAt: 0, activeMs: 0, tps: 0 });
        }
        set((state) => ({
          // The search row belongs to the message that was just sent; once its
          // turn is running the conversation's own rows are the record.
          webSearch: null,
          ...patchChat(state, event.conversationId, (existing) => ({
            running: true,
            // Supervisor continuations are one seamless run: keep the original
            // start so the live elapsed time and cumulative footer do not reset.
            startedAt:
              event.autoContinuation && existing.startedAt ? existing.startedAt : Date.now(),
            error: null,
            activity: "Starting",
            lastTurnCancelled: false,
            liveTps: undefined,
          })),
        }));
        break;
      case "notes.updated": {
        set((state) => ({
          notes: { ...state.notes, [event.conversationId]: event.text },
        }));
        break;
      }
      case "supervisor.updated": {
        set((state) => {
          const supervisors = { ...state.supervisors };
          if (event.state) supervisors[event.conversationId] = event.state;
          else delete supervisors[event.conversationId];
          const chat = state.chats[event.conversationId];
          if (!chat || !event.state) return { supervisors };
          const active = event.state.status === "running" || event.state.status === "continuing";
          if (active) {
            // Keep the chat visually running through the short gap between
            // supervisor turns, so no artificial "turn ended" footer flashes.
            return {
              supervisors,
              ...patchChat(state, event.conversationId, (existing) => ({
                running: true,
                startedAt: existing.startedAt ?? event.state!.startedAt,
                error: null,
              })),
            };
          }
          if (["completed", "stopped", "stalled", "blocked", "failed", "paused"].includes(event.state.status)) {
            return {
              supervisors,
              ...patchChat(state, event.conversationId, () => ({
                running: false,
                activity: null,
                approvals: [],
              })),
            };
          }
          return { supervisors };
        });
        break;
      }
      case "turn.rows": {
        const now = Date.now();
        const beforeRows = get().chats[event.conversationId]?.rows ?? [];
        const base = generatedChars(beforeRows);
        const existing = streamMeters.get(event.conversationId) ?? { chars: base, baseline: base, countedChars: 0, last: now, lastDeltaAt: 0, activeMs: 0, tps: 0 };
        let nextLive = existing.tps || undefined;
        set((state) =>
          patchChat(state, event.conversationId, (chat) => {
            const rows = upsertRows(chat.rows, event.rows);
            const total = generatedChars(rows);
            const delta = total - existing.chars;
            const gap = Math.max(0, (now - existing.last) / 1000);
            if (delta > 0) {
              // First chunk after prefill/tool wait arrives with an unknown
              // generation duration (gap > 5s): do not charge its tokens to a
              // tiny subsequent interval, which caused 3k tok/s spikes.
              const measurable = gap > 0 && gap < 5;
              if (measurable) {
                existing.activeMs += gap * 1000;
                existing.countedChars += delta;
              }
              existing.chars = total;
              existing.last = now;
              existing.lastDeltaAt = now;
              if (measurable && existing.activeMs > 0 && existing.countedChars > 0) {
                existing.tps = Math.round((existing.countedChars / 4) / (existing.activeMs / 1000));
                nextLive = existing.tps;
              } else if (!measurable) {
                nextLive = undefined;
              }
            } else {
              // No generated output: tool work / waiting. Do not show a frozen stale number.
              if (now - existing.last > 3000) nextLive = undefined;
              if (gap > 5) existing.last = now;
            }
            streamMeters.set(event.conversationId, existing);
            return { rows, liveTps: nextLive };
          }),
        );
        const model =
          get().modelOverrides[event.conversationId] ??
          get().settings?.lastModel ??
          get().conversations.find((item) => item.id === event.conversationId)?.model;
        if (model && existing.activeMs > 0) {
          set((state) => ({
            liveModelSpeeds: {
              ...state.liveModelSpeeds,
              [model]: { tokens: Math.max(0, existing.countedChars / 4), seconds: existing.activeMs / 1000 },
            },
          }));
        }
        break;
      }
      case "turn.rows.removed": {
        const removed = new Set(event.keys);
        set((state) =>
          patchChat(state, event.conversationId, (chat) => ({
            rows: chat.rows.filter((row) => !removed.has(row.key)),
          })),
        );
        break;
      }
      case "turn.progress": {
        set({
          turnProgress: event.done
            ? { ...event, done: true }
            : { conversationId: event.conversationId, percent: event.percent, label: event.label, message: event.message, done: false, ts: event.ts ?? Date.now() },
        });
        break;
      }
      case "turn.activity":
        set((state) =>
          patchChat(state, event.conversationId, () => ({ activity: event.activity })),
        );
        break;
      case "turn.finished": {
        // Measure the turn before startedAt is cleared: the average rate pinned in
        // the chat is what tells him whether a model is worth using.
        const chat = get().chats[event.conversationId];
        let finishedTurn: ChatState["lastTurn"];
        let finishedTurnTps: number | undefined;
        if (chat?.startedAt) {
          const seconds = (Date.now() - chat.startedAt) / 1000;
          const meter = streamMeters.get(event.conversationId);
          streamMeters.delete(event.conversationId);
          let tools = 0;
          for (let index = chat.rows.length - 1; index >= 0; index -= 1) {
            const row = chat.rows[index];
            if (!row) continue;
            if (row.kind === "user") {
              if (row.midTurn) continue;
              break;
            }
            if (row.kind === "tool_call") tools += 1;
          }
          const chars = meter ? Math.max(0, meter.chars - meter.baseline) : generatedTurnChars(chat.rows);
          const tokens = Math.ceil(chars / 4);
          if (seconds > 0.2 && tokens > 0) {
            const decodeSeconds = meter && meter.activeMs > 0 ? meter.activeMs / 1000 : seconds;
            const measuredTokens = meter && meter.countedChars > 0 ? meter.countedChars / 4 : tokens;
            const tps = meter && meter.tps > 0 ? meter.tps : Math.round(measuredTokens / Math.max(0.1, decodeSeconds));
            const rounded = Math.round(seconds * 10) / 10;
            finishedTurn = { tokens, seconds: rounded, tools };
            get().recordTurnSpeed(event.conversationId, measuredTokens, decodeSeconds);
            finishedTurnTps = tps;
          }
        }
        let nextStats = get().messageStats;
        if (finishedTurn && chat) {
          let lastAssistant: ChatTextRow | null = null;
          for (let index = chat.rows.length - 1; index >= 0; index -= 1) {
            const row = chat.rows[index];
            if (row && row.kind === "assistant") {
              lastAssistant = row;
              break;
            }
          }
          if (lastAssistant) {
            nextStats = {
              ...nextStats,
              [messageStatKey(event.conversationId, lastAssistant)]: {
                tokens: finishedTurn.tokens,
                seconds: finishedTurn.seconds,
                ...(finishedTurnTps ? { tps: finishedTurnTps } : {}),
              },
            };
            saveMessageStats(nextStats);
          }
        }
        const finishedModel =
          get().modelOverrides[event.conversationId] ??
          get().settings?.lastModel ??
          get().conversations.find((item) => item.id === event.conversationId)?.model;
        const supervisorActive = ["running", "continuing"].includes(
          get().supervisors[event.conversationId]?.status ?? "",
        );
        const finishedLastTurn = finishedTurn ?? chat?.lastTurn;
        if (finishedLastTurn) {
          saveLastTurn(event.conversationId, {
            lastTurn: finishedLastTurn,
            lastTurnCancelled: Boolean(event.cancelled || event.error),
          });
        }
        set((state) => ({
          liveModelSpeeds: (() => {
            if (!finishedModel) return state.liveModelSpeeds;
            const next = { ...state.liveModelSpeeds };
            delete next[finishedModel];
            return next;
          })(),
          ...patchChat(state, event.conversationId, () => ({
            running: false,
            startedAt: supervisorActive ? chat?.startedAt : undefined,
            liveTps: undefined,
            lastTurn: finishedTurn ?? chat?.lastTurn,
            lastTurnCancelled: Boolean(event.cancelled || event.error),
            activity: null,
            approvals: [],
            // The search row belongs to the turn that is now over: leaving it
            // behind made a search look like a message in the chat history.
            webSearch: null,
            error: event.error ?? null,
          })),
          // Stats are top-level AppState, keyed by conversation + message id.
          messageStats: nextStats,
        }));
        // Resume a supervisor that was waiting for this active turn to end.
        if (get().pendingSupervisorResumes[event.conversationId]) {
          set((state) => {
            const next = { ...state.pendingSupervisorResumes };
            delete next[event.conversationId];
            return { pendingSupervisorResumes: next };
          });
          setTimeout(() => void get().resumeSupervisor(event.conversationId), 250);
        }
        // When the last running turn ends, release a paused Dream and start any
        // manual Dream request that was queued behind the turn.
        setTimeout(() => {
          const state = get();
          if (Object.values(state.chats).some((chat) => chat.running)) return;
          if (state.dreamPausedUntilTurnEnd) set({ dreamPausedUntilTurnEnd: false });
          const queued = state.pendingDream;
          if (queued) {
            set({ pendingDream: null });
            void state.requestDream(queued.agentId, queued.conversationId, queued.args);
          }
        }, 350);
        // Reconcile live stream rows with persisted history right away; live
        // stream deltas can use synthetic keys, so leaving them until the idle
        // poll made completed turns flash duplicated reasoning/tool rows.
        setTimeout(() => {
          const current = get().chats[event.conversationId];
          if (current && !current.running && get().activeId === event.conversationId) {
            void get().syncHistory(event.conversationId);
          }
        }, 180);
        // The agent may have rewritten its memory during the turn.
        if (get().view === "memory") void get().loadMemory();
        // A turn that ends in another chat is otherwise invisible: the sidebar only
        // shows a timestamp, so a background answer would sit unread.
        if (get().activeId !== event.conversationId) {
          const title = get().conversations.find((item) => item.id === event.conversationId)?.title;
          get().setNotice(
            event.error ? "A background turn failed" : "A background turn finished",
            event.error ? "error" : "done",
            [title, event.error].filter(Boolean).join(" · ") || "another chat",
          );
        } else if (event.error) {
          // In the chat on screen the transcript shows the failure, but the
          // toast still carries the reason after the inline row scrolls away.
          get().setNotice("The turn failed", "error", event.error);
        }
        // A message typed while the turn was running goes out now.
        {
          const queued = get().pendingSends[event.conversationId] ?? [];
          const [next, ...rest] = queued;
          if (next) {
            set((state) => ({
              pendingSends: { ...state.pendingSends, [event.conversationId]: rest },
            }));
            if (get().activeId === event.conversationId) void get().send(next);
          }
        }
        break;
      }
      case "approval.requested": {
        const request = event.request;
        const isQuestion = request.toolName === "AskUserQuestion";
        // Resolution order: a saved answer, then the critical-tool default, then
        // a session grant. Questions always surface; a permission is not an answer.
        const saved = get().settings?.toolPolicies?.[request.toolName];
        const policy = isQuestion
          ? "ask"
          : (saved ?? (isCriticalTool(request.toolName) ? "ask" : "allow"));
        if (policy === "allow") {
          void api.respondApproval(event.conversationId, request.requestId, { behavior: "allow" });
          break;
        }
        if (policy === "deny") {
          void api.respondApproval(event.conversationId, request.requestId, {
            behavior: "deny",
            message: `Blocked by your saved permission for ${request.toolName}.`,
          });
          break;
        }
        // A tool granted for this session also answers itself.
        if (!isQuestion && get().sessionGrants.includes(request.toolName)) {
          void api.respondApproval(event.conversationId, request.requestId, { behavior: "allow" });
          break;
        }
        set((state) =>
          patchChat(state, event.conversationId, (chat) => ({
            approvals: [
              ...chat.approvals.filter((item) => item.requestId !== request.requestId),
              request,
            ],
          })),
        );
        break;
      }
      case "approval.resolved":
        set((state) =>
          patchChat(state, event.conversationId, (chat) => ({
            approvals: chat.approvals.filter((item) => item.requestId !== event.requestId),
          })),
        );
        break;
      case "conversation.updated":
        if (event.conversation.agentId !== get().agentId) break;
        // Follow the conversation as it changes so a restart lands on the right one.
        if (get().activeId === event.conversation.id) {
          writeLastChat(event.conversation.agentId, event.conversation.id);
        }
        set((state) => ({
          conversations: upsertConversation(state.conversations, event.conversation),
        }));
        break;
      case "portal.sent": {
        // The phone's message itself: a desktop send draws this bubble from the
        // composer before sending, a phone send has to be added here or the
        // latest message stays missing from the transcript until a reload.
        const wasRunning = Boolean(get().chats[event.conversationId]?.running);
        const row = optimisticUserRow(event.text, event.otid, wasRunning);
        const sentPaths = parseAttachments(event.text).attachments.map((att) => att.path);
        if (sentPaths.length) void get().syncPortalMedia(event.conversationId, sentPaths);
        set((state) =>
          patchChat(state, event.conversationId, (chat) => ({
            rows: upsertRows(chat.rows, [row]),
          })),
        );
        break;
      }
      case "conversation.deleted": {
        set((state) => {
          const chats = { ...state.chats };
          delete chats[event.conversationId];
          const pinned = state.pinned.filter((id) => id !== event.conversationId);
          if (pinned.length !== state.pinned.length) writePinned(pinned);
          return {
            chats,
            pinned,
            conversations: state.conversations.filter((item) => item.id !== event.conversationId),
            activeId: state.activeId === event.conversationId ? null : state.activeId,
          };
        });
        break;
      }
      case "portal.open": {
        // The phone portal started or finished a turn: refresh the sidebar, and
        // either open that chat or, when it is already on screen, pull its
        // transcript again so the phone's messages and tool work show up here.
        const agentId = get().agentId;
        const conversationId = event.conversationId;
        if (!agentId || !conversationId) break;
        const show = () => {
          const current = get().activeId;
          const drafting = (get().drafts[current ?? NEW_CHAT] ?? "").trim().length > 0;
          if (current === conversationId) void get().loadHistory(conversationId);
          // Never yank the user off a chat they are in the middle of writing in.
          else if (!drafting) get().openChat(conversationId);
        };
        void api
          .listConversations(agentId)
          .then((conversations) => {
            set({ conversations, conversationsLoaded: true });
            show();
          })
          .catch(show);
        break;
      }
      case "model.preloading": {
        set({
          preloading: event.active
            ? { active: true, message: event.message ?? "Preloading model...", detail: event.detail }
            : null,
        });
        break;
      }
      case "models.changed": {
        // Startup broadcasts can arrive before the control socket target exists.
        // Wait for ready; the ready handler refreshes models/providers anyway.
        const connection = get().connection;
        if (connection?.status !== "ready") break;
        void get().refreshModels(true);
        if (connection.providers) void get().loadProviders();
        break;
      }
      case "notice": {
        // Main-process jobs (startup model / Strata loads) keep one fixed source
        // id while emitting progress every second. Retain that source id on the
        // toast so repeated progress updates replace the same toast instead of
        // stacking one per tick, and an outcome replaces its progress toast.
        const { notice } = event;
        const sourceId = notice.id;
        set((state) => {
          const existing = state.notices.find(
            (item) => item.sourceId === sourceId || item.id === sourceId,
          );
          // Same message: refresh the progress text, keep the id and its timer.
          if (existing && existing.message === notice.message && existing.kind === notice.kind) {
            return {
              notices: state.notices.map((item) =>
                item.id === existing.id
                  ? { ...item, detail: notice.detail, progress: notice.progress }
                  : item,
              ),
            };
          }
          // New message or outcome: replace this job's previous toast and give
          // the result a fresh store id so the timer and chime re-arm.
          return {
            notices: [
              ...state.notices.filter(
                (item) => item.sourceId !== sourceId && item.id !== sourceId,
              ),
              { ...notice, id: nextNoticeId(), sourceId },
            ].slice(-MAX_NOTICES),
          };
        });
        break;
      }
      case "menu":
        if (event.command === "new-chat") get().openChat(null);
        else if (event.command === "settings") get().openSettings("connection");
        break;
    }
  },

  refreshSubagents: async (parentAgentId) => {
    try {
      set({ subagents: await api.listSubagents(parentAgentId) });
    } catch {
      // Sub-agent visibility is best effort; the main UI still works.
    }
  },

  refreshAgents: async () => {
    try {
      const [agents, settings] = await Promise.all([api.listAgents(), api.getSettings()]);
      set({ agents, agentsLoaded: true, settings });
      await get().refreshModels();
      const models = get().models;
      // If the remembered model differs from a stale local agent default (for
      // example after loading Qwen4 while the agent still said Dory2), align it
      // so new chats and reflection turns use the actual selected model.
      const remembered = settings.lastModel;
      const chosen = remembered ? resolveRememberedModel(remembered, models) : null;
      const target = chosen ? catalogHandle(serverModelHandle(chosen, models), models) : null;
      const localAgent = agents.find((item) => item.id === settings.agentId);
      if (target && localAgent?.model?.startsWith("llama-cpp/") && localAgent.model !== target) {
        void Promise.resolve(api.updateAgent(localAgent.id, { model: target }))
          .then((agent) => {
            if (!agent) return;
            set((current) => ({
              agents: current.agents.map((item) => (item.id === agent.id ? agent : item)),
            }));
          })
          .catch(() => undefined);
      }
      const connection = get().connection;
      if (connection?.status === "ready" && connection.providers) void get().loadProviders();

      const stored = agents.find((agent) => agent.id === settings.agentId)?.id;
      const agentId = stored ?? agents[0]?.id ?? null;
      if (agentId) await get().selectAgent(agentId, { persist: Boolean(stored) });
      const currentId = get().agentId;
      const primaryId =
        agents.find((agent) => agent.id === currentId)?.id ??
        get().subagents.find((agent) => agent.id === currentId)?.parentAgentId ??
        agentId;
      if (primaryId) void get().refreshSubagents(primaryId);
      else {
        set({
          agentId: null,
          conversations: [],
          conversationsLoaded: true,
          activeId: null,
          view: "chat",
          memory: null,
        });
      }
    } catch (error) {
      set({ agentsLoaded: true, notices: pushNotice([], errorMessage(error), "error") });
    }
  },

  /**
   * Re-reads the model list. Provider availability changes independently of the
   * connection — a BYOK server can start long after the app — so the picker
   * refreshes on open instead of relying on the one fetch at connect time.
   * `force` bypasses the backend's availability cache (a few seconds of
   * provider probes), needed when a provider just came back up. Keeps the
   * previous list on failure; the next open retries.
   */
  refreshModels: async (force = false) => {
    try {
      set({ models: await api.listModels(force) });
    } catch {
      // A stale list beats an empty one.
    }
  },

  selectAgent: async (agentId, options) => {
    const chosenSubagent = get().subagents.find((agent) => agent.id === agentId);
    const modelOverrides = { ...get().modelOverrides };
    delete modelOverrides[NEW_CHAT];
    // Switching agents resets the new-chat model to the new agent's default.
    try {
      globalThis.localStorage?.removeItem(MODEL_KEY);
    } catch {
      // Storage is best effort.
    }
    set({
      modelOverrides,
      agentId,
      conversations: [],
      conversationsLoaded: false,
      activeId: null,
      pendingFirstMessage: null,
      view: "chat",
      memory: null,
    });
    // Only a real choice is remembered. An automatic fallback still shows the agent
    // it picked, but must not overwrite the user's preference.
    if (options?.persist !== false && !chosenSubagent) {
      void api
        .updateSettings({ agentId })
        .then((settings) => set({ settings }))
        .catch(() => undefined);
    }
    try {
      const conversations = await api.listConversations(agentId);
      if (get().agentId === agentId) {
        set({ conversations, conversationsLoaded: true });
        const last = readLastChat(agentId);
        const lastItem = last ? conversations.find((item) => item.id === last) : undefined;
        const recent = conversations.filter((item) => !item.archived);
        if (last && last !== NEW_CHAT && !get().activeId && lastItem && !lastItem.archived) {
          get().openChat(last);
        } else if (last && last !== NEW_CHAT && lastItem?.archived && !get().activeId) {
          // A relaunch must land on a new chat, never reopen an archived chat.
          writeLastChat(agentId, NEW_CHAT);
        } else if (chosenSubagent && !get().activeId && recent[0]) {
          get().openChat(recent[0].id);
        }
        if (!chosenSubagent) void get().refreshSubagents(agentId);
      }
    } catch (error) {
      if (get().agentId === agentId) {
        set({
          conversationsLoaded: true,
          notices: pushNotice(get().notices, errorMessage(error), "error"),
        });
      }
    }
  },

  createAgent: async (input) => {
    const agent = await api.createAgent(input);
    set((state) => ({ agents: [agent, ...state.agents.filter((item) => item.id !== agent.id)] }));
    await get().selectAgent(agent.id);
  },
  migrateMemory: async (input) => {
    const result = await api.createMemoryMigrationAgent(input);
    set((state) => ({ agents: [result.agent, ...state.agents.filter((item) => item.id !== result.agent.id)] }));
    await get().selectAgent(result.agent.id);
    get().setDraft(result.prompt);
    get().setNotice(
      `Memory imported into ${result.agent.name}. A draft message is ready - pick a model, then send it to organize the memory.`,
      "info",
    );
    return result;
  },
  importAgent: async (input) => {
    const result = await api.importAgent(input);
    set((state) => ({ agents: [result.agent, ...state.agents.filter((item) => item.id !== result.agent.id)] }));
    await get().selectAgent(result.agent.id);
    return result;
  },

  // Update and delete reject on failure so the dialog can show the reason.
  updateAgent: async (update) => {
    const { agentId } = get();
    if (!agentId) throw new Error("No agent is selected.");
    const agent = await api.updateAgent(agentId, update);
    set((state) => ({
      agents: state.agents.map((item) => (item.id === agent.id ? agent : item)),
    }));
    return agent;
  },

  deleteAgent: async () => {
    const { agentId } = get();
    if (!agentId) return;
    await api.deleteAgent(agentId);
    set({ agentSettingsOpen: false });
    // Picks another agent, or shows the "create your first agent" screen.
    await get().refreshAgents();
  },

  deleteSubagent: async (agentId) => {
    const target = get().subagents.find((agent) => agent.id === agentId);
    const parentId = target?.parentAgentId ?? get().settings?.agentId ?? null;
    await api.deleteSubagent(agentId);
    set((state) => ({
      subagents: state.subagents.filter((agent) => agent.id !== agentId),
    }));
    if (get().agentId === agentId) {
      set({ agentId: parentId, conversations: [], activeId: null, view: "chat", memory: null });
      if (parentId) await get().selectAgent(parentId, { persist: false });
    }
    if (parentId) void get().refreshSubagents(parentId);
  },

  togglePin: (conversationId) => {
    const current = get().pinned;
    const next = current.includes(conversationId)
      ? current.filter((id) => id !== conversationId)
      : [conversationId, ...current];
    set({ pinned: next });
    writePinned(next);
  },

  openFileViewer: (file) => set({ fileViewer: file }),
  closeFileViewer: () => set({ fileViewer: null }),
  openAudioToast: (path, name) => set({ audioToast: { path, name }, audioToastPlaying: false }),
  closeAudioToast: () => set({ audioToast: null, audioToastPlaying: false }),
  setAudioToastPlaying: (playing) => set({ audioToastPlaying: playing }),

  openChat: (conversationId) => {
    // The file pane belongs to the chat that was open, not to the next one.
    set({ activeId: conversationId, view: "chat", rightPane: null, fileViewer: null });
    const agentId = get().agentId;
    // Remember the unsent new chat as its own destination too (NEW_CHAT), so a
    // restart lands on it instead of jumping to an older conversation.
    if (agentId) writeLastChat(agentId, conversationId ?? NEW_CHAT);
    if (!conversationId) return;
    void get().loadMedia(conversationId);
    const chat = get().chats[conversationId];
    if (!chat?.loaded && !chat?.loading) void get().loadHistory(conversationId);
  },

  syncHistory: async (conversationId) => {
    const chat = get().chats[conversationId];
    if (!chat || chat.running || chat.loading) return;
    try {
      const limit = Math.max(HISTORY_PAGE, chat.rows.length);
      const history = await api.loadHistory(conversationId, limit);
      const historyRows = history.rows as ChatRow[];
      // While idle, the persisted transcript is authoritative. Merging live rows
      // here used to keep rows the SDK stream created under synthetic live keys
      // (reasoning:uuid:reasoning:live, assistant:uuid:assistant:live), so an
      // entire completed turn could be appended a second time after the final
      // answer. Replacing with history reconciles those keys cleanly.
      const merged = historyRows.length > 0 || chat.rows.length === 0 ? historyRows : chat.rows;
      const signature = (rows: ChatRow[]) =>
        rows
          .map((row) => {
            if (row.kind === "assistant" || row.kind === "user") return `${row.key}:${row.text.length}`;
            if (row.kind === "tool_call") {
              const resultLength = row.result?.content?.length ?? -1;
              return `${row.key}:${row.status}:${resultLength}`;
            }
            return row.key;
          })
          .join("|");
      if (signature(merged) !== signature(chat.rows)) {
        const previousCompaction = [...chat.rows].reverse().find((row) => row.kind === "compaction")?.key;
        const nextCompaction = [...merged].reverse().find((row) => row.kind === "compaction")?.key;
        set((state) =>
          patchChat(state, conversationId, (current) => ({
            rows: merged,
            loaded: true,
            hasMore: history.hasMore,
            error: current.error,
          })),
        );
        if (nextCompaction && nextCompaction !== previousCompaction) {
          get().setNotice(
            "Context compacted",
            "done",
            "Earlier messages were summarized to free context.",
          );
        }
      }
    } catch {
      // Background sync is best effort; normal loading reports errors.
    }
  },

  loadHistory: async (conversationId, limit) => {
    const pageSize = limit ?? get().chats[conversationId]?.limit ?? HISTORY_PAGE;
    set((state) => patchChat(state, conversationId, () => ({ loading: true, limit: pageSize })));
    try {
      const history = await api.loadHistory(conversationId, pageSize);
      const historyPaths = attachmentPathsFromRows(history.rows as ChatRow[]);
      if (historyPaths.length) void get().syncPortalMedia(conversationId, historyPaths);
      try {
        const existing = get().messageStats;
        const nextStats = { ...existing };
        let changed = false;
        let lastUserAt = 0;
        for (const row of history.rows as ChatRow[]) {
          if (row.kind === "user") {
            if (typeof row.at === "number") lastUserAt = row.at;
          } else if (row.kind === "assistant" && typeof row.at === "number" && lastUserAt > 0) {
            const key = messageStatKey(conversationId, row);
            if (!nextStats[key]) {
              const seconds = (row.at - lastUserAt) / 1000;
              if (seconds > 0.2) {
                nextStats[key] = {
                  tokens: Math.max(1, Math.ceil(row.text.length / 4)),
                  seconds: Math.round(seconds * 10) / 10,
                };
                changed = true;
              }
            }
          }
        }
        if (changed) {
          saveMessageStats(nextStats);
          set({ messageStats: nextStats });
        }
      } catch {
        // optional backfill for older transcripts
      }
      // Keep the conversation's context limit in sync with the window the local
      // engine actually serves (Strata /v1/models or llama/Ollama capabilities).
      // Never assume a fixed 128K/256K: query the authoritative served window.
      let engineWindow: number | undefined;
      let engineMaxTokens: number | undefined;
      try {
        const isLocal = get().connection?.backend === "local" || get().settings?.backend === "local";
        if (isLocal) {
          const handle = selectModel(get(), conversationId) ?? "";
          if (handle && !handle.startsWith("openai-compatible/") && !isLocalProvider(handle)) {
            const limits = await api.getApiModelLimits(handle).catch(() => null);
            if (limits?.contextWindowLimit) engineWindow = limits.contextWindowLimit;
            if (limits?.maxTokens) engineMaxTokens = limits.maxTokens;
          }
          // Strata models: while the engine is down/loading, capabilities can
          // report a placeholder window instead of the served 256K context.
          // Never overwrite a conversation's context limit from that fallback.
          let engineReady = true;
          if (handle.startsWith("openai-compatible/")) {
            try {
              const status = await api.getStrataStatus();
              engineReady = Boolean(status?.running);
            } catch {
              engineReady = false;
            }
            // If the chat opened while Strata was still loading, retry shortly
            // so the conversation picks up the real served window (e.g. 256K)
            // instead of staying on the 128K creation default.
            if (!engineReady) {
              const attempts = contextSyncRetries.get(conversationId) ?? 0;
              if (attempts < 30) {
                contextSyncRetries.set(conversationId, attempts + 1);
                window.setTimeout(() => {
                  if (get().activeId !== conversationId) return;
                  const current = get().chats[conversationId];
                  if (current) void get().loadHistory(conversationId, current.limit);
                }, 4000);
              }
            }
          }
          if (engineReady) {
            contextSyncRetries.delete(conversationId);
            const pinned = Number(get().settings?.contextWindowLimit ?? 0);
            if (handle.startsWith("openai-compatible/") && Number.isFinite(pinned) && pinned > 0) {
              engineWindow = pinned;
            } else {
              const key = handle.replace(/^[^/]+\//, "");
              const caps = await api.getModelCapabilities();
              const info = caps[key] ?? caps[handle];
              const candidate = Number(info?.window ?? info?.nativeWindow ?? 0);
              if (Number.isFinite(candidate) && candidate > 0) engineWindow = candidate;
            }
          }
        }
      } catch {
        // capabilities unavailable; keep backend reported limit
      }
      const windowChanged =
        engineWindow !== undefined &&
        history.contextWindowLimit !== undefined &&
        history.contextWindowLimit !== engineWindow;
      const reserveChanged =
        engineMaxTokens !== undefined &&
        history.maxTokens !== undefined &&
        history.maxTokens !== engineMaxTokens;
      const syncedWindow = engineWindow ?? history.contextWindowLimit;
      if ((windowChanged || reserveChanged) && syncedWindow) {
        void api
          .updateConversationContext(conversationId, syncedWindow, engineMaxTokens ?? history.maxTokens)
          .then((result) => {
            if (result.ok) {
              set((state) =>
                patchChat(state, conversationId, () => ({
                  contextWindowLimit: syncedWindow,
                  ...(engineMaxTokens !== undefined ? { maxTokens: engineMaxTokens } : {}),
                })),
              );
            }
          })
          .catch(() => undefined);
      }
      set((state) =>
        patchChat(state, conversationId, (chat) => ({
          rows: mergeHistory(history.rows, chat.rows),
          loaded: true,
          loading: false,
          hasMore: history.hasMore,
          contextWindowLimit: engineWindow ?? history.contextWindowLimit,
          maxTokens: engineMaxTokens ?? history.maxTokens,
          running: history.running,
          activity: history.running ? (chat.activity ?? history.activity) : null,
          approvals: history.approvals,
          ...(savedTurns[conversationId]?.lastTurn
            ? {
                lastTurn: chat.lastTurn ?? savedTurns[conversationId]!.lastTurn,
                lastTurnCancelled: chat.lastTurnCancelled ?? savedTurns[conversationId]!.lastTurnCancelled,
              }
            : {}),
        })),
      );
    } catch (error) {
      set((state) =>
        patchChat(state, conversationId, () => ({
          loaded: true,
          loading: false,
          error: errorMessage(error),
        })),
      );
    }
  },

  // ---- Sending a turn -----------------------------------------------------
  // Creates the conversation/optimistic row when needed, attaches media notes
  // and preset blocks, queues mid-turn sends, reconciles streamed rows and
  // restores the draft on failure.
  send: async (rawText, outboundText, attachments, supervisor, bypassDream = false) => {
    const text = rawText.trim();
    const state = get();
    const { agentId, activeId } = state;
    if (!text || !agentId) return;
    if (!bypassDream) {
      const runningDream = state.subagents.some(
        (item) => item.subagentType === "reflection" && item.subagentStatus === "running",
      );
      if (runningDream && !state.dreamPausedUntilTurnEnd) {
        set({ dreamPrompt: { rawText, outboundText, attachments, supervisor } });
        return;
      }
    }
    const key = activeId ?? NEW_CHAT;
    // Presets shape this turn and the ones after it, so they are appended here
    // rather than pasted into the draft: the bubble keeps the user's words, and
    // the transcript strips the block on reload. Applied after the search
    // wrapper so a preset also governs a grounded answer.
    const selected = (state.activePresets[key] ?? [])
      .map((name) => state.settings?.presets?.find((preset) => preset.name === name))
      .filter((preset) => preset !== undefined);
    const block = presetBlock(selected);
    const usedPresets = selected.length > 0;
    const supervisorMode: SupervisorMode | undefined =
      supervisor ??
      (selected.some((preset) => preset.name === "Deep Research")
        ? "research"
        : selected.some((preset) => preset.name === "Long Haul")
          ? "long"
          : undefined);
    // A normal user message in a run that was stopped/paused is a resume
    // request. New main processes auto-resume in sendMessage; this flag is the
    // renderer fallback so the current running app can resume once the turn ends.
    if (activeId && !supervisorMode) {
      const existing = state.supervisors[activeId];
      if (existing && ["paused", "stopped", "stalled", "blocked", "failed"].includes(existing.status)) {
        set((current) => ({
          pendingSupervisorResumes: { ...current.pendingSupervisorResumes, [activeId]: true },
        }));
      }
    }
    // The bubble shows what was typed; the agent can be given a grounded version.
    const styled = withStyle((outboundText ?? text).trim());
    const payload = block ? `${styled}\n\n${block}` : styled;
    const busy = activeId
      ? (state.chats[activeId]?.running ?? false)
      : state.pendingFirstMessage !== null;
    const midTurn = busy && Boolean(activeId);
    if (busy && !activeId) {
      // No active conversation yet (first message still starting): queue until
      // the conversation id exists, then send immediately.
      set((current) => {
        const drafts = { ...current.drafts };
        delete drafts[key];
        return {
          drafts,
          pendingSends: {
            ...current.pendingSends,
            [key]: [...(current.pendingSends[key] ?? []), text],
          },
        };
      });
      return;
    }
    const otid = crypto.randomUUID();
    const userRow = optimisticUserRow(
      text,
      otid,
      midTurn,
      usedPresets ? selected.map((preset) => preset.name) : undefined,
    );
    const cwd = selectCwd(state, key);
    // Read before the composer is cleared: the override is what this message
    // carries, and clearing it would hide which model the user picked.
    const selectedModel = selectModel(state, key);
    const pickedModel = state.modelOverrides[key] ?? (!activeId ? selectedModel : undefined);
    const currentModel =
      state.conversations.find((item) => item.id === activeId)?.model ??
      state.agents.find((item) => item.id === agentId)?.model;

    const clearComposer = (id: string) => (current: AppState) => {
      const drafts = { ...current.drafts };
      const cwdOverrides = { ...current.cwdOverrides };
      const modelOverrides = { ...current.modelOverrides };
      delete drafts[id];
      delete cwdOverrides[id];
      delete modelOverrides[id];
      return { drafts, cwdOverrides, modelOverrides };
    };

    if (activeId) {
      set((current) => ({
        ...clearComposer(activeId)(current),
        ...patchChat(current, activeId, (chat) => ({
          rows: upsertRows(chat.rows, [userRow]),
          ...(midTurn
            ? {}
            : { running: true, error: null, activity: "Starting", startedAt: Date.now() }),
        })),
      }));
    } else {
      set((current) => ({ ...clearComposer(NEW_CHAT)(current), pendingFirstMessage: userRow }));
    }

    try {
      // A local server can come up after the app did (llama-server spends minutes
      // loading weights before it listens), and the harness only learns its models
      // at discovery time. Sending to a model that is missing from the list fails
      // the turn with "Unknown model", so rediscover once before sending. This
      // runs after the bubble is placed so the message never waits on a probe.
      const chosen = selectModel(get(), key);
      if (chosen && isLocalProvider(chosen) && !sameModelListed(chosen, get().models)) {
        await get().refreshModels(true);
      }
      // The override can be spelled with a provider alias the harness does not
      // use ("llama-cpp" vs "llama.cpp") or be a bare served id, so it goes out
      // as a handle the harness can resolve.
      const model =
        pickedModel && pickedModel !== currentModel
          ? catalogHandle(serverModelHandle(pickedModel, get().models), get().models)
          : undefined;

      // Selections the user pointed at ride along with the message, quoted and
      // pinned to their file, so "change this" has a referent.
      const references = get().references;
      const quoted = references
        .map(
          (reference) =>
            `Reference: ${reference.path} lines ${reference.fromLine}-${reference.toLine}\n"""\n${reference.text}\n"""`,
        )
        .join("\n\n");
      const outbound = quoted ? `${quoted}\n\n${payload}` : payload;

      const conversation = await api.sendMessage({
        agentId,
        conversationId: activeId,
        text: outbound,
        otid,
        cwd,
        searchMode: get().searchMode,
        ...(model ? { model } : {}),
        ...(supervisorMode ? { supervisor: supervisorMode } : {}),
        ...(supervisorMode ? { displayText: text } : {}),
      });
      if (quoted) set({ references: [] });
      set((current) => ({
        conversations: upsertConversation(current.conversations, {
          ...conversation,
          model: activeId ? (model ?? conversation.model) : (selectedModel ?? model ?? conversation.model),
        }),
        ...(activeId
          ? {}
          : {
              // The turn may already be streaming into this conversation; the
              // first message always leads it.
              ...patchChat(current, conversation.id, (chat) => ({
                rows: upsertRows([userRow], chat.rows),
                loaded: true,
              })),
              pendingFirstMessage: null,
              activeId:
                current.pendingFirstMessage === userRow && current.activeId === null
                  ? conversation.id
                  : current.activeId,
              // The presets picked before the chat existed follow it in, so the
              // chips stay on screen and the next message keeps their effect.
              activePresets: (() => {
                const carried = current.activePresets[NEW_CHAT];
                const activePresets = { ...current.activePresets };
                delete activePresets[NEW_CHAT];
                if (carried && carried.length > 0) activePresets[conversation.id] = carried;
                return activePresets;
              })(),
            }),
      }));
      // Presets are one-shot: the instructions rode on this message only, so
      // clear the chip after send to prevent an accidental second preset turn.
      if (usedPresets) {
        set((current) => {
          const activePresets = { ...current.activePresets };
          delete activePresets[key];
          if (!activeId) delete activePresets[conversation.id];
          return { activePresets };
        });
      }
      // A first message creates the conversation, so this is the first moment its
      // id exists. Without recording it here, a restart could not reopen it.
      if (!activeId && get().agentId === agentId) writeLastChat(agentId, conversation.id);
      if (attachments && attachments.length > 0) {
        let list = get().media[conversation.id] ?? [];
        for (const path of attachments) list = await api.addConversationMedia(conversation.id, path).catch(() => list);
        set((current) => ({ media: { ...current.media, [conversation.id]: list } }));
      }
    } catch (error) {
      const rawError = errorMessage(error);
      const friendlyError = /Unknown model .*for provider ["']llama-cpp["']/i.test(rawError)
        ? `${rawError}\nThe llama.cpp provider is not connected. Open Settings > Providers and connect llama.cpp to http://127.0.0.1:8099/v1.`
        : rawError;
      // Nothing was sent: put the message back in the composer.
      set((current) => ({
        drafts: { ...current.drafts, [key]: current.drafts[key] || text },
        notices: pushNotice(current.notices, friendlyError, "error"),
        ...(activeId
          ? patchChat(current, activeId, (chat) => ({
              rows: chat.rows.filter((row) => rowIdentity(row) !== rowIdentity(userRow)),
              ...(midTurn ? {} : { running: false, activity: null }),
            }))
          : { pendingFirstMessage: null }),
      }));
    }
  },

  stop: () => {
    const { activeId } = get();
    if (activeId) void api.stopTurn(activeId);
  },

  respondApproval: (requestId, decision) => {
    const { activeId } = get();
    if (!activeId) return;
    set((state) =>
      patchChat(state, activeId, (chat) => ({
        approvals: chat.approvals.filter((item) => item.requestId !== requestId),
      })),
    );
    void api.respondApproval(activeId, requestId, decision);
  },

  grantTool: (requestId, toolName) => {
    set((state) => ({
      sessionGrants: state.sessionGrants.includes(toolName)
        ? state.sessionGrants
        : [...state.sessionGrants, toolName],
    }));
    get().respondApproval(requestId, { behavior: "allow" });
  },

  revokeGrants: () => set({ sessionGrants: [] }),

  renameConversation: async (conversationId, title) => {
    try {
      const conversation = await api.renameConversation(conversationId, title);
      set((state) => ({
        conversations: state.conversations.map((item) =>
          item.id === conversationId ? { ...item, title: conversation.title } : item,
        ),
      }));
    } catch (error) {
      set({ notices: pushNotice(get().notices, errorMessage(error), "error") });
    }
  },

  archiveConversation: async (conversationId) => {
    try {
      await api.archiveConversation(conversationId);
      const wasActive = get().activeId === conversationId;
      if (wasActive && get().agentId) writeLastChat(get().agentId!, NEW_CHAT);
      set((state) => {
        const chats = { ...state.chats };
        delete chats[conversationId];
        return {
          chats,
          conversations: state.conversations.map((item) =>
            item.id === conversationId ? { ...item, archived: true } : item,
          ),
          activeId: wasActive ? null : state.activeId,
        };
      });
    } catch (error) {
      set({ notices: pushNotice(get().notices, errorMessage(error), "error") });
    }
  },

  unarchiveConversation: async (conversationId) => {
    try {
      const restored = await api.unarchiveConversation(conversationId);
      set((state) => ({
        conversations: state.conversations.map((item) =>
          item.id === conversationId ? { ...item, ...restored, archived: false } : item,
        ),
      }));
    } catch (error) {
      set({ notices: pushNotice(get().notices, errorMessage(error), "error") });
    }
  },

  deleteConversation: async (conversationId) => {
    try {
      await api.deleteConversation(conversationId);
      set((state) => {
        const chats = { ...state.chats };
        delete chats[conversationId];
        const nextPinned = state.pinned.filter((id) => id !== conversationId);
        if (nextPinned.length !== state.pinned.length) writePinned(nextPinned);
        return {
          chats,
          pinned: nextPinned,
          conversations: state.conversations.filter((item) => item.id !== conversationId),
          activeId: state.activeId === conversationId ? null : state.activeId,
        };
      });
    } catch (error) {
      set({ notices: pushNotice(get().notices, errorMessage(error), "error") });
    }
  },

  branchChat: async (conversationId) => {
    try {
      const conversation = await api.forkConversation(conversationId);
      set((state) => ({
        conversations: upsertConversation(state.conversations, conversation),
      }));
      get().openChat(conversation.id);
    } catch (error) {
      set({ notices: pushNotice(get().notices, errorMessage(error), "error") });
    }
  },

  branchFrom: async (conversationId, messageId) => {
    try {
      const conversation = await api.forkConversation(conversationId, messageId);
      set((state) => ({
        conversations: upsertConversation(state.conversations, conversation),
      }));
      get().openChat(conversation.id);
    } catch (error) {
      set({ notices: pushNotice(get().notices, errorMessage(error), "error") });
    }
  },

  attachFiles: async () => {
    const paths = await api.pickFiles();
    const first = paths[0];
    if (!first) return;
    await get().openDroppedFile(first);
    const { activeId } = get();
    if (activeId) await get().addMedia(activeId, first);
  },

  // ---- File pane / previews -----------------------------------------------
  // Binary previews route to FileViewer/audio; text opens the editable right
  // pane. Developer source clicks pass `line` so FilePane can jump + highlight.
  openDroppedFile: async (path, line, source = "user") => {
    // Preview first: never readTextFile a binary (a 25 MB m4a decoded as text
    // froze the renderer). Text opens in the editor pane; media/documents open
    // in the in-app FileViewer.
    const preview = await api.previewFile(path);
    if (!preview.ok) {
      set({
        notices: pushNotice(get().notices, preview.error ?? "could not preview that file", "error"),
      });
      return;
    }
    if (preview.kind === "text" && preview.text !== undefined) {
      set({ rightPane: { path, text: preview.text, line, lineTick: Date.now(), source } });
      return;
    }
    if (preview.kind === "audio") {
      set({ audioToast: { path, name: preview.name }, audioToastPlaying: false });
      return;
    }
    if (preview.kind === "video" || preview.kind === "image" || preview.kind === "pdf" || preview.kind === "docx" || preview.kind === "doc") {
      set({ fileViewer: { path, name: preview.name, kind: preview.kind } });
      return;
    }
    set({
      notices: pushNotice(get().notices, preview.error ?? "no preview for this file type", "error"),
    });
  },

  closePane: () => set({ rightPane: null }),
  clearPaneLine: () => {
    const pane = get().rightPane;
    if (!pane || pane.line === undefined) return;
    set({ rightPane: { path: pane.path, text: pane.text, source: pane.source } });
  },
  setAgentIcon: (icon) => {
    try {
      if (icon) localStorage.setItem("oss-ui.agent.icon", JSON.stringify(icon));
      else localStorage.removeItem("oss-ui.agent.icon");
    } catch {
      // storage unavailable; still apply this session
    }
    set({ agentIcon: icon });
  },
  setDeveloperMode: (on) => {
    set((state) => ({
      developerMode: on,
      // Closing Developer mode also closes a code pane opened from a dev source link.
      ...(!on && state.rightPane?.source === "dev" ? { rightPane: null } : {}),
    }));
  },
  toggleDeveloperMode: () => {
    get().setDeveloperMode(!get().developerMode);
  },

  setPaneWidth: (width) => {
    const clamped = Math.min(MAX_PANE_WIDTH, Math.max(MIN_PANE_WIDTH, width));
    set({ paneWidth: clamped });
    saveWidthSoon(PANE_WIDTH_KEY, clamped, "pane");
  },

  setNotesWidth: (width) => {
    const clamped = Math.min(MAX_NOTES_WIDTH, Math.max(MIN_NOTES_WIDTH, width));
    set({ notesWidth: clamped });
    saveWidthSoon(NOTES_WIDTH_KEY, clamped, "notes");
  },

  toggleNotes: async (conversationId) => {
    const open = !get().notesOpen[conversationId];
    set((state) => ({ notesOpen: { ...state.notesOpen, [conversationId]: open } }));
    // Opening reads the file the first time, so the panel is never blank over notes.
    if (open) await get().loadNotes(conversationId);
    // Persist the choice, but keep the panels other chats already have open:
    // the stored pins only know what was saved, not this session's toggles.
    const pins = await api.setNotesPinned(conversationId, open);
    set((state) => ({ notesOpen: { ...pins.open, ...state.notesOpen, [conversationId]: open } }));
  },

  loadNotes: async (conversationId, force = false) => {
    if (!conversationId || (!force && get().notes[conversationId] !== undefined)) return;
    const text = await api.getNotes(conversationId);
    set((state) => ({ notes: { ...state.notes, [conversationId]: text } }));
  },

  saveNotes: async (conversationId, text) => {
    set((state) => ({ notes: { ...state.notes, [conversationId]: text } }));
    const result = await api.setNotes(conversationId, text);
    if (!result.ok) {
      set((state) => ({
        notices: pushNotice(state.notices, result.error ?? "could not save notes", "error"),
      }));
    }
  },

  loadMedia: async (conversationId) => {
    if (!conversationId || get().media[conversationId]) return;
    const list = await api.getConversationMedia(conversationId);
    set((state) => ({
      media: {
        ...state.media,
        [conversationId]: list.map((item) => ({ ...item, name: friendlyMediaName(item.name) })),
      },
    }));
  },

  syncPortalMedia: async (conversationId, paths) => {
    if (!conversationId || paths.length === 0) return;
    const existing = get().media[conversationId] ?? (await api.getConversationMedia(conversationId));
    const known = new Set(existing.map((item) => item.path));
    const missing = [...new Set(paths)].filter((path) => path && !known.has(path));
    if (missing.length === 0) {
      set((state) => ({
        media: {
          ...state.media,
          [conversationId]: existing.map((item) => ({ ...item, name: friendlyMediaName(item.name) })),
        },
      }));
      return;
    }
    let list = existing;
    for (const path of missing) {
      try {
        list = await api.addConversationMedia(conversationId, path);
      } catch {
        // a file that vanished from disk should not break the transcript
      }
    }
    set((state) => ({
      media: {
        ...state.media,
        [conversationId]: list.map((item) => ({ ...item, name: friendlyMediaName(item.name) })),
      },
    }));
  },

  addMedia: async (conversationId, path) => {
    const imported = await api.importMedia(path);
    if (!imported.ok || !imported.path) {
      set({
        notices: pushNotice(
          get().notices,
          imported.error ?? "could not copy that file",
          "error",
        ),
      });
      return;
    }
    const list = await api.addConversationMedia(conversationId, imported.path);
    set((state) => ({ media: { ...state.media, [conversationId]: list } }));
  },

  removeMedia: async (conversationId, path) => {
    const list = await api.removeConversationMedia(conversationId, path);
    set((state) => ({
      media: { ...state.media, [conversationId]: list },
      // The open pane shows the file that was just removed.
      rightPane: state.rightPane?.path === path ? null : state.rightPane,
    }));
  },

  setPaneText: (text) => {
    const pane = get().rightPane;
    if (!pane) return;
    set({ rightPane: { path: pane.path, text } });
  },

  savePane: async (text, targetPath, silent = false) => {
    const target = targetPath ?? get().rightPane?.path;
    if (!target) return;
    const result = await api.writeTextFile(target, text);
    set((state) => ({
      ...(state.rightPane?.path === target ? { rightPane: { ...state.rightPane, text } } : {}),
      notices: result.ok
        ? silent
          ? state.notices
          : pushNotice(state.notices, "Saved", "done", target)
        : pushNotice(state.notices, result.error ?? "could not save", "error"),
    }));
  },

  addReference: (reference) =>
    set((state) => ({ references: [...state.references, reference] })),

  clearReferences: () => set({ references: [] }),

  setLastSources: (urls) => set({ lastSources: urls }),
  webSearch: null,
  setWebSearch: (search) => set({ webSearch: search }),
  searchMode: "off",
  setSearchMode: (mode) => {
    set({ searchMode: mode });
    try {
      window.bridge?.setPortalSearchMode?.(mode);
      void window.bridge
        ?.updateSettings({ searchMode: mode })
        .then((settings) => set({ settings }))
        .catch(() => undefined);
    } catch {
      // Bridge absent during tests/early boot; state still updates locally.
    }
  },

  activePresets: {},
  togglePreset: (conversationId, name) =>
    set((state) => {
      const current = state.activePresets[conversationId] ?? [];
      const next = current.includes(name)
        ? current.filter((item) => item !== name)
        : [...current, name];
      const activePresets = { ...state.activePresets };
      if (next.length === 0) delete activePresets[conversationId];
      else activePresets[conversationId] = next;
      return { activePresets };
    }),
  clearPresets: (conversationId) =>
    set((state) => {
      const activePresets = { ...state.activePresets };
      delete activePresets[conversationId];
      return { activePresets };
    }),

  recordTurnSpeed: (conversationId, tokens, seconds) => {
    set((state) => {
      // Also keyed by model, not just by chat: the cookbook lists models, and a
      // speed measured in one conversation is the same model's speed everywhere.
      const model = state.modelOverrides[conversationId ?? NEW_CHAT] ?? readLastModel();
      if (model) addModelSpeed(model, tokens, seconds);
      const nextModelSpeeds = readModelSpeeds();
      const previous = state.turnSpeeds[conversationId] ?? { tokens: 0, seconds: 0 };
      const next = {
        ...state.turnSpeeds,
        [conversationId]: {
          tokens: previous.tokens + tokens,
          seconds: previous.seconds + seconds,
        },
      };
      try {
        window.localStorage.setItem(SPEED_KEY, JSON.stringify(next));
      } catch {
        // Storage is best effort; the live number still shows.
      }
      return { turnSpeeds: next, modelSpeeds: nextModelSpeeds };
    });
  },

  saveSettings: async (update) => {
    set({ settings: await api.updateSettings(update) });
  },
  compactConversation: async (conversationId) => {
    set((state) => ({ compacting: { ...state.compacting, [conversationId]: true } }));
    const notice = get().startNotice("Compacting conversation context...");
    try {
      const result = await api.compactConversation(conversationId);
      if (result.ok) {
        const chat = get().chats[conversationId];
        await get().loadHistory(conversationId, Math.max(chat?.limit ?? 250, 250));
        notice.finish("Context compacted", "done");
      } else {
        notice.finish("Could not compact context", "error", result.error);
      }
    } catch (error) {
      notice.finish("Could not compact context", "error", error instanceof Error ? error.message : String(error));
    } finally {
      set((state) => {
        const next = { ...state.compacting };
        delete next[conversationId];
        return { compacting: next };
      });
    }
  },

  refreshSupervisor: async (conversationId) => {
    try {
      const state = await api.getSupervisorState(conversationId);
      set((current) => {
        const supervisors = { ...current.supervisors };
        if (state) supervisors[conversationId] = state;
        else delete supervisors[conversationId];
        return { supervisors };
      });
    } catch {
      // state is advisory; a failed read leaves the current banner alone
    }
  },

  stopSupervisor: async (conversationId) => {
    set((state) => {
      const next = { ...state.pendingSupervisorResumes };
      delete next[conversationId];
      return { pendingSupervisorResumes: next };
    });
    try {
      await api.stopSupervisor(conversationId);
    } catch {
      // event/turn state will still reflect the stop
    }
    await get().refreshSupervisor(conversationId).catch(() => undefined);
  },

  resumeSupervisor: async (conversationId) => {
    try {
      const state = await api.resumeSupervisor(conversationId);
      if (state) {
        set((current) => ({
          supervisors: { ...current.supervisors, [conversationId]: state },
        }));
        const stillResumable = ["paused", "stopped", "stalled", "blocked", "failed"].includes(state.status);
        const running = get().chats[conversationId]?.running ?? false;
        if (stillResumable && running) {
          set((current) => ({
            pendingSupervisorResumes: { ...current.pendingSupervisorResumes, [conversationId]: true },
          }));
          get().setNotice(
            "Supervisor resume queued",
            "info",
            "It will continue automatically when the current turn finishes.",
          );
        }
      }
    } catch {
      // leave paused; the user can retry
    }
  },

  dismissSupervisor: async (conversationId) => {
    try {
      await api.dismissSupervisor(conversationId);
    } catch {
      // best effort
    }
    set((current) => {
      const supervisors = { ...current.supervisors };
      delete supervisors[conversationId];
      const pending = { ...current.pendingSupervisorResumes };
      delete pending[conversationId];
      return { supervisors, pendingSupervisorResumes: pending };
    });
  },

  loadProviders: async () => {
    try {
      set({ providers: await api.listProviders() });
    } catch (error) {
      set({ notices: pushNotice(get().notices, errorMessage(error), "error") });
    }
  },

  // Connect and disconnect reject on failure so the form can show the reason.
  connectProvider: async (input) => {
    set({ providers: await api.connectProvider(input) });
    set({ models: await api.listModels(true) });
  },

  disconnectProvider: async (input) => {
    set({ providers: await api.disconnectProvider(input) });
    set({ models: await api.listModels(true) });
  },

  openMemory: () => {
    set({ view: "memory" });
    void get().loadMemory();
  },

  loadMemory: async () => {
    const { agentId } = get();
    if (!agentId) return;
    set((state) => ({
      memory: { ...(state.memory ?? { enabled: true, files: [] }), loading: true, error: null },
    }));
    try {
      const overview = await api.listMemory(agentId);
      if (get().agentId === agentId) set({ memory: { ...overview, loading: false, error: null } });
    } catch (error) {
      if (get().agentId !== agentId) return;
      set((state) => ({
        memory: {
          enabled: state.memory?.enabled ?? true,
          files: state.memory?.files ?? [],
          loading: false,
          error: errorMessage(error),
        },
      }));
    }
  },

  saveMemoryFile: async (path, content) => {
    const { agentId } = get();
    if (!agentId) return;
    await api.writeMemoryFile(agentId, path, content);
    await get().loadMemory();
  },

  deleteMemoryFile: async (path) => {
    const { agentId } = get();
    if (!agentId) return;
    await api.deleteMemoryFile(agentId, path);
    await get().loadMemory();
  },

  openSettings: (tab) => set({ settingsOpen: true, settingsTab: tab }),
  setMemorySidebarSlot: (memorySidebarSlot) => set({ memorySidebarSlot }),

  reconnect: () => {
    clearConnectionRetry();
    connectionRetryAttempt = 0;
    set({ connectionRecovering: true, connectionAttempts: 0 });
    void Promise.resolve(api.reconnect())
      .catch((error: unknown) => {
        set({ connectionRecovering: false });
        get().setNotice("Reconnect failed", "error", error instanceof Error ? error.message : String(error));
      });
  },

  pickCwd: async () => {
    const directory = await api.selectDirectory();
    if (directory) get().setCwd(directory);
  },

  setCwd: (cwd) =>
    set((state) => ({
      cwdOverrides: { ...state.cwdOverrides, [state.activeId ?? NEW_CHAT]: cwd },
    })),

  toggleSidebar: () => {
    set((state) => {
      const next = !state.sidebarHidden;
      try {
        window.localStorage.setItem("oss-ui.sidebarHidden", next ? "1" : "0");
      } catch {
        // storage is best effort
      }
      return { sidebarHidden: next };
    });
  },
  setModel: (rawHandle) => {
    const state = get();
    const handle = catalogHandle(serverModelHandle(rawHandle, state.models), state.models);
    try {
      globalThis.localStorage?.setItem(MODEL_KEY, handle);
    } catch {
      // Storage is best effort; the in-memory override still applies.
    }
    set((current) => ({
      modelOverrides: { ...current.modelOverrides, [current.activeId ?? NEW_CHAT]: handle },
    }));
    // A conversation's stored context limit belongs to its old model until the
    // next history sync. Refresh it immediately on model switch so the context
    // ring reflects the newly selected local/API model without waiting a turn.
    const switchedConversationId = get().activeId;
    if (switchedConversationId && !get().chats[switchedConversationId]?.running) {
      const existingChat = get().chats[switchedConversationId];
      void get()
        .loadHistory(
          switchedConversationId,
          Math.max(existingChat?.limit ?? HISTORY_PAGE, existingChat?.rows.length ?? 0),
        )
        .catch(() => undefined);
    }
    if (isRemoteApiModel(handle)) {
      // Switching to a cloud/API model must free the GPU/VRAM held by local engines.
      void api
        .unloadLocalModels()
        .then((result) => {
          const freed = [
            ...(result.unloaded ?? []),
            ...(result.strataStopped ? ["Strata model"] : []),
          ];
          if (freed.length > 0) {
            get().setNotice(
              "Local model unloaded",
              "info",
              `Switched to API model ${handle}. Freed GPU memory from ${freed.join(", ")}.`,
            );
          } else if (!result.ok) {
            get().setNotice("Could not unload local model", "error", result.error);
          }
        })
        .catch(() => undefined);
    }
    // Remember it in settings too: the picker lists it while nothing serves it,
    // and the app brings llama-server back up with it on the next launch.
    void get().saveSettings({ lastModel: handle }).catch(() => undefined);
    // Keep the local agent's default model in sync too (new chats, reflection
    // integrations, and other background turns use the agent default).
    const agentId = state.agentId;
    const selected = selectModel(get(), state.activeId ?? NEW_CHAT) ?? handle;
    const target = catalogHandle(serverModelHandle(selected, get().models), get().models);
    if (agentId && target) {
      void Promise.resolve(api.updateAgent(agentId, { model: target }))
        .then((agent) => {
          if (!agent) return;
          set((current) => ({
            agents: current.agents.map((item) => (item.id === agent.id ? agent : item)),
          }));
        })
        .catch(() => undefined);
    }
  },

  setDraft: (text) =>
    set((state) => ({ drafts: { ...state.drafts, [state.activeId ?? NEW_CHAT]: text } })),

  // A repeated message replaces its predecessor instead of stacking three
  // identical "unloading..." toasts; the new id re-arms its timer and chime.
  setNotice: (message, kind = "info", detail) =>
    set((state) => ({
      notices:
        message === null ? [] : pushNotice(state.notices, message, kind, detail),
    })),

  startNotice: (message, detail) => {
    const id = nextNoticeId();
    const patch = (update: (notice: AppNotice) => AppNotice) =>
      set((state) => ({
        notices: state.notices.map((notice) => (notice.id === id ? update(notice) : notice)),
      }));
    set((state) => ({
      notices: [
        ...state.notices,
        { id, message, kind: "progress" as const, detail, progress: 0 },
      ].slice(-MAX_NOTICES),
    }));
    // A progress toast never expires on its own, so a caller that forgets to
    // finish (or a promise that never settles) would pin it forever. The
    // underlying operations already time out on their own; this is the backstop
    // that keeps the toast from outliving them.
    const deadline = window.setTimeout(() => {
      dismiss(id);
    }, 15 * 60_000);
    const dismiss = (noticeId: number) => {
      window.clearTimeout(deadline);
      get().dismissNotice(noticeId);
    };
    return {
      id,
      update: (progress, nextMessage) =>
        patch((notice) => ({
          ...notice,
          progress: Math.min(1, Math.max(0, progress)),
          ...(nextMessage ? { message: nextMessage } : {}),
        })),
      finish: (finalMessage, kind, finalDetail) => {
        window.clearTimeout(deadline);
        patch((notice) => ({
          ...notice,
          message: finalMessage,
          kind,
          progress: undefined,
          detail: finalDetail ?? notice.detail,
        }));
      },
    };
  },

  dismissNotice: (id) =>
    set((state) => ({ notices: state.notices.filter((notice) => notice.id !== id) })),
  clearDiagnostics: () =>
    set((state) => ({
      diagnostics: [],
      notices: state.notices.filter((notice) => notice.kind !== "error" && notice.kind !== "warning"),
    })),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setNewAgentOpen: (newAgentOpen, mode) =>
    set((state) => ({ newAgentOpen, newAgentMode: mode ?? (newAgentOpen ? state.newAgentMode : "create") })),
  setAgentSettingsOpen: (agentSettingsOpen) => set({ agentSettingsOpen }),
  dreamPrompt: null,
  pendingDream: null,
  dreamPausedUntilTurnEnd: false,
  dismissDreamPrompt: () => set({ dreamPrompt: null }),
  pauseDreamAndSend: async () => {
    const pending = get().dreamPrompt;
    const agentId = get().agentId;
    if (!pending || !agentId) return;
    set({ dreamPrompt: null });
    const result = await api.pauseDream(agentId).catch((error: unknown) => ({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }));
    if (!result.ok) {
      set({ dreamPrompt: pending });
      get().setNotice("Could not pause Dream", "error", result.error);
      return;
    }
    set({ dreamPausedUntilTurnEnd: true });
    get().setNotice("Dream paused", "info", "Dream will stay paused until this turn ends.");
    await get().send(pending.rawText, pending.outboundText, pending.attachments, pending.supervisor, true);
  },
  requestDream: async (agentId, conversationId, args) => {
    const reflection = get().subagents.find(
      (item) => item.subagentType === "reflection" && item.subagentStatus === "running",
    );
    if (reflection) {
      get().setNotice("Dream is already running", "info", "Wait for the current Dream pass to finish.");
      return { ok: false, error: "Dream is already running." };
    }
    const activeTurns = Object.values(get().chats).some((chat) => chat.running);
    if (activeTurns) {
      set({ pendingDream: { agentId, conversationId, args } });
      get().setNotice("Dream queued", "info", "A chat turn is still running. Dream will start after it ends.");
      return { ok: true, queued: true };
    }
    const result = await api.runDream(agentId, conversationId, args);
    if (result.ok) {
      get().setNotice(
        "Dream started",
        "info",
        "Dream is using the local model and GPU for about a minute. Sending a message will wait until it finishes.",
      );
      void get().refreshSubagents(agentId);
    } else {
      get().setNotice("Could not start Dream", "error", result.error);
    }
    return result;
  },
}));

// Capture error/warning notices in the diagnostics history even after their
// toast expires; the debug error button reads both live notices and this list.
const MAX_DIAGNOSTICS = 60;
useAppStore.subscribe((state) => {
  const active = state.notices.filter((notice) => notice.kind === "error" || notice.kind === "warning");
  const missing = active.filter((notice) => !state.diagnostics.some((item) => item.id === notice.id));
  if (missing.length === 0) return;
  const next = [...state.diagnostics];
  for (const notice of missing) {
    const entry = { ...notice, at: notice.at ?? Date.now() };
    const previous = next.findIndex((item) => item.message === entry.message && item.kind === entry.kind);
    if (previous >= 0) next.splice(previous, 1);
    next.push(entry);
  }
  useAppStore.setState({ diagnostics: next.slice(-MAX_DIAGNOSTICS) });
});

// --- Selectors --------------------------------------------------------------

type Selectable = Pick<
  AppState,
  "settings" | "conversations" | "cwdOverrides" | "modelOverrides" | "agents" | "agentId" | "models"
>;

/** Working directory the next message in a chat will run in. */
export function selectCwd(state: Selectable, key: string): string {
  return (
    state.cwdOverrides[key] ??
    state.conversations.find((item) => item.id === key)?.cwd ??
    state.settings?.recentCwds[0] ??
    state.settings?.defaultCwd ??
    ""
  );
}

/** Model the next message in a chat will use. */
export function selectModel(state: Selectable, key: string): string | null {
  const chosen =
    state.modelOverrides[key] ??
    state.conversations.find((item) => item.id === key)?.model ??
    // A brand-new chat has neither an override nor a conversation, so it falls
    // back to the last model picked anywhere rather than the agent default.
    (key === NEW_CHAT ? resolveRememberedModel(readLastModel(), state.models) : null) ??
    state.agents.find((agent) => agent.id === state.agentId)?.model ??
    null;
  if (!chosen) return null;
  const addressable = serverModelHandle(chosen, state.models);
  // A bare served id has no provider, so the catalog cannot respell it; it
  // already carries the provider prefix at this point.
  const resolved = addressable.includes("/") ? catalogHandle(addressable, state.models) : addressable;
  // A harness default like openai/gpt-5.5 is not a usable selection when that
  // provider has no connection. Treat it as unselected so the chip asks the
  // user to pick a model instead of showing an unavailable default.
  const providerId = (resolved.split("/")[0] ?? "").toLowerCase();
  const providers = (state as { providers?: AppState["providers"] }).providers;
  const localProviders = new Set(["llama-cpp", "llama.cpp", "ollama", "lmstudio", "openai-compatible"]);
  if (providerId && !localProviders.has(providerId) && Array.isArray(providers)) {
    const match = providers.find((provider) => provider.id.toLowerCase() === providerId);
    // Cloud/API model from a harness default (e.g. openai/gpt-5.5) is not a
    // usable selection until that provider has a real connection.
    if (!match || match.connections.length === 0) return null;
  }
  return resolved;
}

/** Provider names that address the same local server under different spellings. */
const PROVIDER_ALIASES: Record<string, string> = { "llama.cpp": "llama-cpp" };

/** Providers whose served models can appear or vanish while the app runs. */
const LOCAL_PROVIDERS = new Set(["llama-cpp", "ollama", "lmstudio"]);

/**
 * Handle for a model the local server serves under a bare id (llama-server
 * reports its id with no provider). The harness resolves handles by provider,
 * so a bare id fails the send with "Model not found"; the provider prefix is
 * what makes it addressable, in the spelling the catalog uses when it knows it.
 */
export function serverModelHandle(name: string, models: ModelOption[] | undefined): string {
  if (!name || name.includes("/")) return name;
  const known = models?.find((option) => {
    const [provider, model] = providerKey(option.handle);
    return provider === "llama-cpp" && model === name;
  });
  return known?.handle ?? `llama.cpp/${name}`;
}

function providerKey(handle: string): [string, string] {
  const slash = handle.indexOf("/");
  if (slash < 0) return ["", handle];
  const provider = handle.slice(0, slash);
  return [PROVIDER_ALIASES[provider] ?? provider, handle.slice(slash + 1)];
}

/** Whether the handle addresses a model served by a local server. */
function isLocalProvider(handle: string): boolean {
  return LOCAL_PROVIDERS.has(providerKey(handle)[0]);
}

/** API-billed cloud model (openrouter/openai/anthropic/...), not a local server. */
function isRemoteApiModel(handle: string): boolean {
  const provider = providerKey(handle)[0];
  return Boolean(provider) && provider !== "openai-compatible" && !LOCAL_PROVIDERS.has(provider);
}

/** Whether the catalog already lists the handle under any provider spelling. */
function sameModelListed(handle: string, models: ModelOption[]): boolean {
  const [provider, name] = providerKey(handle);
  return models.some((option) => {
    const [otherProvider, otherName] = providerKey(option.handle);
    return otherProvider === provider && otherName === name;
  });
}

/**
 * The spelling the harness catalog uses for a handle. The app's own model list
 * calls the provider "llama-cpp" while the harness calls it "llama.cpp", and a
 * handle the harness does not know fails the send with "Unknown model". Matching
 * by provider and model name keeps whichever spelling the catalog chose.
 */
function catalogHandle(handle: string, models: ModelOption[] | undefined): string {
  if (!models || models.some((option) => option.handle === handle)) return handle;
  const [provider, name] = providerKey(handle);
  return models.find((option) => {
    const [otherProvider, otherName] = providerKey(option.handle);
    return otherProvider === provider && otherName === name;
  })?.handle ?? handle;
}

/**
 * The last pick may have been stored as a bare file name while the server
 * reports the GGUF's full path as its id (or the other way round). The harness
 * only accepts the id, so a leftover short name is swapped for the installed
 * entry that serves that file. Anything unmatched is kept as it was.
 */
function resolveRememberedModel(handle: string | null, models: ModelOption[] | undefined): string | null {
  if (!handle || !models) return handle;
  if (models.some((model) => model.handle === handle)) return handle;
  const fileName = (name: string) => name.split(/[\\/]/).pop() ?? name;
  const file = fileName(handle);
  return models.find((model) => fileName(model.handle) === file)?.handle ?? handle;
}

// Unsent composer text is written on every change so a restart (or a crash)
// puts the draft straight back into the box of the chat it was typed in.
useAppStore.subscribe((state, previous) => {
  if (state.drafts !== previous.drafts) writeDrafts(state.drafts);
});

export { EMPTY_CHAT };
