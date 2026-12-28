/*
 * Shared contracts between the Electron main process and the React renderer.
 *
 * AppSettings = persisted user settings; SettingsUpdate = partial writes;
 * AppRequests = every window.bridge method; AppEvents = streaming events sent
 * main -> renderer (connection, turns, model preloading, portal); plus
 * conversation/memory/model/cookbook/voice data shapes. Keep this file and
 * preload.cts/ipc.ts in sync when adding a bridge endpoint.
 */
/**
 * The contract between the Electron main process and the renderer.
 * Types only - the renderer imports this file with `import type`.
 */

import type { PermissionMode } from "@letta-ai/letta-agent-sdk";

export type { PermissionMode };

/**
 * Where agents live and where their tools run:
 * - local:  agents stored on this machine, tools run on this machine
 * - cloud:  agents stored in Letta Cloud, tools run on this machine
 * - remote: a self-hosted Letta app server owns both
 */
export type BackendKind = "local" | "cloud" | "remote";

export type AppSettings = {
  backend: BackendKind;
  serverUrl: string;
  apiBaseUrl: string;
  /** Secrets never leave the main process; the renderer only learns whether one is set. */
  hasApiKey: boolean;
  hasServerToken: boolean;
  permissionMode: PermissionMode;
  /** Agent selected for the current backend. */
  agentId: string | null;
  recentCwds: string[];
  defaultCwd: string;
  contextWindowLimit: number | null;
  presets: Preset[];
  /** True once presets were seeded or explicitly edited; prevents re-seeding. */
  presetsSeeded?: boolean;
  /** Saved answer per tool. Missing means "ask". */
  toolPolicies: Record<string, ToolPolicy>;
  /** Trim the tool surface so a small local model can hold the prompt. */
  liteMode: boolean;
  /** Run sessions without the agent's memory, like a plain local chat. */
  memoryDisabled: boolean;
  /** Base URL of a SearXNG instance, e.g. http://127.0.0.1:8080 */
  searxngUrl: string;
  /** Brave Search API key; renderer never receives the secret value. */
  braveApiKey: string;
  hasBraveApiKey?: boolean;
  /** Optional per-provider search API keys/tokens keyed by provider id. */
  searchProviderKeys: Record<string, string>;
  hasSearchProviderKeys?: Record<string, boolean>;
  /** Search providers to try, in order. Empty means the sensible keyless default. */
  searchProviders: string[];
  /** Search mode from the composer: off/auto/always. */
  searchMode?: "auto" | "always" | "off";
  /** Tried first whatever the order, when set. */
  searchPreferred: string;
  /** The model picked last; empty when none was ever chosen. */
  lastModel: string;
  /** Monthly API spend budget in USD for usage warnings (default 100). */
  monthlyBudgetUsd: number;
  /** Persisted engine choice for local models: llama.cpp or Strata. */
  localEngine: "llama" | "strata";
  /** Last llama.cpp handle before switching to Strata. */
  lastLlamaModel?: string;
  /** Hidden memory-free agent used while Disable memory is on. */
  plainAgentId?: string;
  /** Reasoning level for local models, or empty for the model's own default. */
  reasoningLevel: string;
  /** Reasoning effort for API models, or empty for the provider default. */
  apiReasoningLevel: string;
  /** Stop llama-server and Ollama models when the app quits. On unless turned off. */
  unloadOnQuit: boolean;
  /** Game-aware performance mode: auto yields local models, off disables, always pins. */
  performanceMode: PerformanceMode;
  /** Show in-app developer tools such as Inspect element. */
  developerMode: boolean;
  /** Show the temporary in-app command console overlay. Off by default. */
  showCommandConsole: boolean;
  /** Voice mode preference: reload the local model with thinking disabled. */
  voiceNoThink: boolean;
  /** Previous reasoning level saved while voiceNoThink is on. */
  voiceRestoreLevel?: string;
  /** Wake-word name; empty means use the agent's name automatically. */
  voiceWakeName: string;
  /** Voice-capture timing and sensitivity (milliseconds / RMS threshold). */
  voicePauseMs: number;
  voiceNoSpeechMs: number;
  voiceMaxRecordMs: number;
  voiceFollowupMs: number;
  voiceRmsThreshold: number;
};

/**
 * One file the user dropped into a chat. Kept per conversation and persisted,
 * so the list survives a restart; the file itself stays where it was dropped.
 */
export type ConversationMedia = {
  path: string;
  name: string;
  /** When it was added, for ordering and for showing the newest last. */
  addedAt: number;
};

/**
 * One transient message shown as a toast. `kind` picks the tone: a plain note,
 * a long-running job, a success, or a failure. `progress` draws a bar under the
 * message: 0 to 1 for real progress, 0 for an indeterminate sweep, undefined
 * for no bar.
 */
export type AppNotice = {
  id: number;
  /** Original main-process notice id, used to update the same toast in place. */
  sourceId?: number;
  message: string;
  kind: "info" | "progress" | "done" | "warning" | "error";
  /** When this notice was first seen (diagnostics history / error panel). */
  at?: number;
  /** What the message was about, shown under it when a chat is not on screen. */
  detail?: string;
  /** Fraction complete, 0 to 1. 0 renders an indeterminate bar. */
  progress?: number;
};

export type AppearanceState = {
  /** Page zoom factor applied to every window. 1 means 100%. */
  zoomFactor: number;
};

