/*
 * Letta runtime adapter.
 *
 * Wraps the @letta-ai/letta-agent-sdk session: connect/reconnect, send turns,
 * stream transcript rows/tool calls/usage back as AppEvents, approvals and
 * conversation lifecycle. It also handles memory notes and compaction
 * reminders. Transport/socket errors surface here (including the automatic
 * reconnect after "App-server socket closed").
 */
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, unlinkSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  LettaAgentClient,
  createTranscriptAccumulator,
  type CanUseToolResponse,
  type LettaAgent,
  type LettaCodeSession,
  type LettaConversation,
  type TranscriptAccumulator,
  type TranscriptRow,
} from "@letta-ai/letta-agent-sdk";
import type {
  DreamStatus,
  AgentToolsetStatus,
  AgentDetails,
  AgentSummary,
  AgentUpdate,
  AppEvent,
  ApprovalDecision,
  ApprovalRequest,
  ChatRow,
  ConnectionState,
  ConversationSummary,
  HistoryResult,
  SendMessageInput,
  SupervisorState,
} from "../types.js";
import { startAppServer, type AppServerHandle } from "./app-server.js";
import { serverBackend, setControlTarget } from "./control.js";
import { getLoadedModels } from "./fit.js";
import { connectLlamaCppProvider, getApiModelLimits, listModels as listProviderModels } from "./providers.js";
import {
  type ConnectionConfig,
  forgetConversation,
  getConnectionConfig,
  getConversationCwd,
  getConversationMedia,
  getLiteMode,
  getMemoryDisabled,
  getPermissionMode,
  getSettings,
  rememberCwd,
  setAgentId,
  updateSettings,
} from "./settings.js";
import { describeError, mergeHistory, projectHistory, toChatRow } from "./transcript.js";
import { loadLocalConversationLimits, loadLocalConversationRows } from "./localHistory.js";
import { writeMemoryFile } from "./memory.js";
import { listImportableAgents, readAgentImport } from "./agentImport.js";
export { listImportableAgents };
import { recordUsage } from "./usage.js";
import { fetchPageText, webSearch, configureSearch } from "./search.js";
import { getNotes, notesTool } from "./notes.js";
import {
  buildStartBlock,
  configureSupervisorHooks,
  continuationPrompt,
  dismissSupervisor as dismissSupervisorRun,
  getActiveSupervisor,
  getSupervisorStateFor,
  handleSupervisorTurnFinished,
  loadSupervisorState,
  markSupervisorFailed,
  resumeSupervisor as resumeSupervisorRun,
  startSupervisor,
  stopSupervisor as stopSupervisorRun,
} from "./supervisor.js";
import { getSearchConfig } from "./settings.js";
import { execFile, execFileSync } from "node:child_process";

const REASONING_LEVELS = ["none", "minimal", "low", "medium", "high"];

/**
 * Real web tools, implemented here and handed to the harness for the session.
 * The local agent has no bundled web tool, and no amount of prompt wording gives
 * it one, so the app supplies the capability itself.
 */
export const webTools = [
  {
    label: "Web search",
    name: "web_search",
    description:
      "Search the web for current information. Use this whenever the answer depends on facts after your training data, or on values that change: versions, releases, prices, dates, who currently holds a role. Returns titles, URLs and snippets. Cite the URLs you use.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to search for" },
      },
      required: ["query"],
    },
    execute: async (_toolCallId: string, args: unknown) => {
      const query = String((args as { query?: unknown } | null)?.query ?? "").trim();
      if (!query) {
        return { content: [{ type: "text" as const, text: "A query is required." }], isError: true };
      }
      // Settings can change between turns; read them at call time so a SearXNG URL
      // or Brave key takes effect without a restart.
      configureSearch(getSearchConfig());
      const hits = await webSearch(query, 5);
      if (hits.length === 0) {
        return {
          content: [{ type: "text" as const, text: `No web results for "${query}".` }],
          isError: true,
        };
      }
      const body = hits
        .map((hit, index) => `${index + 1}. ${hit.title}\n   ${hit.url}\n   ${hit.snippet}`)
        .join("\n");
      // A list of landing pages is not research. Pull the text of the most
      // relevant result so the model has something to actually read.
      const page = await fetchPageText(hits[0]?.url ?? "", 4_000);
      return {
        content: [
          {
            type: "text" as const,
            text: `Results for "${query}", retrieved now:\n${body}${
              page ? `\n\nPAGE TEXT from ${hits[0]?.url}:\n${page}` : ""
            }`,
          },
        ],
      };
    },
  },
  {
    label: "Read webpage",
    name: "read_webpage",
    description:
      "Fetch one URL and return its readable text. Use it after web_search when a snippet is not enough.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "The page to read" },
      },
      required: ["url"],
    },
    execute: async (_toolCallId: string, args: unknown) => {
      const url = String((args as { url?: unknown } | null)?.url ?? "").trim();
      const text = url ? await fetchPageText(url, 12_000) : "";
      if (!text) {
        return {
          content: [{ type: "text" as const, text: `Could not read ${url || "that URL"}.` }],
          isError: true,
        };
      }
      return { content: [{ type: "text" as const, text }] };
    },
  },
];

/**
 * Set the agent's reasoning effort. Local models have no per-level model
 * variants to switch between, so the only supported route is the CLI's model
 * settings, which is what the harness reads at session start.
 */
/**
 * Map the UI's effort menu onto what the harness sends a local model. Ollama
 * tokens are the direct switch (think true/false); the levels additionally set a
 * `reasoning_effort` option that the Qwen4 template understands. "none" must send
 * think=false, otherwise the template's own default (high) keeps reasoning on.
 *
 * NOTE: the SDK session options have no field for request options yet, so this
 * mapping is unused until the harness exposes one. The menu currently only
 * persists the level via `letta model set --reasoning`, which the harness
 * validates against declared tiers, and Ollama models declare none.
 */
const LOCAL_REASONING_LEVELS: Record<string, { think?: boolean; effort?: string }> = {
  none: { think: false, effort: "off" },
  minimal: { think: true, effort: "low" },
  low: { think: true, effort: "low" },
  medium: { think: true, effort: "medium" },
  high: { think: true, effort: "high" },
};

/** Extra model options for a local reasoning level; {} means send nothing. */
export function localReasoningOptions(level: string): Record<string, unknown> {
  const mapped = LOCAL_REASONING_LEVELS[level];
  if (!mapped) return {};
  const options: Record<string, unknown> = {};
  if (mapped.think !== undefined) options.think = mapped.think;
  if (mapped.effort) options.reasoning_effort = mapped.effort;
  return options;
}

export function setReasoningEffort(
  agentId: string,
  level: string,
): { ok: boolean; error?: string } {
  if (!agentId) return { ok: false, error: "no agent selected" };
  if (!REASONING_LEVELS.includes(level)) return { ok: false, error: "unsupported level" };
  try {
    execFileSync(
      "letta",
      ["--backend", "local", "model", "set", "--agent", agentId, "--reasoning", level],
      { stdio: "ignore", shell: true, timeout: 60_000 },
    );
    return { ok: true };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

/**
 * Bundled harness tools that are worth having on every agent. `web_search` and
 * `fetch_webpage` are what let a small local model answer anything newer than its
 * training data, and an agent created without them will correctly tell you it
 * cannot search.
 */
const WEB_TOOLS = ["web_search", "fetch_webpage"];

/**
 * Everything that talks to Letta: the SDK client, agent and conversation
 * management, and the turns currently streaming.
 */

type PendingApproval = {
  request: ApprovalRequest;
  resolve: (response: CanUseToolResponse) => void;
};

type Turn = {
  conversationId: string;
  cwd?: string;
  session: LettaCodeSession;
  accumulator: TranscriptAccumulator;
  /** Last version of each row sent to the renderer, for identity diffing. */
  sent: Map<string, TranscriptRow>;
  /** First-seen time (epoch ms) for each live row key, for message timestamps. */
  rowTimes: Map<string, number>;
  approvals: Map<string, PendingApproval>;
  activity: string | null;
  flushTimer: NodeJS.Timeout | null;
  stopped: boolean;
  /** The user cancelled this turn (Stop button): terminal marker is an X. */
  cancelled?: boolean;
  /** The app shut down mid-turn: the turn ended without the user asking it to. */
  interrupted: boolean;
  finished: boolean;
  /** The conversation's first turn, after which the chat gets its real name. */
  firstTurn: boolean;
  /** Automatic supervisor continuation turn (no user seam). */
  autoContinuation?: boolean;
  /** Something already came back this turn: a later send is a continuation, not a boot. */
  responded: boolean;
  /** Effective model handle for usage accounting. */
  model?: string;
  /** Owning agent for the turn (used by one-time migration instructions). */
  agentId?: string;
  /** This turn carried the first harness migration instruction. */
  memoryMigration?: boolean;
  migrationAgentId?: string;
  /** Provider-reported cost for this turn (API models). */
  costUsd?: number;
};

const ROW_FLUSH_MS = 40;
const STOP_GRACE_MS = 5_000;
const TITLE_MAX_CHARS = 60;
/**
 * How often a conversation may be nudged to save memory after a compaction.
 * Compactions can fire several turns in a row while a long task is running, and
 * one reminder per turn would drown the actual work.
 */
const MEMORY_NUDGE_EVERY_MS = 10 * 60_000;
/** Last memory nudge per conversation, so it is debounced across turns. */
const lastMemoryNudge = new Map<string, number>();
/** Last compaction divider already sent to the renderer, per conversation. */
const lastSentCompaction = new Map<string, string>();

// What the chat shows while a turn runs. The harness sends SENDING_API_REQUEST
// right after the user's message, while it is still loading the model and
// building the prompt, so that one reads as "Booting model". Thinking and
// Responding only appear once the model is actually working: a retry re-enters
// the sending loop, and a resumed-after-approval loop goes straight to
// PROCESSING, so neither label flashes during a load.
const ACTIVITY: Record<string, string | null> = {
  SENDING_API_REQUEST: "Booting up",
  WAITING_FOR_API_RESPONSE: "Thinking",
  PROCESSING_API_RESPONSE: "Responding",
  RETRYING_API_REQUEST: "Retrying",
  WAITING_ON_APPROVAL: "Waiting for approval",
  EXECUTING_CLIENT_SIDE_TOOL: "Running tool",
  EXECUTING_COMMAND: "Running command",
  WAITING_ON_INPUT: null,
};

/**
 * The activity label for a loop status. The send status is ambiguous: it is
 * the first request of a turn (the model is being booted) and also the request
 * that carries tool results back (the model is already loaded and just
 * answering). Only a send before anything has come back is a boot.
 */
function activityFor(turn: Turn, status: string): string | null {
  if (status === "SENDING_API_REQUEST" && turn.responded) return "Responding";
  return ACTIVITY[status] ?? null;
}

let emit: (event: AppEvent) => void = () => {};
let client: LettaAgentClient | null = null;
let server: AppServerHandle | null = null;
let connecting: Promise<LettaAgentClient> | null = null;
let connection: ConnectionState = { status: "connecting", backend: "local" };

const turns = new Map<string, Turn>();
const conversations = new Map<string, ConversationSummary>();

// ---- Session + event bridge ------------------------------------------------
// initRuntime builds one LettaAgentClient and owns its session lifecycle. Turn
// streaming listens to SDK messages and re-emits AppEvents (turn.rows,
// turn.activity, turn.finished, connection) for the renderer and portal.
export function initRuntime(emitter: (event: AppEvent) => void): void {
  emit = emitter;
  connection = { status: "connecting", backend: getConnectionConfig().backend };
  void ensureClient().catch(() => {
    // The failure is already reflected in the connection state.
  });
}

// --- Connection -------------------------------------------------------------

function setConnection(state: ConnectionState): void {
  connection = state;
  emit({ type: "connection", state });
}

export function getConnection(): ConnectionState {
  return connection;
}

/** Connection failures the user can fix get a message that says how. */
function describeConnectionError(error: unknown, config: ConnectionConfig): string {
  const detail = describeError(error);
  if (config.backend === "remote" && /WebSocket|ECONNREFUSED|ENOTFOUND/i.test(detail)) {
    return `Could not reach the Letta server at ${config.serverUrl}. Check that it is running and that the URL is correct.`;
  }
  if (config.backend === "cloud" && /LETTA_API_KEY/.test(detail)) {
    return "Add your Letta API key in Settings to use Letta Cloud.";
  }
  return detail;
}

/**
 * The local backend is single-listener: one process holds a lock in
 * `~/.letta/listeners`. A lock left behind by a dead process makes the next start
 * fail to connect or see any agents, which is exactly what happened after a stale
 * server from the previous day kept the lock. Only dead locks are removed; a live
 * one belongs to the tray app and must be left alone.
 */
async function clearStaleListenerLocks(): Promise<void> {
  try {
    const { readdirSync, readFileSync, unlinkSync } = await import("node:fs");
    const { homedir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = join(homedir(), ".letta", "listeners");
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".lock")) continue;
      try {
        const lock = JSON.parse(readFileSync(join(dir, name), "utf8")) as { pid?: number };
        if (typeof lock.pid !== "number" || lock.pid <= 0) continue;
        try {
          process.kill(lock.pid, 0);
        } catch {
          unlinkSync(join(dir, name));
        }
      } catch {
        // An unreadable lock is not ours to judge.
      }
    }
  } catch {
    // No listeners directory yet.
  }
}

