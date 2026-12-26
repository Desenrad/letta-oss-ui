/* Persisted settings store (settings.json): connection config, permissions, presets, model/engine choices, developerMode, search/voice prefs; secret encoding and update diffs. */
import { app, safeStorage } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  AppSettings,
  BackendKind,
  ConversationMedia,
  PermissionMode,
  Preset,
  SettingsUpdate,
  ToolPolicy,
} from "../types.js";

/**
 * App settings, persisted as JSON in the user data directory.
 *
 * Environment variables (LETTA_BACKEND, LETTA_API_KEY, LETTA_BASE_URL,
 * LETTA_SERVER_URL, LETTA_SERVER_TOKEN or LETTA_APP_SERVER_TOKEN) act as defaults for anything the user
 * has not set in the Settings dialog, so a `.env` file keeps working in
 * development.
 */

type StoredSettings = {
  backend?: BackendKind;
  serverUrl?: string;
  apiBaseUrl?: string;
  apiKey?: string;
  serverToken?: string;
  permissionMode?: PermissionMode;
  agentIds?: Partial<Record<BackendKind, string>>;
  recentCwds?: string[];
  conversationCwds?: Record<string, string>;
  presets?: Preset[];
  contextWindowLimit?: number | null;
  toolPolicies?: Record<string, ToolPolicy>;
  liteMode?: boolean;
  searxngUrl?: string;
  braveApiKey?: string;
  searchProviderKeys?: Record<string, string>;
  searchProviders?: string[];
  /** Tried first whatever the order, when set. */
  searchPreferred?: string;
  /** The agent the user chose, and the backend it belongs to. Only an explicit
   *  choice may write this; nothing implicit may switch it. */
  preferredAgent?: { backend: BackendKind; agentId: string };
  /** Media attached to each conversation, by id, so a restart still lists it. */
  conversationMedia?: Record<string, ConversationMedia[]>;
  /** The model picked last, so the picker still lists it while nothing serves
   *  it and the app can bring llama-server back up on launch. */
  lastModel?: string;
  monthlyBudgetUsd?: number;
  localEngine?: "llama" | "strata";
  lastLlamaModel?: string;
  plainAgentId?: string;
  /** Reasoning level for local models; llama-server reads it as a chat
   *  template variable, so it is applied when the server starts. */
  reasoningLevel?: string;
  /** Run sessions without the agent's memory, like a plain local chat. */
  memoryDisabled?: boolean;
  /** Stop llama-server and Ollama models when the app quits. On by default:
   *  a detached llama-server outliving the window holds the VRAM and keeps
   *  the port after the app is gone, so quitting frees both. */
  unloadOnQuit?: boolean;
  developerMode?: boolean;
  voiceNoThink?: boolean;
  voiceRestoreLevel?: string;
};

export type ConnectionConfig = {
  backend: BackendKind;
  serverUrl: string;
  serverToken: string;
  apiKey: string;
  apiBaseUrl: string;
};

const BACKENDS: BackendKind[] = ["local", "cloud", "remote"];
const PERMISSION_MODES: PermissionMode[] = ["standard", "acceptEdits", "unrestricted", "strict"];
const MAX_RECENT_CWDS = 8;
const MAX_CONVERSATION_CWDS = 500;

let cache: StoredSettings | null = null;

function settingsPath(): string {
  return join(app.getPath("userData"), "settings.json");
}

function load(): StoredSettings {
  if (cache) return cache;
  try {
    cache = JSON.parse(readFileSync(settingsPath(), "utf8")) as StoredSettings;
  } catch {
    cache = {};
  }
  return cache;
}

function save(next: StoredSettings): void {
  cache = next;
  const path = settingsPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2), { mode: 0o600 });
}

// Secrets are encrypted with the OS keychain when it is available. Without one
// (some Linux setups) they fall back to the 0600 settings file.
function encodeSecret(value: string): string {
  if (safeStorage.isEncryptionAvailable()) {
    return `enc:${safeStorage.encryptString(value).toString("base64")}`;
  }
  return `raw:${value}`;
}

export function getConnectionConfig(): ConnectionConfig {
  const apiKey = "";
  // Local only, unconditionally. Every other source of a backend value caused a
  // switch into a cloud account: a stored "cloud", an empty string, or a
  // LETTA_API_KEY inherited from `letta login`. None of them can win now.
  const backend: BackendKind = "local";
  return {
    backend,
    apiKey,
    serverUrl: "",
    serverToken: "",
    apiBaseUrl: "",
  };
}