/** One local model measured against this machine's memory. */
export type LocalModelFit = {
  name: string;
  sizeGb: number;
  verdict: "fits" | "offload" | "too-big";
  message: string;
  /** GB that would leave VRAM for system RAM. Zero when it fits. */
  spillGb: number;
  /** Measured resident size when the runtime is holding it right now. */
  loadedGb?: number;
  /** How much of that resident size is on the GPU, when known. */
  loadedVramGb?: number;
  /** Which runtime serves it: Ollama's registry or a llama-server process. */
  source?: "ollama" | "server";
};

/** One row of the model cookbook. */
export type CookbookRow = {
  name: string;
  paramsB: number | null;
  quant: string | null;
  /** Weight file size on disk. */
  diskGb: number;
  /** Estimated VRAM requirement, weights plus context. */
  requiredGb: number;
  /** Tokens per second: an estimate unless tpsMeasured says otherwise. */
  tps: number | null;
  /** True when tps came from turns this model actually ran. */
  tpsMeasured?: boolean;
  /** Heuristic quality score from parameter count, the same shape Odysseus uses. */
  score: number | null;
  context: number | null;
  /** Largest context the model architecture supports (base capability stat). */
  nativeContext?: number | null;
  /** True when the window comes from the model file rather than its architecture max. */
  quantisedContext: boolean;
  fit: "perfect" | "good" | "marginal" | "too_tight" | "no_fit" | "unknown";
  tools: boolean;
  /** Raw capability list from Ollama: tools, vision, thinking, embedding. */
  capabilities: string[];
  mode: "gpu" | "cpu only";
  loaded: boolean;
  servedVramGb: number;
  /** Estimated GPU allocation against usable VRAM (VRAM - 1.5 GB reserve). */
  gpuNeedGb: number;
  /** Estimated RAM spill needed beyond usable VRAM (usable RAM = 70% of system RAM). */
  ramNeedGb: number;
  /** Estimated SSD/mmap streaming needed beyond usable VRAM + RAM. */
  ssdNeedGb: number;
  /** Where the model would live: GPU only, GPU+RAM spill, or SSD/mmap stream (slow). */
  memoryPlan: "gpu" | "ram" | "ssd" | "unknown";
  /** Which runtime serves it: Ollama's registry or a llama-server process. */
  source: "ollama" | "server";
  /** How many completed local turns/uses have been seen for this model. */
  usage?: number;
};

/** Hardware and rows for the cookbook view. */
export type CookbookReport = {
  gpu: string | null;
  vramGb: number;
  /** Usable GPU memory after the 1.5 GB desktop reserve. */
  usableVramGb: number;
  vramUsedGb: number;
  ramGb: number;
  /** Usable system RAM (70% of total). */
  usableRamGb: number;
  cores: number;
  ollamaRunning: boolean;
  rows: CookbookRow[];
  /** Web-search digest for a model the scan did not find, when one was asked for. */
  searchBrief?: string | null;
};

/** One checked runtime or hardware helper for the Dependencies tab. */
export type DependencyItem = {
  name: string;
  ok: boolean;
  required: boolean;
  detail: string;
  installUrl?: string;
  installHint?: string;
};

export type DepReport = { items: DependencyItem[] };

export type FitReport = {
  gpuName: string | null;
  vramGb: number;
  /** VRAM in use right now, from nvidia-smi. */
  vramUsedGb: number;
  ramGb: number;
  ollamaRunning: boolean;
  models: LocalModelFit[];
};

/** A model the local runtime is currently holding in memory. */
export type LoadedModel = {
  /** What the harness addresses it by: Ollama's tag, or a served GGUF's full id. */
  name: string;
  /** For a llama-server model: the GGUF's file name, what a pick is matched against. */
  file?: string;
  sizeGb: number;
  /** How much of that resident size sits in GPU memory. */
  vramGb: number;
  expiresAt: string | null;
  /** For a llama-server model: the port it is served on, so it can be stopped. */
  port?: number;
};

/** What Ollama declares about a model, beyond its weight file. */
export type ModelInfo = {
  /** "tools", "thinking", "vision", "completion", "embedding". */
  capabilities: string[];
  /** The context window this model is actually served with (num_ctx). */
  window: number | null;
  /** The largest window the architecture supports. */
  nativeWindow: number | null;
  /** The tag this variant was built from, e.g. "qwen3:8b". */
  parent: string | null;
  /** Declared parameter count in billions, e.g. 20.9 for gpt-oss:20b. */
  params: number | null;
  /** Quantisation level Ollama reports, e.g. Q4_K_M. */
  quant: string | null;
  /** Transformer layers, from model_info; null when the model does not say. */
  layers: number | null;
  /** Experts per layer for a mixture-of-experts model; null for a dense one. */
  experts: number | null;
};

/** One web result. */
export type SearchHit = {
  title: string;
  url: string;
  snippet: string;
};

/** A research notepad on disk. */
export type ResearchView = {
  path: string;
  notepad: string;
};

/** What one sweep of a research session did. */
export type ResearchSweep = {
  ok: boolean;
  queries: string[];
  uniqueSources: number;
  claims: number;
  /** How many of those sources rate high quality. Zero means secondary only. */
  authoritative?: number;
  /** True when a sweep added nothing, which is the skill's stop condition. */
  converged?: boolean;
  error?: string;
};

/** What an indexing run did. */
export type DocIndexReport = {
  ok: boolean;
  root: string;
  files: number;
  chunks: number;
  skipped: number;
  error?: string;
};

/** Outcome of rebuilding a model at a different context window. */
export type RebuildResult = {
  ok: boolean;
  /** Handle to select afterwards, e.g. "ollama/qwen3:8b-40k". */
  model: string;
  window: number;
  sizeGb: number;
  vramGb: number;
  decodeTokPerSec: number;
  error?: string;
};

