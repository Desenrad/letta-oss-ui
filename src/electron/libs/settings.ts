/* Persisted settings store (settings.json): connection config, permissions, presets, model/engine choices, developerMode, search/voice prefs; secret encoding and update diffs. */
import { app, safeStorage } from "electron";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  AppSettings,
  BackendKind,
  ConversationMedia,
  PermissionMode,
  PerformanceMode,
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
  presetsSeeded?: boolean;
  contextWindowLimit?: number | null;
  toolPolicies?: Record<string, ToolPolicy>;
  liteMode?: boolean;
  searxngUrl?: string;
  braveApiKey?: string;
  searchProviderKeys?: Record<string, string>;
  searchProviders?: string[];
  searchMode?: "auto" | "always" | "off";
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
  apiReasoningLevel?: string;
  /** Run sessions without the agent's memory, like a plain local chat. */
  memoryDisabled?: boolean;
  /** Stop llama-server and Ollama models when the app quits. On by default:
   *  a detached llama-server outliving the window holds the VRAM and keeps
   *  the port after the app is gone, so quitting frees both. */
  unloadOnQuit?: boolean;
  performanceMode?: PerformanceMode;
  developerMode?: boolean;
  showCommandConsole?: boolean;
  voiceNoThink?: boolean;
  voiceRestoreLevel?: string;
  voiceWakeName?: string;
  voicePauseMs?: number;
  voiceNoSpeechMs?: number;
  voiceMaxRecordMs?: number;
  voiceFollowupMs?: number;
  voiceRmsThreshold?: number;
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

function clampVoiceNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function settingsPath(): string {
  return join(app.getPath("userData"), "settings.json");
}

function load(): StoredSettings {
  if (cache) return cache;
  let parsed: StoredSettings = {};
  try {
    parsed = JSON.parse(readFileSync(settingsPath(), "utf8")) as StoredSettings;
  } catch {
    parsed = {};
  }
  // Migrate any legacy plaintext secrets to the encrypted store once.
  let changed = false;
  const migrate = (value?: string): string | undefined => {
    if (!value) return value;
    if (value.startsWith("enc:") || value.startsWith("aes:")) return value;
    changed = true;
    return encodeSecret(value.startsWith("raw:") ? value.slice(4) : value);
  };
  parsed.apiKey = migrate(parsed.apiKey);
  parsed.serverToken = migrate(parsed.serverToken);
  parsed.braveApiKey = migrate(parsed.braveApiKey);
  if (parsed.searchProviderKeys && typeof parsed.searchProviderKeys === "object") {
    const migratedKeys: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed.searchProviderKeys)) {
      if (typeof value !== "string" || !value.trim()) continue;
      const nextValue = migrate(value);
      if (nextValue) migratedKeys[key] = nextValue;
    }
    parsed.searchProviderKeys = migratedKeys;
  }
  cache = parsed;
  if (parsed.searchMode === "auto" || parsed.searchMode === "always" || parsed.searchMode === "off") {
    portalSearchMode = parsed.searchMode;
  }
  if (changed) save(parsed);
  return parsed;
}

function save(next: StoredSettings): void {
  cache = next;
  const path = settingsPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(next, null, 2), { mode: 0o600 });
}

// Secrets are encrypted with the OS keychain when available. If the OS keychain
// is unavailable, fall back to AES-256-GCM using a per-install 0600 key file so
// secrets are never written as plaintext.
function fallbackKey(): Buffer {
  const path = join(dirname(settingsPath()), ".secret.key");
  try {
    const existing = readFileSync(path);
    if (existing.length === 32) return existing;
  } catch {
    // create below
  }
  const key = randomBytes(32);
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, key, { mode: 0o600 });
  } catch {
    // last resort: key only in memory
  }
  return key;
}

