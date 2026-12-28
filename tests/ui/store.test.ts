import { beforeEach, describe, expect, it, vi } from "vitest";
import { withStyle } from "../../src/ui/lib/reply-style";
import type {
  AgentSummary,
  AppBridge,
  AppSettings,
  ChatRow,
  ConversationMedia,
  ConversationSummary,
  ModelOption,
  NotesPins,
  SettingsUpdate,
} from "../../src/ui/types";

type Store = typeof import("../../src/ui/store");

const settings: AppSettings = {
  backend: "local",
  serverUrl: "",
  apiBaseUrl: "",
  hasApiKey: false,
  hasServerToken: false,
  permissionMode: "standard",
  agentId: "agent-2",
  recentCwds: ["/recent"],
  defaultCwd: "/home",
  contextWindowLimit: null,
  presets: [],
  toolPolicies: {},
  liteMode: false,
  memoryDisabled: false,
  searxngUrl: "",
  braveApiKey: "",
  searchProviderKeys: {},
  searchProviders: [],
  searchPreferred: "",
  lastModel: "",
  monthlyBudgetUsd: 100,
  localEngine: "llama",
  reasoningLevel: "",
  apiReasoningLevel: "",
  unloadOnQuit: false,
  performanceMode: "auto",
  developerMode: false,
  showCommandConsole: false,
  voiceNoThink: false,
  voiceWakeName: "",
    voicePauseMs: 3000,
    voiceNoSpeechMs: 9000,
    voiceMaxRecordMs: 60000,
    voiceFollowupMs: 15000,
    voiceRmsThreshold: 0.012,
};

const agents: AgentSummary[] = [
  { id: "agent-1", name: "One", description: null, model: "provider/one" },
  { id: "agent-2", name: "Two", description: null, model: "provider/two" },
];

const conversation = (id: string, extra: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id,
  agentId: "agent-2",
  title: id,
  updatedAt: 1,
  model: null,
  cwd: null,
  ...extra,
});

const assistant = (key: string, text: string): ChatRow => ({ kind: "assistant", key, text });

