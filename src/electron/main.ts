/*
 * Electron main-process entry point.
 *
 * Owns the app lifecycle and BrowserWindow/splash, registers IPC handlers
 * (`registerIpc`), initializes the Letta runtime session, starts the phone
 * portal bridge, restores the last model/engine, and brings Strata up in the
 * background when `localEngine === "strata"`. UI code never imports this file
 * directly; it calls the bridge exposed by preload.cts.
 */
import {
  app,
  BrowserWindow,
  Menu,
  nativeTheme,
  protocol,
  session,
  shell,
  dialog,
  type MenuItemConstructorOptions,
  ipcMain,
} from "electron";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { homedir } from "node:os";
import { Readable } from "node:stream";
import { broadcast, registerIpc } from "./ipc.js";
import {
  getLoadedModels,
  hasPendingLlamaLoad,
  listInstalledModels,
  loadModel,
  resolveGgufPath,
  stopAllLlamaServers,
  unloadModel,
} from "./libs/fit.js";
import { connectLlamaCppProvider, connectProvider, getApiModelCatalog, listModels } from "./libs/providers.js";
import { ensureStrata, isStrataStarting, probeStrataModels, setStrataConsoleEmitter, stopStrata, STRATA_BASE_URL } from "./libs/strata.js";
import { getConversationCwd, getPortalSearchMode, getSettings, updateSettings } from "./libs/settings.js";
import {
  beginPerformanceStartupCheck,
  getPerformanceStatus,
  initPerformance,
  stopPerformance,
} from "./libs/performance.js";
import { ensureBundledSkills } from "./libs/bundledSkills.js";
import { deleteConversation as deleteRuntimeConversation, disconnect, initRuntime, listConversations as listRuntimeConversations, loadHistory as loadRuntimeHistory, respondApproval as respondRuntimeApproval, sendMessage, stopTurn, updateAgent, warmupAgent } from "./libs/runtime.js";
import { visibleUserText } from "./libs/transcript.js";
import { registerLocalSendHandler, startPortalBridge, type PortalBridge } from "./libs/portal-bridge.js";
import { duckduckgoBrowserSearch, googleBrowserSearch } from "./libs/browserSearch.js";
import type { AppEvent, SupervisorMode } from "./types.js";
import { DEV_URL, getIconPath, getPreloadPath, getUIPath, isAppUrl, isDev } from "./util.js";

const isMac = process.platform === "darwin";

// Environment isolation for preview/dev instances. This must run before the
// single-instance lock so each environment has its own lock, settings, notes,
// media and pinned chats instead of colliding with the stable app.
const userDataOverride = String(process.env.OSS_UI_USER_DATA_DIR || "").trim();
if (userDataOverride) {
  try {
    mkdirSync(userDataOverride, { recursive: true });
    app.setPath("userData", userDataOverride);
  } catch (error) {
    console.error(`Could not set OSS_UI_USER_DATA_DIR: ${String(error)}`);
  }
}

// Audio/video attachments are streamed to the renderer through this scheme so
// the app never has to base64 a 25 MB+ recording into the UI thread.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "letta-media",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true },
  },
]);

const MEDIA_MIME: Record<string, string> = {
  m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", opus: "audio/ogg",
  aac: "audio/aac", flac: "audio/flac", webm: "video/webm",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska",
};