function encodeSecret(value: string): string {
  if (!value) return "";
  if (safeStorage.isEncryptionAvailable()) {
    try {
      return `enc:${safeStorage.encryptString(value).toString("base64")}`;
    } catch {
      // fall through to AES fallback
    }
  }
  try {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", fallbackKey(), iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `aes:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
  } catch {
    return `raw:${value}`;
  }
}

function decodeSecret(value: string | undefined): string {
  if (!value) return "";
  if (value.startsWith("enc:")) {
    try {
      return safeStorage.decryptString(Buffer.from(value.slice(4), "base64"));
    } catch {
      return "";
    }
  }
  if (value.startsWith("aes:")) {
    try {
      const [ivText, tagText, dataText] = value.slice(4).split(":");
      const decipher = createDecipheriv("aes-256-gcm", fallbackKey(), Buffer.from(ivText, "base64"));
      decipher.setAuthTag(Buffer.from(tagText, "base64"));
      return Buffer.concat([decipher.update(Buffer.from(dataText, "base64")), decipher.final()]).toString("utf8");
    } catch {
      return "";
    }
  }
  if (value.startsWith("raw:")) return value.slice(4);
  return value;
}

// Global web-search mode from the desktop composer; forwarded to portal turns.
export type SearchModeValue = "auto" | "always" | "off";
let portalSearchMode: SearchModeValue = "off";

export function setPortalSearchMode(mode: unknown): void {
  if (mode === "auto" || mode === "always" || mode === "off") portalSearchMode = mode;
}

