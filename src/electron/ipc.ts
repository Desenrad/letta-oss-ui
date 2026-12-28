/*
 * Native request table exposed to the renderer as `window.bridge.*`.
 *
 * Each key matches an `AppRequests` method in types.ts; preload.cts forwards
 * the call through IPC and wraps the result in a Promise. This module is the
 * boundary for filesystem, dialogs, memory, models/engines (llama-server,
 * Ollama, Strata), providers, voice, settings and model preloading. If you add
 * a bridge method, update types.ts, preload.cts and the test mock together.
 */
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, shell } from "electron";
import { copyFileSync, mkdirSync, statSync } from "node:fs";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import type { AppEvent, AppRequests } from "./types.js";
import {
  applyPermissionMode,
  archiveConversation,
  unarchiveConversation,
  deleteConversation,
  forkConversation,
  createAgent,
  importAgent,
  listImportableAgents,
  deleteAgent,
  getAgent,
  getConnection,
  listAgents,
  listSubagents,
  deleteSubagent,
  createMemoryMigrationAgent,
  getMemoryMigrationStatus,
  getAgentToolset,
  setAgentToolset,
  getDreamStatus,
  activeTurnCount,
  pauseDream,
  getSupervisorState,
  stopSupervisor,
  resumeSupervisor,
  dismissSupervisor,
  listConversations,
  loadHistory,
  updateConversationContext as updateConversationContextRequest,
  reconnect,
  renameConversation,
  respondApproval,
  sendMessage,
  stopTurn,
  updateAgent,
} from "./libs/runtime.js";
import { noteLocalUserSend } from "./libs/portal-bridge.js";
import { previewLocalFile } from "./libs/filePreview.js";
import {
  deleteMemoryFile,
  listMemory,
  listMemoryHistory,
  readMemoryFile,
  readMemoryFileAt,
  writeMemoryFile,
} from "./libs/memory.js";
import { connectLlamaCppProvider, connectProvider, disconnectProvider, getApiModelCatalog, getApiModelLimits, getApiModelPricing, listModels, listProviders } from "./libs/providers.js";
import { getAppearance, setZoomFactor } from "./libs/appearance.js";
import { detectStrataLoading, ensureStrata, isStrataStarting, probeStrataModels, stopStrata, STRATA_BASE_URL, STRATA_PORT } from "./libs/strata.js";
import { getUsageSummary } from "./libs/usage.js";
import { checkGpuLoadSafety, getPerformanceStatus, setPerformanceMode } from "./libs/performance.js";
import { getHardwareStats } from "./libs/hardware.js";
import {
  benchmarkModel,
  getFitReport,
  getLoadedModels,
  getModelCapabilities,
  pullModel,
  rebuildModelContext,
  warmModel,
  unloadModel,
  loadModel,
  listInstalledModels,
  plannedContextWindow,
  stopAllLlamaServers,
} from "./libs/fit.js";
import { listMemoryLog, memoryCommitDiff } from "./libs/memoryLog.js";
import { configureSearch, findSearxng, probeSearch, researchBrief, searchBrief, webSearch } from "./libs/search.js";
import { researchRead, researchSessions, researchStart, researchSweep } from "./libs/research.js";
import {
  runDream as runDreamRequest,
  compactConversation as compactConversationRequest,
  getReflectionSettings as getReflectionSettingsRequest,
  setReflectionSettings as setReflectionSettingsRequest,
} from "./libs/control.js";
import { getCookbook } from "./libs/cookbook.js";
import { getDependencies } from "./libs/deps.js";
import { hubRepoDetail, pullHubFile, searchHub } from "./libs/hub.js";
import { getNotes, getNotesPins, setNotes, setNotesPinned } from "./libs/notes.js";
import { setReasoningEffort } from "./libs/runtime.js";
import { getVoiceSettings, setVoiceSettings, stopVoice, testVoice, voiceSpeak, voiceTranscribe } from "./libs/voice.js";
import { getPhoneLinkInfo } from "./libs/phone.js";
import { approveRemoteRequest, archiveRemoteBlock, denyRemoteRequest, getRemoteState, revokeRemoteDevice, unblockRemoteConnection } from "./libs/remote.js";
import {
  addConversationMedia,
  getConversationMedia,
  getSearchConfig,
  getSettings,
  setPortalSearchMode,
  removeConversationMedia,
  updateSettings,
} from "./libs/settings.js";
import { describeError } from "./libs/transcript.js";
import { validateEventFrame } from "./util.js";