function handleMediaRequest(request: Request): Response {
  try {
    const url = new URL(request.url);
    const filePath = decodeURIComponent(url.searchParams.get("path") || "");
    if (!filePath || !existsSync(filePath)) return new Response("not found", { status: 404 });
    const info = statSync(filePath);
    if (!info.isFile()) return new Response("not a file", { status: 404 });
    const ext = extname(filePath).toLowerCase().replace(/^\./, "");
    const type = MEDIA_MIME[ext] ?? "application/octet-stream";
    const origin = request.headers.get("origin") || "*";
    const baseHeaders: Record<string, string> = {
      "Content-Type": type,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Headers": "Range",
      "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length",
    };
    const range = request.headers.get("range");
    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      let start = match?.[1] ? Number(match[1]) : 0;
      let end = match?.[2] ? Number(match[2]) : info.size - 1;
      if (!Number.isFinite(start) || start < 0) start = 0;
      if (!Number.isFinite(end) || end >= info.size) end = info.size - 1;
      if (end < start) return new Response("range not satisfiable", { status: 416 });
      const stream = createReadStream(filePath, { start, end });
      return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${start}-${end}/${info.size}`,
          "Content-Length": String(end - start + 1),
        },
      });
    }
    const stream = createReadStream(filePath);
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream, {
      status: 200,
      headers: { ...baseHeaders, "Content-Length": String(info.size) },
    });
  } catch {
    return new Response("could not read media", { status: 500 });
  }
}
const QUIT_TIMEOUT_MS = 3_000;
// Unloading is part of quitting, so it gets its own budget: a llama-server needs
// a shutdown request plus a few seconds to release the VRAM, and that must not
// be cut off by the shorter timeout that stops turns.
const UNLOAD_TIMEOUT_MS = 15_000;

/**
 * Free the model weights held by this app's runtime (Ollama and any served
 * llama-server) before the process exits. Best effort: a model that is already
 * gone, or a server that does not answer, must never block quitting.
 */
async function unloadLoadedModels(): Promise<void> {
  try {
    const report = await getLoadedModels();
    await Promise.all(report.models.map((model) => unloadModel(model.name).catch(() => undefined)));
  } catch {
    // Nothing loaded, or the probe failed: quitting proceeds either way.
  }
  try {
    // Also kills llama-server processes still loading (not yet listening).
    await stopAllLlamaServers();
  } catch {
    // best effort
  }
  try {
    // stopStrata cancels a still-loading startup as well as a serving instance.
    await stopStrata();
  } catch {
    // Strata not running or already stopping.
  }
}

function connectedProviderNames(): Set<string> {
  try {
    const root = process.env.LETTA_LOCAL_BACKEND_DIR || join(homedir(), ".letta", "lc-local-backend");
    const auth = JSON.parse(readFileSync(join(root, "providers", "auth.json"), "utf8")) as {
      providers?: Record<string, unknown>;
    };
    return new Set(Object.keys(auth.providers ?? {}));
  } catch {
    return new Set();
  }
}

/** True when the persisted model is a cloud API model whose provider is connected. */
function apiModelReady(): boolean {
  const remembered = getSettings().lastModel;
  if (!remembered || !isRemoteApiHandle(remembered)) return false;
  const provider = remembered.slice(0, remembered.indexOf("/"));
  return connectedProviderNames().has(provider);
}

function bootLocalModels(): void {
  // With an API model selected and its provider connected, there is no reason
  // to boot Strata or llama-server; stop any leftovers and stay lean.
  if (apiModelReady()) {
    void Promise.resolve(stopAllLlamaServers()).catch(() => undefined);
    void stopStrata().catch(() => undefined);
    broadcast({ type: "models.changed" });
    return;
  }
  // After the window exists, so a cold load never delays startup.
  void restoreLastModel().then(() => ensureLlamaCppServerConnected());
  // Bring Strata up in the background if it is the persisted engine.
  void ensureStrataEngine();
}

let lastPerformanceActive = false;
let performanceNoticeId = Date.now();

function setupPerformanceMode(): void {
  initPerformance(getSettings().performanceMode, {
    onChange: (status) => {
      broadcast({ type: "performance.updated", status });
      if (status.active !== lastPerformanceActive) {
        lastPerformanceActive = status.active;
        const detail = status.active
          ? status.startupHold
            ? "Local model loading is paused until the GPU is free."
            : "Local models were unloaded to free GPU memory."
          : "GPU is free again. Local models will not start automatically; load one when you need it.";
        broadcast({
          type: "notice",
          notice: {
            id: performanceNoticeId++,
            message: status.active
              ? `Performance Mode on: ${status.game ?? status.reason}`
              : "Performance Mode off - GPU is free",
            kind: "info",
            detail,
          },
        });
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setTitle(
          status.active
            ? `OSS-UI - Performance Mode${status.startupHold ? " (held)" : ""}`
            : "OSS-UI",
        );
      }
    },
    onEngage: async () => {
      // Free Strata/llama/Ollama VRAM while a game or heavy GPU workload runs.
      await unloadLoadedModels();
    },
    onRelease: async () => {
      // Never auto-load a model or Strata when performance mode ends. The user
      // starts the LLM explicitly when they need it.
    },
  });
}

let quitPromptPending = false;

/**
 * Single quit path for both the window X button and menu/OS quit. The window
 * stays alive until the user chooses, so Cancel reopens/keeps the app usable.
 */
async function promptQuitAndExit(): Promise<void> {
  if (quitting || quitPromptPending) return;
  quitPromptPending = true;
  let modelLoaded: boolean;
  let modelLoading: boolean;
  try {
    const loaded = await getLoadedModels();
    const strataServing = (await probeStrataModels()).length > 0;
    const pending = hasPendingLlamaLoad() || isStrataStarting();
    modelLoaded = loaded.models.length > 0 || strataServing;
    modelLoading = !modelLoaded && pending;
  } catch {
    modelLoaded = false;
    modelLoading = hasPendingLlamaLoad() || isStrataStarting();
  }
  const modelActive = modelLoaded || modelLoading;
  let unloadBeforeExit = Boolean(getSettings().unloadOnQuit);
  if (modelActive) {
    const options = {
      type: "question" as const,
      buttons: ["Unload the model and Exit", "Exit", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      title: modelLoading ? "Model still loading" : "Model still loaded",
      message: modelLoading
        ? "A local model is still loading into memory."
        : "A model is still loaded in memory.",
      detail: modelLoading
        ? "Unloading will cancel the load and stop the engine so it does not keep using GPU memory after the app closes. Exit leaves it loading; Cancel keeps the app open."
        : "Unload it first to free GPU memory and stop the local engine, or exit and leave it loaded. Cancel keeps the app open.",
      noLink: true,
    };
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const answer = parent
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    if (answer.response === 2) {
      quitPromptPending = false;
      if (parent) {
        parent.show();
        parent.focus();
      }
      return;
    }
    unloadBeforeExit = answer.response === 0;
  }
  quitting = true;
  quitPromptPending = false;
  stopPerformance();
  closePairPopup();
  portalBridge?.close();
  portalBridge = null;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  const stopTurns = new Promise((resolve) => setTimeout(resolve, QUIT_TIMEOUT_MS));
  const unload = new Promise((resolve) => setTimeout(resolve, UNLOAD_TIMEOUT_MS));
  void Promise.race([disconnect(), stopTurns])
    .then(() => (unloadBeforeExit ? Promise.race([unloadLoadedModels(), unload]) : undefined))
    .finally(() => app.exit(0));
}

/**
 * The id a llama-server on `port` serves the GGUF at `path` by. /props names
 * the file it was started with, and /v1/models gives the id the harness can
 * address; matching on the file guards against another server on the port.
 */
async function servedIdFor(path: string, port: number): Promise<string | null> {
  try {
    const props = (await fetch(`http://127.0.0.1:${port}/props`, {
      signal: AbortSignal.timeout(2_000),
    }).then((reply) => (reply.ok ? reply.json() : null))) as { model_path?: string } | null;
    const served = props?.model_path?.split(/[\\/]/).pop();
    if (!served || served !== path.split(/[\\/]/).pop()) return null;
    const body = (await fetch(`http://127.0.0.1:${port}/v1/models`, {
      signal: AbortSignal.timeout(2_000),
    }).then((reply) => (reply.ok ? reply.json() : null))) as { data?: Array<{ id?: string }> } | null;
    return body?.data?.[0]?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Bring back the model picked last, so opening the app means the model is
 * there. A model already served anywhere (another app, an earlier instance)
 * is left alone: loadModel checks that itself. Failures are not fatal, the
 * picker can still load one by hand, but they are logged with the reason.
 */

function preloadPromptCache(): void {
  const agentId = getSettings().agentId;
  broadcast({ type: "model.preloading", active: true, message: "Preloading prompt cache...", detail: "You can still send messages now." });
  console.log("warmup: priming the local model prompt cache in the background");
  void warmupAgent(agentId)
    .then((result) => {
      console.log(`warmup: ${JSON.stringify(result)}`);
      broadcast({ type: "model.preloading", active: false });
    })
    .catch((error) => {
      console.log(`warmup failed: ${String(error)}`);
      broadcast({ type: "model.preloading", active: false });
    });
}

/**
 * The Strata engine is a persisted choice, so a restart has to honour it: when
 * the engine is Strata but :8091 is down (reboot, crash, first launch), bring
 * the preset up before the first send instead of failing into a dead endpoint.
 * Runs in the background so a cold load never delays startup.
 */