export type LoadedModelsReport = {
  ollamaRunning: boolean;
  ready: string[];
  models: LoadedModel[];
};

/** A timed generation, so speed is a measurement rather than a feeling. */
export type BenchmarkResult = {
  ok: boolean;
  model: string;
  loadMs: number;
  prefillTokPerSec: number;
  decodeTokPerSec: number;
  promptTokens: number;
  outTokens: number;
};

export type SettingsUpdate = {
  backend?: BackendKind;
  serverUrl?: string;
  apiBaseUrl?: string;
  /** A string replaces the saved secret, null clears it, undefined keeps it. */
  apiKey?: string | null;
  serverToken?: string | null;
  permissionMode?: PermissionMode;
  agentId?: string | null;
  contextWindowLimit?: number | null;
  presets?: Preset[];
  toolPolicies?: Record<string, ToolPolicy>;
  liteMode?: boolean;
  memoryDisabled?: boolean;
  searxngUrl?: string;
  braveApiKey?: string;
  searchProviderKeys?: Record<string, string>;
  searchProviders?: string[];
  searchMode?: "auto" | "always" | "off";
  searchPreferred?: string;
  lastModel?: string;
  monthlyBudgetUsd?: number;
  localEngine?: "llama" | "strata";
  lastLlamaModel?: string;
  plainAgentId?: string;
  reasoningLevel?: string;
  apiReasoningLevel?: string;
  developerMode?: boolean;
  showCommandConsole?: boolean;
  performanceMode?: PerformanceMode;
  voiceNoThink?: boolean;
  voiceRestoreLevel?: string;
  voiceWakeName?: string;
  voicePauseMs?: number;
  voiceNoSpeechMs?: number;
  voiceMaxRecordMs?: number;
  voiceFollowupMs?: number;
  voiceRmsThreshold?: number;
};

export type Preset = {
  name: string;
  /** Built-in prompt revision; bootstrap migrates older stored copies. */
  version?: number;
  /** Short explanation shown in Settings and the composer picker. */
  description?: string;
  temperature?: number;
  maxTokens?: number;
  systemPrompt?: string;
};

/** What happens when a given tool asks for permission. */
export type ToolPolicy = "ask" | "allow" | "deny";

export type ConnectionState =
  | { status: "connecting"; backend: BackendKind }
  | {
      status: "ready";
      backend: BackendKind;
      detail: string;
      /** True when the server keeps its own model provider keys (the local backend). */
      providers: boolean;
    }
  | { status: "error"; backend: BackendKind; error: string };

export type ImportableAgent = {
  id: string;
  name: string;
  description: string | null;
  /** Memory folder to import (the folder containing MEMORY.md + system/). */
  path: string;
  source: "local-backend" | "letta-agents";
  fileCount: number;
  updatedAt: number;
};

export type AgentSummary = {
  id: string;
  name: string;
  description: string | null;
  model: string | null;
  /** Hidden background worker spawned by the harness Task tool. */
  subagent?: boolean;
  subagentType?: string | null;
  parentAgentId?: string | null;
  subagentStatus?: "running" | "idle" | "error";
  subagentUpdatedAt?: number;
};

export type AgentDetails = AgentSummary & {
  /** The agent's full system prompt. */
  system: string;
};

/** Fields left out are not changed. */
export type AgentUpdate = {
  name?: string;
  description?: string;
  /** Default model for new chats. */
  model?: string;
  system?: string;
};

export type ToolsetOption = {
  id: string;
  display_name: string;
  label: string;
  description: string;
};

export type DreamStatus = {
  exists: boolean;
  totalCompletedSteps: number;
  reflectedCompletedSteps: number;
  stepsSinceLastReflection: number;
  lastReflectionStartedAt: string | null;
  lastReflectionSucceededAt: string | null;
  running: boolean;
};

export type SupervisorMode = "research" | "long";

export type SupervisorStatus =
  | "running"
  | "continuing"
  | "completed"
  | "stopped"
  | "stalled"
  | "blocked"
  | "paused"
  | "failed";

export type SupervisorVerifier = {
  ok: boolean;
  reasons: string[];
  checks: Array<{ name: string; ok: boolean; detail: string }>;
};

export type SupervisorState = {
  conversationId: string;
  mode: SupervisorMode;
  status: SupervisorStatus;
  goal: string;
  cwd: string;
  searchMode?: "auto" | "always" | "off";
  workspace: string;
  planPath: string;
  progressPath: string;
  deliverablePath?: string;
  startedAt: number;
  updatedAt: number;
  turnsCompleted: number;
  maxTurns: number;
  maxMinutes: number;
  message: string;
  planDone: number;
  planTotal: number;
  planItems?: Array<{ text: string; done: boolean }>;
  verifier?: SupervisorVerifier;
  research?: { queries: string[]; pages: string[]; urls: string[] };
  noProgress?: number;
  nextTurnAt?: number;
  lastError?: string;
  lastFingerprint?: string;
  lastArtifactHash?: string;
};

export type AgentToolsetStatus = {
  preference: string;
  current: string | null;
  available: ToolsetOption[];
};