type Handlers = {
  [K in keyof AppRequests]: (
    ...args: Parameters<AppRequests[K]>
  ) => ReturnType<AppRequests[K]> | Promise<ReturnType<AppRequests[K]>>;
};

export function broadcast(event: AppEvent): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send("app:event", event);
  }
}

const handlers: Handlers = {
  getSettings,
  setPortalSearchMode,
  getPerformanceStatus,
  getPhoneLinkInfo,
  setPortalContext: (input) => {
    try {
      writeFileSync(join(app.getPath("userData"), "portal-context.json"), JSON.stringify(input), "utf8");
      return { ok: true };
    } catch {
      return { ok: false };
    }
  },
  getRemoteState,
  approveRemoteRequest,
  denyRemoteRequest,
  revokeRemoteDevice,
  unblockRemoteConnection,
  archiveRemoteBlock,
  updateSettings: (update) => {
    const { connectionChanged } = updateSettings(update);
    if (update.performanceMode) setPerformanceMode(update.performanceMode);
    if (update.permissionMode) applyPermissionMode();
    // The renderer follows the reconnect through `connection` events.
    if (connectionChanged) void reconnect();
    return getSettings();
  },
  getConnection,
  reconnect,
  listAgents,
  listSubagents,
  deleteSubagent,
  createMemoryMigrationAgent,
  getMemoryMigrationStatus,
  getAgentToolset,
  setAgentToolset,
  getDreamStatus,
  createAgent,
  importAgent,
  listImportableAgents,
  getAgent,
  updateAgent,
  deleteAgent,
  listModels,
  getApiModelCatalog,
  getApiModelLimits,
  getApiModelPricing,
  listProviders,
  connectProvider,
  disconnectProvider,
  listMemory,
  readMemoryFile,
  writeMemoryFile,
  deleteMemoryFile,
  listMemoryHistory,
  listMemoryLog,
  memoryCommitDiff,
  readMemoryFileAt,
  voiceTranscribe,
  voiceSpeak,
  getVoiceSettings,
  setVoiceSettings,
  stopVoice,
  testVoice,
  listConversations,
  loadHistory,
  previewFile: (path) => previewLocalFile(path),
  // The phone portal (LettaRemote) reads this file so a chat pinned here is
  // pinned at the top of its conversation switcher too.
  savePinnedChats: (pinned) => {
    const clean = Array.isArray(pinned) ? pinned.filter((id): id is string => typeof id === "string") : [];
    try {
      writeFileSync(join(app.getPath("userData"), "pinned-chats.json"), JSON.stringify({ pinned: clean }, null, 1));
    } catch {
      // Mirroring is a convenience for the portal; never fail the renderer on it.
    }
  },
  renameConversation,
  archiveConversation,
  unarchiveConversation,
  deleteConversation,
  forkConversation,
  sendMessage: async (input) => {
    const summary = await sendMessage(input);
    // Phone watchers get the desktop-sent message bubble right away.
    noteLocalUserSend({ conversationId: summary.id, text: input.text, otid: input.otid });
    return summary;
  },
  stopTurn,
  respondApproval,
  selectDirectory: async () => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    const result = await dialog.showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  },
  openPath: async (target: string) => {
    try {
      let value = String(target || "").trim().replace(/^["']|["']$/g, "");
      if (/^file:\/\//i.test(value)) {
        value = decodeURIComponent(value.replace(/^file:\/\/\/?/i, ""));
        if (/^\/[A-Za-z]:/.test(value)) value = value.slice(1);
      }
      if (value === "~" || value.startsWith("~/") || value.startsWith("~\\")) {
        value = join(homedir(), value.slice(1));
      }
      if (!value || !isAbsolute(value)) {
        return { ok: false, error: "Only absolute local file or folder paths can be opened." };
      }
      const info = statSync(value);
      if (info.isDirectory()) {
        const error = await shell.openPath(value);
        return error ? { ok: false, error } : { ok: true };
      }
      shell.showItemInFolder(value);
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "The file or folder does not exist.",
      };
    }
  },
  getAppearance,
  cleanRestart: () => {
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
    }, 150);
    return { ok: true };
  },
  setZoomFactor,
  getFitReport,
  getHardwareStats,
  getLoadedModels,
  getModelCapabilities,
  benchmarkModel,
  rebuildModelContext,
  warmModel,
  unloadModel,
  loadModel: async (handle: string, contextWindow: number | null = null) => {
    const result = await loadModel(handle, contextWindow);
    if (result.ok) {
      try {
        const loaded = await getLoadedModels();
        const served = loaded.models.find(
          (item) => item.name === result.model || item.name === handle || item.file === handle.split(/[\\/]/).pop(),
        );
        await connectLlamaCppProvider(served?.port);
        broadcast({ type: "models.changed" });
      } catch {
        // loading succeeded; a provider connect retry happens on the next send
      }
    }
    return result;
  },
  plannedContextWindow,
  webSearch,
  searchBrief,
  // The probe reads the provider config at call time: without this it runs
  // against the empty startup config and reports every provider as unconfigured
  // (searxng "no SearXNG URL set") even when a URL is saved.
  probeSearch: async (query?: string, ids?: string[]) => {
    configureSearch(getSearchConfig());
    return probeSearch(query, ids);
  },
  findSearxng,
  researchBrief,
  setReasoningEffort,
  saveMapSettings: async (payload: Record<string, unknown>): Promise<boolean> => {
    try {
      const target = join(app.getPath("userData"), "map-settings.json");
      writeFileSync(target, JSON.stringify(payload ?? {}, null, 2), "utf8");
      return true;
    } catch {
      return false;
    }
  },
  applyReasoningLevel: async (): Promise<{ ok: boolean; detail?: string; error?: string }> => {
    const settings = getSettings();
    const level = settings.reasoningLevel || "default";
    try {
      const gpuCheck = await checkGpuLoadSafety();
      if (!gpuCheck.ok) return { ok: false, error: gpuCheck.reason ?? "GPU is not available for loading a model" };
      if (settings.localEngine === "strata" || settings.lastModel?.startsWith("openai-compatible/")) {
        await stopStrata();
        const result = await ensureStrata();
        if (!result.ok || !result.model) {
          return { ok: false, error: result.error ?? `Strata did not restart on :${STRATA_PORT}` };
        }
        await connectProvider({ providerId: "openai-compatible", fields: { baseUrl: STRATA_BASE_URL } });
        return { ok: true, detail: `Strata restarted with thinking ${level}` };
      }
      const handle = settings.lastModel;
      if (!handle?.startsWith("llama.cpp/")) {
        return { ok: true, detail: `Thinking ${level} saved; no local llama.cpp model needs reloading` };
      }
      await unloadModel(handle);
      const loaded = await loadModel(handle, settings.contextWindowLimit);
      if (!loaded.ok) return { ok: false, error: loaded.detail ?? `Could not reload ${handle}` };
      try {
        const report = await getLoadedModels();
        const served = report.models.find((item) => item.name === loaded.model);
        await connectLlamaCppProvider(served?.port);
        broadcast({ type: "models.changed" });
      } catch {
        // best effort
      }
      return { ok: true, detail: `Reloaded ${loaded.model} with thinking ${level}` };
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
  },
  applyContextWindow: async (): Promise<{ ok: boolean; detail?: string; error?: string }> => {
    const settings = getSettings();
    const limit = settings.contextWindowLimit;
    try {
      const gpuCheck = await checkGpuLoadSafety();
      if (!gpuCheck.ok) return { ok: false, error: gpuCheck.reason ?? "GPU is not available for loading a model" };
      if (settings.localEngine === "strata" || settings.lastModel?.startsWith("openai-compatible/")) {
        await stopStrata();
        const result = await ensureStrata();
        if (!result.ok || !result.model) {
          return { ok: false, error: result.error ?? `Strata did not restart on :${STRATA_PORT}` };
        }
        await connectProvider({ providerId: "openai-compatible", fields: { baseUrl: STRATA_BASE_URL } });
        broadcast({ type: "models.changed" });
        return {
          ok: true,
          detail: limit ? `Strata restarted with ${Math.round(limit / 1024)}k context` : "Strata restarted with automatic context",
        };
      }
      const handle = settings.lastModel;
      if (!handle?.startsWith("llama.cpp/")) {
        return { ok: true, detail: limit ? `Context saved as ${Math.round(limit / 1024)}k; no local llama.cpp model needs reloading` : "Context saved as automatic fit" };
      }
      await unloadModel(handle);
      const loaded = await loadModel(handle, limit);
      if (!loaded.ok) return { ok: false, error: loaded.detail ?? `Could not reload ${handle}` };
      try {
        const report = await getLoadedModels();
        const served = report.models.find((item) => item.name === loaded.model);
        await connectLlamaCppProvider(served?.port);
        broadcast({ type: "models.changed" });
      } catch {
        // best effort
      }
      return { ok: true, detail: `Reloaded ${loaded.model} with ${limit ? `${Math.round(limit / 1024)}k context` : "automatic context"}` };
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
  },
  compactConversation: async (conversationId: string): Promise<{ ok: boolean; error?: string }> =>
    compactConversationRequest(conversationId),
  runDream: async (agentId: string, conversationId: string, args?: string) => {
    if (activeTurnCount() > 0) {
      return { ok: false, error: "A chat turn is still running. Dream can start after it ends." };
    }
    return runDreamRequest(agentId, conversationId, args);
  },
  pauseDream: async (agentId: string) => pauseDream(agentId),
  getSupervisorState: async (conversationId: string) => getSupervisorState(conversationId),
  stopSupervisor: async (conversationId: string) => stopSupervisor(conversationId),
  resumeSupervisor: async (conversationId: string) => resumeSupervisor(conversationId),
  dismissSupervisor: async (conversationId: string) => dismissSupervisor(conversationId),
  updateConversationContext: async (
    conversationId: string,
    contextWindowLimit: number,
    maxTokens?: number,
  ): Promise<{ ok: boolean; error?: string }> =>
    updateConversationContextRequest(conversationId, contextWindowLimit, maxTokens),
  getReflectionSettings: async (agentId: string, conversationId: string) =>
    getReflectionSettingsRequest(agentId, conversationId),
  setReflectionSettings: async (
    agentId: string,
    conversationId: string,
    settings: {
      trigger: "off" | "step-count" | "compaction-event";
      step_count: number;
      merge: "auto" | "explicit";
      merge_instructions: string;
    },
  ) => {
    const result = await setReflectionSettingsRequest(agentId, conversationId, settings);
    return result.ok ? { ok: true } : { ok: false, error: result.error };
  },
  researchStart,
  researchSweep,
  researchRead,
  researchSessions,
  getCookbook,
  getDependencies,
  pullModel,
  searchHub,
  hubRepoDetail,
  pullHubFile,
  pickFiles: async (): Promise<string[]> => {
    const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (!window) return [];
    const result = await dialog.showOpenDialog(window, {
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "Text and code", extensions: ["af", "png", "jpg", "jpeg", "webp", "gif", "bmp", "ico", "md", "txt", "json", "csv", "log", "jsonl", "yml", "yaml", "ps1", "ts", "tsx", "js", "py", "html", "css"] },
        { name: "All files", extensions: ["*"] },
      ],
    });
    return result.canceled ? [] : result.filePaths;
  },
  readTextFile: (path: string): { ok: boolean; text: string; error?: string } => {
    try {
      return { ok: true, text: readFileSync(path, "utf8") };
    } catch (error) {
      return { ok: false, text: "", error: describeError(error) };
    }
  },
  writeTextFile: (path: string, text: string): { ok: boolean; error?: string } => {
    try {
      writeFileSync(path, text);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
  },
  // Media is copied into the app's data directory: a file on a network share or
  // in a temp folder would leave a dead entry in the list once it moved.
  unloadLocalModels: async (): Promise<{ ok: boolean; unloaded: string[]; strataStopped: boolean; error?: string }> => {
    const unloaded: string[] = [];
    let error: string | undefined;
    try {
      const loaded = await getLoadedModels();
      for (const model of loaded.models) {
        const result = await unloadModel(model.name).catch(() => ({ ok: false, model: model.name }));
        if (result.ok) unloaded.push(model.name);
      }
      await stopAllLlamaServers();
      let strataStopped = false;
      try {
        const serving = await probeStrataModels();
        if (serving.length > 0) strataStopped = Boolean(await stopStrata());
      } catch {
        // Strata not running
      }
      return { ok: !error, unloaded, strataStopped, ...(error ? { error } : {}) };
    } catch (cause) {
      return {
        ok: false,
        unloaded,
        strataStopped: false,
        error: cause instanceof Error ? cause.message : String(cause),
      };
    }
  },
  unloadStrata: async (): Promise<{ ok: boolean; error?: string }> => {
    try {
      const stopped = await stopStrata();
      const stillServing = await probeStrataModels();
      if (!stopped || stillServing.length > 0) {
        return { ok: false, error: `Strata is still serving on :${STRATA_PORT}. Wait a moment and try again.` };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
  },
  getStrataStatus: async (): Promise<{ ok: boolean; running: boolean; loading?: boolean; url: string; models: string[]; error?: string }> => {
    const url = "http://127.0.0.1:8091";
    try {
      const response = await fetch(`${url}/v1/models`, { signal: AbortSignal.timeout(2500) });
      if (!response.ok) {
        return { ok: false, running: false, loading: await detectStrataLoading(), url, models: [], error: `HTTP ${response.status}` };
      }
      const body = (await response.json()) as { data?: Array<{ id?: string }> };
      const models = (body.data ?? []).map((entry) => String(entry.id ?? "")).filter(Boolean);
      return { ok: true, running: true, loading: false, url, models };
    } catch (error) {
      const loading = isStrataStarting() || (await detectStrataLoading());
      return { ok: false, running: false, loading, url, models: [], error: describeError(error) };
    }
  },
  connectStrata: async (): Promise<{ ok: boolean; handle?: string; model?: string; error?: string }> => {
    try {
      // One-click toggle: bring the tuned Qwen4 Strata preset up on :8091 and
      // point the harness at it through the openai-compatible provider.
      const result = await ensureStrata();
      if (!result.ok || !result.model) {
        return { ok: false, error: result.error ?? `Strata did not answer on ${STRATA_BASE_URL}` };
      }
      await connectProvider({ providerId: "openai-compatible", fields: { baseUrl: STRATA_BASE_URL } });
      return { ok: true, model: result.model, handle: `openai-compatible/${result.model}` };
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
  },
  switchLocalEngine: async (input: { engine: "llama" | "strata" }): Promise<{ ok: boolean; engine: "llama" | "strata"; handle?: string; model?: string; detail?: string; error?: string }> => {
    const engine = input?.engine === "strata" ? "strata" : "llama";
    const settings = getSettings();
    try {
      const gpuCheck = await checkGpuLoadSafety();
      if (!gpuCheck.ok) return { ok: false, engine, error: gpuCheck.reason ?? "GPU is not available for loading a model" };
      if (engine === "strata") {
        await stopAllLlamaServers();
        const result = await ensureStrata();
        if (!result.ok || !result.model) {
          return { ok: false, engine, error: result.error ?? `Strata did not answer on :${STRATA_PORT}` };
        }
        await connectProvider({ providerId: "openai-compatible", fields: { baseUrl: STRATA_BASE_URL } });
        updateSettings({
          localEngine: "strata",
          ...(settings.lastModel?.startsWith("llama.cpp/") ? { lastLlamaModel: settings.lastModel } : {}),
        });
        return { ok: true, engine, handle: `openai-compatible/${result.model}`, model: result.model, detail: `Strata is ready on :${STRATA_PORT}` };
      }
      await stopStrata();
      const installed = await listInstalledModels();
      const candidate =
        settings.lastLlamaModel ||
        (settings.lastModel?.startsWith("llama.cpp/") ? settings.lastModel : "") ||
        installed.find((entry) => entry.source !== "server" || /qwen4/i.test(entry.name))?.name ||
        installed.find((entry) => !entry.name.startsWith("ollama/"))?.name ||
        "";
      if (!candidate) return { ok: false, engine, error: "No llama.cpp model is available to load" };
      const loaded = await loadModel(candidate, settings.contextWindowLimit);
      if (!loaded.ok) return { ok: false, engine, error: loaded.detail || `Could not load ${candidate}` };
      const handle = loaded.model.startsWith("llama.cpp/") ? loaded.model : `llama.cpp/${loaded.model}`;
      updateSettings({ localEngine: "llama", lastLlamaModel: handle });
      try {
        const report = await getLoadedModels();
        const served = report.models.find((item) => item.name === loaded.model);
        await connectLlamaCppProvider(served?.port);
        broadcast({ type: "models.changed" });
      } catch {
        // best effort
      }
      return { ok: true, engine, handle, model: loaded.model, detail: "llama.cpp is ready on :8099" };
    } catch (error) {
      return { ok: false, engine, error: describeError(error) };
    }
  },
  getWireSettings: (): { ok: boolean; agentId: string; conversationId: string; url: string; error?: string } => {
    const wireDir = process.env.LETTA_WIRE_DIR || join(homedir(), "Documents", "LettaRemote", "wire");
    try {
      const links = JSON.parse(readFileSync(join(wireDir, "links.json"), "utf8")) as Record<string, unknown>;
      const cloud = (links.cloud_chat ?? {}) as Record<string, unknown>;
      const agentId = String(cloud.agent_id ?? "");
      const conversationId = String(cloud.conversation_id ?? "");
      const url = String(cloud.url ?? "");
      return { ok: true, agentId, conversationId, url };
    } catch (error) {
      return { ok: false, agentId: "", conversationId: "", url: "", error: describeError(error) };
    }
  },
  saveWireSettings: (input: { agentId: string; conversationId: string }): { ok: boolean; agentId: string; conversationId: string; url: string; error?: string } => {
    const wireDir = process.env.LETTA_WIRE_DIR || join(homedir(), "Documents", "LettaRemote", "wire");
    const agentId = String(input?.agentId ?? "").trim();
    const conversationId = String(input?.conversationId ?? "").trim();
    if (!agentId || !conversationId) {
      return { ok: false, agentId, conversationId, url: "", error: "Agent ID and chat/conversation ID are both required." };
    }
    const url = `https://chat.letta.com/chat/${encodeURIComponent(agentId)}?conversation=${encodeURIComponent(conversationId)}`;
    const writeJson = (file: string, doc: unknown): void => {
      const target = join(wireDir, file);
      const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmp, JSON.stringify(doc, null, 1), "utf8");
      renameSync(tmp, target);
    };
    try {
      const linksPath = join(wireDir, "links.json");
      const links = JSON.parse(readFileSync(linksPath, "utf8")) as Record<string, unknown>;
      const existing = (links.cloud_chat ?? {}) as Record<string, unknown>;
      links.cloud_chat = {
        ...existing,
        label: String(existing.label || "Dev Cloud chat"),
        url,
        agent_id: agentId,
        conversation_id: conversationId,
      };
      writeJson("links.json", links);
    } catch (error) {
      return { ok: false, agentId, conversationId, url, error: `Could not update links.json: ${describeError(error)}` };
    }
    try {
      const notifyPath = join(wireDir, "notify.json");
      const notify = JSON.parse(readFileSync(notifyPath, "utf8")) as Record<string, unknown>;
      const cloud = (notify.cloud_conversation ?? {}) as Record<string, unknown>;
      notify.cloud_conversation = {
        ...cloud,
        agent_id: agentId,
        conversation_id: conversationId,
        url,
      };
      writeJson("notify.json", notify);
    } catch {
      // notify.json is optional (no watcher configured); links.json is enough for wire.py.
    }
    return { ok: true, agentId, conversationId, url };
  },
  copyText: (text: string): boolean => {
    try {
      clipboard.writeText(String(text));
      return true;
    } catch {
      return false;
    }
  },
  getUsageSummary: (budgetUsd?: number) => getUsageSummary(budgetUsd ?? getSettings().monthlyBudgetUsd ?? 100),
  copyRichText: async (html: string, text: string): Promise<boolean> => {
    try {
      await clipboard.write([
        new ClipboardItem({
          "text/html": String(html),
          "text/plain": String(text),
        }),
      ]);
      return true;
    } catch {
      try {
        await clipboard.writeText(String(text));
        return false;
      } catch {
        return false;
      }
    }
  },
  saveMediaData: (name: string, dataBase64: string): { ok: boolean; path?: string; error?: string } => {
    try {
      const folder = join(app.getPath("userData"), "media");
      mkdirSync(folder, { recursive: true });
      const clean = basename(String(name || "pasted-file")).replace(/[^A-Za-z0-9._ -]+/g, "_").slice(0, 100) || "pasted-file";
      const target = join(folder, `${Date.now()}-${clean}`);
      writeFileSync(target, Buffer.from(String(dataBase64 || ""), "base64"));
      return { ok: true, path: target };
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
  },
  importMedia: (path: string): { ok: boolean; path?: string; error?: string } => {
    try {
      const folder = join(app.getPath("userData"), "media");
      mkdirSync(folder, { recursive: true });
      const target = join(folder, `${Date.now()}-${basename(path)}`);
      copyFileSync(path, target);
      return { ok: true, path: target };
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
  },
  getConversationMedia: (conversationId: string) => getConversationMedia(conversationId),
  addConversationMedia: (conversationId: string, path: string) =>
    addConversationMedia(conversationId, { path, name: basename(path), addedAt: Date.now() }),
  removeConversationMedia: (conversationId: string, path: string) =>
    removeConversationMedia(conversationId, path),
  getNotes: (conversationId: string) => getNotes(conversationId),
  setNotes: (conversationId: string, text: string) => setNotes(conversationId, text),
  getNotesPins: () => getNotesPins(),
  setNotesPinned: (conversationId: string, open: boolean) => setNotesPinned(conversationId, open),
  // An image the model pasted from the web: fetch the bytes once, keep them in
  // the media folder, and hand back the local path so it survives the URL.
  saveImage: async (url: string): Promise<{ ok: boolean; path?: string; error?: string }> => {
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: "not a web URL" };
    try {
      const response = await fetch(url, {
        headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
      const type = response.headers.get("content-type") ?? "";
      const extension = type.includes("png")
        ? ".png"
        : type.includes("webp")
          ? ".webp"
          : type.includes("gif")
            ? ".gif"
            : type.includes("svg")
              ? ".svg"
              : ".jpg";
      const folder = join(app.getPath("userData"), "media");
      mkdirSync(folder, { recursive: true });
      const target = join(folder, `${Date.now()}-image${extension}`);
      writeFileSync(target, Buffer.from(await response.arrayBuffer()));
      return { ok: true, path: target };
    } catch (error) {
      return { ok: false, error: describeError(error) };
    }
  },
};

export function registerIpc(): void {
  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.handle(`app:${name}`, async (event, ...args: unknown[]) => {
      // Errors cross the bridge as data so the renderer sees the real message
      // instead of Electron's "Error invoking remote method" wrapper.
      try {
        validateEventFrame(event.senderFrame);
        const value = await (handler as (...input: unknown[]) => unknown)(...args);
        return { ok: true, value };
      } catch (error) {
        return { ok: false, error: describeError(error) };
      }
    });
  }
}