function isRemoteApiHandle(handle: string | undefined | null): boolean {
  if (!handle || !handle.includes("/")) return false;
  const provider = handle.slice(0, handle.indexOf("/"));
  return !["llama.cpp", "llama-cpp", "ollama", "lmstudio", "openai-compatible"].includes(provider);
}

async function ensureStrataEngine(): Promise<void> {
  if (getSettings().localEngine !== "strata") return;
  if (apiModelReady()) return;
  try {
    const up = await probeStrataModels();
    if (up.length === 0) {
      const started = Date.now();
      const elapsed = () => Math.round((Date.now() - started) / 1000);
      broadcast({
        type: "model.preloading",
        active: true,
        message: "Loading Strata model...",
        detail: "Starting the Qwen4 preset on :8091; you can keep using the app.",
      });
      broadcast({
        type: "notice",
        notice: {
          id: 1,
          message: "Loading Strata model...",
          kind: "progress",
          detail: `Starting the Qwen4 preset on :8091 - ${elapsed()}s`,
          progress: 0,
        },
      });
      const tick = setInterval(() => {
        broadcast({
          type: "notice",
          notice: {
            id: 1,
            message: "Loading Strata model...",
            kind: "progress",
            detail: `Starting the Qwen4 preset on :8091 - ${elapsed()}s`,
            progress: 0,
          },
        });
      }, 1000);
      // Strata owns the GPU while it is the engine: a llama-server resident
      // from an earlier session would otherwise compete for VRAM.
      await stopAllLlamaServers();
      const result = await ensureStrata();
      clearInterval(tick);
      broadcast({ type: "model.preloading", active: false });
      if (!result.ok) {
        if (result.cancelled) {
          console.log(`strata load paused: ${result.error ?? "game started"}`);
          return;
        }
        broadcast({
          type: "notice",
          notice: {
            id: 1,
            message: "Could not load Strata model",
            kind: "error",
            detail: result.error ?? "Strata did not answer",
          },
        });
        console.log(`strata: ${result.error ?? "did not come up"}`);
        return;
      }
      broadcast({
        type: "notice",
        notice: {
          id: 1,
          message: `Strata ready - ${result.model} loaded`,
          kind: "done",
          detail: `Ready in ${elapsed()}s`,
        },
      });
    }
    // The harness addresses Strata models through the openai-compatible
    // provider; a restart can leave that connection missing, so re-establish it.
    await connectProvider({ providerId: "openai-compatible", fields: { baseUrl: STRATA_BASE_URL } });
    broadcast({ type: "models.changed" });
  } catch (error) {
    console.log(`strata: startup check failed: ${String(error)}`);
  }
}

/** If a llama-server is already serving on this machine, connect the harness's
 * llama.cpp provider so its model IDs are addressable after app restart. */
async function ensureLlamaCppServerConnected(): Promise<void> {
  try {
    const report = await getLoadedModels();
    const served = report.models.find((model) => Boolean(model.port));
    if (!served?.port) return;
    await connectLlamaCppProvider(served.port);
    broadcast({ type: "models.changed" });
  } catch {
    // no server running or backend not ready yet
  }
}

async function restoreLastModel(): Promise<void> {
  const settings = getSettings();
  const remembered = settings.lastModel;
  // API-billed models run in the cloud; do not boot a local engine for them.
  if (isRemoteApiHandle(remembered)) return;
  // Strata (OpenAI-compatible) models are owned by the Strata engine on :8091,
  // not llama-server/GGUF disk; loading them through fit.ts fails with file not found.
  if (settings.localEngine === "strata" && remembered?.startsWith("openai-compatible/")) {
    return;
  }
  // No remembered model: do not auto-start a random/largest GGUF from disk.
  // Fresh installs and preview states should choose a model explicitly instead
  // of triggering stale-file load errors at startup.
  const installed = await listInstalledModels();
  const handle = remembered || "";
  // A remembered handle can be a bare file name (what a served model is
  // addressed by) while loadModel needs the path to start a server from. The
  // installed list knows which file that name belongs to; when it does not,
  // the disk scan does, tolerating a shard suffix or alias drift.
  const path =
    handle && !handle.startsWith("ollama/") && !existsSync(handle)
      ? (installed.find((model) => model.source === "server" && model.name === handle)?.path ??
        resolveGgufPath(handle) ??
        handle)
      : handle;
  if (!path) return;
  // The port restore loads into; LLAMA_SERVER_PORTS is the same list loadModel
  // walks, and the first entry is where a new server starts.
  const port = (process.env.OSS_UI_LLAMA_PORTS ?? "8099,8080").split(",").map(Number)[0] ?? 8099;
  // A model already resident (the server outlived the app, or another app
  // serves it) is not reloaded: reloading the same 14 GB is the 150-second
  // wait. The served id is what the harness can address, so that is what gets
  // remembered - the file name alone fails the first send with "Unknown model".
  const resident = (await getLoadedModels()).models.find(
    (model) => model.file === (path.split(/[\\/]/).pop() ?? path) && model.port,
  );
  if (resident?.port) {
    // The id the port actually serves, not just the name it was listed under.
    const id = (await servedIdFor(path, resident.port)) ?? resident.name;
    if (settings.lastModel !== id) void updateSettings({ lastModel: id });
    broadcast({ type: "models.changed" });
    preloadPromptCache();
    return;
  }
  // A served GGUF is addressed by the server's own model id, never by a made-up
  // "llama.cpp/<path>" handle: the harness has no such provider and rejects it.
  // The load can take minutes, and at launch nothing else is on screen yet, so
  // it is announced as a progressing toast instead of happening silently.
  const name = path.split(/[\\/]/).pop() ?? path;
  const started = Date.now();
  const elapsed = () => Math.round((Date.now() - started) / 1000);
  broadcast({ type: "model.preloading", active: true, message: `Preloading ${name}...`, detail: "You can still send messages now." });
  const tick = setInterval(
    () =>
      broadcast({
        type: "notice",
        notice: {
          id: 1,
          message: `Preloading ${name}...`,
          kind: "progress",
          detail: `You can still send messages now - ${elapsed()}s`,
          progress: 0,
        },
      }),
    1_000,
  );
  // The port is taken by a server serving a different model: the remembered
  // one is what the user picked last, so the stale server is stopped and the
  // remembered model takes the port. Only a server that actually answered is
  // touched; an unrelated process on the port is left to loadModel's error.
  const portOwner = (await getLoadedModels()).models.find((model) => model.port === port);
  let result = await loadModel(path, settings.contextWindowLimit);
  if (!result.ok && !result.cancelled && portOwner) {
    await unloadModel(portOwner.name).catch(() => undefined);
    result = await loadModel(path, settings.contextWindowLimit);
  }
  clearInterval(tick);
  // A launch that failed to bring the model back is the hardest failure to
  // read afterwards, so the log says what was asked for and what was on offer.
  console.log(
    `restore: asked for ${path}; served now: ${JSON.stringify(
      (await getLoadedModels()).models.map((model) => ({ name: model.name, file: model.file, port: model.port })),
    )}; result: ${JSON.stringify(result)}`,
  );
  broadcast({
    type: "notice",
    notice: result.ok
      ? {
          id: 1,
          message: `${result.model} loaded`,
          kind: "done",
          detail: `Ready in ${elapsed()}s`,
        }
      : result.cancelled
        ? {
            id: 1,
            message: `${name} load paused for Performance Mode`,
            kind: "info",
            detail: result.detail ?? "A game started while the model was loading.",
          }
        : {
            id: 1,
            message: `Could not load ${name}`,
            kind: "error",
            detail: result.detail ?? "unknown error",
          },
  });
  if (!result.ok) {
    broadcast({ type: "model.preloading", active: false });
    if (result.cancelled) console.log(`restore paused: ${result.detail ?? "game started"}`);
    else console.error(`could not restore ${path}: ${result.detail ?? "unknown"}`);
  }
  // What is remembered is the served id, the only handle the harness can
  // resolve; a path saved here is what produced "Unknown model ... llama-cpp".
  else if (settings.lastModel !== result.model) void updateSettings({ lastModel: result.model });
  // The harness discovered models before this server was listening, so its
  // catalog is missing the one just loaded. The window rediscovering now means
  // the picker and the first send both see it, instead of the send failing.
  if (result.ok) {
    broadcast({ type: "models.changed" });
    preloadPromptCache();
  }
}