export function getPortalSearchMode(): SearchModeValue {
  return portalSearchMode;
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
    presetsSeeded: Boolean(stored.presetsSeeded || (stored.presets && stored.presets.length > 0)),
    toolPolicies: stored.toolPolicies ?? {},
    liteMode: stored.liteMode ?? false,
    searxngUrl: stored.searxngUrl ?? process.env.SEARXNG_URL ?? "",
    braveApiKey: "",
    hasBraveApiKey: Boolean(decodeSecret(stored.braveApiKey) || (process.env.BRAVE_API_KEY ?? "").trim()),
    searchProviderKeys: {},
    hasSearchProviderKeys: Object.fromEntries(
      Object.entries(stored.searchProviderKeys ?? {}).map(([key, value]) => [key, Boolean(decodeSecret(value))]),
    ),
    searchProviders: stored.searchProviders ?? [],
    searchMode: stored.searchMode === "auto" || stored.searchMode === "always" ? stored.searchMode : "off",
    searchPreferred: stored.searchPreferred ?? "",
    lastModel: stored.lastModel ?? "",
    monthlyBudgetUsd: stored.monthlyBudgetUsd ?? 100,
    localEngine: stored.localEngine === "strata" ? "strata" : "llama",
    lastLlamaModel: stored.lastLlamaModel,
    plainAgentId: stored.plainAgentId,
    reasoningLevel: stored.reasoningLevel ?? "",
    apiReasoningLevel: stored.apiReasoningLevel ?? "",
    memoryDisabled: stored.memoryDisabled ?? false,
    unloadOnQuit: stored.unloadOnQuit ?? true,
    performanceMode: stored.performanceMode === "off" || stored.performanceMode === "always" ? stored.performanceMode : "auto",
    developerMode: false,
    showCommandConsole: Boolean(stored.showCommandConsole),
    voiceNoThink: stored.voiceNoThink ?? false,
    voiceRestoreLevel: stored.voiceRestoreLevel,
    voiceWakeName: stored.voiceWakeName ?? "",
    voicePauseMs: clampVoiceNumber(stored.voicePauseMs, 800, 10000, 3000),
    voiceNoSpeechMs: clampVoiceNumber(stored.voiceNoSpeechMs, 3000, 30000, 9000),
    voiceMaxRecordMs: clampVoiceNumber(stored.voiceMaxRecordMs, 15000, 180000, 60000),
    voiceFollowupMs: clampVoiceNumber(stored.voiceFollowupMs, 5000, 60000, 15000),
    voiceRmsThreshold: clampVoiceNumber(stored.voiceRmsThreshold, 0.004, 0.06, 0.012),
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
  if (update.showCommandConsole !== undefined) next.showCommandConsole = Boolean(update.showCommandConsole);
  if (update.presets !== undefined) {
    next.presets = update.presets;
    next.presetsSeeded = true;
  }
  if (update.toolPolicies !== undefined) next.toolPolicies = update.toolPolicies;
  if (update.liteMode !== undefined) next.liteMode = update.liteMode;
  if (update.searxngUrl !== undefined) next.searxngUrl = update.searxngUrl.trim();
  if (update.braveApiKey !== undefined) {
    const trimmed = update.braveApiKey.trim();
    if (trimmed) next.braveApiKey = encodeSecret(trimmed);
  }
  if (update.searchProviderKeys !== undefined) {
    const merged: Record<string, string> = { ...(next.searchProviderKeys ?? {}) };
    for (const [key, value] of Object.entries(update.searchProviderKeys)) {
      const trimmed = String(value ?? "").trim();
      if (trimmed) merged[key] = encodeSecret(trimmed);
    }
    next.searchProviderKeys = merged;
  }
  if (update.searchProviders !== undefined) next.searchProviders = update.searchProviders;
  if (update.searchMode === "auto" || update.searchMode === "always" || update.searchMode === "off") {
    next.searchMode = update.searchMode;
    portalSearchMode = update.searchMode;
  }
  if (update.searchPreferred !== undefined) next.searchPreferred = update.searchPreferred;
  if (update.lastModel !== undefined) next.lastModel = update.lastModel.trim();
  if (update.monthlyBudgetUsd !== undefined) next.monthlyBudgetUsd = Math.max(0, Number(update.monthlyBudgetUsd) || 0);
  if (update.localEngine === "llama" || update.localEngine === "strata") next.localEngine = update.localEngine;
  if (update.lastLlamaModel !== undefined) next.lastLlamaModel = update.lastLlamaModel.trim();
  if (update.plainAgentId !== undefined) next.plainAgentId = update.plainAgentId.trim();
  if (update.reasoningLevel !== undefined) next.reasoningLevel = update.reasoningLevel.trim();
  if (update.apiReasoningLevel !== undefined) next.apiReasoningLevel = update.apiReasoningLevel.trim();
  if (update.memoryDisabled !== undefined) next.memoryDisabled = update.memoryDisabled;
  if (update.performanceMode === "auto" || update.performanceMode === "off" || update.performanceMode === "always") {
    next.performanceMode = update.performanceMode;
  }
  if (update.voiceNoThink !== undefined) next.voiceNoThink = Boolean(update.voiceNoThink);
  if (update.voiceRestoreLevel !== undefined) next.voiceRestoreLevel = update.voiceRestoreLevel.trim();
  if (update.voiceWakeName !== undefined) next.voiceWakeName = update.voiceWakeName.trim().slice(0, 64);
  if (update.voicePauseMs !== undefined) next.voicePauseMs = clampVoiceNumber(update.voicePauseMs, 800, 10000, 3000);
  if (update.voiceNoSpeechMs !== undefined) next.voiceNoSpeechMs = clampVoiceNumber(update.voiceNoSpeechMs, 3000, 30000, 9000);
  if (update.voiceMaxRecordMs !== undefined) next.voiceMaxRecordMs = clampVoiceNumber(update.voiceMaxRecordMs, 15000, 180000, 60000);
  if (update.voiceFollowupMs !== undefined) next.voiceFollowupMs = clampVoiceNumber(update.voiceFollowupMs, 5000, 60000, 15000);
  if (update.voiceRmsThreshold !== undefined) next.voiceRmsThreshold = clampVoiceNumber(update.voiceRmsThreshold, 0.004, 0.06, 0.012);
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
    braveApiKey: (decodeSecret(stored.braveApiKey) || process.env.BRAVE_API_KEY || "").trim(),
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