/**
 * The app bundles an older letta-code than the global CLI on this machine. The
 * newer CLI accepts queued-input replay payloads up to 21 MiB; the bundled
 * validator allows 1 MiB, so one queued cloud-chat input in the shared state
 * directory makes the local app-server exit ("App-server socket closed").
 * Drop entries the bundled validator would refuse, keeping a backup, before
 * starting the server.
 */
const MAX_BUNDLED_QUEUED_INPUT_BYTES = 1024 * 1024;

async function sanitizeDispositionStores(): Promise<void> {
  try {
    const { readdirSync, readFileSync, renameSync, writeFileSync } = await import("node:fs");
    const { homedir } = await import("node:os");
    const { join } = await import("node:path");
    const stateRoot = join(homedir(), ".letta", "state");
    for (const dir of readdirSync(stateRoot)) {
      const file = join(stateRoot, dir, "input-dispositions-v2.json");
      type Store = { entries?: Record<string, { queuedInput?: unknown }>; [key: string]: unknown };
      let doc: Store;
      try {
        doc = JSON.parse(readFileSync(file, "utf8")) as Store;
      } catch {
        continue;
      }
      if (!doc || typeof doc !== "object" || !doc.entries || typeof doc.entries !== "object") continue;
      let changed = false;
      for (const [key, entry] of Object.entries(doc.entries)) {
        if (!entry || typeof entry !== "object" || entry.queuedInput === undefined) continue;
        if (Buffer.byteLength(JSON.stringify(entry.queuedInput)) > MAX_BUNDLED_QUEUED_INPUT_BYTES) {
          delete doc.entries[key];
          changed = true;
        }
      }
      if (!changed) continue;
      try {
        renameSync(file, `${file}.bak-${Date.now()}`);
        writeFileSync(file, JSON.stringify(doc));
      } catch {
        // If the store cannot be rewritten the app-server will report it.
      }
    }
  } catch {
    // No state directory yet.
  }
}

async function connect(): Promise<LettaAgentClient> {
  await clearStaleListenerLocks();
  await sanitizeDispositionStores();
  const config = getConnectionConfig();
  setConnection({ status: "connecting", backend: config.backend });

  let next: LettaAgentClient | null = null;
  let owned: AppServerHandle | null = null;
  let controlUrl: string | undefined = config.serverUrl;
  try {
    let detail: string;
    if (config.backend === "remote") {
      if (!config.serverUrl) throw new Error("Add your Letta server URL in Settings.");
      next = new LettaAgentClient({
        backend: "remote",
        url: config.serverUrl,
        ...(config.serverToken ? { authToken: config.serverToken } : {}),
      });
      detail = config.serverUrl;
    } else {
      const cloud = config.backend === "cloud";
      const externalUrl = String(process.env.OSS_UI_APP_SERVER_URL || "").trim();
      if (!cloud && externalUrl) {
        // Decoupled backend: connect to a server started outside this app (the
        // self-development / preview workflow). Never own or terminate it.
        next = new LettaAgentClient({
          backend: "local",
          appServer: { url: externalUrl, harnessBackend: "local" },
        });
        detail = externalUrl;
        controlUrl = externalUrl;
      } else {
        owned = await startAppServer({
          harnessBackend: cloud ? "api" : "local",
          env: cloud
            ? {
                ...(config.apiKey ? { LETTA_API_KEY: config.apiKey } : {}),
                ...(config.apiBaseUrl ? { LETTA_BASE_URL: config.apiBaseUrl } : {}),
              }
            : {},
        });
        next = new LettaAgentClient({
          backend: "local",
          appServer: { url: owned.url, harnessBackend: cloud ? "api" : "local" },
        });
        detail = cloud ? "Letta Cloud" : "This computer";
        controlUrl = owned.url;
      }
    }

    // A cheap request that proves the server is reachable and authenticated.
    await next.agents.list({ limit: 1 });

    if (!controlUrl) throw new Error("No app-server URL for control requests.");
    setControlTarget({
      url: controlUrl,
      ...(config.serverToken ? { authToken: config.serverToken } : {}),
    });
    const providers = (await serverBackend()) === "local";

    owned?.onExit((reason) => {
      if (server !== owned) return;
      void disconnect().then(() => {
        setConnection({ status: "error", backend: config.backend, error: describeError(reason) });
      });
    });
    client = next;
    server = owned;
    setConnection({ status: "ready", backend: config.backend, detail, providers });
    return next;
  } catch (error) {
    setControlTarget(null);
    await next?.close().catch(() => undefined);
    owned?.close();
    setConnection({
      status: "error",
      backend: config.backend,
      error: describeConnectionError(error, config),
    });
    throw error;
  }
}

function ensureClient(): Promise<LettaAgentClient> {
  if (client) return Promise.resolve(client);
  connecting ??= connect().finally(() => {
    connecting = null;
  });
  return connecting;
}

export async function disconnect(): Promise<void> {
  await connecting?.catch(() => undefined);
  for (const turn of [...turns.values()]) {
    // Shutting down is not the user stopping the turn: report it as interrupted
    // so the chat says so, instead of looking like a turn that finished.
    turn.interrupted = true;
    finishTurn(turn, "The app shut down before this turn finished.");
  }
  conversations.clear();
  setControlTarget(null);
  const previousClient = client;
  const previousServer = server;
  client = null;
  server = null;
  await previousClient?.close().catch(() => undefined);
  previousServer?.close();
}

export async function reconnect(): Promise<ConnectionState> {
  await disconnect();
  await ensureClient().catch(() => undefined);
  return connection;
}

// --- Agents and models ------------------------------------------------------

type LocalSubagentRecord = {
  id: string;
  name: string;
  description: string | null;
  model: string | null;
  tags: string[];
};

function localBackendRoot(): string {
  return process.env.LETTA_LOCAL_BACKEND_DIR || join(homedir(), ".letta", "lc-local-backend");
}

type MemoryMigrationMarker = {
  pending: boolean;
  injected: boolean;
  source: string;
  files: string[];
  prompt: string;
  createdAt: number;
};

function migrationMarkerPath(agentId: string): string {
  return join(localBackendRoot(), "migrations", `${agentId}.json`);
}

function readMemoryMigrationMarker(agentId: string | null | undefined): MemoryMigrationMarker | null {
  if (!agentId) return null;
  try {
    const raw = JSON.parse(readFileSync(migrationMarkerPath(agentId), "utf8")) as Partial<MemoryMigrationMarker>;
    return {
      pending: raw.pending === true,
      injected: raw.injected === true,
      source: raw.source ?? "another AI",
      files: Array.isArray(raw.files) ? raw.files : [],
      prompt: raw.prompt ?? "",
      createdAt: typeof raw.createdAt === "number" ? raw.createdAt : 0,
    };
  } catch {
    return null;
  }
}

async function writeMemoryMigrationMarker(agentId: string, marker: MemoryMigrationMarker): Promise<void> {
  const target = migrationMarkerPath(agentId);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(marker, null, 2), "utf8");
}

function clearMemoryMigrationPending(agentId: string): void {
  const marker = readMemoryMigrationMarker(agentId);
  if (marker?.pending) void writeMemoryMigrationMarker(agentId, { ...marker, pending: false }).catch(() => undefined);
}

export function getMemoryMigrationStatus(agentId: string): {
  pending: boolean;
  prompt?: string;
  source?: string;
} {
  const marker = readMemoryMigrationMarker(agentId);
  if (!marker?.pending) return { pending: false };
  return { pending: true, prompt: marker.prompt, source: marker.source };
}

function readLocalAgentRecords(): LocalSubagentRecord[] {
  const dir = join(localBackendRoot(), "agents");
  const records: LocalSubagentRecord[] = [];
  try {
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = JSON.parse(readFileSync(join(dir, file), "utf8")) as {
          id?: string;
          name?: string;
          description?: string | null;
          model?: string | null;
          tags?: string[];
        };
        if (!raw.id) continue;
        records.push({
          id: raw.id,
          name: raw.name || "Sub-agent",
          description: raw.description ?? null,
          model: raw.model ?? null,
          tags: Array.isArray(raw.tags) ? raw.tags : [],
        });
      } catch {
        // skip malformed agent files
      }
    }
  } catch {
    // no local backend agents
  }
  return records;
}

type LocalSubagentConversation = {
  dir: string;
  rawId: string;
  agentId: string;
  updatedAt: number;
  title: string;
  model: string | null;
  archived: boolean;
};

function readLocalSubagentConversations(): LocalSubagentConversation[] {
  const root = join(localBackendRoot(), "conversations");
  const found: LocalSubagentConversation[] = [];
  let dirs: string[];
  try {
    dirs = readdirSync(root);
  } catch {
    return found;
  }
  for (const dir of dirs) {
    try {
      const raw = JSON.parse(readFileSync(join(root, dir, "conversation.json"), "utf8")) as {
        id?: string;
        agent_id?: string;
        summary?: string | null;
        updated_at?: string | null;
        last_message_at?: string | null;
        archived?: boolean;
      };
      if (!raw.agent_id) continue;
      const updatedAt =
        timestamp(raw.last_message_at) || timestamp(raw.updated_at) || 0;
      if (!updatedAt) continue;
      found.push({
        dir: join(root, dir),
        rawId: raw.id || "default",
        agentId: raw.agent_id,
        updatedAt,
        title: (raw.summary || "").trim(),
        model: null,
        archived: Boolean(raw.archived),
      });
    } catch {
      // skip unreadable conversations
    }
  }
  return found;
}

function firstUserTitle(conversationId: string): string {
  try {
    const source = conversationId.startsWith("default:agent-")
      ? conversationId
      : `conversation:${conversationId}`;
    const key = Buffer.from(source, "utf8").toString("base64").replace(/=+$/, "");
    const file = join(localBackendRoot(), "conversations", key, "messages.jsonl");
    const lines = readFileSync(file, "utf8").split(/\r?\n/).slice(0, 24);
    for (const line of lines) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as { message?: { role?: string; content?: unknown } };
      if (row.message?.role !== "user") continue;
      const content = row.message.content;
      let text = "";
      if (typeof content === "string") text = content;
      else if (Array.isArray(content)) {
        text = content
          .map((part) =>
            part && typeof part === "object" && (part as { type?: string }).type === "text"
              ? String((part as { text?: string }).text ?? "")
              : "",
          )
          .join(" ");
      }
      const clean = text.replace(/\s+/g, " ").trim();
      if (clean && !clean.startsWith("<")) return clean.slice(0, 60);
    }
  } catch {
    // fall back to a generic title
  }
  return "";
}


/**
 * A background subagent runs in its own local-backend session, so the parent
 * app does not receive live turn events for it. Infer activity from its own
 * transcript: a pending tool call, a tool result, or a new user task means the
 * turn is still running; a final assistant text message means it finished.
 * This stays accurate during long API turns (the old 90s write-age heuristic
 * marked API turns idle while they were still thinking).
 */
function localSubagentTranscriptRunning(conversation: LocalSubagentConversation | undefined): boolean | null {
  if (!conversation) return null;
  if (Date.now() - conversation.updatedAt > 30 * 60_000) return false;
  try {
    const file = join(conversation.dir, "messages.jsonl");
    const lines = readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line.trim()).slice(-60);
    let last: { role?: string; content?: unknown } | null = null;
    for (const line of lines) {
      try {
        const row = JSON.parse(line) as { message?: { role?: string; content?: unknown } };
        const message = row.message;
        if (!message?.role) continue;
        const content = message.content;
        let text = "";
        if (typeof content === "string") text = content;
        else if (Array.isArray(content)) {
          text = content
            .map((part) =>
              part && typeof part === "object" && (part as { type?: string }).type === "text"
                ? String((part as { text?: string }).text ?? "")
                : "",
            )
            .join(" ");
        }
        if (message.role === "user" && text.trim().startsWith("<system-reminder>")) continue;
        last = message;
      } catch {
        // skip malformed row
      }
    }
    if (!last) return null;
    if (last.role === "assistant") {
      const content = last.content;
      return Array.isArray(content) && content.some((part) => part && typeof part === "object" && (part as { type?: string }).type === "toolCall");
    }
    if (last.role === "user" || last.role === "toolResult") return true;
    return false;
  } catch {
    return null;
  }
}