/**
 * Opt-in debugging port, so an agent can read and drive the rendered UI over the
 * DevTools protocol instead of relying on screenshots. Off unless the launcher
 * asks for it.
 */
if (process.env.OSS_UI_DEBUG_PORT) {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.OSS_UI_DEBUG_PORT);
}

let mainWindow: BrowserWindow | null = null;
let splashWindow: BrowserWindow | null = null;
let mainWindowShown = false;
let revealSplashTimer: NodeJS.Timeout | null = null;
let quitting = false;
// Loopback bridge the LettaRemote phone portal uses to run turns in this app's
// own runtime (so the desktop is the live view and the phone mirrors it).
let portalBridge: PortalBridge | null = null;

// --- Remote pairing popup --------------------------------------------------
// The phone portal (LettaRemote) asks the host to approve a new device. Rather
// than opening a browser tab, this app watches the portal's loopback host
// console and shows the approval screen in a small window of its own. The
// polling also tells the portal a desktop is watching (it only falls back to
// opening the system browser when nobody is).
const PORTAL_URL = (process.env.OSS_UI_PORTAL_URL ?? "http://127.0.0.1:9880").replace(/\/+$/, "");
const PAIR_POLL_MS = 2_000;
let pairPopup: BrowserWindow | null = null;
let pairPendingIds: string[] = [];
const pairDismissed = new Set<string>();

// A chat started on the phone portal writes portal-open.json here; the app
// opens that conversation as soon as its turn creates it.
const portalSignalPath = join(app.getPath("userData"), "portal-open.json");
const portalContextPath = join(app.getPath("userData"), "portal-context.json");
let lastPortalNonce = "";