function defaultWorkingFolder(): string {
  try {
    const docs = app.getPath("documents");
    if (docs) return docs;
  } catch {
    // fall through to <home>/Documents
  }
  return join(homedir(), "Documents");
}

export function getSettings(): AppSettings {
  const stored = load();
  const config = getConnectionConfig();
  return {
    backend: config.backend,
    serverUrl: config.serverUrl,
    apiBaseUrl: config.apiBaseUrl,
    hasApiKey: config.apiKey.length > 0,
    hasServerToken: config.serverToken.length > 0,
    permissionMode: stored.permissionMode ?? "standard",
    agentId:
      (stored.preferredAgent?.backend === config.backend
        ? stored.preferredAgent.agentId
        : undefined) ??
      stored.agentIds?.[config.backend] ??
      null,
    recentCwds: (stored.recentCwds ?? []).filter((cwd) => cwd && cwd !== homedir()),
    defaultCwd: defaultWorkingFolder(),
    contextWindowLimit: stored.contextWindowLimit ?? null,
    presets: stored.presets ?? [],
    toolPolicies: stored.toolPolicies ?? {},
    liteMode: stored.liteMode ?? false,
    searxngUrl: stored.searxngUrl ?? process.env.SEARXNG_URL ?? "",
    braveApiKey: stored.braveApiKey ?? process.env.BRAVE_API_KEY ?? "",
    searchProviderKeys: stored.searchProviderKeys ?? {},
    searchProviders: stored.searchProviders ?? [],
    searchPreferred: stored.searchPreferred ?? "",
    lastModel: stored.lastModel ?? "",
    monthlyBudgetUsd: stored.monthlyBudgetUsd ?? 100,
    localEngine: stored.localEngine === "strata" ? "strata" : "llama",
    lastLlamaModel: stored.lastLlamaModel,
    plainAgentId: stored.plainAgentId,
    reasoningLevel: stored.reasoningLevel ?? "",
    memoryDisabled: stored.memoryDisabled ?? false,
    unloadOnQuit: stored.unloadOnQuit ?? true,
    developerMode: false,
    voiceNoThink: stored.voiceNoThink ?? false,
    voiceRestoreLevel: stored.voiceRestoreLevel,
  };
}

/** Apply an update and report whether the backend connection must be rebuilt. */
export function updateSettings(update: SettingsUpdate): { connectionChanged: boolean } {
  const before = JSON.stringify(getConnectionConfig());
  const next: StoredSettings = { ...load() };

  if (update.backend && BACKENDS.includes(update.backend)) next.backend = update.backend;
  if (update.serverUrl !== undefined) next.serverUrl = update.serverUrl.trim();
  if (update.apiBaseUrl !== undefined) next.apiBaseUrl = update.apiBaseUrl.trim();
  if (update.apiKey !== undefined) {
    next.apiKey = update.apiKey ? encodeSecret(update.apiKey.trim()) : undefined;
  }
  if (update.serverToken !== undefined) {
    next.serverToken = update.serverToken ? encodeSecret(update.serverToken.trim()) : undefined;
  }
  if (update.permissionMode && PERMISSION_MODES.includes(update.permissionMode)) {
    next.permissionMode = update.permissionMode;
  }
  if (update.contextWindowLimit !== undefined) next.contextWindowLimit = update.contextWindowLimit;
  if (update.presets !== undefined) next.presets = update.presets;
  if (update.toolPolicies !== undefined) next.toolPolicies = update.toolPolicies;
  if (update.liteMode !== undefined) next.liteMode = update.liteMode;
  if (update.searxngUrl !== undefined) next.searxngUrl = update.searxngUrl.trim();
  if (update.braveApiKey !== undefined) next.braveApiKey = update.braveApiKey.trim();
  if (update.searchProviderKeys !== undefined) {
    next.searchProviderKeys = Object.fromEntries(
      Object.entries(update.searchProviderKeys).map(([key, value]) => [key, String(value ?? "").trim()]),
    );
  }
  if (update.searchProviders !== undefined) next.searchProviders = update.searchProviders;
  if (update.searchPreferred !== undefined) next.searchPreferred = update.searchPreferred;
  if (update.lastModel !== undefined) next.lastModel = update.lastModel.trim();
  if (update.monthlyBudgetUsd !== undefined) next.monthlyBudgetUsd = Math.max(0, Number(update.monthlyBudgetUsd) || 0);
  if (update.localEngine === "llama" || update.localEngine === "strata") next.localEngine = update.localEngine;
  if (update.lastLlamaModel !== undefined) next.lastLlamaModel = update.lastLlamaModel.trim();
  if (update.plainAgentId !== undefined) next.plainAgentId = update.plainAgentId.trim();
  if (update.reasoningLevel !== undefined) next.reasoningLevel = update.reasoningLevel.trim();
  if (update.memoryDisabled !== undefined) next.memoryDisabled = update.memoryDisabled;
  if (update.voiceNoThink !== undefined) next.voiceNoThink = Boolean(update.voiceNoThink);
  if (update.voiceRestoreLevel !== undefined) next.voiceRestoreLevel = update.voiceRestoreLevel.trim();
  save(next);

  if (update.agentId !== undefined) setAgentId(update.agentId);
  return { connectionChanged: before !== JSON.stringify(getConnectionConfig()) };
}