/** Enriched metadata for an API model (OpenRouter public catalog). */
export type ApiModelInfo = {
  provider: string;
  id: string;
  name: string;
  description?: string;
  contextLength?: number;
  maxCompletionTokens?: number;
  inputModalities?: string[];
  outputModalities?: string[];
  inputPricePerMillion?: number | null;
  outputPricePerMillion?: number | null;
  cacheReadPricePerMillion?: number | null;
  cacheWritePricePerMillion?: number | null;
  supportsTools?: boolean;
  supportsVision?: boolean;
  supportsReasoning?: boolean;
  reasoningSupportedEfforts?: string[];
  reasoningDefaultEffort?: string | null;
  reasoningMandatory?: boolean;
  reasoningDefaultEnabled?: boolean;
  supportsStructuredOutputs?: boolean;
  supportsParallelToolCalls?: boolean;
  isModerated?: boolean;
  isOpenWeight?: boolean;
  huggingFaceId?: string | null;
  knowledgeCutoff?: string | null;
  created?: number;
  /** Times this model appears in local conversation history. */
  usage?: number;
};

/** Time-of-day demand pricing computed from OpenRouter endpoint UTC overrides. */
export type ApiModelPricing = {
  handle: string;
  provider: string;
  demand: "peak" | "low" | "standard";
  hasTimeOverrides: boolean;
  currentInputPerMillion: number | null;
  currentOutputPerMillion: number | null;
  lowestInputPerMillion: number | null;
  lowestOutputPerMillion: number | null;
  updatedAt: number;
};

export type ModelOption = {
  id: string;
  handle: string;
  label: string;
};

export type ProviderField = {
  key: string;
  label: string;
  placeholder: string | null;
  secret: boolean;
  required: boolean;
};

export type ProviderAuthMethod = {
  id: string;
  label: string;
  description: string;
  fields: ProviderField[];
};

export type ProviderSummary = {
  id: string;
  name: string;
  description: string;
  /** Subscription sign-in. These are connected from the Letta CLI, not here. */
  oauth: boolean;
  fields: ProviderField[];
  /** Set instead of `fields` when a provider offers more than one way to authenticate. */
  authMethods: ProviderAuthMethod[];
  connections: Array<{ name: string; authType: "api" | "oauth" | null; baseUrl: string | null }>;
};

export type MemoryFile = {
  /** Path relative to the agent's memory folder. */
  path: string;
  /** System files are always in the agent's context. */
  system: boolean;
  description: string | null;
  /** The body, without the file's header. Use readMemoryFile for the whole file. */
  content: string;
  size: number;
  kind: "markdown" | "image";
};

export type MemoryOverview = {
  /** False for agents that do not use file-based memory. */
  enabled: boolean;
  files: MemoryFile[];
};

export type MemoryCommit = {
  sha: string;
  message: string;
  timestamp: number;
  author: string | null;
  /** Files the commit touched. Present in the whole-memory timeline. */
  files?: string[];
};

export type MemoryDiffLine = {
  kind: "add" | "del" | "context" | "hunk";
  oldNumber: number | null;
  newNumber: number | null;
  text: string;
};

export type MemoryDiffFile = {
  path: string;
  oldPath?: string;
  status: "added" | "deleted" | "modified" | "renamed" | "unknown";
  lines: MemoryDiffLine[];
};

export type MemoryCommitDiff = {
  sha: string;
  files: MemoryDiffFile[];
};

export type ConversationSummary = {
  archived?: boolean;
  id: string;
  agentId: string;
  title: string;
  updatedAt: number;
  model: string | null;
  cwd: string | null;
};

export type ChatTextRow = {
  kind: "user" | "assistant" | "reasoning";
  key: string;
  text: string;
  /** Correlates an optimistic user row with the message Letta persists. */
  otid?: string;
  /** User message sent while a turn was already running (steer), not a turn boundary. */
  midTurn?: boolean;
  /** When the message was sent or produced (epoch ms), for the timestamp under it. */
  at?: number;
  /** Original stored text with harness wrappers, for the right-click Inspect view. */
  raw?: string;
  /** Preset names selected for this user message, parsed from the harness block. */
  presets?: string[];
  /** Auto-continuation injected by the long-run supervisor (not typed by the user). */
  supervisorAuto?: { mode?: string; turn?: number };
  /** Server message id, for copying chat + message id and Inspect. */
  messageId?: string;
};

export type ChatToolRow = {
  kind: "tool_call";
  key: string;
  toolCallId: string;
  messageId?: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  status: "streaming" | "ready" | "complete";
  result?: { content: string; isError: boolean };
  /** Timestamp of the message that produced this tool call. */
  at?: number;
};

/** A context compaction: the summary that replaced earlier messages, plus its stats. */
export type ChatCompactionRow = {
  kind: "compaction";
  key: string;
  summary: string;
  /** Timestamp of the compaction record (for ordering/token estimates). */
  at?: number;
  stats?: {
    trigger?: string;
    contextTokensBefore?: number;
    contextTokensAfter?: number;
    contextWindow?: number;
  };
};

export type ChatRow = ChatTextRow | ChatToolRow | ChatCompactionRow;

export type ApprovalRequest = {
  requestId: string;
  toolCallId: string | null;
  toolName: string;
  input: Record<string, unknown>;
  /** "Don't ask again" style grants offered by the runtime. */
  suggestions: Array<{ id: string; text: string }>;
};

export type ApprovalDecision =
  | { behavior: "allow"; updatedInput?: Record<string, unknown>; suggestionIds?: string[] }
  | { behavior: "deny"; message?: string };

export type HistoryResult = {
  rows: ChatRow[];
  hasMore: boolean;
  running: boolean;
  activity: string | null;
  approvals: ApprovalRequest[];
  /** Backend conversation context window and output reserve. */
  contextWindowLimit?: number;
  maxTokens?: number;
};