type PortalContext = { agentId?: string | null; conversationId?: string | null; agentName?: string | null };
function readPortalContext(): PortalContext {
  try {
    const raw = readFileSync(portalContextPath, "utf8");
    const data = JSON.parse(raw) as PortalContext;
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

function activePortalAgentId(): string {
  return readPortalContext().agentId ?? getSettings().agentId ?? "";
}

type RawPortalTiming = { at: number; outputTokens: number; durationMs: number };
function rawConversationTiming(conversationId: string): Map<string, RawPortalTiming> {
  const out = new Map<string, RawPortalTiming>();
  try {
    const root =
      process.env.LETTA_LOCAL_BACKEND_DIR?.trim() ||
      join(process.env.USERPROFILE || process.env.HOME || ".", ".letta", "lc-local-backend");
    const key = Buffer.from(`conversation:${conversationId}`).toString("base64url");
    const file = join(root, "conversations", key, "messages.jsonl");
    if (!existsSync(file)) return out;
    let prevAt = 0;
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const msg = (row.message && typeof row.message === "object" ? row.message : {}) as Record<string, unknown>;
      const role = String(msg.role ?? "");
      const rawWhen = String(row.timestamp ?? msg.timestamp ?? "");
      const at = Date.parse(rawWhen);
      const stamp = Number.isFinite(at) && at > 0 ? at : 0;
      if (stamp > 0 && (role === "user" || role === "assistant" || role === "toolResult")) {
        if (role === "assistant") {
          const usage = (msg.usage && typeof msg.usage === "object" ? msg.usage : {}) as Record<string, unknown>;
          const outputRaw = usage.output ?? usage.completion_tokens ?? usage.outputTokens ?? 0;
          const outputTokens = Number(outputRaw);
          const durationMs = prevAt > 0 && stamp > prevAt ? stamp - prevAt : 0;
          const id = String(msg.id ?? row.id ?? "");
          if (id) out.set(id, { at: stamp, outputTokens: Number.isFinite(outputTokens) ? outputTokens : 0, durationMs });
        }
        prevAt = stamp;
      }
    }
  } catch {
    // best effort
  }
  return out;
}

function toPortalRows(
  rows: Array<Record<string, unknown>>,
  timing?: Map<string, RawPortalTiming>,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  let turnStartAt: number | null = null;
  let turnEndAt: number | null = null;
  let turnAssistant: Array<Record<string, unknown>> = [];
  let turnTokens = 0;
  const finishTurn = () => {
    const endAt = turnEndAt ?? turnStartAt;
    if (turnStartAt !== null && endAt !== null && endAt > turnStartAt) {
      const secs = Math.max(0.1, (endAt - turnStartAt) / 1000);
      if (turnTokens > 0 && secs >= 0.5) {
        const rate = Math.round((turnTokens / secs) * 10) / 10;
        for (const item of turnAssistant) if (item.turnTokPerSec === undefined) item.turnTokPerSec = rate;
      }
    }
    turnStartAt = null;
    turnEndAt = null;
    turnAssistant = [];
    turnTokens = 0;
  };
  let lastAt = Date.now();
  for (const row of rows) {
    const kind = String(row.kind ?? "");
    const messageId = String(row.messageId ?? "");
    const rawTiming = messageId ? timing?.get(messageId) : undefined;
    const at = rawTiming?.at || (typeof row.at === "number" && row.at > 0 ? row.at : lastAt);
    lastAt = Math.max(lastAt, at);
    const time = new Date(at).toISOString();
    if (kind === "user") {
      if (turnStartAt !== null) finishTurn();
      turnStartAt = at;
      turnEndAt = at;
      const text = visibleUserText(String(row.text ?? ""));
      out.push({ kind: "user", text, time, messageId, tokens: Math.max(1, Math.ceil(text.length / 4)) });
    } else if (kind === "assistant") {
      const text = String(row.text ?? "");
      const tokens = Math.max(1, Math.ceil(text.length / 4));
      const item: Record<string, unknown> = { kind, text, time, messageId, tokens };
      if (rawTiming && rawTiming.durationMs >= 100 && rawTiming.outputTokens > 0) {
        item.turnTokPerSec = Math.round((rawTiming.outputTokens / (rawTiming.durationMs / 1000)) * 10) / 10;
      }
      out.push(item);
      turnAssistant.push(item);
      turnTokens += tokens;
      turnEndAt = Math.max(turnEndAt ?? at, at);
    } else if (kind === "reasoning") {
      out.push({ kind: "thinking", text: String(row.text ?? ""), time });
    } else if (kind === "tool_call") {
      let inputText: string;
      try {
        inputText = typeof row.toolInput === "string" ? row.toolInput : JSON.stringify(row.toolInput ?? {});
      } catch {
        inputText = String(row.toolInput ?? "");
      }
      const result = row.result as { content?: string; isError?: boolean } | undefined;
      out.push({
        kind: "tool",
        name: String(row.toolName ?? "tool"),
        input: inputText.slice(0, 600),
        result: String(result?.content ?? ""),
        isError: Boolean(result?.isError),
        time,
        messageId,
      });
    }
  }
  if (turnStartAt !== null) finishTurn();
  return out;
}

function readPortalNonce(): string {
  try {
    const raw = readFileSync(portalSignalPath, "utf8");
    const data = JSON.parse(raw) as { nonce?: string };
    return typeof data.nonce === "string" ? data.nonce : "";
  } catch {
    return "";
  }
}

function pollPortalOpen(): void {
  try {
    const raw = readFileSync(portalSignalPath, "utf8");
    const data = JSON.parse(raw) as { nonce?: string; conversationId?: string };
    if (!data.nonce || !data.conversationId || data.nonce === lastPortalNonce) return;
    lastPortalNonce = data.nonce;
    broadcast({ type: "portal.open", conversationId: data.conversationId });
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  } catch {
    // No signal yet (or a partially written file): try again next tick.
  }
}

async function portalPairingRequests(): Promise<Array<{ id: string }> | null> {
  try {
    const reply = await fetch(`${PORTAL_URL}/api/host/state`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(1_200),
    });
    if (!reply.ok) return null;
    const body = (await reply.json()) as { requests?: Array<{ id?: string; decided?: string }> };
    const rows = Array.isArray(body.requests) ? body.requests : [];
    return rows
      .filter((row) => typeof row.id === "string" && row.decided !== "denied" && row.decided !== "claimed")
      .map((row) => ({ id: row.id as string }));
  } catch {
    return null; // Portal not running, or still starting.
  }
}

function closePairPopup(): void {
  const win = pairPopup;
  pairPopup = null;
  if (win && !win.isDestroyed()) win.close();
}

function openPairPopup(): void {
  if (pairPopup && !pairPopup.isDestroyed()) {
    pairPopup.show();
    return;
  }
  pairPendingIds = pairPendingIds.length > 0 ? pairPendingIds : [];
  // An in-app dialog, not an OS window: no frame or title bar, modal over the
  // main window and centered on it. The page draws its own draggable header
  // and close button, in the portal's FUI theme.
  const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const win = new BrowserWindow({
    width: 520,
    height: 700,
    minWidth: 400,
    minHeight: 460,
    title: "Device pairing · Letta Remote",
    frame: false,
    parent,
    modal: Boolean(parent),
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    roundedCorners: true,
    show: false,
    backgroundColor: "#080b12",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  pairPopup = win;
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    if (pairPopup === win) pairPopup = null;
    // Closing the popup is a "not now": do not pop it back up for the same
    // request on the next poll. A new request still opens a new window.
    for (const pendingId of pairPendingIds) pairDismissed.add(pendingId);
  });
  void win.loadURL(`${PORTAL_URL}/host?popup=1`);
}

async function pollPairing(): Promise<void> {
  const pending = await portalPairingRequests();
  if (pending === null) {
    closePairPopup();
    return;
  }
  pairPendingIds = pending.map((row) => row.id);
  if (pairPendingIds.length === 0) {
    pairDismissed.clear();
    closePairPopup();
    return;
  }
  if (pairPendingIds.some((pendingId) => !pairDismissed.has(pendingId))) openPairPopup();
}

/** In development, a `.env` in the project root provides connection defaults. */
function loadDevEnv(): void {
  if (app.isPackaged) return;
  try {
    process.loadEnvFile(join(process.cwd(), ".env"));
  } catch {
    // No .env file - settings come from the Settings dialog.
  }
}

/**
 * Apps launched from Finder or a desktop launcher get a minimal PATH, so tools
 * the agent runs (git, node, package managers) would not be found. Take PATH
 * from the user's login shell instead.
 */
function inheritShellPath(): void {
  if (process.platform === "win32" || !app.isPackaged) return;
  try {
    const output = execFileSync(
      process.env.SHELL || "/bin/sh",
      ["-ilc", 'printf "__PATH__%s__PATH__" "$PATH"'],
      { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] },
    );
    const path = output.match(/__PATH__(.+)__PATH__/s)?.[1];
    if (path) process.env.PATH = path;
  } catch {
    // Keep the inherited PATH.
  }
}

