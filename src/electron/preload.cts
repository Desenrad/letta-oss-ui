/*
 * Preload bridge: exposes `window.bridge` to the renderer.
 *
 * Lists the AppRequests method names forwarded to ipc.ts through
 * ipcRenderer.invoke, and exposes event subscriptions (`onEvent`). Anything
 * added to AppRequests must also be listed in the forwarded method array here
 * or the renderer will not see it until the app restarts.
 */
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import type { AppBridge, AppEvent, AppRequests } from "./types.js" with { "resolution-mode": "import" };

const METHODS = [
  "getSettings",
  "updateSettings",
  "getPerformanceStatus",
  "getPhoneLinkInfo",
  "revokeRemoteDevice",
  "archiveRemoteBlock",
  "unblockRemoteConnection",
  "denyRemoteRequest",
  "approveRemoteRequest",
  "getRemoteState",
  "setPortalContext",
  "setPortalSearchMode",
  "getConnection",
  "reconnect",
  "listAgents",
  "listSubagents",
  "deleteSubagent",
  "createMemoryMigrationAgent",
  "getMemoryMigrationStatus",
  "getAgentToolset",
  "setAgentToolset",
  "getDreamStatus",
  "runDream",
  "pauseDream",
  "cleanRestart",
  "getSupervisorState",
  "stopSupervisor",
  "resumeSupervisor",
  "dismissSupervisor",
  "createAgent",
  "importAgent",
  "listImportableAgents",
  "getAgent",
  "updateAgent",
  "deleteAgent",
  "listModels",
  "getApiModelCatalog",
  "getApiModelLimits",
  "getApiModelPricing",
  "listProviders",
  "connectProvider",
  "disconnectProvider",
  "listMemory",
  "readMemoryFile",
  "writeMemoryFile",
  "deleteMemoryFile",
  "listMemoryHistory",
  "listMemoryLog",
  "memoryCommitDiff",
  "readMemoryFileAt",
  "voiceTranscribe",
  "voiceSpeak",
  "getVoiceSettings",
  "setVoiceSettings",
  "stopVoice",
  "testVoice",
  "listConversations",
  "loadHistory",
  "renameConversation",
  "archiveConversation",
  "unarchiveConversation",
  "deleteConversation",
  "forkConversation",
  "sendMessage",
  "stopTurn",
  "respondApproval",
  "selectDirectory",
  "openPath",
  "getAppearance",
  "setZoomFactor",
  "getFitReport",
  "getHardwareStats",
  "getLoadedModels",
  "warmModel",
  "unloadModel",
  "loadModel",
  "plannedContextWindow",
  "getModelCapabilities",
  "benchmarkModel",
  "rebuildModelContext",
  "webSearch",
  "searchBrief",
  "probeSearch",
  "findSearxng",
  "researchBrief",
  "setReasoningEffort",
  "applyReasoningLevel",
  "applyContextWindow",
  "compactConversation",
  "updateConversationContext",
  "getReflectionSettings",
  "setReflectionSettings",
  "saveMapSettings",
  "researchStart",
  "researchSweep",
  "researchRead",
  "researchSessions",
  "getCookbook",
  "getDependencies",
  "pullModel",
  "searchHub",
  "hubRepoDetail",
  "pullHubFile",
  "pickFiles",
  "readTextFile",
  "writeTextFile",
  "copyText",
  "copyRichText",
  "getUsageSummary",
  "getStrataStatus",
  "connectStrata",
  "unloadStrata",
  "unloadLocalModels",
  "switchLocalEngine",
  "getWireSettings",
  "saveWireSettings",
  "saveMediaData",
  "importMedia",
  "getConversationMedia",
  "addConversationMedia",
  "removeConversationMedia",
  "saveImage",
  "savePinnedChats",
  "previewFile",
  "getNotes",
  "setNotes",
  "getNotesPins",
  "setNotesPinned",
] as const satisfies readonly (keyof AppRequests)[];

// Fails to compile if a request is added to AppRequests but not listed above.
type Missing = Exclude<keyof AppRequests, (typeof METHODS)[number]>;
const exhaustive: Missing extends never ? true : never = true;
void exhaustive;

type Reply = { ok: true; value: unknown } | { ok: false; error: string };

const requests = Object.fromEntries(
  METHODS.map((method) => [
    method,
    async (...args: unknown[]) => {
      const reply = (await ipcRenderer.invoke(`app:${method}`, ...args)) as Reply;
      if (!reply.ok) throw new Error(reply.error);
      return reply.value;
    },
  ]),
);

const bridge = {
  ...requests,
  onEvent: (listener: (event: AppEvent) => void) => {
    const handler = (_: IpcRendererEvent, event: AppEvent) => listener(event);
    ipcRenderer.on("app:event", handler);
    return () => {
      ipcRenderer.off("app:event", handler);
    };
  },
  platform: process.platform,
  buildLabel: process.env.OSS_UI_BUILD_LABEL || "",
  rendererReady: () => ipcRenderer.send("app:renderer-ready"),
} as AppBridge;

contextBridge.exposeInMainWorld("bridge", bridge);

// Electron removed File.path in v32; a dropped file still has a real path, and the
// renderer needs it to open and save the file rather than a copy of its text.
contextBridge.exposeInMainWorld("electronFiles", {
  pathFor: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
});