export type SendMessageInput = {
  agentId: string;
  /** null starts a new conversation. */
  conversationId: string | null;
  text: string;
  otid: string;
  cwd: string;
  /** Voice-mode turn: skip the model's thinking for a quick spoken reply. */
  fast?: boolean;
  /** Web search policy for this turn; off by default (agent tells user when a web lookup is needed). */
  searchMode?: "auto" | "always" | "off";
  model?: string;
  /** Harness-level long-run supervisor to start with this message. */
  supervisor?: SupervisorMode;
  /** User-visible prompt without reply style/preset harness blocks, for run state. */
  displayText?: string;
};

/** What the in-app viewer gets for one attached local file. */
export type FilePreviewResult = {
  ok: boolean;
  kind: "image" | "pdf" | "text" | "docx" | "doc" | "audio" | "video" | "other";
  name: string;
  size?: number;
  mime?: string;
  /** image and pdf: the bytes as a data URL the renderer can show. */
  dataUrl?: string;
  /** text, docx and doc: plain text content. */
  text?: string;
  error?: string;
};

/** Main -> renderer push events. */
export type RemoteHostRequest = {
  id: string;
  device: string;
  userAgent: string;
  age: number;
  decided: string;
  scope: string | null;
  durationSeconds?: number | null;
  code: string;
  secondsLeft: number;
  codeTtl: number;
};

export type RemoteHostDevice = {
  id: string;
  name: string;
  scope: string;
  local?: boolean;
  createdAt: number;
  createdLabel?: string;
  secondsLeft: number | null;
};

export type RemoteHostBlock = {
  ip: string;
  device: string;
  userAgent?: string;
  attempts: number;
  reason: string;
  blockedAt: number;
  age: number;
  archived?: boolean;
};

export type RemoteHostState = {
  ok: boolean;
  requests?: RemoteHostRequest[];
  devices?: RemoteHostDevice[];
  blocks?: RemoteHostBlock[];
  error?: string;
};

export type PhoneLinkInfo = {
  tailscaleInstalled: boolean;
  tailscaleOnline: boolean;
  state: "not-installed" | "stopped" | "needs-login" | "ready" | "error";
  hostname: string | null;
  phoneUrl: string | null;
  serveConfigured: boolean;
  portalRunning: boolean;
  detail: string;
  portalPort?: string;
  servePort?: string | null;
  serveCommand?: string;
};

export type PerformanceMode = "auto" | "off" | "always";

export type PerformanceStatus = {
  mode: PerformanceMode;
  active: boolean;
  reason: string;
  game: string | null;
  startupHold: boolean;
  heldSince: number | null;
  gpuUtilPct: number | null;
  vramUsedMb: number | null;
  vramTotalMb: number | null;
  updatedAt: number;
};

export type HardwareGpuProcess = { pid: number; name: string; usedMb: number | null };
export type HardwareGpu = {
  index: number;
  uuid?: string;
  name: string;
  driverVersion?: string;
  utilizationPct: number | null;
  memoryUtilPct: number | null;
  memoryUsedMb: number | null;
  memoryTotalMb: number | null;
  temperatureC: number | null;
  powerDrawW: number | null;
  powerLimitW: number | null;
  fanPct: number | null;
  clockSmMhz: number | null;
  clockMaxSmMhz: number | null;
  processes: HardwareGpuProcess[];
};
export type HardwareProcess = {
  pid: number;
  name: string;
  memoryMb: number | null;
  kind: "llm" | "game" | "app" | "other";
};
export type HardwareStats = {
  timestamp: number;
  hostname: string;
  platform: string;
  uptimeSec: number;
  cpu: { model: string; cores: number; usagePct: number | null; loadAvg: number[] };
  memory: { totalMb: number; usedMb: number; freeMb: number; usagePct: number };
  gpus: HardwareGpu[];
  engines: {
    performanceMode: PerformanceStatus;
    localEngine: "llama" | "strata";
    activeModel: string;
    loadedModels: LoadedModel[];
    ollamaRunning: boolean;
    llamaPorts: number[];
    strataRunning: boolean;
    strataModels: string[];
    appRssMb: number;
  };
  processes: HardwareProcess[];
};


export type AppEvent =
  | { type: "connection"; state: ConnectionState }
  | { type: "performance.updated"; status: PerformanceStatus }
  | { type: "turn.started"; conversationId: string; autoContinuation?: boolean }
  | { type: "turn.rows"; conversationId: string; rows: ChatRow[] }
  | { type: "turn.rows.removed"; conversationId: string; keys: string[] }
  | { type: "turn.activity"; conversationId: string; activity: string | null }
  | {
      type: "turn.progress";
      conversationId: string;
      percent: number;
      label: string;
      message?: string;
      done?: boolean;
      ts?: number;
    }
  | { type: "turn.finished"; conversationId: string; error?: string; cancelled?: boolean; costUsd?: number }
  | { type: "supervisor.updated"; conversationId: string; state: SupervisorState | null }
  | { type: "notes.updated"; conversationId: string; text: string }
  | { type: "approval.requested"; conversationId: string; request: ApprovalRequest }
  | { type: "approval.resolved"; conversationId: string; requestId: string }
  | { type: "conversation.updated"; conversation: ConversationSummary }
  | { type: "conversation.deleted"; conversationId: string }
  | { type: "models.changed" }
  | { type: "model.preloading"; active: boolean; message?: string; detail?: string }
  | {
      type: "command.console";
      id: string;
      label: string;
      command: string;
      text: string;
      done?: boolean;
      error?: boolean;
    }
  | { type: "notice"; notice: AppNotice }
  | {
      type: "agent.importProgress";
      stage: string;
      completed: number;
      total: number;
      percent: number;
    }
  | { type: "portal.open"; conversationId: string }
  | { type: "portal.sent"; conversationId: string; text: string; otid: string }
  | { type: "menu"; command: "new-chat" | "settings" | "zoom-in" | "zoom-out" | "zoom-reset" };