function sendMenuCommand(command: Extract<AppEvent, { type: "menu" }>["command"]): void {
  if (!mainWindow) createWindow();
  mainWindow?.show();
  broadcast({ type: "menu", command });
}

function buildMenu(): Menu {
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              { type: "separator" },
              {
                label: "Settings...",
                accelerator: "CmdOrCtrl+,",
                click: () => sendMenuCommand("settings"),
              },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : []),
    {
      label: "File",
      submenu: [
        { label: "New Chat", accelerator: "CmdOrCtrl+N", click: () => sendMenuCommand("new-chat") },
        ...(isMac
          ? []
          : ([
              {
                label: "Settings...",
                accelerator: "CmdOrCtrl+,",
                click: () => sendMenuCommand("settings"),
              },
            ] satisfies MenuItemConstructorOptions[])),
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: () => sendMenuCommand("zoom-in") },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: () => sendMenuCommand("zoom-out") },
        { label: "Reset Zoom", accelerator: "CmdOrCtrl+0", click: () => sendMenuCommand("zoom-reset") },
        { type: "separator" },
        { role: "reload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
  ];
  return Menu.buildFromTemplate(template);
}

/** Show the real window once and dismiss the splash. Idempotent. */
function showMainWindow(): void {
  if (mainWindowShown || !mainWindow) return;
  mainWindowShown = true;
  if (revealSplashTimer) {
    clearTimeout(revealSplashTimer);
    revealSplashTimer = null;
  }
  if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close();
  splashWindow = null;
  mainWindow.maximize();
  mainWindow.show();
  mainWindow.focus();
}