function isLocalSubagentAgent(agentId: string): boolean {
  return readLocalAgentRecords().some(
    (record) => record.id === agentId && record.tags.includes("role:subagent"),
  );
}

function listLocalSubagentConversations(agentId: string): ConversationSummary[] {
  const agent = readLocalAgentRecords().find((record) => record.id === agentId);
  return readLocalSubagentConversations()
    .filter((conversation) => conversation.agentId === agentId)
    .map((conversation) => {
      const id = conversation.rawId === "default" ? `default:${agentId}` : conversation.rawId;
      return {
        id,
        agentId,
        title: conversation.title || firstUserTitle(id) || `${agent?.name ?? "Sub-agent"} task`,
        updatedAt: conversation.updatedAt,
        model: agent?.model ?? null,
        cwd: null,
        archived: conversation.archived,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteSubagent(agentId: string): Promise<void> {
  const record = readLocalAgentRecords().find((item) => item.id === agentId);
  if (!record || !record.tags.includes("role:subagent")) {
    throw new Error("That agent is not a removable sub-agent.");
  }
  try {
    const sdk = await ensureClient();
    await sdk.agents.delete(agentId);
  } catch {
    // Local hidden agents may not exist in the SDK index; clean the files below.
  }
  const root = localBackendRoot();
  try {
    unlinkSync(join(root, "agents", `${agentId}.json`));
  } catch {
    // already gone
  }
  const conversationsRoot = join(root, "conversations");
  try {
    for (const dir of readdirSync(conversationsRoot)) {
      const dirPath = join(conversationsRoot, dir);
      try {
        const raw = JSON.parse(readFileSync(join(dirPath, "conversation.json"), "utf8")) as {
          agent_id?: string;
        };
        if (raw.agent_id === agentId) rmSync(dirPath, { recursive: true, force: true });
      } catch {
        // skip unreadable entries
      }
    }
  } catch {
    // no local conversations
  }
}

function reflectionStateForAgent(parentAgentId: string): boolean | null {
  const safe = (value: string) => value.replace(/[^a-zA-Z0-9._-]/g, "_");
  const root =
    process.env.LETTA_TRANSCRIPT_ROOT?.trim() || join(homedir(), ".letta", "transcripts");
  const dir = join(root, safe(parentAgentId));
  if (!existsSync(dir)) return null;
  let sawState = false;
  try {
    for (const name of readdirSync(dir)) {
      const statePath = join(dir, name, "state.json");
      if (!existsSync(statePath)) continue;
      sawState = true;
      try {
        const raw = JSON.parse(readFileSync(statePath, "utf8")) as {
          last_reflection_started_at?: string | null;
          last_reflection_succeeded_at?: string | null;
        };
        const started = raw.last_reflection_started_at || null;
        const succeeded = raw.last_reflection_succeeded_at || null;
        if (!started) continue;
        const startedAt = Date.parse(started);
        const succeededAt = succeeded ? Date.parse(succeeded) : NaN;
        const running =
          (!succeeded ||
            (Number.isFinite(startedAt) &&
              (!Number.isFinite(succeededAt) || startedAt > succeededAt))) &&
          Number.isFinite(startedAt) &&
          Date.now() - startedAt < 10 * 60_000;
        if (running) return true;
      } catch {
        // unreadable state file: ignore
      }
    }
  } catch {
    return null;
  }
  return sawState ? false : null;
}

export function listSubagents(parentAgentId: string): AgentSummary[] {
  if (!parentAgentId) return [];
  const conversations = readLocalSubagentConversations();
  const latestByAgent = new Map<string, LocalSubagentConversation>();
  for (const conversation of conversations) {
    const existing = latestByAgent.get(conversation.agentId);
    if (!existing || conversation.updatedAt > existing.updatedAt) {
      latestByAgent.set(conversation.agentId, conversation);
    }
  }
  const records = readLocalAgentRecords().filter(
    (record) =>
      record.tags.includes("role:subagent") && record.tags.includes(`parent:${parentAgentId}`),
  );
  // Reflection (Dream) status has an authoritative transcript state; the 90s
  // write-age heuristic kept "Dream is running" alive long after it finished.
  const reflectionRunning = reflectionStateForAgent(parentAgentId);
  const latestReflectionId =
    records
      .filter((record) => record.tags.includes("type:reflection"))
      .sort(
        (a, b) =>
          (latestByAgent.get(b.id)?.updatedAt ?? 0) - (latestByAgent.get(a.id)?.updatedAt ?? 0),
      )[0]?.id ?? null;
  return records
    .map((record) => {
      const conversation = latestByAgent.get(record.id);
      const updatedAt = conversation?.updatedAt ?? 0;
      const typeTag = record.tags.find((tag) => tag.startsWith("type:"));
      const subagentType = typeTag ? typeTag.slice("type:".length) : null;
      const ageMs = updatedAt > 0 ? Date.now() - updatedAt : Number.POSITIVE_INFINITY;
      const isReflection = subagentType === "reflection";
      const transcriptRunning = isReflection ? null : localSubagentTranscriptRunning(conversation);
      const reflectionStatus = isReflection
        ? reflectionRunning === null
          ? record.id === latestReflectionId && ageMs < 90_000
          : reflectionRunning && record.id === latestReflectionId
        : null;
      return {
        id: record.id,
        name: record.name,
        description: record.description,
        model: record.model,
        subagent: true,
        subagentType,
        parentAgentId,
        subagentStatus: isReflection
          ? reflectionStatus
            ? "running"
            : "idle"
          : transcriptRunning !== null
            ? transcriptRunning
              ? "running"
              : "idle"
            : ageMs < 90_000
              ? "running"
              : "idle",
        subagentUpdatedAt: updatedAt,
      } satisfies AgentSummary;
    })
    .sort(
      (a, b) =>
        (a.subagentStatus === "running" ? 0 : 1) - (b.subagentStatus === "running" ? 0 : 1) ||
        (b.subagentUpdatedAt ?? 0) - (a.subagentUpdatedAt ?? 0),
    );
}

function toAgentSummary(agent: LettaAgent): AgentSummary {
  return {
    id: agent.id,
    name: agent.name || "Untitled agent",
    description: agent.description ?? null,
    model: agent.model ?? agent.llm_config?.handle ?? null,
  };
}

export async function listAgents(): Promise<AgentSummary[]> {
  const sdk = await ensureClient();
  const agents = await sdk.agents.list({ limit: 100 });
  // Diagnostics: the app has been unable to find the user's own agent in this list.
  // Written to temp so it can be read after a restart without a debugger attached.
  try {
    const { writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    writeFileSync(
      join(tmpdir(), "oss-ui-agents.log"),
      agents.map((agent) => `${agent.id}\t${agent.name}\t${agent.model ?? ""}`).join("\n"),
    );
  } catch {
    // Diagnostics must never break agent listing.
  }
  return agents.map(toAgentSummary);
}

async function readSessionToolset(session: LettaCodeSession): Promise<AgentToolsetStatus> {
  const status = await session.getDeviceStatus({ timeoutMs: 15_000 });
  const raw = status.raw as {
    current_toolset?: string | null;
    current_toolset_preference?: string;
    available_toolsets?: AgentToolsetStatus["available"];
  };
  return {
    preference: raw.current_toolset_preference ?? "auto",
    current: raw.current_toolset ?? null,
    available: Array.isArray(raw.available_toolsets) ? raw.available_toolsets : [],
  };
}

export async function getAgentToolset(agentId: string): Promise<AgentToolsetStatus> {
  const sdk = await ensureClient();
  await ensureDefaultLettaToolset(sdk, agentId);
  const session = sdk.resumeSession(agentId, {
    cwd: process.cwd(),
    permissionMode: getPermissionMode(),
  });
  try {
    return await readSessionToolset(session);
  } finally {
    session.close();
  }
}

export async function setAgentToolset(agentId: string, preference: string): Promise<AgentToolsetStatus> {
  const sdk = await ensureClient();
  migratedToolsetAgents.add(agentId);
  const session = sdk.resumeSession(agentId, {
    cwd: process.cwd(),
    permissionMode: getPermissionMode(),
  });
  try {
    const capable = session as LettaCodeSession & { updateToolset?: (next: string) => Promise<void> };
    if (typeof capable.updateToolset !== "function") {
      throw new Error("This harness version does not support changing the toolset.");
    }
    await capable.updateToolset(preference);
    toolsetPreferenceByAgent.set(agentId, preference);
    return await readSessionToolset(session);
  } finally {
    session.close();
  }
}

const migratedToolsetAgents = new Set<string>();
const toolsetPreferenceByAgent = new Map<string, string>();

/** Toolset the user last chose in this app session, or the stored preference, or Letta default. */
function configuredToolsetPreference(agentId: string | undefined): string {
  if (agentId && toolsetPreferenceByAgent.has(agentId)) return toolsetPreferenceByAgent.get(agentId)!;
  try {
    const parsed = JSON.parse(readFileSync(join(homedir(), ".letta", "settings.json"), "utf8")) as {
      agents?: Array<{ agentId?: string; toolset?: string }>;
    };
    const entry = agentId ? parsed.agents?.find((agent) => agent?.agentId === agentId) : undefined;
    if (entry?.toolset) return entry.toolset;
  } catch {
    // fall through to the app default
  }
  return "letta";
}

const appliedConversationToolset = new Map<string, string>();

/**
 * The SDK only reads settings.toolset for the default conversation; a real
 * conversation id needs toolsetsByConversation[id] or it falls back to auto.
 * Apply the selected preference to this conversation's session before its turn.
 */
async function applyConversationToolset(
  session: unknown,
  agentId: string | undefined,
  conversationId: string,
): Promise<void> {
  const preference = configuredToolsetPreference(agentId);
  const key = `${agentId ?? ""}:${conversationId}`;
  if (appliedConversationToolset.get(key) === preference) return;
  const capable = session as { updateToolset?: (next: string) => Promise<void> };
  if (typeof capable.updateToolset !== "function") return;
  try {
    await capable.updateToolset(preference);
    appliedConversationToolset.set(key, preference);
  } catch {
    // Best effort: keep the turn usable if the harness rejects a preference.
  }
}

/** True when the agent's settings already contain an explicit toolset choice. */
function agentHasExplicitToolset(agentId: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(homedir(), ".letta", "settings.json"), "utf8")) as {
      agents?: Array<{
        agentId?: string;
        toolset?: string;
        toolsetsByConversation?: Record<string, string>;
      }>;
    };
    const entry = parsed.agents?.find((agent) => agent?.agentId === agentId);
    if (!entry) return true; // unknown/remote settings: do not override
    return (
      entry.toolset !== undefined ||
      (entry.toolsetsByConversation !== undefined &&
        Object.keys(entry.toolsetsByConversation).length > 0)
    );
  } catch {
    return true;
  }
}

async function preferLettaToolset(sdk: Awaited<ReturnType<typeof ensureClient>>, agentId: string): Promise<void> {
  try {
    const session = sdk.resumeSession(agentId, {
      cwd: process.cwd(),
      permissionMode: getPermissionMode(),
    });
    try {
      const capable = session as LettaCodeSession & { updateToolset?: (next: string) => Promise<void> };
      if (typeof capable.updateToolset === "function") {
        await capable.updateToolset("letta");
        toolsetPreferenceByAgent.set(agentId, "letta");
      }
    } finally {
      session.close();
    }
  } catch {
    // older harness or unavailable toolset protocol: fall back to auto
  }
}

/**
 * Existing agents created before the Letta preference was seeded have no
 * stored toolset. With "auto", local Qwen's provider_type=openai makes Letta
 * Code choose Codex (ApplyPatch), which is the wrong default for OSS-UI.
 * Migrate only agents with no explicit preference; respect every explicit
 * auto/Claude/Codex/Letta choice.
 */
async function ensureDefaultLettaToolset(
  sdk: Awaited<ReturnType<typeof ensureClient>>,
  agentId: string,
): Promise<void> {
  if (migratedToolsetAgents.has(agentId)) return;
  migratedToolsetAgents.add(agentId);
  if (agentHasExplicitToolset(agentId)) return;
  await preferLettaToolset(sdk, agentId);
}

export async function createAgent(input: {
  name?: string;
  model?: string;
  personality?: string;
  description?: string;
}): Promise<AgentSummary> {
  const sdk = await ensureClient();
  const agentId = await sdk.createAgent({
    name: input.name?.trim() || (input.personality === "tutorial" ? "Tutor" : "My agent"),
    // New agents get the web tools; without them the model says it cannot search.
    baseTools: WEB_TOOLS,
    ...(input.model ? { model: input.model } : {}),
    ...(input.personality ? { personality: input.personality as never } : {}),
    ...(input.description ? { description: input.description } : {}),
  });
  setAgentId(agentId);
  await preferLettaToolset(sdk, agentId);
  return toAgentSummary(await sdk.agents.retrieve(agentId));
}

export async function importAgent(input: {
  path: string;
  name?: string;
  model?: string;
}): Promise<{ agent: AgentSummary; importedFiles: number; totalFiles: number; warnings: string[] }> {
  const report = (stage: string, completed: number, total: number, percent: number) => {
    emit({ type: "agent.importProgress", stage, completed, total, percent });
  };
  report("Reading agent data", 0, 0, 3);
  const data = readAgentImport(input.path, input.name);
  const entries = Object.entries(data.files);
  const total = entries.length;
  report(`Creating local agent (${total} memory files)`, 0, total, 8);
  const agent = await createAgent({
    name: data.name || "Imported agent",
    ...(input.model ? { model: input.model } : {}),
    ...(data.description ? { description: data.description } : {}),
  });
  let importedFiles = 0;
  let directWrites = 0;
  const warnings: string[] = [];
  const backendDir = process.env.LETTA_LOCAL_BACKEND_DIR || join(homedir(), ".letta", "lc-local-backend");
  const memoryDir = [
    join(backendDir, "memfs", agent.id, "memory"),
    join(backendDir, agent.id, "memory"),
  ].find((candidate) => existsSync(candidate));
  const step = Math.max(1, Math.floor(total / 40));
  report("Copying memory files", 0, total, 15);

  if (memoryDir) {
    // Fast path: write the imported files straight into the new agent's memfs
    // repo and commit once. All I/O is async so the Electron main process (and
    // the UI) stays responsive while 600+ files are copied.
    for (let index = 0; index < entries.length; index += 1) {
      const [path, content] = entries[index]!;
      try {
        const target = join(memoryDir, path);
        const root = join(memoryDir, "..");
        if (!target.startsWith(root)) throw new Error("unsafe path");
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content, "utf8");
        importedFiles += 1;
        directWrites += 1;
      } catch (writeError) {
        warnings.push(`${path}: ${writeError instanceof Error ? writeError.message : String(writeError)}`);
      }
      if (index === total - 1 || (index + 1) % step === 0) {
        const percent = 15 + Math.round(((index + 1) / Math.max(1, total)) * 75);
        report("Copying memory files", index + 1, total, percent);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
  } else {
    for (let index = 0; index < entries.length; index += 1) {
      const [path, content] = entries[index]!;
      try {
        await writeMemoryFile(agent.id, path, content);
        importedFiles += 1;
      } catch (error) {
        warnings.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (index === total - 1 || (index + 1) % step === 0) {
        const percent = 15 + Math.round(((index + 1) / Math.max(1, total)) * 75);
        report("Copying memory files", index + 1, total, percent);
      }
    }
  }
  if (directWrites > 0 && memoryDir && existsSync(join(memoryDir, ".git"))) {
    report("Finalizing memory repository", total, total, 94);
    const gitRun = (args: string[]) =>
      new Promise<void>((resolve, reject) => {
        const child = execFile(
          "git",
          ["-C", memoryDir, ...args],
          { timeout: 20_000, windowsHide: true },
          (error) => (error ? reject(error) : resolve()),
        );
        child.on("error", reject);
      });
    try {
      await gitRun(["add", "-A"]);
    } catch {
      // files are already on disk; the next memory write can stage them
    }
    report("Committing imported memory", total, total, 97);
    try {
      // Bulk import mirrors an existing memory repo; skip per-file memory hooks
      // that would validate 600+ files one at a time and freeze the import.
      await gitRun([
        "-c",
        "user.name=OSS-UI",
        "-c",
        "user.email=oss-ui@localhost",
        "commit",
        "--no-verify",
        "-m",
        `Import agent memory (${directWrites} files)`,
      ]);
    } catch {
      // files stay staged; the next memory write commits them
    }
  }
  report("Agent installed", total, total, 100);
  return { agent, importedFiles, totalFiles: total, warnings };
}

/** Number of chat turns currently streaming in this app instance. */
export function activeTurnCount(): number {
  return turns.size;
}

/** Stop the active Dream reflection subagent, if one is running. Best effort:
 *  the harness owns the reflection session, so we attach to its conversation
 *  and send the normal abort command. */
export async function pauseDream(agentId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const records = readLocalAgentRecords().filter(
      (record) =>
        record.tags.includes("role:subagent") &&
        record.tags.includes("type:reflection") &&
        record.tags.includes(`parent:${agentId}`),
    );
    if (records.length === 0) return { ok: false, error: "No Dream transcript found for this agent." };
    const conversationsForAgent = readLocalSubagentConversations();
    const latest = records
      .map((record) => ({
        record,
        conversation: conversationsForAgent
          .filter((conversation) => conversation.agentId === record.id)
          .sort((a, b) => b.updatedAt - a.updatedAt)[0],
      }))
      .filter((item) => item.conversation)
      .sort((a, b) => (b.conversation?.updatedAt ?? 0) - (a.conversation?.updatedAt ?? 0))[0];
    if (!latest?.conversation) return { ok: false, error: "No Dream conversation found to pause." };
    const rawId = latest.conversation.rawId;
    const conversationId = rawId === "default" ? `default:${latest.record.id}` : rawId;
    const sdk = await ensureClient();
    const session = sdk.resumeSession(conversationId, {
      cwd: process.cwd(),
      permissionMode: getPermissionMode(),
    });
    try {
      await session.abort();
      return { ok: true };
    } finally {
      try {
        session.close();
      } catch {
        // already closed
      }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function getDreamStatus(agentId: string, conversationId: string): DreamStatus {
  const safe = (value: string) => value.replace(/[^a-zA-Z0-9._-]/g, "_");
  const root = process.env.LETTA_TRANSCRIPT_ROOT?.trim() || join(homedir(), ".letta", "transcripts");
  const statePath = join(root, safe(agentId), safe(conversationId || "default"), "state.json");
  const empty: DreamStatus = {
    exists: false,
    totalCompletedSteps: 0,
    reflectedCompletedSteps: 0,
    stepsSinceLastReflection: 0,
    lastReflectionStartedAt: null,
    lastReflectionSucceededAt: null,
    running: false,
  };
  try {
    if (!existsSync(statePath)) return empty;
    const raw = JSON.parse(readFileSync(statePath, "utf8")) as {
      total_completed_steps?: number;
      reflected_completed_steps?: number;
      steps_since_last_successful_reflection?: number;
      last_reflection_started_at?: string | null;
      last_reflection_succeeded_at?: string | null;
    };
    const started = raw.last_reflection_started_at || null;
    const succeeded = raw.last_reflection_succeeded_at || null;
    const startedAt = started ? Date.parse(started) : NaN;
    const succeededAt = succeeded ? Date.parse(succeeded) : NaN;
    const running =
      Boolean(started) &&
      (!succeeded || (Number.isFinite(startedAt) && (!Number.isFinite(succeededAt) || startedAt > succeededAt))) &&
      Number.isFinite(startedAt) &&
      Date.now() - startedAt < 10 * 60_000;
    return {
      exists: true,
      totalCompletedSteps: Number(raw.total_completed_steps ?? 0),
      reflectedCompletedSteps: Number(raw.reflected_completed_steps ?? 0),
      stepsSinceLastReflection: Number(raw.steps_since_last_successful_reflection ?? 0),
      lastReflectionStartedAt: started,
      lastReflectionSucceededAt: succeeded,
      running,
    };
  } catch {
    return empty;
  }
}

export async function createMemoryMigrationAgent(input: {
  name: string;
  source: string;
  text: string;
}): Promise<{ agent: AgentSummary; files: string[]; prompt: string }> {
  const name = input.name.trim();
  const raw = input.text.trim();
  const source = input.source.trim() || "another AI";
  if (!name) throw new Error("Agent name is required.");
  if (!raw) throw new Error("Paste the memory text you want to migrate.");
  if (raw.length > 2_000_000) throw new Error("That memory export is larger than 2 MB.");

  const agent = await createAgent({
    name,
    description: `Memory migrated from ${source}`,
  });
  const backendDir = process.env.LETTA_LOCAL_BACKEND_DIR || join(homedir(), ".letta", "lc-local-backend");
  const memoryDir = [
    join(backendDir, "memfs", agent.id, "memory"),
    join(backendDir, agent.id, "memory"),
  ].find((candidate) => existsSync(candidate));

  const chunks: string[] = [];
  let remaining = raw;
  while (remaining.length > 12_000) {
    let cut = remaining.lastIndexOf("\n", 12_000);
    if (cut < 6_000) cut = 12_000;
    chunks.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) chunks.push(remaining);

  const today = new Date().toISOString().slice(0, 10);
  const files: string[] = [];
  const write = async (relative: string, content: string) => {
    if (memoryDir) {
      const target = join(memoryDir, relative);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    } else {
      await writeMemoryFile(agent.id, relative, content);
    }
  };

  for (let index = 0; index < chunks.length; index += 1) {
    const suffix = chunks.length > 1 ? `-${String(index + 1).padStart(2, "0")}` : "";
    const relative = `reference/imported-memory${suffix}.md`;
    const content = `---\nname: imported-memory${suffix}\ndescription: Raw memory migrated from ${source} on ${today}; organize into proper Letta memory files.\n---\n\n# Imported memory from ${source} (part ${index + 1} of ${chunks.length})\n\n${chunks[index]}\n`;
    await write(relative, content);
    files.push(relative);
  }

  const indexEntries = files
    .map((relative, index) => {
      const part = chunks.length > 1 ? ` (part ${index + 1})` : "";
      const base = relative.split("/").pop() ?? relative;
      return `- [Imported memory from ${source}${part}](${base}) - raw migrated memory awaiting organization.`;
    })
    .join("\n");
  const existingRef = memoryDir && existsSync(join(memoryDir, "reference", "MEMORY.md"))
    ? readFileSync(join(memoryDir, "reference", "MEMORY.md"), "utf8").trim()
    : "";
  const refIndex = `${existingRef || "# Reference"}\n\n${indexEntries}\n`;
  await write("reference/MEMORY.md", refIndex);

  const migrationSkill = `---\nname: memory-migration\ndescription: Organize imported ChatGPT or other AI memory into proper Letta memory files. Use when asked to organize, clean up, or migrate imported memory.\n---\n\n# Memory Migration\n\nYou recently imported memory from another AI provider. The raw export is under \`reference/\` (see \`reference/MEMORY.md\`). Follow Letta's progressive-disclosure memory rules (load the \`initializing-memory\` skill when available). No web search is required.\n\n## Rules\n\n1. **Core/root memory is expensive and always loaded.** Root Markdown files compile into your system prompt on every turn. Do NOT move the whole import into root/system files. Keep root files short (identity, communication preferences, a map of where everything else lives).\n2. **Put imported detail in deferred directories.** Organize topics into files under \`reference/\`, \`projects/\`, or \`notes/\`. Every directory level must have a frontmatter-free \`MEMORY.md\` index. Every other Markdown file needs exactly \`name\` and \`description\` frontmatter.\n3. **Link the paths.** \`reference/MEMORY.md\` lists every imported topic file and says when to read it; root \`MEMORY.md\` links to \`reference/MEMORY.md\` and other deferred indexes.\n4. **Deduplicate and synthesize.** Merge repeated facts; preserve specific details, preferences, names, projects, and constraints. Keep a concise core summary only if a fact must shape every reply. After creating the deferred topic files, **trim core files (human.md/persona.md) back to a short summary and links** - do not leave full topic detail duplicated in root/core memory.\n5. **Preserve the raw export** under \`reference/\` (or archive it) until the organized files are complete, so nothing is lost.\n6. **Verify and commit.** Check that every directory has a \`MEMORY.md\` index, every other file has exactly \`name\`/\`description\` frontmatter, no file and directory share a stem, all memory files are valid UTF-8, and root stays small. Commit the memory repo and summarize what moved where.\n7. **Use your dedicated file tools, not shell commands.** Use Write/Edit when your toolset has them; if your toolset uses ApplyPatch instead, use exact syntax: first line \`*** Begin Patch\`, then \`*** Update File: path\`, a bare \`@@\` hunk marker (NOT \`@@ Line 1\`), context lines starting with a space, removals with \`-\`, additions with \`+\`, ending \`*** End Patch\`. Read exact current file content first and keep files UTF-8 without BOM. Do not create/edit memory files through Bash/PowerShell here-strings or Set-Content: that bypasses diff readouts and risks ANSI/UTF-16 corruption (Windows PowerShell 5.1 \`echo >\` writes UTF-16LE and Set-Content defaults to ANSI). If a patch fails, re-read the file and fix the patch rather than switching to shell writes. Always write UTF-8 without BOM with \`[IO.File]::WriteAllText(path, text, [Text.UTF8Encoding]::new($false))\` (or PowerShell 7 \`Set-Content -Encoding utf8NoBOM\`), and prefer plain ASCII punctuation. A BOM before \`---\` or invalid ANSI bytes breaks memory frontmatter validation.\n`;
  await write("skills/memory-migration/SKILL.md", migrationSkill);

  const rootIndexPath = memoryDir ? join(memoryDir, "MEMORY.md") : "";
  const existingRoot = rootIndexPath && existsSync(rootIndexPath) ? readFileSync(rootIndexPath, "utf8") : "# Memory\n";
  if (!existingRoot.includes("reference/MEMORY.md")) {
    await write("MEMORY.md", `${existingRoot.trimEnd()}\n\n- [Reference memory](reference/MEMORY.md) - imported memory and project references.\n`);
  }

  if (memoryDir && existsSync(join(memoryDir, ".git"))) {
    const gitRun = (args: string[]) =>
      new Promise<void>((resolve, reject) => {
        execFile("git", ["-C", memoryDir, ...args], { timeout: 20_000, windowsHide: true }, (error) =>
          error ? reject(error) : resolve(),
        );
      });
    try {
      await gitRun(["add", "-A"]);
      await gitRun([
        "-c",
        "user.name=OSS-UI",
        "-c",
        "user.email=oss-ui@localhost",
        "commit",
        "--no-verify",
        "-m",
        `Import migrated memory from ${source} (${files.length} files)`,
      ]);
    } catch {
      // files are on disk even if the commit failed
    }
  }

  const prompt = `I migrated my memory from ${source} into your memory. The raw export is in ${files.join(", ")} (indexed in reference/MEMORY.md). No web search is needed - this is a local memory-organization task.\n\nBefore editing memory, load the \`initializing-memory\` skill if it is available (Letta's memory organization guide) and read \`skills/memory-migration/SKILL.md\`, which I added to your memory. Organize the import into proper Letta memory files following progressive disclosure:\n- Do NOT copy the whole import into root/core/system memory files; root files are always in context and must stay short (identity, communication preferences, and indexes only).\n- Put the imported detail into deferred topic files under reference/ (or notes/ for open work), each directory with its own frontmatter-free MEMORY.md index and every file with exactly name/description frontmatter.\n- Link the topic files from reference/MEMORY.md and link that from root MEMORY.md.\n- Deduplicate, preserve specific facts, keep the raw export archived, verify the structure, commit your memory, and summarize what you changed.`;
  await writeMemoryMigrationMarker(agent.id, {
    pending: true,
    injected: false,
    source,
    files,
    prompt,
    createdAt: Date.now(),
  });
  return { agent, files, prompt };
}

export async function getAgent(agentId: string): Promise<AgentDetails> {
  const sdk = await ensureClient();
  const agent = await sdk.agents.retrieve(agentId);
  return { ...toAgentSummary(agent), system: agent.system ?? "" };
}

export async function updateAgent(agentId: string, update: AgentUpdate): Promise<AgentSummary> {
  const sdk = await ensureClient();
  const name = update.name?.trim();
  return toAgentSummary(
    await sdk.agents.update(agentId, {
      ...(name ? { name } : {}),
      ...(update.description !== undefined ? { description: update.description.trim() } : {}),
      ...(update.model ? { model: update.model } : {}),
      ...(update.system !== undefined ? { system: update.system } : {}),
    }),
  );
}

/** Permanently delete an agent, with its memory and conversations. */
export async function deleteAgent(agentId: string): Promise<void> {
  const sdk = await ensureClient();
  for (const conversation of [...conversations.values()]) {
    if (conversation.agentId !== agentId) continue;
    await stopTurn(conversation.id);
    conversations.delete(conversation.id);
    forgetConversation(conversation.id);
  }
  await sdk.agents.delete(agentId);
  if (getSettings().agentId === agentId) setAgentId(null);
}

// --- Conversations ----------------------------------------------------------

function timestamp(value: unknown): number {
  const parsed = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isNaN(parsed) ? 0 : parsed;
}

function cleanConversationTitle(text: string): string {
  return text
    .replace(/^\s*\[VOICE MODE:[\s\S]*?\]\s*/, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function toConversationSummary(conversation: LettaConversation): ConversationSummary {
  const summary: ConversationSummary = {
    id: conversation.id,
    agentId: conversation.agent_id,
    title: cleanConversationTitle(conversation.summary?.trim() ?? ""),
    updatedAt:
      timestamp(conversation.last_message_at) ||
      timestamp(conversation.updated_at) ||
      timestamp(conversation.created_at),
    model: conversation.model ?? null,
    cwd: getConversationCwd(conversation.id),
    archived: Boolean(conversation.archived),
  };
  conversations.set(summary.id, summary);
  return summary;
}

function titleFrom(text: string): string {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  return line.length > TITLE_MAX_CHARS ? `${line.slice(0, TITLE_MAX_CHARS - 1).trimEnd()}...` : line;
}

/** The readable text of a message, whichever shape the runtime sent. */
function messageText(message: unknown): string {
  const record = message as { content?: unknown } | null;
  const content = record?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        const text = (part as { text?: unknown } | null)?.text;
        return typeof text === "string" ? text : "";
      })
      .join(" ");
  }
  return "";
}

export async function listConversations(agentId: string): Promise<ConversationSummary[]> {
  if (isLocalSubagentAgent(agentId)) return listLocalSubagentConversations(agentId);
  const sdk = await ensureClient();
  const list = await sdk.conversations.list({ agentId, limit: 100 });
  const summaries = list
    // Keep archived chats so the sidebar can filter Recent vs Archived; skip only the empty default conversation.
    .filter((conversation) => Boolean(conversation.summary || conversation.last_message_at))
    .map(toConversationSummary);

  // The runtime leaves a chat untitled until it summarizes, which leaves the
  // sidebar as a column of "New chat". The first user words are a better label,
  // and reading them costs one small call per untitled chat.
  const untitled = summaries.filter((summary) => !summary.title).slice(0, 10);
  await Promise.all(
    untitled.map(async (summary) => {
      try {
        const page = await sdk.conversations.listMessages(summary.id, { limit: 8, order: "asc" });
        const text = page.messages
          .map(messageText)
          .map((value) => value.trim())
          // The first message in a conversation is often the harness's own
          // <system-reminder> block, which makes a terrible title.
          .find((value) => value.length > 0 && !value.startsWith("<"));
        if (text) summary.title = text.replace(/\s+/g, " ").slice(0, 60);
      } catch {
        // An untitled chat is better than a failed list.
      }
    }),
  );

  return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function renameConversation(
  conversationId: string,
  title: string,
): Promise<ConversationSummary> {
  const sdk = await ensureClient();
  return toConversationSummary(
    await sdk.conversations.update(conversationId, { summary: title.trim() }),
  );
}

export async function archiveConversation(conversationId: string): Promise<void> {
  const sdk = await ensureClient();
  await stopTurn(conversationId);
  await sdk.conversations.update(conversationId, { archived: true });
  conversations.delete(conversationId);
  forgetConversation(conversationId);
}

export async function unarchiveConversation(conversationId: string): Promise<ConversationSummary> {
  const sdk = await ensureClient();
  const updated = await sdk.conversations.update(conversationId, { archived: false });
  conversations.delete(conversationId);
  forgetConversation(conversationId);
  return toConversationSummary(updated);
}

function localConversationDirectory(conversationId: string): string {
  const root =
    process.env.LETTA_LOCAL_BACKEND_DIR?.trim() || join(homedir(), ".letta", "lc-local-backend");
  const encoded = Buffer.from(`conversation:${conversationId}`)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return join(root, "conversations", encoded);
}

/** Permanently remove a conversation (local transcript folder; cloud delete if SDK exposes it). */
export async function deleteConversation(conversationId: string): Promise<void> {
  const sdk = await ensureClient();
  await stopTurn(conversationId);
  if (getSettings().backend === "local") {
    rmSync(localConversationDirectory(conversationId), { recursive: true, force: true });
  } else {
    const maybe = sdk.conversations as unknown as { delete?: (id: string) => Promise<void> };
    if (typeof maybe.delete !== "function") {
      throw new Error("Deleting conversations is only supported for local chats.");
    }
    await maybe.delete(conversationId);
  }
  conversations.delete(conversationId);
  forgetConversation(conversationId);
}

export async function forkConversation(
  conversationId: string,
  messageId?: string | null,
): Promise<ConversationSummary> {
  const sdk = await ensureClient();
  // Without a message id the fork keeps the whole conversation.
  const forked = await sdk.conversations.fork(
    conversationId,
    messageId ? { messageId } : undefined,
  );
  return toConversationSummary(forked);
}

export async function updateConversationContext(
  conversationId: string,
  contextWindowLimit: number,
  maxTokens?: number,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const sdk = await ensureClient();
    const raw = (await sdk.conversations.retrieve(conversationId)) as unknown as {
      modelSettings?: Record<string, unknown>;
      model_settings?: Record<string, unknown>;
    };
    const existing = raw.modelSettings ?? raw.model_settings ?? {};
    const limits = loadLocalConversationLimits(conversationId);
    const safeContext = Math.max(1024, Number(contextWindowLimit) || 0);
    const requestedReserve = maxTokens ?? limits.maxTokens;
    // An output reserve at or above the context window collapses the prompt
    // budget to the 1K safety floor and triggers a compaction loop. Cap the
    // reserve at 32K (matching the API limit cap) and always leave prompt room.
    const maxSafeReserve = Math.max(1024, safeContext - 32_768);
    const reserve =
      requestedReserve && requestedReserve > 0
        ? Math.min(requestedReserve, 32_768, maxSafeReserve)
        : undefined;
    await sdk.conversations.update(conversationId, {
      contextWindowLimit: safeContext,
      modelSettings: {
        ...existing,
        ...(reserve ? { max_tokens: reserve } : {}),
        context_window_limit: safeContext,
      } as never,
    });
    const cached = conversations.get(conversationId);
    if (cached) conversations.set(conversationId, { ...cached, updatedAt: Date.now() });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

export async function loadHistory(conversationId: string, limit: number): Promise<HistoryResult> {
  // Local conversations keep the complete transcript on disk. The SDK only
  // returns the in-context window after compaction, which made old history
  // appear permanently missing. Prefer the local file in bounded pages.
  const localRows = loadLocalConversationRows(conversationId);
  if (localRows !== null) {
    const pageSize = Math.max(1, Math.min(localRows.length, limit || localRows.length));
    const windowRows = localRows.slice(-pageSize);
    const rawTurn = turns.get(conversationId);
    const turn = rawTurn && !rawTurn.finished ? rawTurn : null;
    // Remember the newest compaction already in the loaded page so finishTurn
    // only emits a new divider when another compaction happens live.
    const newest = [...localRows].reverse().find((row) => row.kind === "compaction");
    if (newest && newest.kind === "compaction") lastSentCompaction.set(conversationId, newest.key);
    // Keep the latest compaction divider in the loaded page so it does not
    // vanish on restart when many rows follow it.
    const pagedRows =
      newest && newest.kind === "compaction" && !windowRows.some((row) => row.key === newest.key)
        ? [newest, ...windowRows]
        : windowRows;
    const limits = loadLocalConversationLimits(conversationId);
    return {
      ...limits,
      rows: turn
        ? mergeHistory(
            pagedRows,
            turn.accumulator.rows().map((row) => toChatRow(row, turn.rowTimes.get(row.key) ?? Date.now())),
          )
        : windowRows,
      hasMore: localRows.length > windowRows.length,
      running: Boolean(turn),
      activity: turn?.activity ?? null,
      approvals: turn ? [...turn.approvals.values()].map((pending) => pending.request) : [],
    };
  }
  if (connection?.backend === "local") {
    // Missing/empty local conversation (e.g. stale active chat id): return an
    // empty transcript instead of asking the SDK for the default agent.
    return { rows: [], hasMore: false, running: false, activity: null, approvals: [] };
  }
  const sdk = await ensureClient();
  const page = await sdk.conversations.listMessages(conversationId, { limit, order: "desc" });
  const history = projectHistory(page.messages);
  const rawTurn = turns.get(conversationId);
  const turn = rawTurn && !rawTurn.finished ? rawTurn : null;
  return {
    rows: turn
      ? mergeHistory(
          history,
          turn.accumulator.rows().map((row) => toChatRow(row, turn.rowTimes.get(row.key) ?? Date.now())),
        )
      : history,
    hasMore: page.hasMore ?? page.messages.length >= limit,
    running: Boolean(turn),
    activity: turn?.activity ?? null,
    approvals: turn ? [...turn.approvals.values()].map((pending) => pending.request) : [],
  };
}

// --- Turns ------------------------------------------------------------------

function flushRows(turn: Turn): void {
  if (turn.flushTimer) {
    clearTimeout(turn.flushTimer);
    turn.flushTimer = null;
  }
  // Rows keep their object identity when nothing changed, so an identity
  // comparison against the last sent version is an exact diff.
  const changed: ChatRow[] = [];
  for (const row of turn.accumulator.rows()) {
    if (turn.sent.get(row.key) === row) continue;
    turn.sent.set(row.key, row);
    let at = turn.rowTimes.get(row.key);
    if (!at) {
      at = Date.now();
      turn.rowTimes.set(row.key, at);
    }
    changed.push(toChatRow(row, at));
  }
  if (changed.length > 0) {
    emit({ type: "turn.rows", conversationId: turn.conversationId, rows: changed });
  }
}

function scheduleFlush(turn: Turn): void {
  turn.flushTimer ??= setTimeout(() => flushRows(turn), ROW_FLUSH_MS);
}

function setActivity(turn: Turn, activity: string | null): void {
  if (turn.activity === activity) return;
  turn.activity = activity;
  emit({ type: "turn.activity", conversationId: turn.conversationId, activity });
}

function settleApprovals(turn: Turn, message: string): void {
  for (const [requestId, pending] of turn.approvals) {
    pending.resolve({ behavior: "deny", message, interrupt: true });
    emit({ type: "approval.resolved", conversationId: turn.conversationId, requestId });
  }
  turn.approvals.clear();
}

/**
 * Messages the runtime itself wants to send, per conversation. They go in
 * front of the user's next message (they describe the state the conversation
 * is in right now) instead of opening a turn on their own: a turn nobody asked
 * for would spend the model on a reply the user did not request.
 */
const runtimeQueue = new Map<string, string[]>();

function queueRuntimeMessage(conversationId: string, text: string): void {
  const queued = runtimeQueue.get(conversationId) ?? [];
  queued.push(text);
  runtimeQueue.set(conversationId, queued);
}

/** The queued runtime messages for a turn, consumed once. */
function takeRuntimeMessages(conversationId: string): string[] {
  const queued = runtimeQueue.get(conversationId) ?? [];
  runtimeQueue.delete(conversationId);
  return queued;
}

/**
 * A turn that contained a compaction means the conversation just lost its
 * earlier detail, so anything only held there is about to be gone. The notes
 * are always re-sent, but the agent's own memory is only written when it
 * chooses to, so it gets one explicit reminder, at most every ten minutes.
 *
 * The reminder goes out with the next turn rather than as bare text: a turn
 * that is still running (the usual case, since compaction fires mid-turn)
 * cannot take a message, so it is queued and sent once the chat is next used.
 */
function noteCompactionForMemory(conversationId: string): void {
  // A stateless chat has no memory to save to; the notes tool is all it has.
  if (getMemoryDisabled()) return;
  const last = lastMemoryNudge.get(conversationId) ?? 0;
  if (Date.now() - last < MEMORY_NUDGE_EVERY_MS) return;
  lastMemoryNudge.set(conversationId, Date.now());
  queueRuntimeMessage(
    conversationId,
    "[memory reminder] Context was just compacted, so earlier details of this chat are now a summary. " +
      "Before going on: save what still matters to your memory (memory files, or this chat's notes with setNotes), " +
      "then reread the summary for what you need.",
  );
}

/**
 * Emit the newest on-disk compaction divider once per key. Local automatic
 * compaction writes the record mid-turn even when the SDK stream does not
 * surface a row for it; polling the local transcript during the turn keeps the
 * context ring and chat divider accurate instead of waiting for finishTurn.
 */
function emitPendingCompaction(turn: Turn): boolean {
  const localAfter = loadLocalConversationRows(turn.conversationId);
  const newestCompaction = localAfter?.filter((row) => row.kind === "compaction").at(-1);
  if (!newestCompaction || lastSentCompaction.get(turn.conversationId) === newestCompaction.key) {
    return false;
  }
  lastSentCompaction.set(turn.conversationId, newestCompaction.key);
  emit({ type: "turn.rows", conversationId: turn.conversationId, rows: [newestCompaction] });
  return true;
}

function finishTurn(turn: Turn, error?: string, costUsd?: number): void {
  if (turn.finished) return;
  turn.finished = true;
  if (!error && turn.memoryMigration && turn.migrationAgentId) {
    clearMemoryMigrationPending(turn.migrationAgentId);
  }
  const usageCost = costUsd ?? turn.costUsd;
  if (usageCost !== undefined && usageCost > 0) {
    turn.costUsd = usageCost;
    recordUsage({
      ts: Date.now(),
      conversationId: turn.conversationId,
      model: turn.model ?? conversations.get(turn.conversationId)?.model ?? "unknown",
      costUsd: usageCost,
    });
  }
  flushRows(turn);
  // Safety net for a compaction recorded right before the turn ended.
  emitPendingCompaction(turn);
  // The accumulator's rows are the turn's transcript, and a compaction shows up
  // there as a row (the same projection the UI uses to reset its context ring).
  const compacted = turn.accumulator.rows().some((row) => toChatRow(row).kind === "compaction");
  if (compacted) noteCompactionForMemory(turn.conversationId);
  settleApprovals(turn, "The turn ended.");
  // Sessions hold a live connection to the runtime; the conversation itself is
  // durable, so the session is closed as soon as the turn is over.
  try {
    turn.session.close();
  } catch {
    // Already closed.
  }
  if (turns.get(turn.conversationId) === turn) turns.delete(turn.conversationId);
  // A closed app-server WebSocket leaves the cached SDK client stale; reconnect
  // in the background so the next message works instead of requiring an app restart.
  if (error && /app-server socket closed/i.test(error)) {
    setTimeout(() => {
      void reconnect().catch(() => undefined);
    }, 250);
  }
  emit({
    type: "turn.finished",
    conversationId: turn.conversationId,
    ...(turn.cancelled ? { cancelled: true } : {}),
    ...(error && !turn.interrupted ? { error } : {}),
    ...(usageCost !== undefined && usageCost > 0 ? { costUsd: usageCost } : {}),
  });
  // Let the long-run supervisor evaluate this turn and decide whether to
  // auto-continue. It runs after the UI's turn.finished transition.
  try {
    const supervisorRows = turn.accumulator.rows().map((row) => toChatRow(row));
    handleSupervisorTurnFinished(turn.conversationId, supervisorRows, {
      cancelled: turn.cancelled,
      ...(error && !turn.interrupted ? { error } : {}),
    });
  } catch {
    // supervisor failures must never break the normal turn lifecycle
  }

  const conversation = conversations.get(turn.conversationId);
  if (conversation) {
    const updated = { ...conversation, updatedAt: Date.now() };
    conversations.set(updated.id, updated);
    emit({ type: "conversation.updated", conversation: updated });
  }
  // After the first turn the chat has content to be named by. Runs detached from
  // the turn, so the "finished" state is never held up by it.
  if (conversation && !error && turn.firstTurn) {
    void nameConversation(conversation.id, conversation.model ?? undefined);
  }
}

// Ollama's local API, the same address the fit and hub modules use.
const OLLAMA = "http://127.0.0.1:11434";

/**
 * A short phrase for the chat, written by the local model from the first
 * exchange.
 *
 * This runs detached from the turn, so the chat is never held open waiting for
 * it. It talks to Ollama's one-shot generate endpoint directly instead of going
 * through an agent turn: an agent turn would carry the whole harness toolset for
 * a job that only needs a few words, and a small local model would rather call a
 * tool than answer. Ollama also keeps the model warm, so the call is fast after
 * the turn that just ran.
 */
async function nameConversation(conversationId: string, modelHandle?: string): Promise<void> {
  const model = modelHandle?.replace(/^ollama\//, "");
  if (!model) return;
  try {
    const sdk = await ensureClient();
    const page = await sdk.conversations.listMessages(conversationId, { limit: 4, order: "asc" });
    const texts = page.messages
      .map(messageText)
      .map((text) => text.trim())
      // The first message is often the harness's own <system-reminder> block.
      .filter((text) => text.length > 0 && !text.startsWith("<"));
    const userText = texts[0] ?? "";
    const replyText = texts[1] ?? "";
    if (!userText) return;

    const response = await fetch(`${OLLAMA}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        keep_alive: "20m",
        // A title needs no reasoning. Thinking models (qwen3 among them) would
        // otherwise spend the whole token budget thinking and return no answer.
        think: false,
        options: {
          temperature: 0.2,
          // Room to reason first and still write the title: a model that ignores
          // think:false (gpt-oss does) spent 200 tokens thinking and returned
          // nothing, with the response cut off at the length limit.
          num_predict: 600,
        },
        prompt:
          "Write a title of 2 to 5 words for this chat. Reply with the title only: " +
          "no quotes, no punctuation at the end, no explanation.\n\n" +
          `User: ${userText.slice(0, 600)}\n` +
          (replyText ? `Assistant: ${replyText.slice(0, 400)}\n` : "") +
          "\nTitle:",
      }),
      // The title is a nicety; it gives up long before the user would notice.
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return;
    const body = (await response.json()) as { response?: string };
    const title = (body.response ?? "")
      .split("\n")[0]
      ?.replace(/^(title|chat title)\s*:\s*/i, "")
      .replace(/^["'#*\s]+|["'*\s.]+$/g, "")
      .slice(0, TITLE_MAX_CHARS)
      .trim();
    const conversation = conversations.get(conversationId);
    if (!title || !conversation || conversation.title === title) return;
    const updated = toConversationSummary(
      await sdk.conversations.update(conversationId, { summary: title }),
    );
    emit({ type: "conversation.updated", conversation: updated });
  } catch {
    // The placeholder title stays; naming is a nicety, not the turn.
  }
}

/**
 * The chat's notes, appended to the turn as context the agent is told to reuse.
 * Marked like the preset block so the transcript can strip it: the user wrote
 * these, but the bubble should not repeat them on every message.
 */
function withNotes(conversationId: string, text: string): string {
  const notes = getNotes(conversationId).trim();
  if (!notes) return text;
  return `${text}\n\n<chat-notes>\nLong-lived working notes for this conversation: projects, unfinished tasks and open threads, shown in the notes pane. They are organized as ## sections (one per project/thread). Existing sections must be preserved when updating one project: use setNotes with operation=read first, then operation=replace_section or append_section for the relevant section (or append for a log line). Never overwrite the whole notepad to record a new project; replace_all requires confirm_replace_all=true and is only for an intentional wipe. Before ending a turn, update the section for the current project with its objective, progress and next steps/open questions. Keep it concise structured Markdown. Research notepads and durable facts belong in memory files, not here.\n</chat-notes>`;
}

/**
 * The files attached to this chat's media list, appended as paths the agent
 * can open. The list lives in the sidebar for the person; nothing else told
 * the agent the files existed, so an attached txt never reached it.
 */
function withMedia(conversationId: string, text: string): string {
  const media = getConversationMedia(conversationId);
  if (media.length === 0) return text;
  const lines = media.map((item) => `- ${item.path}`).join("\n");
  return `${text}\n\n<chat-media>\nFiles attached to this chat, on this computer. Read one with your file tools when it is relevant:\n${lines}\n</chat-media>`;
}

async function runTurn(turn: Turn, text: string, otid: string, searchMode: "auto" | "always" | "off" = "off"): Promise<void> {
  let failure: string | undefined;
  let costUsd: number | undefined;
  try {
    // A conversation left waiting on an approval (for example, the app quit
    // mid-turn) stays wedged until the runtime re-drives it through canUseTool.
    await turn.session.recoverPendingApprovals({ timeoutMs: 5_000 }).catch(() => undefined);
    const baseOutbound = getMemoryDisabled()
      ? withMedia(turn.conversationId, text)
      : withMedia(turn.conversationId, withNotes(turn.conversationId, text));
    const searchNote =
      searchMode === "off"
        ? "\n\n<harness-preset>\n[WEB SEARCH IS OFF: Do not call web_search, fetch_webpage, read_webpage, browser tools, or fetch online docs/guides/URLs. Answer from your existing memory, loaded skills, files and knowledge. If the question needs current/live external information (news, prices, versions, weather, recent releases, external lookups), tell the user clearly that web search is turned off and they can turn it on with the Search control in the composer.]\n</harness-preset>"
        : searchMode === "always"
          ? "\n\n<harness-preset>\n[Search the web using your available web tools before answering. Cite the sources you used.]\n</harness-preset>"
          : "";
    const migrationAgentId = turn.agentId ?? getSettings().agentId ?? undefined;
    const migrationMarker = readMemoryMigrationMarker(migrationAgentId);
    let migrationNote = "";
    if (migrationAgentId && migrationMarker?.pending && !migrationMarker.injected) {
      await writeMemoryMigrationMarker(migrationAgentId, { ...migrationMarker, injected: true }).catch(() => undefined);
      turn.memoryMigration = true;
      turn.migrationAgentId = migrationAgentId;
      migrationNote = `\n\n<memory-migration-pending>\nHidden harness instruction: this agent was just created by importing memory from ${migrationMarker.source}. Before answering the user's message, organize that imported memory properly using skills/memory-migration/SKILL.md and the initializing-memory skill if available. Do not copy bulk imported facts into root/core/system memory files.\n${migrationMarker.prompt}\n</memory-migration-pending>`;
    }
    const outboundText = `${baseOutbound}${searchNote}${migrationNote}`;
    await turn.session.send(outboundText, { otid });

    let lastCompactionPoll = 0;
    for await (const message of turn.session.stream()) {
      if (turn.finished) return;
      switch (message.type) {
        case "error":
          failure = describeError(message.errorDetail ?? message.message);
          break;
        case "result":
          if (typeof message.totalCostUsd === "number") costUsd = (costUsd ?? 0) + message.totalCostUsd;
          failure = message.success
            ? undefined
            : (failure ??
              describeError(message.errorDetail ?? message.error ?? "The turn failed."));
          break;
        case "retry": {
          // A retried turn re-streams from the top, so the rows written by the
          // abandoned attempt are dropped rather than accumulated onto.
          failure = undefined;
          const keys = [...turn.sent.keys()];
          turn.accumulator.reset();
          turn.sent.clear();
          if (keys.length > 0) {
            emit({ type: "turn.rows.removed", conversationId: turn.conversationId, keys });
          }
          setActivity(turn, `Retrying (${message.attempt}/${message.maxAttempts})`);
          break;
        }
        case "loop_status":
          if (message.status in ACTIVITY) setActivity(turn, activityFor(turn, message.status));
          break;
        case "queue_update":
          // Harness accepted a message queued mid-turn; it will be delivered
          // as a user message in this same stream. The UI already drew the
          // optimistic bubble, so this control event has no transcript row.
          break;
        default:
          // Anything on the default branch is the model answering: text, a
          // tool call, or the summary of a compaction. From here on a send is a
          // continuation, so the activity reads "Responding", not "Booting".
          turn.responded = true;
          turn.accumulator.apply(message);
          scheduleFlush(turn);
          // Auto-compaction fires mid-turn; surface its local divider promptly
          // so the ring resets from the backend's context_tokens_after while
          // the agent keeps working, not only after the turn stops.
          if (Date.now() - lastCompactionPoll > 500) {
            lastCompactionPoll = Date.now();
            emitPendingCompaction(turn);
          }
      }
    }
  } catch (error) {
    failure = describeError(error);
  } finally {
    finishTurn(turn, failure, costUsd);
  }
}

/** Prime the local model's prompt cache with the harness system prompt at startup.
 * Uses a throwaway archived conversation so the first real chat skips the ~40k
 * token system/memory prefill. */
export async function warmupAgent(agentId?: string | null): Promise<{ ok: boolean; detail?: string }> {
  const sdk = await ensureClient();
  let id = agentId || getSettings().agentId;
  if (!id) {
    try {
      const agents = await sdk.agents.list({ limit: 1 });
      id = agents[0]?.id ?? null;
    } catch {
      id = null;
    }
  }
  if (!id) return { ok: false, detail: "no agent" };
  let conversationId: string | null = null;
  try {
    const conversation = await sdk.conversations.create({ agentId: id, summary: "__warmup__" });
    conversationId = conversation.id;
    const memoryDisabled = getMemoryDisabled();
    const session = sdk.resumeSession(conversation.id, {
      cwd: process.cwd(),
      permissionMode: getPermissionMode(),
      ...(memoryDisabled
        ? { stateless: true }
        : {
            ...(getLiteMode() ? { skillSources: [] } : {}),
            tools: memoryDisabled ? [...webTools] : [...webTools, notesToolFor(conversation.id)],
          }),
    });
    await applyConversationToolset(session, id, conversation.id);
    await session.send("Warm-up only. Reply with the single word READY and do not use tools or change memory.", {
      otid: randomUUID(),
    });
    for await (const message of session.stream()) {
      if (message.type === "result" || message.type === "error") break;
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, detail: describeError(error) };
  } finally {
    if (conversationId) {
      await sdk.conversations.update(conversationId, { archived: true }).catch(() => undefined);
    }
  }
}

/** Local model provider spelling in older conversation metadata can be the
 * dash alias `llama-cpp/...`; the harness expects `llama.cpp/...`. */
function normalizeModelHandle(model: string | null | undefined): string | undefined {
  if (!model) return undefined;
  return model.replace(/^llama[_-]cpp\//i, "llama.cpp/");
}

/** Hidden agent with no MemFS/memory blocks for Disable memory mode. */
async function ensurePlainAgent(sdk: Awaited<ReturnType<typeof ensureClient>>, model?: string): Promise<string> {
  const settings = getSettings();
  if (settings.plainAgentId) {
    try {
      await sdk.agents.retrieve(settings.plainAgentId);
      return settings.plainAgentId;
    } catch {
      // recreate below if missing
    }
  }
  const created = await sdk.createAgent({
    name: "Plain local chat (no memory)",
    description: "Hidden memory-free agent used while Disable memory is on",
    hidden: true,
    memfs: false,
    systemPrompt: "You are a helpful local assistant. You have no personal memory, no memory files, no skills, and no context from other chats. Answer only from the current conversation.",
    baseTools: WEB_TOOLS,
    ...(model ? { model } : {}),
  });
  updateSettings({ plainAgentId: created });
  return created;
}

const llamaProviderReady = new Set<string>();

async function ensureLlamaCppProviderFor(model: string | undefined): Promise<void> {
  if (!model || !model.startsWith("llama.cpp/")) return;
  const wanted = model.slice("llama.cpp/".length);
  try {
    const report = await getLoadedModels();
    const served = report.models.find(
      (item) =>
        item.port &&
        (item.name === wanted ||
          item.file?.replace(/\.gguf$/i, "") === wanted.replace(/\.gguf$/i, "")),
    );
    const key = `${served?.port ?? "default"}:${wanted}`;
    if (llamaProviderReady.has(key)) return;
    await connectLlamaCppProvider(served?.port);
    // Provider discovery is asynchronous; wait briefly so the first turn after
    // loading a model sees the served id instead of "Unknown model".
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const models = await listProviderModels(true).catch(() => []);
      if (models.some((entry) => entry.handle === model || entry.handle === `llama-cpp/${wanted}`)) {
        llamaProviderReady.add(key);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  } catch {
    // A missing provider/server will surface on the turn itself.
  }
}

function notesToolFor(conversationId: string) {
  return notesTool(conversationId, (text) =>
    emit({ type: "notes.updated", conversationId, text }),
  );
}

/**
 * App-provided AskUserQuestion tool for the local toolset.
 *
 * The bundled harness currently leaves its interactive question tool out of the
 * Letta/Claude/Codex toolsets and excludes it from SDK turns. This external tool
 * keeps the same structured prompt contract: it emits the normal approval
 * request, waits for the desktop/phone answer, and returns the answers to the
 * model as a tool result. It is intentionally callable only while this turn is
 * active so the answer resolves the right conversation.
 */
function askUserQuestionToolFor(getTurn: () => Turn) {
  return {
    label: "Ask user",
    name: "AskUserQuestion",
    description:
      "Ask the user one or more structured questions and wait for their answer. Use only when a confirmation or decision is genuinely needed (ambiguous voice transcripts, destructive or expensive actions, or plan changes). Provide 1-4 questions, each with 2-4 labeled options plus descriptions. Keep questions short. The user can also give a custom answer.",
    parameters: {
      type: "object",
      properties: {
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          items: {
            type: "object",
            properties: {
              question: { type: "string", description: "The complete question, ending with a question mark." },
              header: { type: "string", description: "Short 1-2 word label for the question." },
              multiSelect: { type: "boolean", description: "Allow selecting more than one option." },
              options: {
                type: "array",
                minItems: 2,
                maxItems: 4,
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string", description: "Short answer label." },
                    description: { type: "string", description: "One-line explanation of this choice." },
                  },
                  required: ["label"],
                },
              },
            },
            required: ["question", "options"],
          },
        },
      },
      required: ["questions"],
    },
    execute: async (toolCallId: string, args: unknown) => {
      const turn = getTurn();
      const input = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
      const requestId = randomUUID();
      const request: ApprovalRequest = {
        requestId,
        toolCallId: toolCallId || null,
        toolName: "AskUserQuestion",
        input,
        suggestions: [],
      };
      const decision = await new Promise<CanUseToolResponse>((resolve) => {
        turn.approvals.set(requestId, { request, resolve });
        // Make sure the question card can appear before we wait for an answer.
        flushRows(turn);
        emit({ type: "approval.requested", conversationId: turn.conversationId, request });
      });
      if (decision.behavior === "deny") {
        return {
          content: [
            {
              type: "text" as const,
              text: `User did not answer the question: ${decision.message || "dismissed"}. Do not assume yes.`,
            },
          ],
        };
      }
      const updated = (decision.updatedInput ?? input) as { answers?: unknown };
      const answers =
        updated.answers && typeof updated.answers === "object"
          ? (updated.answers as Record<string, unknown>)
          : {};
      const questions = Array.isArray(input.questions)
        ? (input.questions as Array<Record<string, unknown>>)
        : [];
      const lines = questions.map((question) => {
        const q = String(question?.question ?? "");
        const answer = String(answers[q] ?? "").trim();
        return `- ${q} ${answer || "(no answer)"}`;
      });
      return {
        content: [
          {
            type: "text" as const,
            text: `User answered the confirmation:\n${lines.join("\n") || JSON.stringify(answers)}`,
          },
        ],
      };
    },
  };
}

export async function sendMessage(
  input: SendMessageInput,
  options?: { fromSupervisor?: boolean },
): Promise<ConversationSummary> {
  const sdk = await ensureClient();
  const text = input.text.trim();
  if (!text) throw new Error("Message is empty.");
  if (input.conversationId && turns.has(input.conversationId)) {
    // Mid-turn steering: send through the active SDK session; the harness queues
    // the message and delivers it to the model without waiting for the turn to end.
    const activeTurn = turns.get(input.conversationId)!;
    try {
      const queuedText = getMemoryDisabled()
        ? withMedia(input.conversationId, text)
        : withMedia(input.conversationId, withNotes(input.conversationId, text));
      await activeTurn.session.send(queuedText, { otid: input.otid });
    } catch (error) {
      throw new Error(`Could not queue mid-turn message: ${describeError(error)}`, { cause: error });
    }
    const existing = conversations.get(input.conversationId);
    if (existing) return existing;
    return toConversationSummary(await sdk.conversations.retrieve(input.conversationId));
  }

  const plainMode = getMemoryDisabled();
  const targetAgentId = plainMode
    ? await ensurePlainAgent(sdk, normalizeModelHandle(input.model ?? getSettings().lastModel) ?? undefined)
    : input.agentId;
  await ensureDefaultLettaToolset(sdk, targetAgentId);
  let conversation: ConversationSummary;
  const requestedModel = normalizeModelHandle(
    input.model ??
      (input.conversationId ? conversations.get(input.conversationId)?.model : undefined) ??
      getSettings().lastModel,
  );
  const apiLimits = requestedModel ? await getApiModelLimits(requestedModel).catch(() => null) : null;
  if (input.conversationId) {
    conversation =
      conversations.get(input.conversationId) ??
      toConversationSummary(await sdk.conversations.retrieve(input.conversationId));
    if (plainMode && conversation.agentId !== targetAgentId) {
      throw new Error("Disable memory is on. Start a new chat to use a memory-free session.");
    }
    if (!conversation.title) {
      conversation = toConversationSummary(
        await sdk.conversations.update(conversation.id, { summary: titleFrom(text) }),
      );
    }
  } else {
    const configuredWindow = apiLimits?.contextWindowLimit ?? getSettings().contextWindowLimit;
    conversation = toConversationSummary(
      await sdk.conversations.create({
        agentId: targetAgentId,
        summary: titleFrom(text),
        ...(configuredWindow && configuredWindow > 0 ? { contextWindowLimit: configuredWindow } : {}),
      }),
    );
  }

  const configuredWindow = apiLimits?.contextWindowLimit ?? getSettings().contextWindowLimit;
  if (input.conversationId) {
    // Repair bad persisted conversation limits before every turn. The local
    // harness can store a model's raw max_completion_tokens (e.g. 943,718)
    // beside an older context_window_limit (e.g. 262,144), which leaves only a
    // 1K prompt budget and makes auto-compaction loop until the chat is gone.
    const currentLimits = loadLocalConversationLimits(conversation.id);
    const fallbackContext = getSettings().contextWindowLimit ?? 0;
    let desiredContext = apiLimits?.contextWindowLimit ?? currentLimits.contextWindowLimit ?? (fallbackContext > 0 ? fallbackContext : undefined);
    if (desiredContext !== undefined && desiredContext < 4096) {
      desiredContext = Math.max(32768, fallbackContext);
    }
    const rawReserve = apiLimits?.maxTokens ?? currentLimits.maxTokens ?? (desiredContext ? 32_768 : undefined);
    const safeReserve =
      rawReserve && desiredContext
        ? Math.min(rawReserve, 32_768, Math.max(1024, desiredContext - 32_768))
        : rawReserve;
    if (
      desiredContext !== undefined &&
      (currentLimits.contextWindowLimit !== desiredContext ||
        (safeReserve !== undefined && currentLimits.maxTokens !== safeReserve))
    ) {
      await updateConversationContext(conversation.id, desiredContext, safeReserve).catch(() => undefined);
    }
  } else if (configuredWindow && configuredWindow > 0) {
    await updateConversationContext(conversation.id, configuredWindow, apiLimits?.maxTokens).catch(() => undefined);
  }
  rememberCwd(conversation.id, input.cwd);
  // Messages the runtime queued for this chat (a post-compaction memory
  // reminder) ride in front of the user's text: they describe what just
  // happened and are stale by the next turn if left behind.
  const queued = takeRuntimeMessages(conversation.id);
  // Deliberately does not touch the selected agent. Sending in an old chat used to
  // overwrite the user's chosen agent, which is why the selection drifted away from
  // their own agent across restarts.
  conversation = {
    ...conversation,
    cwd: input.cwd,
    updatedAt: Date.now(),
    // The session applies this as the conversation's model override.
    ...(input.model ? { model: input.model } : {}),
  };
  conversations.set(conversation.id, conversation);

  const memoryDisabled = getMemoryDisabled();
  const searchMode = input.searchMode ?? "off";
  let outboundText = text;
  if (input.supervisor && !options?.fromSupervisor) {
    const state = startSupervisor({
      conversationId: conversation.id,
      mode: input.supervisor,
      goal: input.displayText?.trim() || text,
      cwd: input.cwd,
      searchMode,
    });
    outboundText = `${text}\n\n${buildStartBlock(state)}`;
  }
  let effectiveModel = normalizeModelHandle(input.model ?? conversation.model ?? getSettings().lastModel);
  if (effectiveModel && !effectiveModel.includes("/")) {
    try {
      const loaded = await getLoadedModels();
      const served = loaded.models.find(
        (item) =>
          item.port &&
          (item.name === effectiveModel ||
            item.file?.replace(/\.gguf$/i, "") === effectiveModel!.replace(/\.gguf$/i, "")),
      );
      if (served) effectiveModel = `llama.cpp/${served.name}`;
    } catch {
      // keep original handle
    }
  }
  await ensureLlamaCppProviderFor(effectiveModel);
  const sessionAgentId = input.agentId ?? conversation.agentId ?? getSettings().agentId ?? undefined;
  // voiceNoThink is a voice-mode quick-reply override, not a global setting:
  // applying "none" to normal chats/wire turns breaks API models that do not
  // expose a "none" reasoning tier.
  const desiredApiReasoning =
    input.fast && getSettings().voiceNoThink ? "none" : getSettings().apiReasoningLevel;
  const apiReasoningEfforts = apiLimits?.reasoningEfforts ?? [];
  const apiReasoningEffort =
    apiLimits?.supportsReasoning &&
    desiredApiReasoning &&
    (apiReasoningEfforts.length === 0 || apiReasoningEfforts.includes(desiredApiReasoning))
      ? desiredApiReasoning
      : undefined;
  const turnRef: { current: Turn | null } = { current: null };
  const turn: Turn = {
    conversationId: conversation.id,
    cwd: input.cwd,
    agentId: sessionAgentId,
    accumulator: createTranscriptAccumulator(),
    sent: new Map(),
    rowTimes: new Map(),
    approvals: new Map(),
    activity: "Booting up",
    flushTimer: null,
    stopped: false,
    interrupted: false,
    finished: false,
    firstTurn: !input.conversationId,
    autoContinuation: Boolean(options?.fromSupervisor),
    responded: false,
    model: effectiveModel,
    session: sdk.resumeSession(conversation.id, {
      cwd: input.cwd,
      permissionMode: getPermissionMode(),
      ...(effectiveModel ? { model: effectiveModel } : {}),
      ...(apiReasoningEffort ? { reasoningEffort: apiReasoningEffort as never } : {}),
      ...(memoryDisabled
        ? { skillSources: [] }
        : {
            ...(getLiteMode() || input.fast
              ? {
                  // Drop the skills index for this session (documented meaning of an
                  // empty skillSources). Do NOT pass reasoningEffort here: the harness
                  // validates it against the model's declared tiers, and local models
                  // declare none, so "none" fails the send outright.
                  skillSources: [],
                }
              : {}),
          }),
      // The app's own web tools go in as external tools. The local agent has no
      // bundled web_search, so without this a model asked to research invents one:
      // it scrapes with the shell, hits login-gated pages, and burns the turn.
      // NOTE: do not try to add the harness's web tools with `toolset.include`.
      // That field takes bundled *client* tools, and passing "web_search" fails
      // the turn with "Unknown bundled client tool: web_search". Session `tools`
      // are registered as external tools by the harness, alongside its own
      // toolset, so Bash/Read/Write stay available. An older version of this
      // comment said passing `tools` replaced the harness toolset; that came
      // from wiring them through `toolset` instead, and is not what happens here.
      //
      // The notes tool joins them: the notes are injected into every turn (see
      // withNotes), and without a tool the agent could read them but never
      // write them. It is per conversation, since the notes are per chat.
      tools: [
        ...(searchMode === "off" ? [] : webTools),
        notesToolFor(conversation.id),
        askUserQuestionToolFor(() => {
          if (!turnRef.current) throw new Error("This conversation is no longer active.");
          return turnRef.current;
        }),
      ],
      canUseTool: (toolName, toolInput, context) =>
        new Promise<CanUseToolResponse>((resolve) => {
          const request: ApprovalRequest = {
            requestId: context?.requestId ?? randomUUID(),
            toolCallId: context?.toolCallId ?? null,
            toolName,
            input: toolInput,
            suggestions: context?.permissionSuggestions ?? [],
          };
          turn.approvals.set(request.requestId, { request, resolve });
          // Make sure the tool call is on screen before asking about it.
          flushRows(turn);
          emit({ type: "approval.requested", conversationId: turn.conversationId, request });
        }),
    }),
  };
  turnRef.current = turn;
  await applyConversationToolset(turn.session, sessionAgentId, conversation.id);
  turns.set(conversation.id, turn);
  // A user message in a chat with a stopped/paused supervisor means "keep the
  // run going": resume it now so the harness evaluates this turn and continues
  // automatically afterwards. Explicit new supervisor starts and supervisor
  // continuations are already handled above.
  if (!input.supervisor && !options?.fromSupervisor) {
    try {
      const existing = loadSupervisorState(conversation.id, input.cwd);
      if (
        existing &&
        ["paused", "stopped", "stalled", "blocked", "failed"].includes(existing.status)
      ) {
        resumeSupervisorRun(conversation.id, input.cwd);
      }
    } catch {
      // supervisor resume must never block sending a normal message
    }
  }
  emit({
    type: "turn.started",
    conversationId: conversation.id,
    ...(turn.autoContinuation ? { autoContinuation: true } : {}),
  });
  void runTurn(turn, [...queued, outboundText].join("\n\n"), input.otid, searchMode);

  return conversation;
}

async function resolveConversationCwd(conversationId: string): Promise<string> {
  const known = conversations.get(conversationId);
  if (known?.cwd) return known.cwd;
  try {
    const sdk = await ensureClient();
    const retrieved = toConversationSummary(await sdk.conversations.retrieve(conversationId));
    conversations.set(conversationId, retrieved);
    return retrieved.cwd ?? process.cwd();
  } catch {
    return process.cwd();
  }
}

async function runSupervisorContinuation(conversationId: string): Promise<void> {
  if (turns.has(conversationId)) return;
  const cwd = await resolveConversationCwd(conversationId);
  const active = getActiveSupervisor(conversationId) ?? loadSupervisorState(conversationId, cwd);
  if (!active) return;
  const prompt = continuationPrompt(conversationId);
  if (!prompt) return;
  const conversation =
    conversations.get(conversationId) ??
    (() => {
      return undefined;
    })();
  let agentId = conversation?.agentId ?? getSettings().agentId;
  if (!agentId) {
    try {
      const sdk = await ensureClient();
      const retrieved = toConversationSummary(await sdk.conversations.retrieve(conversationId));
      conversations.set(conversationId, retrieved);
      agentId = retrieved.agentId;
    } catch {
      // handled below
    }
  }
  if (!agentId) {
    markSupervisorFailed(conversationId, "Could not resolve the agent for the continuation turn.");
    return;
  }
  try {
    await sendMessage(
      {
        agentId,
        conversationId,
        text: prompt,
        otid: randomUUID(),
        cwd,
        ...(conversation?.model ? { model: conversation.model } : {}),
        searchMode: active.searchMode ?? "auto",
      },
      { fromSupervisor: true },
    );
  } catch (error) {
    markSupervisorFailed(conversationId, `Could not start continuation turn: ${describeError(error)}`);
  }
}

export async function getSupervisorState(conversationId: string): Promise<SupervisorState | null> {
  const cwd = await resolveConversationCwd(conversationId);
  return getSupervisorStateFor(conversationId, cwd);
}

export async function stopSupervisor(conversationId: string): Promise<void> {
  const cwd = await resolveConversationCwd(conversationId);
  stopSupervisorRun(conversationId, cwd);
  if (turns.has(conversationId)) await stopTurn(conversationId);
}

export async function resumeSupervisor(conversationId: string): Promise<SupervisorState | null> {
  const cwd = await resolveConversationCwd(conversationId);
  return resumeSupervisorRun(conversationId, cwd);
}

export async function dismissSupervisor(conversationId: string): Promise<void> {
  dismissSupervisorRun(conversationId);
}

export async function stopTurn(conversationId: string): Promise<void> {
  const turn = turns.get(conversationId);
  if (!turn || turn.stopped) return;
  turn.stopped = true;
  turn.cancelled = true;
  settleApprovals(turn, "Stopped by the user.");
  setActivity(turn, "Stopping");
  // If the runtime does not wind the turn down promptly, end it locally.
  setTimeout(() => finishTurn(turn), STOP_GRACE_MS).unref();
  await turn.session.abort().catch(() => undefined);
}

export function respondApproval(
  conversationId: string,
  requestId: string,
  decision: ApprovalDecision,
): void {
  const turn = turns.get(conversationId);
  const pending = turn?.approvals.get(requestId);
  if (!turn || !pending) return;
  turn.approvals.delete(requestId);
  pending.resolve(
    decision.behavior === "allow"
      ? {
          behavior: "allow",
          ...(decision.updatedInput ? { updatedInput: decision.updatedInput } : {}),
          ...(decision.suggestionIds ? { updatedPermissions: decision.suggestionIds } : {}),
        }
      : { behavior: "deny", message: decision.message || "Denied by the user." },
  );
  emit({ type: "approval.resolved", conversationId, requestId });
}

/** Apply a permission mode change to turns that are already running. */
export function applyPermissionMode(): void {
  const permissionMode = getPermissionMode();
  for (const turn of turns.values()) {
    void turn.session.changeDeviceState({ permissionMode }).catch(() => undefined);
  }
}

// The long-run supervisor lives beside the runtime so it can auto-continue
// turns without relying on legacy Stop hooks or prompt-only persistence.
configureSupervisorHooks({
  emit: (conversationId, state) => {
    if (conversationId) emit({ type: "supervisor.updated", conversationId, state });
  },
  continueRun: (conversationId) => {
    void runSupervisorContinuation(conversationId);
  },
  isTurnActive: (conversationId) => {
    if (turns.has(conversationId)) return true;
    const agentId = conversations.get(conversationId)?.agentId;
    return Boolean(agentId && reflectionStateForAgent(agentId));
  },
});