/** A bridge where every request resolves with something sensible. */
function createBridge() {
  return {
    platform: "darwin",
    buildLabel: "",
    rendererReady: vi.fn(),
    onEvent: vi.fn(() => () => undefined),
    getSettings: vi.fn(async () => settings),
    updateSettings: vi.fn(async (update: SettingsUpdate) => ({ ...settings, ...update })),
    getConnection: vi.fn(),
    reconnect: vi.fn(),
    listAgents: vi.fn(async () => agents),
    listSubagents: vi.fn(async () => []),
    deleteSubagent: vi.fn(async () => undefined),
    createMemoryMigrationAgent: vi.fn(),
    getMemoryMigrationStatus: vi.fn(async () => ({ pending: false })),
    getAgentToolset: vi.fn(async () => ({ preference: "auto", current: null, available: [] })),
    setAgentToolset: vi.fn(async () => ({ preference: "auto", current: null, available: [] })),
    getDreamStatus: vi.fn(async () => ({ exists: false, totalCompletedSteps: 0, reflectedCompletedSteps: 0, stepsSinceLastReflection: 0, lastReflectionStartedAt: null, lastReflectionSucceededAt: null, running: false })),
    runDream: vi.fn(async () => ({ ok: true, output: "Started a reflection pass." })),
    pauseDream: vi.fn(async () => ({ ok: true })),
    cleanRestart: vi.fn(async () => ({ ok: true })),
    getSupervisorState: vi.fn(async () => null),
    stopSupervisor: vi.fn(async () => undefined),
    resumeSupervisor: vi.fn(async () => null),
    dismissSupervisor: vi.fn(async () => undefined),
    createAgent: vi.fn(),
    importAgent: vi.fn(),
    listImportableAgents: vi.fn(async () => []),
    getAgent: vi.fn(),
    updateAgent: vi.fn(),
    deleteAgent: vi.fn(async () => undefined),
    listModels: vi.fn(async (): Promise<ModelOption[]> => []),
    listProviders: vi.fn(async () => []),
    connectProvider: vi.fn(),
    disconnectProvider: vi.fn(),
    listMemory: vi.fn(async () => ({ enabled: true, files: [] })),
    readMemoryFile: vi.fn(),
    writeMemoryFile: vi.fn(),
    deleteMemoryFile: vi.fn(),
    listMemoryHistory: vi.fn(),
    listMemoryLog: vi.fn(async () => []),
    memoryCommitDiff: vi.fn(async () => ({ sha: "", files: [] })),
    readMemoryFileAt: vi.fn(),
    voiceTranscribe: vi.fn(),
    voiceSpeak: vi.fn(),
    getVoiceSettings: vi.fn(),
    setVoiceSettings: vi.fn(),
    stopVoice: vi.fn(async () => ({ ok: true })),
    testVoice: vi.fn(),
    listConversations: vi.fn(async () => [conversation("conv-1")]),
    loadHistory: vi.fn(),
    renameConversation: vi.fn(),
    archiveConversation: vi.fn(),
    unarchiveConversation: vi.fn(async (id: string) => conversation(id)),
    deleteConversation: vi.fn(async () => undefined),
    getPerformanceStatus: vi.fn(async () => ({
      mode: "auto",
      active: false,
      reason: "",
      game: null,
      startupHold: false,
      heldSince: null,
      gpuUtilPct: null,
      vramUsedMb: null,
      vramTotalMb: null,
      updatedAt: 0,
    })),
    getPhoneLinkInfo: vi.fn(async () => ({
      tailscaleInstalled: false,
      tailscaleOnline: false,
      state: "not-installed" as const,
      hostname: null,
      phoneUrl: null,
      serveConfigured: false,
      portalRunning: false,
      detail: "",
    })),
    forkConversation: vi.fn(),
    setPortalContext: vi.fn(async () => ({ ok: true })),
    getRemoteState: vi.fn(async () => ({ ok: true, requests: [], devices: [] })),
    approveRemoteRequest: vi.fn(async () => ({ ok: true })),
    denyRemoteRequest: vi.fn(async () => ({ ok: true })),
    revokeRemoteDevice: vi.fn(async () => ({ ok: true })),
    unblockRemoteConnection: vi.fn(async () => ({ ok: true })),
    archiveRemoteBlock: vi.fn(async () => ({ ok: true })),
    sendMessage: vi.fn(),
    stopTurn: vi.fn(),
    respondApproval: vi.fn(),
    selectDirectory: vi.fn(),
    openPath: vi.fn(async () => ({ ok: true })),
    getAppearance: vi.fn(async () => ({ zoomFactor: 1 })),
    setZoomFactor: vi.fn(async () => ({ zoomFactor: 1 })),
    getApiModelCatalog: vi.fn(async () => []),
    getApiModelLimits: vi.fn(async () => null),
    getApiModelPricing: vi.fn(async () => null),
    getHardwareStats: vi.fn(async () => ({
      timestamp: Date.now(),
      hostname: "test",
      platform: "test",
      uptimeSec: 0,
      cpu: { model: "test", cores: 4, usagePct: 0, loadAvg: [0, 0, 0] },
      memory: { totalMb: 16384, usedMb: 8192, freeMb: 8192, usagePct: 50 },
      gpus: [],
      engines: {
        performanceMode: { mode: "auto", active: false, reason: "", game: null, startupHold: false, heldSince: null, gpuUtilPct: null, vramUsedMb: null, vramTotalMb: null, updatedAt: 0 },
        localEngine: "llama",
        activeModel: "",
        loadedModels: [],
        ollamaRunning: false,
        llamaPorts: [],
        strataRunning: false,
        strataModels: [],
        appRssMb: 128,
      },
      processes: [],
    })),
    getFitReport: vi.fn(async () => ({
      gpuName: null,
      vramGb: 0,
      vramUsedGb: 0,
      ramGb: 0,
      ollamaRunning: false,
      models: [],
    })),
    getLoadedModels: vi.fn(async () => ({ ollamaRunning: false, ready: [], models: [] })),
    warmModel: vi.fn(async () => ({ ok: true, model: "test" })),
    getModelCapabilities: vi.fn(async () => ({})),
    benchmarkModel: vi.fn(async () => ({
      ok: false,
      model: "test",
      loadMs: 0,
      prefillTokPerSec: 0,
      decodeTokPerSec: 0,
      promptTokens: 0,
      outTokens: 0,
    })),
    rebuildModelContext: vi.fn(async () => ({
      ok: false,
      model: "test",
      window: 0,
      sizeGb: 0,
      vramGb: 0,
      decodeTokPerSec: 0,
    })),
    webSearch: vi.fn(async () => []),
    searchBrief: vi.fn(async () => ""),
    researchBrief: vi.fn(async () => ""),
    setReasoningEffort: vi.fn(() => ({ ok: true })),
    applyReasoningLevel: vi.fn(async () => ({ ok: true })),
    applyContextWindow: vi.fn(async () => ({ ok: true })),
    saveMapSettings: vi.fn(async () => true),
    unloadStrata: vi.fn(async () => ({ ok: true })),
    unloadLocalModels: vi.fn(async () => ({ ok: true, unloaded: [] as string[], strataStopped: false })),
    compactConversation: vi.fn(async () => ({ ok: true })),
    updateConversationContext: vi.fn(async () => ({ ok: true })),
    getReflectionSettings: vi.fn(async () => null),
    setReflectionSettings: vi.fn(async () => ({ ok: true })),
    researchStart: vi.fn(() => ({ path: "", notepad: "" })),
    researchSweep: vi.fn(async () => ({
      ok: false,
      queries: [],
      uniqueSources: 0,
      claims: 0,
    })),
    researchRead: vi.fn(() => ({ path: "", notepad: "" })),
    researchSessions: vi.fn(() => []),
    getCookbook: vi.fn(async () => ({
      gpu: null,
      vramGb: 0,
      vramUsedGb: 0,
      ramGb: 0,
      cores: 0,
      ollamaRunning: false,
      rows: [],
    })),
    pullModel: vi.fn(async () => ({ ok: false })),
    unloadModel: vi.fn(async () => ({ ok: false, model: "test" })),
    loadModel: vi.fn(async () => ({ ok: false, model: "test" })),
  plannedContextWindow: vi.fn(async () => null),
    getDependencies: vi.fn(async () => ({ items: [] })),
    searchHub: vi.fn(async () => ({ query: "", vramGb: 0, ramGb: 0, rows: [] })),
    hubRepoDetail: vi.fn(async () => ({
      id: "test/model",
      downloads: 0,
      likes: 0,
      paramsB: null,
      bestFile: null,
      bestSizeGb: 0,
      verdict: "unknown" as const,
      vramGb: 0,
      ramGb: 0,
    })),
    pullHubFile: vi.fn(async () => ({ ok: false })),
    probeSearch: vi.fn(async () => []),
    findSearxng: vi.fn(async () => ({ url: null, tried: [] })),
    pickFiles: vi.fn(async () => []),
    readTextFile: vi.fn(() => ({ ok: true, text: "" })),
    writeTextFile: vi.fn(() => ({ ok: true })),
    copyText: vi.fn(() => true),
    copyRichText: vi.fn(async () => true),
    getUsageSummary: vi.fn(() => ({ month: "2026-12", monthUsd: 0, todayUsd: 0, budgetUsd: 100, percent: 0, level: "ok" as const, projectedUsd: 0, turns: 0, byModel: [], recent: [] })),
    getStrataStatus: vi.fn(async () => ({ ok: true, running: false, url: "http://127.0.0.1:8091", models: [] })),
    connectStrata: vi.fn(async () => ({ ok: false, error: "not running" })),
    switchLocalEngine: vi.fn(async (input: { engine: "llama" | "strata" }) => ({ ok: true, engine: input.engine, handle: input.engine === "strata" ? "openai-compatible/qwen4" : "llama.cpp/Qwen4" })),
    getWireSettings: vi.fn(() => ({ ok: true, agentId: "agent-test", conversationId: "conv-test", url: "" })),
    saveWireSettings: vi.fn((input: { agentId: string; conversationId: string }) => ({
      ok: true,
      agentId: input.agentId,
      conversationId: input.conversationId,
      url: "",
    })),
    saveMediaData: vi.fn((name: string): { ok: boolean; path?: string } => ({ ok: true, path: `C:/data/media/1-${name}` })),
    importMedia: vi.fn((path: string): { ok: boolean; path?: string; error?: string } => ({
      ok: true,
      path: `C:/data/media/1-${path.split("/").pop()}`,
    })),
    setPortalSearchMode: vi.fn(),
    getConversationMedia: vi.fn((): ConversationMedia[] => []),
    addConversationMedia: vi.fn((): ConversationMedia[] => []),
    removeConversationMedia: vi.fn((): ConversationMedia[] => []),
    saveImage: vi.fn(async (): Promise<{ ok: boolean; path?: string }> => ({
      ok: true,
      path: "C:/data/media/1-image.png",
    })),
    savePinnedChats: vi.fn(),
    previewFile: vi.fn(() => ({ ok: false, kind: "other" as const, name: "", error: "no preview" })),
    getNotes: vi.fn<AppBridge["getNotes"]>(async () => ""),
    setNotes: vi.fn<AppBridge["setNotes"]>(async () => ({ ok: true })),
    getNotesPins: vi.fn((): NotesPins => ({ open: {} })),
    // Like the real one: pins persist across calls, per conversation.
    setNotesPinned: vi.fn((() => {
      const open: Record<string, boolean> = {};
      return (conversationId: string, pinned: boolean): NotesPins => {
        if (pinned) open[conversationId] = true;
        else delete open[conversationId];
        return { open: { ...open } };
      };
    })()),
  } satisfies Record<keyof AppBridge, unknown>;
}