export function setAgentId(agentId: string | null): void {
  const stored = load();
  const backend = getConnectionConfig().backend;
  const agentIds = { ...stored.agentIds };
  if (agentId) agentIds[backend] = agentId;
  else delete agentIds[backend];
  // Choosing an agent is an explicit act, so it becomes the preference that
  // survives restarts. Nothing else may write this field: that is what used to
  // switch the selection away from the user's own agent.
  save({
    ...stored,
    agentIds,
    ...(agentId ? { preferredAgent: { backend, agentId } } : {}),
  });
}

export function getPermissionMode(): PermissionMode {
  return load().permissionMode ?? "standard";
}

/** True when the tool surface should be trimmed for a small local model. */
export function getLiteMode(): boolean {
  return load().liteMode ?? false;
}

/** True when sessions should run without the agent's memory. */
export function getMemoryDisabled(): boolean {
  return load().memoryDisabled ?? false;
}

/**
 * Where web search should go. SearXNG needs no key and no quota; Brave needs a key
 * and gives about 1,000 free requests a month; with neither set, search falls back
 * to scraping.
 */
export function getSearchConfig(): {
  searxngUrl: string;
  braveApiKey: string;
  providers: string[];
  preferred: string;
} {
  const stored = load();
  return {
    searxngUrl: (stored.searxngUrl ?? process.env.SEARXNG_URL ?? "").trim(),
    braveApiKey: (stored.braveApiKey ?? process.env.BRAVE_API_KEY ?? "").trim(),
    providers: stored.searchProviders ?? [],
    preferred: stored.searchPreferred ?? "",
  };
}

export function getConversationCwd(conversationId: string): string | null {
  return load().conversationCwds?.[conversationId] ?? null;
}

/** Remember the working directory a conversation ran in. */
export function rememberCwd(conversationId: string, cwd: string): void {
  const stored = load();
  if (stored.conversationCwds?.[conversationId] === cwd && stored.recentCwds?.[0] === cwd) return;

  const recentCwds = [cwd, ...(stored.recentCwds ?? []).filter((item) => item !== cwd)].slice(
    0,
    MAX_RECENT_CWDS,
  );
  const entries = Object.entries({ ...stored.conversationCwds, [conversationId]: cwd });
  const conversationCwds = Object.fromEntries(entries.slice(-MAX_CONVERSATION_CWDS));
  save({ ...stored, recentCwds, conversationCwds });
}

export function forgetConversation(conversationId: string): void {
  const stored = load();
  if (!stored.conversationCwds?.[conversationId]) return;
  const conversationCwds = { ...stored.conversationCwds };
  delete conversationCwds[conversationId];
  save({ ...stored, conversationCwds });
}

/** The media attached to one conversation, oldest first. */
export function getConversationMedia(conversationId: string): ConversationMedia[] {
  return load().conversationMedia?.[conversationId] ?? [];
}

/**
 * Add a dropped file to a conversation's media list. Dropping the same file
 * again moves it to the end instead of listing it twice.
 */
export function addConversationMedia(conversationId: string, media: ConversationMedia): ConversationMedia[] {
  const stored = load();
  const all = stored.conversationMedia ?? {};
  const list = [...(all[conversationId] ?? []).filter((item) => item.path !== media.path), media];
  save({ ...stored, conversationMedia: { ...all, [conversationId]: list } });
  return list;
}

export function removeConversationMedia(conversationId: string, path: string): ConversationMedia[] {
  const stored = load();
  const all = stored.conversationMedia ?? {};
  const list = (all[conversationId] ?? []).filter((item) => item.path !== path);
  save({ ...stored, conversationMedia: { ...all, [conversationId]: list } });
  return list;
}