/** Immediate lightweight loading window shown while Electron/Vite/backend boot. */
function createSplash(): void {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>OSS-UI</title><style>
    html,body{margin:0;height:100%;overflow:hidden;background:#0b1f1e;color:#e7f0ee;font-family:Segoe UI,system-ui,sans-serif;-webkit-app-region:drag}
    .wrap{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:radial-gradient(120% 100% at 20% 0%,#183633 0%,#0b1f1e 65%)}
    .mark{font-size:12px;letter-spacing:.28em;text-transform:uppercase;color:#6fb5a9;font-weight:700}
    .title{font-size:30px;font-weight:800;letter-spacing:.06em}
    .bar{width:210px;height:3px;border-radius:99px;background:#17302d;overflow:hidden}
    .bar i{display:block;width:38%;height:100%;border-radius:99px;background:#3fd0bd;animation:slide 1.1s ease-in-out infinite}
    .sub{font-size:12px;color:#8aa7a2;letter-spacing:.04em}
    @keyframes slide{0%{transform:translateX(-110%)}100%{transform:translateX(280%)}}
  </style></head><body><div class="wrap"><div class="mark">Local agent workspace</div><div class="title">OSS-UI</div><div class="bar"><i></i></div><div class="sub" id="s">Starting Letta...</div></div><script>const steps=['Starting Letta...','Connecting backend...','Loading agents...','Almost ready...'];let i=0;setInterval(()=>{i=(i+1)%steps.length;document.getElementById('s').textContent=steps[i];},1400);</script></body></html>`;
  splashWindow = new BrowserWindow({
    width: 440,
    height: 260,
    frame: false,
    resizable: false,
    movable: true,
    show: true,
    center: true,
    skipTaskbar: true,
    backgroundColor: "#0b1f1e",
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  splashWindow.on("closed", () => { splashWindow = null; });
  void splashWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 760,
    minHeight: 520,
    show: false,
    icon: getIconPath(),
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1d1d1d" : "#ffffff",
    ...(isMac
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 15, y: 18 } }
      : {}),
    webPreferences: { preload: getPreloadPath() },
  });

  // Closing the window is also a quit request: prompt first while the window
  // still exists, so Cancel leaves the app usable instead of closing it.
  mainWindow.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    void promptQuitAndExit();
  });

  // Electron renders no menu for a misspelled word by itself; this is what gives
  // right-click spelling suggestions and "add to dictionary" in the editor.
  mainWindow.webContents.on("context-menu", (_event, params) => {
    const win = mainWindow;
    if (!win) return;
    const items: MenuItemConstructorOptions[] = params.dictionarySuggestions.map((suggestion) => ({
      label: suggestion,
      click: () => win.webContents.replaceMisspelling(suggestion),
    }));
    if (params.misspelledWord) {
      if (items.length === 0) items.push({ label: "No spelling suggestions", enabled: false });
      items.push({ type: "separator" });
      items.push({
        label: `Add "${params.misspelledWord}" to dictionary`,
        click: () => win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
    }
    if (items.length === 0) return;
    Menu.buildFromTemplate(items).popup({ window: win });
  });

  mainWindow.once("ready-to-show", () => {
    // Window is revealed by showMainWindow() after the renderer reports ready
    // (replacing the splash); fallback timer guarantees it never stays hidden.
    if (!splashWindow) showMainWindow();
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Links in agent output open in the browser, never inside the app window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });

  if (isDev()) void mainWindow.loadURL(DEV_URL);
  else void mainWindow.loadFile(getUIPath());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(() => {
    loadDevEnv();
    inheritShellPath();
    setStrataConsoleEmitter((event) => broadcast(event));
    // Make harness skills (deep research and future bundled skills) available
    // to every agent, not just machines with a manual ~/.letta/skills copy.
    try {
      ensureBundledSkills();
    } catch {
      // never block app startup on skill seeding
    }
    protocol.handle("letta-media", handleMediaRequest);
    Menu.setApplicationMenu(buildMenu());
    registerIpc();
    // Desktop voice mode records from the microphone inside the renderer. Allow
    // audio capture (and only audio) for this app's own URLs.
    session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
      const media = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
      const url = webContents?.getURL() ?? "";
      if (permission === "media" && media.includes("audio") && (isAppUrl(url) || url.startsWith(DEV_URL))) {
        callback(true);
        return;
      }
      callback(false);
    });
    session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
      if (permission !== "media") return false;
      return requestingOrigin.startsWith(DEV_URL) || requestingOrigin.startsWith("file://");
    });
    const portalTurns = new Set<string>();
    let portalModelCache: { at: number; models: Awaited<ReturnType<typeof listModels>> } | null = null;
    const isPortalApiHandle = (handle: string): boolean => {
      if (!handle || !handle.includes("/")) return false;
      const prefix = handle.slice(0, handle.indexOf("/"));
      return !["llama.cpp", "llama-cpp", "ollama", "lmstudio", "openai-compatible"].includes(prefix);
    };
    // The phone portal can pick the same desktop presets as the composer.
    // Render the same harness block the renderer sends and map the autonomous
    // presets to the supervisor modes the store uses.
    const portalPresetBlock = (names: string[]): string => {
      if (names.length === 0) return "";
      const presets = getSettings().presets ?? [];
      const selected = names
        .map((name) => presets.find((preset) => preset.name === name))
        .filter((preset): preset is NonNullable<typeof preset> => Boolean(preset?.systemPrompt?.trim()));
      if (selected.length === 0) return "";
      const rules = [
        "How this preset works:",
        "- These instructions came from a preset the user picked in the app; they are",
        "  not part of what the user typed. Do not quote or mention them.",
        "- Follow them for this message only. The app removes the preset after you",
        "  send, so the next message starts fresh unless the user picks it again.",
        "- Where they conflict with the reply style, the preset's way of working wins",
        "  (a Socratic answer may ask questions instead of answering), but layout",
        "  rules (headings, bold, tables) still apply.",
      ];
      const sections = selected.map((preset) => `## ${preset.name}\n${preset.systemPrompt?.trim() ?? ""}`);
      return ["<harness-preset>", ...rules, "", ...sections, "</harness-preset>"].join("\n");
    };
    const portalSupervisorFor = (names: string[]): SupervisorMode | undefined =>
      names.includes("Deep Research") ? "research" : names.includes("Long Haul") ? "long" : undefined;
    const portalModels = async () => {
      if (portalModelCache && Date.now() - portalModelCache.at < 4000) return portalModelCache.models;
      const models = await listModels(false).catch(() => []);
      portalModelCache = { at: Date.now(), models };
      return models;
    };
    portalBridge = startPortalBridge({
      port: Number(process.env.OSS_UI_PORTAL_BRIDGE_PORT ?? 9881),
      send: async (input) => {
        const presetNames = input.presets ?? [];
        const presetText = portalPresetBlock(presetNames);
        const text = presetText ? `${input.text}\n\n${presetText}` : input.text;
        const supervisor = portalSupervisorFor(presetNames);
        const summary = await sendMessage({
          agentId: input.agentId,
          conversationId: input.conversationId,
          text,
          otid: input.otid || randomUUID(),
          cwd: input.cwd,
          searchMode: input.searchMode ?? getPortalSearchMode(),
          ...(input.fast ? { fast: true } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(supervisor ? { supervisor } : {}),
        });
        return { conversationId: summary.id };
      },
      stop: (conversationId) => {
        stopTurn(conversationId);
      },
      // The phone's voice chat gets real web results from the app's own browser search.
      search: async (query) => {
        for (const finder of [googleBrowserSearch, duckduckgoBrowserSearch]) {
          try {
            const hits = await finder(query, 5);
            if (hits.length > 0) return hits;
          } catch {
            // try the next engine
          }
        }
        return [];
      },
      activeAgent: () => readPortalContext().agentId ?? getSettings().agentId ?? null,
      activeConversation: () => readPortalContext().conversationId ?? null,
      activeSearchMode: () => getPortalSearchMode(),
      listPortalConversations: async (agentId) => {
        const list = await listRuntimeConversations(agentId);
        return list
          .filter((item) => !item.archived)
          .map((item) => ({
            id: item.id,
            title: item.title || "New chat",
            updatedAt: item.updatedAt ?? "",
          }));
      },
      loadPortalConversation: async (conversationId, limit) => {
        const agentId = activePortalAgentId();
        const list = await listRuntimeConversations(agentId);
        const meta = list.find((item) => item.id === conversationId && !item.archived);
        if (!meta) return { ok: false, error: "conversation no longer exists on the desktop" };
        const history = await loadRuntimeHistory(conversationId, limit);
        const fullWindow = history.contextWindowLimit ?? null;
        const outputReserve = history.maxTokens ?? 0;
        const modelHandle = String((meta as { model?: string }).model || getSettings().lastModel || "");
        const apiModel = isPortalApiHandle(modelHandle);
        const reserve = apiModel
          ? outputReserve > 0
            ? Math.min(outputReserve, 32 * 1024)
            : 32 * 1024
          : outputReserve;
        const promptBudget = fullWindow !== null ? Math.max(1024, fullWindow - reserve) : null;
        return {
          ok: true,
          conversation: {
            id: meta.id,
            title: meta.title || "New chat",
            updatedAt: meta.updatedAt ?? "",
          },
          rows: toPortalRows(
            history.rows as unknown as Array<Record<string, unknown>>,
            rawConversationTiming(conversationId),
          ),
          cwd: getConversationCwd(conversationId) ?? null,
          contextWindowLimit: fullWindow,
          contextPromptBudget: promptBudget,
          maxTokens: history.maxTokens ?? null,
          approvals: history.approvals as unknown as Array<Record<string, unknown>>,
        };
      },
      deletePortalConversation: async (conversationId) => {
        await deleteRuntimeConversation(conversationId);
        broadcast({ type: "conversation.deleted", conversationId });
      },
      verifyPortalMessage: async (conversationId, probe) => {
        const history = await loadRuntimeHistory(conversationId, 25);
        const needle = probe.slice(0, 48).toLowerCase();
        for (const row of history.rows) {
          if (row.kind !== "user") continue;
          if (!needle || String(row.text ?? "").toLowerCase().includes(needle)) {
            return { ok: true, messageId: row.messageId ?? "" };
          }
        }
        return { ok: false };
      },
      portalConversationState: async (conversationId) => {
        const list = await listRuntimeConversations(activePortalAgentId());
        const meta = list.find((item) => item.id === conversationId && !item.archived);
        if (!meta) return { exists: false };
        return { exists: true, rev: `${meta.id}:${meta.updatedAt ?? ""}:${meta.title ?? ""}` };
      },
      getPortalState: async () => {
        const settings = getSettings();
        const appPath = app.getAppPath();
        const userData = app.getPath("userData");
        const previewBuild = /preview/i.test(appPath) || /preview/i.test(userData);
        let commit = "";
        let branch = "";
        try {
          commit = execFileSync("git", ["-C", appPath, "rev-parse", "--short", "HEAD"], { encoding: "utf8", timeout: 3000 }).trim();
          branch = execFileSync("git", ["-C", appPath, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8", timeout: 3000 }).trim();
        } catch {
          // Packaged or non-git builds still report path/version/channel.
        }
        const build = {
          channel: previewBuild ? "preview" : "stable",
          appPath,
          userData,
          version: app.getVersion(),
          packaged: app.isPackaged,
          commit,
          branch,
        };
        const selected = settings.lastModel || "";
        const models = await portalModels();
        const apiModels = models.filter((model) => isPortalApiHandle(model.handle));
        const apiReady = Boolean(
          isPortalApiHandle(selected) && apiModels.some((model) => model.handle === selected),
        );
        const loaded = await getLoadedModels().catch(() => ({ models: [] as Array<{ name: string; port?: number }> }));
        const strataModels = await probeStrataModels().catch(() => []);
        const localModels = loaded.models.map((model) => ({ name: model.name, port: model.port ?? null }));
        return {
          build,
          lastModel: selected,
          localEngine: settings.localEngine,
          contextWindowLimit: settings.contextWindowLimit ?? null,
          localModels,
          strataRunning: strataModels.length > 0,
          strataModels,
          localUp: localModels.length > 0 || strataModels.length > 0,
          apiModelCount: apiModels.length,
          apiReady,
          apiModel: apiReady ? selected : null,
          apiProvider: apiReady ? selected.slice(0, selected.indexOf("/")) : null,
        };
      },
      getPortalApiModels: async (query) => {
        const models = await portalModels();
        const apiModels = models.filter((model) => isPortalApiHandle(model.handle));
        const catalog = await getApiModelCatalog().catch(() => []);
        const infoByHandle = new Map(catalog.map((entry) => [`openrouter/${entry.id}`, entry]));
        const providers = [...new Set(apiModels.map((model) => model.handle.slice(0, model.handle.indexOf("/"))))].sort();
        const needle = String(query.q || "").trim().toLowerCase();
        const provider = String(query.provider || "").trim();
        const rows = apiModels
          .filter((model) => {
            const modelProvider = model.handle.slice(0, model.handle.indexOf("/"));
            if (provider && provider !== "all" && modelProvider !== provider) return false;
            if (!needle) return true;
            const info = infoByHandle.get(model.handle);
            return `${model.label} ${model.handle} ${info?.description ?? ""}`.toLowerCase().includes(needle);
          })
          .map((model) => {
            const info = infoByHandle.get(model.handle);
            const modelProvider = model.handle.slice(0, model.handle.indexOf("/"));
            return {
              handle: model.handle,
              label: model.label || model.handle,
              provider: modelProvider,
              contextLength: info?.contextLength ?? null,
              inputPrice: info?.inputPricePerMillion ?? null,
              outputPrice: info?.outputPricePerMillion ?? null,
              tools: Boolean(info?.supportsTools),
              vision: Boolean(info?.supportsVision),
              reasoning: Boolean(info?.supportsReasoning),
              usage: info?.usage ?? 0,
              description: String(info?.description ?? "").slice(0, 260),
              selected: model.handle === getSettings().lastModel,
            };
          })
          .sort((a, b) => b.usage - a.usage || a.label.localeCompare(b.label));
        return {
          ok: true,
          models: rows.slice(0, Math.max(1, Number(query.limit) || 1000)),
          total: rows.length,
          totalAll: apiModels.length,
          providers,
          selected: getSettings().lastModel || "",
        };
      },
      respondPortalApproval: async (conversationId, requestId, decision) => {
        respondRuntimeApproval(conversationId, requestId, decision as never);
        return { ok: true };
      },
      selectPortalModel: async (handle) => {
        const models = await portalModels();
        if (!models.some((model) => model.handle === handle)) {
          return { ok: false, error: "That model is not available from the connected providers." };
        }
        updateSettings({ lastModel: handle });
        portalModelCache = null;
        const agentId = readPortalContext().agentId ?? getSettings().agentId;
        if (agentId && isPortalApiHandle(handle)) {
          await updateAgent(agentId, { model: handle }).catch(() => undefined);
        }
        broadcast({ type: "models.changed" });
        return { ok: true, model: handle };
      },
      // The renderer shows the phone's own message as a bubble right away, then
      // opens the chat and streams the turn live as its rows arrive.
      onProgress: (conversationId, progress) => {
        broadcast({ type: "turn.progress", conversationId, ...progress });
      },
      onSent: (conversationId, text, otid) => {
        portalTurns.add(conversationId);
        // Show only the user's own words in the desktop bubble; harness guidance
        // appended for the model stays in the raw stored message for Inspect.
        broadcast({ type: "portal.sent", conversationId, text: visibleUserText(text), otid });
        broadcast({ type: "portal.open", conversationId });
      },
      log: (line) => console.log(line),
    });
    registerLocalSendHandler((input) => portalBridge?.noteUserMessage(input.conversationId, visibleUserText(input.text), input.otid));
    initRuntime((event) => {
      broadcast(event);
      portalBridge?.publish(event);
      // A phone turn can finish while the desktop missed live row updates
      // (asleep/minimised/another draft). Pull the finished transcript once.
      if (event.type === "turn.finished" && portalTurns.delete(event.conversationId)) {
        broadcast({ type: "portal.open", conversationId: event.conversationId });
      }
    });
    ipcMain.on("app:renderer-ready", () => {
      showMainWindow();
      broadcast({ type: "performance.updated", status: getPerformanceStatus() });
    });
    createSplash();
    createWindow();
    revealSplashTimer = setTimeout(() => showMainWindow(), 15_000);
    setupPerformanceMode();
    // Pre-start gate: if a game/heavy GPU workload is already running, hold
    // local model loading until the machine frees up (auto-recheck every 15s).
    void beginPerformanceStartupCheck().then((held) => {
      if (!held) bootLocalModels();
    });
    // Device pairing for the phone portal: watch for requests and show the
    // small approval window when one arrives.
    setInterval(() => void pollPairing(), PAIR_POLL_MS);
    void pollPairing();
    // Baseline first, so a signal from an earlier run is not replayed.
    lastPortalNonce = readPortalNonce();
    setInterval(pollPortalOpen, 1_500);

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (!isMac) app.quit();
  });

  // Stop running turns and the Letta runtime, free the loaded model, then exit.
  // `app.exit` is used for the last step because the quit sequence was already
  // interrupted once.
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    void promptQuitAndExit();
  });

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => app.quit());
  }
}