let bridge: ReturnType<typeof createBridge>;
let useAppStore: Store["useAppStore"];
let selectCwd: Store["selectCwd"];
let selectModel: Store["selectModel"];

const state = () => useAppStore.getState();
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Bring the store to a connected state with agent-2 selected. */
async function connect() {
  state().handleEvent({
    type: "connection",
    state: { status: "ready", backend: "local", detail: "This computer", providers: false },
  });
  await flush();
}

let storage: Map<string, string>;

beforeEach(async () => {
  bridge = createBridge();
  // A real window has local storage; several store actions remember things there.
  storage = new Map<string, string>();
  vi.stubGlobal("window", {
    bridge,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  // Store helpers read globalThis.localStorage (the renderer's window.localStorage).
  vi.stubGlobal("localStorage", (window as unknown as { localStorage: unknown }).localStorage);
  vi.stubGlobal("crypto", { randomUUID: () => "otid-1" });
  // The store reads the bridge when its module loads, so load it fresh.
  vi.resetModules();
  ({ useAppStore, selectCwd, selectModel } = await import("../../src/ui/store"));
});

describe("draft and last-chat persistence across a restart", () => {
  it("writes the drafts to localStorage and restores them after a fresh load", async () => {
    await connect();
    state().openChat("conv-1");
    state().setDraft("half typed request");
    expect(JSON.parse(storage.get("oss-ui.drafts") ?? "{}")).toEqual({ "conv-1": "half typed request" });

    state().openChat(null);
    state().setDraft("new chat draft");
    expect(JSON.parse(storage.get("oss-ui.drafts") ?? "{}")).toEqual({
      "conv-1": "half typed request",
      new: "new chat draft",
    });

    // A reload: new module instance reading the same storage.
    vi.resetModules();
    ({ useAppStore } = await import("../../src/ui/store"));
    expect(state().drafts).toEqual({ "conv-1": "half typed request", new: "new chat draft" });
  });

  it("remembers the unsent new chat as a destination and restores the last conversation", async () => {
    await connect();
    state().openChat("conv-1");
    expect(storage.get("oss-ui.lastChat.agent-2")).toBe("conv-1");
    state().openChat(null);
    expect(storage.get("oss-ui.lastChat.agent-2")).toBe("new");

    // Restart while on the unsent new chat: stays there instead of jumping back.
    vi.resetModules();
    ({ useAppStore } = await import("../../src/ui/store"));
    await connect();
    expect(state().activeId).toBeNull();

    state().openChat("conv-1");
    vi.resetModules();
    ({ useAppStore } = await import("../../src/ui/store"));
    await connect();
    expect(state().activeId).toBe("conv-1");
  });

  it("does not reopen an archived last conversation after a relaunch", async () => {
    await connect();
    state().openChat("conv-1");
    expect(storage.get("oss-ui.lastChat.agent-2")).toBe("conv-1");
    bridge.listConversations.mockResolvedValue([{ ...conversation("conv-1"), archived: true }]);
    vi.resetModules();
    ({ useAppStore } = await import("../../src/ui/store"));
    await connect();
    expect(state().activeId).toBeNull();
    expect(storage.get("oss-ui.lastChat.agent-2")).toBe("new");
  });

  it("does not open a phone chat while the user is drafting in another chat", async () => {
    await connect();
    state().openChat(null);
    state().setDraft("still writing this");
    state().handleEvent({ type: "portal.open", conversationId: "conv-1" });
    await flush();
    await flush();
    expect(state().activeId).toBeNull();
  });
});

describe("connection", () => {
  it("loads agents when the backend becomes ready and selects the remembered one", async () => {
    await connect();
    expect(state().agents).toEqual(agents);
    expect(state().agentId).toBe("agent-2");
    expect(state().conversations.map((item) => item.id)).toEqual(["conv-1"]);
  });

  it("falls back to the first agent when the remembered one is gone", async () => {
    bridge.getSettings.mockResolvedValue({ ...settings, agentId: "deleted" });
    await connect();
    expect(state().agentId).toBe("agent-1");
  });

  it("clears agents and chats when the connection is lost", async () => {
    await connect();
    state().handleEvent({
      type: "connection",
      state: { status: "error", backend: "local", error: "gone" },
    });
    expect(state().agents).toEqual([]);
    expect(state().agentId).toBeNull();
    expect(state().conversations).toEqual([]);
    expect(state().notices.at(-1)).toMatchObject({ message: expect.stringContaining("connection"), kind: "error" });
  });

  it("loads providers only when the server keeps its own keys", async () => {
    await connect();
    expect(bridge.listProviders).not.toHaveBeenCalled();

    state().handleEvent({ type: "connection", state: { status: "connecting", backend: "local" } });
    state().handleEvent({
      type: "connection",
      state: { status: "ready", backend: "local", detail: "This computer", providers: true },
    });
    await flush();
    expect(bridge.listProviders).toHaveBeenCalledOnce();
  });
});

describe("models", () => {
  beforeEach(connect);

  it("refreshes on demand and keeps the previous list when the backend is down", async () => {
    const model: ModelOption = { id: "m1", handle: "provider/one", label: "One" };
    bridge.listModels.mockResolvedValue([model]);
    await state().refreshModels();
    expect(state().models).toEqual([model]);

    bridge.listModels.mockRejectedValue(new Error("provider down"));
    await state().refreshModels();
    expect(state().models).toEqual([model]);
  });

  it("sends a local model under the provider spelling the catalog uses", async () => {
    bridge.sendMessage.mockResolvedValue(conversation("conv-1"));
    // The app's own model list spells the provider "llama-cpp"; the harness
    // catalog spells it "llama.cpp", and a handle it does not know fails the
    // send with "Unknown model". The send rediscovers first (a local model can
    // appear while the app runs), so the bridge is what supplies the catalog.
    bridge.listModels.mockResolvedValue([{ id: "Qwen4", handle: "llama.cpp/Qwen4", label: "Qwen4" }]);
    useAppStore.setState({
      activeId: "conv-1",
      conversations: [conversation("conv-1", { model: "llama-cpp" })],
      models: [{ id: "Qwen4", handle: "llama.cpp/Qwen4", label: "Qwen4" }],
    });

    state().setModel("llama-cpp/Qwen4");
    await state().send("hi");

    expect(bridge.sendMessage.mock.lastCall?.[0]).toMatchObject({ model: "llama.cpp/Qwen4" });
  });

  it("sends a served model under a provider prefix instead of its bare id", async () => {
    bridge.sendMessage.mockResolvedValue(conversation("conv-1"));
    useAppStore.setState({
      activeId: "conv-1",
      conversations: [conversation("conv-1")],
      // llama-server serves under a bare id; the harness cannot resolve that.
      models: [],
    });

    state().setModel("Qwen4-35B-A3B-IQ2_XXS");
    await state().send("hi");

    expect(bridge.sendMessage.mock.lastCall?.[0]).toMatchObject({ model: "llama.cpp/Qwen4-35B-A3B-IQ2_XXS" });
  });

  it("unloads local models when switching to an API model", async () => {
    bridge.unloadLocalModels.mockResolvedValue({
      ok: true,
      unloaded: ["qwen4-q4"],
      strataStopped: true,
    });
    useAppStore.setState({
      activeId: "conv-1",
      agentId: "agent-2",
      conversations: [conversation("conv-1")],
      models: [{ id: "openrouter/moonshotai/kimi-k2.6", handle: "openrouter/moonshotai/kimi-k2.6", label: "Kimi" }],
      chats: {},
    });

    state().setModel("openrouter/moonshotai/kimi-k2.6");
    await vi.waitFor(() => expect(bridge.unloadLocalModels).toHaveBeenCalled());
    expect(state().modelOverrides["conv-1"]).toBe("openrouter/moonshotai/kimi-k2.6");
    expect(state().notices.some((notice) => notice.message === "Local model unloaded")).toBe(true);
  });

  it("passes the force flag through to the backend", async () => {
    await state().refreshModels(true);
    expect(bridge.listModels).toHaveBeenCalledWith(true);
    await state().refreshModels();
    expect(bridge.listModels).toHaveBeenLastCalledWith(false);
  });
});

describe("turn events", () => {
  it("builds a chat from streamed rows", () => {
    const { handleEvent } = state();
    handleEvent({ type: "turn.started", conversationId: "c" });
    handleEvent({ type: "turn.rows", conversationId: "c", rows: [assistant("a1", "He")] });
    handleEvent({ type: "turn.rows", conversationId: "c", rows: [assistant("a1", "Hello")] });
    handleEvent({ type: "turn.activity", conversationId: "c", activity: "Responding" });

    expect(state().chats.c).toMatchObject({
      running: true,
      activity: "Responding",
      rows: [assistant("a1", "Hello")],
    });
  });

  it("drops the rows of an abandoned attempt when a turn retries", () => {
    const { handleEvent } = state();
    handleEvent({ type: "turn.rows", conversationId: "c", rows: [assistant("a1", "x"), assistant("a2", "y")] });
    handleEvent({ type: "turn.rows.removed", conversationId: "c", keys: ["a2"] });
    expect(state().chats.c?.rows).toEqual([assistant("a1", "x")]);
  });

  it("shows a compaction as its own row and keeps it after the turn", () => {
    const { handleEvent } = state();
    const compacted = {
      kind: "compaction" as const,
      key: "c1",
      summary: "Earlier messages, summarized.",
      stats: { contextTokensBefore: 117_294, contextTokensAfter: 76_924, contextWindow: 128_000 },
    };
    handleEvent({ type: "turn.started", conversationId: "c" });
    handleEvent({ type: "turn.rows", conversationId: "c", rows: [assistant("a1", "x"), compacted] });
    handleEvent({ type: "turn.finished", conversationId: "c" });

    expect(state().chats.c?.rows).toEqual([assistant("a1", "x"), compacted]);
  });

  it("settles the chat when the turn finishes, keeping any error", () => {
    const { handleEvent } = state();
    handleEvent({ type: "turn.started", conversationId: "c" });
    handleEvent({
      type: "approval.requested",
      conversationId: "c",
      request: { requestId: "r1", toolCallId: null, toolName: "Bash", input: {}, suggestions: [] },
    });
    handleEvent({ type: "turn.finished", conversationId: "c", error: "No credit" });

    expect(state().chats.c).toMatchObject({
      running: false,
      activity: null,
      approvals: [],
      error: "No credit",
    });
  });

  it("announces a turn that finishes in another chat, since nothing else shows it", () => {
    useAppStore.setState({
      activeId: "conv-1",
      conversations: [conversation("conv-1"), conversation("conv-2", { title: "Trailer quote" })],
    });
    const { handleEvent } = state();
    handleEvent({ type: "turn.finished", conversationId: "conv-2" });

    expect(state().notices.at(-1)).toMatchObject({ message: "A background turn finished", detail: "Trailer quote" });
  });

  it("stays quiet when the turn that finished is the one on screen", () => {
    useAppStore.setState({ activeId: "conv-1" });
    const { handleEvent } = state();
    handleEvent({ type: "turn.finished", conversationId: "conv-1" });

    expect(state().notices).toHaveLength(0);
  });

  it("tracks approval requests without duplicating a repeated one", () => {
    const { handleEvent } = state();
    const request = { requestId: "r1", toolCallId: null, toolName: "Bash", input: {}, suggestions: [] };
    handleEvent({ type: "approval.requested", conversationId: "c", request });
    handleEvent({ type: "approval.requested", conversationId: "c", request });
    expect(state().chats.c?.approvals).toHaveLength(1);

    handleEvent({ type: "approval.resolved", conversationId: "c", requestId: "r1" });
    expect(state().chats.c?.approvals).toEqual([]);
  });

  it("ignores conversation updates that belong to another agent", async () => {
    await connect();
    state().handleEvent({
      type: "conversation.updated",
      conversation: conversation("other", { agentId: "agent-1" }),
    });
    expect(state().conversations.map((item) => item.id)).toEqual(["conv-1"]);
  });
});

describe("sending", () => {
  beforeEach(connect);

  it("starts a new chat, showing the message before the conversation exists", async () => {
    let finish!: (value: ConversationSummary) => void;
    bridge.sendMessage.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    state().setDraft("build it");

    const sending = state().send("build it");
    expect(state().pendingFirstMessage).toMatchObject({ kind: "user", text: "build it" });
    expect(state().drafts.new).toBeUndefined();
    expect(bridge.sendMessage).toHaveBeenCalledWith({
      agentId: "agent-2",
      conversationId: null,
      // The agent gets the message plus the reply-style guidance; the bubble
      // keeps the user's own words (checked above).
      text: withStyle("build it"),
      otid: "otid-1",
      cwd: "/recent",
      searchMode: "off",
    });

    // The turn can start streaming before the request that created it returns.
    state().handleEvent({ type: "turn.started", conversationId: "new-conv" });
    state().handleEvent({ type: "turn.rows", conversationId: "new-conv", rows: [assistant("a1", "On it")] });
    finish(conversation("new-conv", { updatedAt: 5 }));
    await sending;

    expect(state().activeId).toBe("new-conv");
    expect(state().pendingFirstMessage).toBeNull();
    expect(state().chats["new-conv"]?.rows.map((row) => row.kind)).toEqual(["user", "assistant"]);
    expect(state().chats["new-conv"]?.running).toBe(true);
    expect(state().conversations[0]?.id).toBe("new-conv");
  });

  it("adds the message to an open chat right away", async () => {
    bridge.sendMessage.mockResolvedValue(conversation("conv-1"));
    useAppStore.setState({ activeId: "conv-1" });

    await state().send("  next step  ");
    expect(state().chats["conv-1"]).toMatchObject({ running: true, error: null });
    expect(state().chats["conv-1"]?.rows).toEqual([
      { kind: "user", key: "user:otid:otid-1", text: "next step", otid: "otid-1", at: expect.any(Number) },
    ]);
  });

  it("puts the message back in the composer when sending fails", async () => {
    bridge.sendMessage.mockRejectedValue(new Error("Runtime stopped"));
    useAppStore.setState({ activeId: "conv-1" });

    await state().send("try this");
    expect(state().drafts["conv-1"]).toBe("try this");
    expect(state().notices.at(-1)).toMatchObject({ message: "Runtime stopped", kind: "error" });
    expect(state().chats["conv-1"]).toMatchObject({ running: false, rows: [] });
  });

  it("sends a mid-turn message while the chat is working, but ignores blank text", async () => {
    bridge.sendMessage.mockResolvedValue(conversation("conv-1"));
    useAppStore.setState({ activeId: "conv-1" });
    state().handleEvent({ type: "turn.started", conversationId: "conv-1" });
    await state().send("again");
    await state().send("   ");
    expect(bridge.sendMessage).toHaveBeenCalledTimes(1);
    expect(bridge.sendMessage.mock.calls[0]?.[0]).toMatchObject({
      conversationId: "conv-1",
      text: expect.stringContaining("again"),
    });
    expect(state().chats["conv-1"]?.rows).toHaveLength(1);
  });

  it("keeps dropped media per chat, copied into the app's data first", async () => {
    const media = { path: "C:/data/media/1-notes.txt", name: "notes.txt", addedAt: 1 };
    bridge.addConversationMedia.mockReturnValue([media]);

    await state().addMedia("conv-1", "C:/Users/PC/notes.txt");
    expect(bridge.importMedia).toHaveBeenCalledWith("C:/Users/PC/notes.txt");
    expect(bridge.addConversationMedia).toHaveBeenCalledWith("conv-1", media.path);
    expect(state().media["conv-1"]).toEqual([media]);
    // Nothing leaks into another chat.
    expect(state().media["conv-2"]).toBeUndefined();
  });

  it("does not list a file it could not copy", async () => {
    bridge.importMedia.mockReturnValue({ ok: false, error: "gone" });

    await state().addMedia("conv-1", "C:/missing.txt");
    expect(bridge.addConversationMedia).not.toHaveBeenCalled();
    expect(state().media["conv-1"]).toBeUndefined();
    expect(state().notices.at(-1)).toMatchObject({ message: "gone", kind: "error" });
  });

  it("closes the pane when the file it shows is removed", async () => {
    const media = { path: "C:/data/media/a.txt", name: "a.txt", addedAt: 1 };
    useAppStore.setState({ rightPane: { path: media.path, text: "hi" } });
    bridge.removeConversationMedia.mockReturnValue([]);

    await state().removeMedia("conv-1", media.path);
    expect(state().rightPane).toBeNull();
  });

  it("sends a model only when the user picked a different one for the chat", async () => {
    bridge.sendMessage.mockResolvedValue(conversation("conv-1"));
    useAppStore.setState({
      activeId: "conv-1",
      conversations: [conversation("conv-1", { model: "provider/current" })],
    });

    state().setModel("provider/current");
    await state().send("same model");
    expect(bridge.sendMessage.mock.lastCall?.[0]).not.toHaveProperty("model");

    state().handleEvent({ type: "turn.finished", conversationId: "conv-1" });
    state().setModel("provider/other");
    await state().send("new model");
    expect(bridge.sendMessage.mock.lastCall?.[0]).toMatchObject({ model: "provider/other" });
    expect(state().modelOverrides["conv-1"]).toBeUndefined();
  });

  it("sends a picked preset as a harness block, keeping it out of the bubble", async () => {
    bridge.sendMessage.mockResolvedValue(conversation("conv-1"));
    useAppStore.setState({
      activeId: "conv-1",
      settings: {
        ...settings,
        presets: [{ name: "Critic", systemPrompt: "Argue against it." }],
      },
    });

    state().togglePreset("conv-1", "Critic");
    await state().send("rate this");

    // The bubble is the user's words only...
    expect(state().chats["conv-1"]?.rows[0]).toMatchObject({ kind: "user", text: "rate this" });
    // ...while the agent gets the preset inside a marked block, after the style.
    const sent = bridge.sendMessage.mock.lastCall?.[0] as { text: string };
    expect(sent.text.startsWith(withStyle("rate this"))).toBe(true);
    expect(sent.text).toContain("<harness-preset>");
    expect(sent.text).toContain("## Critic\nArgue against it.");
    expect(sent.text).toContain("</harness-preset>");
  });

  it("keeps presets per chat, and carries the unsent chat's into its conversation", async () => {
    bridge.sendMessage.mockResolvedValue(conversation("new-conv"));

    state().togglePreset("new", "Critic");
    expect(state().activePresets.new).toEqual(["Critic"]);
    // Nothing leaks into another chat.
    expect(state().activePresets["conv-1"]).toBeUndefined();

    await state().send("build it");
    // Once the conversation exists the chips follow it in, so they stay visible.
    expect(state().activePresets.new).toBeUndefined();
    expect(state().activePresets["new-conv"]).toEqual(["Critic"]);

    // Toggling the same name again turns it off, and an empty set is dropped.
    state().togglePreset("new-conv", "Critic");
    expect(state().activePresets["new-conv"]).toBeUndefined();
  });

  it("does not repeat the built-in presets after they were deleted", async () => {
    // Like the real bridge: a settings write returns the settings as saved and
    // marks the preset list as initialized in settings.json.
    bridge.updateSettings.mockImplementation(async (update: SettingsUpdate) => ({
      ...settings,
      ...update,
      presetsSeeded: update.presets !== undefined ? true : settings.presetsSeeded,
    }));
    const seeded = await state().seedPresets(settings);
    expect(seeded.presets?.length).toBeGreaterThan(0);
    expect(seeded.presetsSeeded).toBe(true);
    expect(bridge.updateSettings).toHaveBeenCalledWith({ presets: seeded.presets });

    // The persisted seed flag means an empty list is a deliberate choice, not a
    // fresh install (even if localStorage's old marker was lost).
    bridge.updateSettings.mockClear();
    await state().seedPresets({ ...seeded, presets: [], presetsSeeded: true });
    expect(bridge.updateSettings).not.toHaveBeenCalled();
  });
});

describe("selectors", () => {
  beforeEach(connect);

  it("picks a chat's folder: composer choice, then the chat's own, then recent, then home", () => {
    useAppStore.setState({ conversations: [conversation("conv-1", { cwd: "/chat" })] });
    expect(selectCwd(state(), "new")).toBe("/recent");
    expect(selectCwd(state(), "conv-1")).toBe("/chat");

    useAppStore.setState({ activeId: "conv-1" });
    state().setCwd("/picked");
    expect(selectCwd(state(), "conv-1")).toBe("/picked");

    useAppStore.setState({ settings: { ...settings, recentCwds: [] } });
    expect(selectCwd(state(), "new")).toBe("/home");
  });

  it("picks a chat's model: composer choice, then the chat's own, then the agent's default", () => {
    expect(selectModel(state(), "new")).toBe("provider/two");
    useAppStore.setState({ conversations: [conversation("conv-1", { model: "provider/chat" })] });
    expect(selectModel(state(), "conv-1")).toBe("provider/chat");
  });
});

describe("agents", () => {
  beforeEach(connect);

  it("clears only the new chat model override when switching agents", async () => {
    useAppStore.setState({ modelOverrides: { "conv-1": "provider/chat" } });
    state().setModel("provider/manual");
    expect(selectModel(state(), "new")).toBe("provider/manual");

    await state().selectAgent("agent-1");

    expect(selectModel(state(), "new")).toBe("provider/one");
    expect(selectModel(state(), "conv-1")).toBe("provider/chat");
  });

  it("moves to another agent after the selected one is deleted", async () => {
    bridge.listAgents.mockResolvedValue([agents[0]!]);
    bridge.getSettings.mockResolvedValue({ ...settings, agentId: null });
    useAppStore.setState({ agentSettingsOpen: true });

    await state().deleteAgent();
    expect(bridge.deleteAgent).toHaveBeenCalledWith("agent-2");
    expect(state().agentSettingsOpen).toBe(false);
    expect(state().agentId).toBe("agent-1");
  });

  it("shows the empty state when the last agent is deleted", async () => {
    bridge.listAgents.mockResolvedValue([]);
    useAppStore.setState({ activeId: "conv-1", view: "memory" });

    await state().deleteAgent();
    expect(state()).toMatchObject({ agentId: null, activeId: null, view: "chat", conversations: [] });
  });

  it("replaces the agent in the list after an update", async () => {
    bridge.updateAgent.mockResolvedValue({ ...agents[1]!, name: "Renamed" });
    await state().updateAgent({ name: "Renamed" });
    expect(bridge.updateAgent).toHaveBeenCalledWith("agent-2", { name: "Renamed" });
    expect(state().agents.find((agent) => agent.id === "agent-2")?.name).toBe("Renamed");
  });
});

describe("notes", () => {
  it("toggles the panel per chat and remembers the pin", async () => {
    await state().toggleNotes("conv-1");
    expect(state().notesOpen["conv-1"]).toBe(true);
    expect(bridge.setNotesPinned).toHaveBeenCalledWith("conv-1", true);

    await state().toggleNotes("conv-1");
    expect(state().notesOpen["conv-1"]).toBe(false);
    expect(bridge.setNotesPinned).toHaveBeenLastCalledWith("conv-1", false);
  });

  it("reads a chat's notes once, on first open", async () => {
    bridge.getNotes.mockResolvedValue("trailer: 2 inch tube, $40/hr");
    await state().toggleNotes("conv-1");
    await state().toggleNotes("conv-1");
    await state().toggleNotes("conv-1");
    expect(bridge.getNotes).toHaveBeenCalledTimes(1);
    expect(state().notes["conv-1"]).toBe("trailer: 2 inch tube, $40/hr");
  });

  it("keeps notes separate between chats", async () => {
    bridge.getNotes.mockImplementation(async (conversationId) =>
      conversationId === "conv-1" ? "first chat" : "second chat",
    );
    await state().loadNotes("conv-1");
    await state().loadNotes("conv-2");
    expect(state().notes).toMatchObject({ "conv-1": "first chat", "conv-2": "second chat" });
  });

  it("saves notes to disk and reports a write failure", async () => {
    await state().saveNotes("conv-1", "decision: keep the weld cap");
    expect(bridge.setNotes).toHaveBeenCalledWith("conv-1", "decision: keep the weld cap");
    expect(state().notes["conv-1"]).toBe("decision: keep the weld cap");

    bridge.setNotes.mockResolvedValue({ ok: false, error: "disk full" });
    await state().saveNotes("conv-1", "more");
    expect(state().notices.at(-1)).toMatchObject({ kind: "error" });
  });
});