/** Which chats keep their notes panel open across restarts. */
export type NotesPins = { open: Record<string, boolean> };

/** Renderer -> main requests. Every method is an `ipcRenderer.invoke` round trip. */
export type AppRequests = {
  getSettings(): AppSettings;
  updateSettings(update: SettingsUpdate): AppSettings;
  getConnection(): ConnectionState;
  reconnect(): ConnectionState;
  listImportableAgents(): ImportableAgent[];
  listAgents(): AgentSummary[];
  listSubagents(parentAgentId: string): AgentSummary[];
  deleteSubagent(agentId: string): Promise<void>;
  /** Create a new local agent seeded with pasted memory from another AI provider. */
  createMemoryMigrationAgent(input: { name: string; source: string; text: string }): Promise<{
    agent: AgentSummary;
    files: string[];
    prompt: string;
  }>;
  getMemoryMigrationStatus(agentId: string): {
    pending: boolean;
    prompt?: string;
    source?: string;
  };
  getAgentToolset(agentId: string): AgentToolsetStatus;
  setAgentToolset(agentId: string, preference: string): AgentToolsetStatus;
  getDreamStatus(agentId: string, conversationId: string): DreamStatus;
  runDream(agentId: string, conversationId: string, args?: string): Promise<{ ok: boolean; output?: string; error?: string }>;
  /** Ask the active Dream reflection pass to stop. */
  pauseDream(agentId: string): { ok: boolean; error?: string };
  /** Relaunch the desktop app cleanly (Developer mode). */
  cleanRestart(): { ok: boolean };
  createAgent(input: { name?: string; model?: string; personality?: string; description?: string }): AgentSummary;
  /** Create a local agent from an exported Letta Agent File (.af/.json) or memory folder. */
  importAgent(input: {
    path: string;
    name?: string;
    model?: string;
  }): Promise<{ agent: AgentSummary; importedFiles: number; totalFiles: number; warnings: string[] }>;
  getAgent(agentId: string): AgentDetails;
  updateAgent(agentId: string, update: AgentUpdate): AgentSummary;
  deleteAgent(agentId: string): void;
  listModels(refresh?: boolean): ModelOption[];
  /** Public API model metadata (OpenRouter catalog) for model details cards. */
  getApiModelCatalog(): ApiModelInfo[];
  /** Current time-of-day endpoint pricing for an API model. */
  getApiModelPricing(handle: string): ApiModelPricing | null;
  /** Context window and output reserve for an API model. */
  getApiModelLimits(handle: string): {
    contextWindowLimit?: number;
    maxTokens?: number;
    supportsReasoning?: boolean;
    reasoningEfforts?: string[];
    reasoningDefaultEffort?: string | null;
  } | null;
  listProviders(): ProviderSummary[];
  connectProvider(input: {
    providerId: string;
    authMethodId?: string;
    fields: Record<string, string>;
  }): ProviderSummary[];
  disconnectProvider(input: { providerId: string; providerName?: string }): ProviderSummary[];
  listMemory(agentId: string): MemoryOverview;
  readMemoryFile(agentId: string, path: string): string;
  writeMemoryFile(agentId: string, path: string, content: string): void;
  deleteMemoryFile(agentId: string, path: string): void;
  listMemoryHistory(agentId: string, path: string): MemoryCommit[];
  listMemoryLog(agentId: string, limit: number): MemoryCommit[];
  memoryCommitDiff(agentId: string, sha: string): MemoryCommitDiff;
  readMemoryFileAt(agentId: string, path: string, sha: string): string;
  voiceTranscribe(audioBase64: string, contentType: string): { ok: boolean; text?: string; error?: string };
  voiceSpeak(text: string): { ok: boolean; audioBase64?: string; error?: string };
  getVoiceSettings(): {
    wake_name: string;
    backend: string;
    voice: string;
    style: string;
    speed: number;
    loaded: boolean;
    loading: boolean;
    loadedVoice: string;
    loadedBackends: Array<{ backend: string; voice: string }>;
    loadError: string;
    backends: Array<{
      id: string;
      label: string;
      note: string;
      default_voice: string;
      styles: string[];
      voices: Array<{ name: string; language: string; style: string; description: string }>;
      available: boolean;
    }>;
  };
  setVoiceSettings(input: { backend: string; voice: string; style?: string; speed?: number; wake_name?: string }): {
    wake_name: string;
    backend: string;
    voice: string;
    style: string;
    speed: number;
    loaded: boolean;
    loading: boolean;
    loadedVoice: string;
    loadedBackends: Array<{ backend: string; voice: string }>;
    loadError: string;
    backends: Array<{
      id: string;
      label: string;
      note: string;
      default_voice: string;
      styles: string[];
      voices: Array<{ name: string; language: string; style: string; description: string }>;
      available: boolean;
    }>;
  };
  stopVoice(): { ok: boolean; error?: string };
  testVoice(): {
    ok: boolean;
    backend?: string;
    voice?: string;
    style?: string;
    elapsedMs?: number;
    audioMs?: number;
    bytes?: number;
    sample?: string;
    mime?: string;
    audioBase64?: string;
    error?: string;
  };
  listConversations(agentId: string): ConversationSummary[];
  loadHistory(conversationId: string, limit: number): HistoryResult;
  renameConversation(conversationId: string, title: string): ConversationSummary;
  archiveConversation(conversationId: string): void;
  unarchiveConversation(conversationId: string): import("./types.js").ConversationSummary;
  deleteConversation(conversationId: string): void;
  getPerformanceStatus(): PerformanceStatus;
  getPhoneLinkInfo(): Promise<PhoneLinkInfo>;
  setPortalContext(input: { agentId: string | null; conversationId: string | null; agentName?: string | null }): { ok: boolean };
  setPortalSearchMode(mode: "auto" | "always" | "off"): void;
  getRemoteState(): RemoteHostState;
  approveRemoteRequest(id: string, scope: "full" | "temp", durationSeconds?: number): { ok: boolean; error?: string };
  denyRemoteRequest(id: string): { ok: boolean; error?: string };
  revokeRemoteDevice(id: string): { ok: boolean; error?: string };
  unblockRemoteConnection(ip: string): { ok: boolean; error?: string };
  archiveRemoteBlock(ip: string): { ok: boolean; error?: string };
  /** Copy a conversation up to a message (or the tip) into a new one. */
  forkConversation(conversationId: string, messageId?: string | null): ConversationSummary;
  sendMessage(input: SendMessageInput): ConversationSummary;
  stopTurn(conversationId: string): void;
  respondApproval(conversationId: string, requestId: string, decision: ApprovalDecision): void;
  selectDirectory(): string | null;
  /** Open a local file (reveal in Explorer) or folder (open in Explorer). */
  openPath(path: string): { ok: boolean; error?: string };
  getAppearance(): AppearanceState;
  setZoomFactor(factor: number): AppearanceState;
  getFitReport(): FitReport;
  /** Live CPU/RAM/GPU/process/LLM hardware statistics for the Hardware panel. */
  getHardwareStats(): Promise<HardwareStats>;
  getLoadedModels(): LoadedModelsReport;
  /** Pull a local model into memory now instead of on the first message. */
  warmModel(handle: string): { ok: boolean; model: string; detail?: string; cancelled?: boolean };
  unloadModel(handle: string): { ok: boolean; model: string };
  /** Start a llama-server for a served GGUF; the process keeps running until unloaded. */
  loadModel(handle: string, contextWindow?: number | null): {
    ok: boolean;
    model: string;
    detail?: string;
    cancelled?: boolean;
  };
  /** The context window the automatic fit would serve this GGUF with, or null when it is not a servable file. */
  plannedContextWindow(handle: string): number | null;
  /** Ollama's declared capabilities per model: tools, thinking, vision, completion. */
  getModelCapabilities(): Record<string, ModelInfo>;
  /** Time a fixed generation on a model and report the rates. */
  benchmarkModel(handle: string): BenchmarkResult;
  /** Rebuild a local model at a different context window and measure the result. */
  rebuildModelContext(handle: string, numCtx: number): RebuildResult;
  /** Search the web from the app, so no model has to decide or write the query. */
  webSearch(query: string, limit?: number): SearchHit[];
  /** Each enabled search provider run separately, for the Settings test button. */
  probeSearch(query?: string, ids?: string[]): Array<{
    id: string;
    ok: boolean;
    ms: number;
    results: number;
    detail: string;
  }>;
  /** Locate a running SearXNG (configured URL, Docker ports) and report which URL answers. */
  findSearxng(configured?: string): {
    url: string | null;
    tried: Array<{ url: string; ok: boolean; detail: string }>;
  };
  /** Search plus page text, formatted for pasting in front of a question. */
  searchBrief(query: string, read?: number, history?: string[]): string;
  /** Several queries merged into one packet of sources and page text. */
  researchBrief(question: string, history?: string[]): string;
  /** Set the agent's reasoning effort: none, minimal, low, medium or high. */
  setReasoningEffort(agentId: string, level: string): { ok: boolean; error?: string };
  applyReasoningLevel(): Promise<{ ok: boolean; detail?: string; error?: string }>;
  applyContextWindow(): Promise<{ ok: boolean; detail?: string; error?: string }>;
  /** Harness-level long research/task supervisor state. */
  getSupervisorState(conversationId: string): Promise<SupervisorState | null>;
  stopSupervisor(conversationId: string): Promise<void>;
  resumeSupervisor(conversationId: string): Promise<SupervisorState | null>;
  dismissSupervisor(conversationId: string): Promise<void>;
  /** Summarize earlier messages and shrink the conversation context. */
  compactConversation(conversationId: string): { ok: boolean; error?: string };
  /** Update the backend conversation's context window (e.g. Strata 256K). */
  updateConversationContext(conversationId: string, contextWindowLimit: number, maxTokens?: number): { ok: boolean; error?: string };
  /** Dream/reflection settings: trigger on step count or compaction, merge mode and instructions. */
  getReflectionSettings(
    agentId: string,
    conversationId: string,
  ): Promise<ReflectionSettingsView | null>;
  setReflectionSettings(
    agentId: string,
    conversationId: string,
    settings: {
      trigger: "off" | "step-count" | "compaction-event";
      step_count: number;
      merge: "auto" | "explicit";
      merge_instructions: string;
    },
  ): Promise<{ ok: boolean; error?: string }>;
  saveMapSettings(settings: Record<string, unknown>): Promise<boolean>;
  /** Pick files from disk and return their paths. */
  pickFiles(): string[];
  /** Read a UTF-8 text file. */
  readTextFile(path: string): { ok: boolean; text: string; error?: string };
  /** Write a UTF-8 text file back to disk. */
  writeTextFile(path: string, text: string): { ok: boolean; error?: string };
  /** Copy a dropped file next to the app's data so media survives a move or delete. */
  copyText(text: string): boolean;
  copyRichText(html: string, text: string): Promise<boolean>;
  getUsageSummary(budgetUsd?: number): import("./libs/usage.js").UsageSummary;
  getStrataStatus(): { ok: boolean; running: boolean; loading?: boolean; url: string; models: string[]; error?: string };
  connectStrata(): { ok: boolean; handle?: string; model?: string; error?: string };
  unloadStrata(): { ok: boolean; error?: string };
  /** Stop every local model/server (llama.cpp, Ollama, Strata) to free the GPU. */
  unloadLocalModels(): { ok: boolean; unloaded: string[]; strataStopped: boolean; error?: string };
  switchLocalEngine(input: { engine: "llama" | "strata" }): {
    ok: boolean;
    engine: "llama" | "strata";
    handle?: string;
    model?: string;
    detail?: string;
    error?: string;
  };
  getWireSettings(): { ok: boolean; agentId: string; conversationId: string; url: string; error?: string };
  saveWireSettings(input: { agentId: string; conversationId: string }): {
    ok: boolean;
    agentId: string;
    conversationId: string;
    url: string;
    error?: string;
  };
  saveMediaData(name: string, dataBase64: string): { ok: boolean; path?: string; error?: string };
  importMedia(path: string): { ok: boolean; path?: string; error?: string };
  /** Media attached to a conversation, persisted per chat. */
  getConversationMedia(conversationId: string): ConversationMedia[];
  addConversationMedia(conversationId: string, path: string): ConversationMedia[];
  removeConversationMedia(conversationId: string, path: string): ConversationMedia[];
  /** Download a web image into the media folder and return its local path. */
  saveImage(url: string): Promise<{ ok: boolean; path?: string; error?: string }>;
  /** This chat's notes, as markdown. Empty when nothing was written yet. */
  /** Mirror the pinned chat ids to userData/pinned-chats.json for the phone portal. */
  savePinnedChats(pinned: string[]): void;
  /** Preview data for an attached file (image data URL, PDF, or extracted text). */
  previewFile(path: string): FilePreviewResult;
  getNotes(conversationId: string): string;
  setNotes(conversationId: string, text: string): { ok: boolean; error?: string };
  /** Which chats keep the notes panel open across restarts. */
  getNotesPins(): NotesPins;
  setNotesPinned(conversationId: string, open: boolean): NotesPins;
  /** Create a research notepad before any searching happens. */
  researchStart(question: string): ResearchView;
  /** Run one sweep of queries and write the results to the notepad. */
  researchSweep(path: string, queries: string[]): ResearchSweep;
  /** Read the notepad from disk, which informs the next plan. */
  researchRead(path: string): ResearchView;
  /** Notepads already on disk. */
  researchSessions(): string[];
  /** Hardware plus one row per installed model, for the cookbook view. */
  getCookbook(search?: string): CookbookReport;
  /** Presence and version of the local runtimes and hardware helpers. */
  getDependencies(): DepReport;
  /** Pull a model from the Ollama registry by name; resolves when it finishes. */
  pullModel(name: string): { ok: boolean; error?: string };
  /** Search Hugging Face for GGUF models, judged against this machine. */
  searchHub(query: string, limit?: number): HubSearchReport;
  /** Full file list and metadata for one hub repo. */
  hubRepoDetail(repo: string): HubModelRepo;
  /** Download one hub file into Ollama under a local tag. */
  pullHubFile(repo: string, file: string): { ok: boolean; error?: string };
};

/** One downloadable file inside a hub repo. */
export type HubModelFile = {
  name: string;
  sizeGb: number;
};

/** A hub repo, summarised for the list or expanded for the detail pane. */
export type HubModelRepo = {
  id: string;
  downloads: number;
  likes: number;
  /** Rough parameter count inferred from the weight file size. */
  paramsB: number | null;
  /** The file that would actually be pulled, e.g. Qwen4-35B-A3B-IQ2_XXS.gguf. */
  bestFile: string | null;
  bestSizeGb: number;
  verdict: "comfortable" | "fits" | "offload" | "too_big" | "unknown";
  vramGb: number;
  ramGb: number;
  tags?: string[];
  pipelineTag?: string | null;
  library?: string | null;
  createdAt?: string;
  lastModified?: string;
  /** Public README description (images stripped, length bounded). */
  readme?: string;
  license?: string | null;
  files?: HubModelFile[];
  /** Already pulled locally, so there is nothing left to download. */
  installed?: boolean;
};

export type HubSearchReport = {
  query: string;
  vramGb: number;
  ramGb: number;
  rows: HubModelRepo[];
};

export type ReflectionSettingsView = {
  agent_id: string;
  trigger: "off" | "step-count" | "compaction-event";
  step_count: number;
  merge: "auto" | "explicit";
  merge_instructions: string;
};

export type AppBridge = {
  [K in keyof AppRequests]: (
    ...args: Parameters<AppRequests[K]>
  ) => Promise<ReturnType<AppRequests[K]>>;
} & {
  onEvent(listener: (event: AppEvent) => void): () => void;
  platform: string;
  /** Optional build watermark (e.g. PREVIEW BUILD); empty in the promoted/live app. */
  buildLabel?: string;
  /** Tell main the renderer is bootstrapped and the main window can replace the splash. */
  rendererReady?: () => void;
};
