/* Loopback HTTP bridge for the LettaRemote phone portal: receives portal sends, mirrors desktop turns, exposes conversation/read/send routes. */
import http from "node:http";
import type { AppEvent } from "../types.js";
import { visibleUserText } from "./transcript.js";

/**
 * Loopback bridge for the LettaRemote phone portal.
 *
 * The desktop app owns the runtime, so a turn started from the phone is run
 * here - the desktop shows it live (turn.rows / turn.activity / turn.finished
 * already stream to the renderer) and the portal reads the same event stream
 * over GET /portal/events to mirror it on the phone.
 */

export type PortalSendInput = {
  agentId: string;
  conversationId: string | null;
  text: string;
  cwd: string;
  /** Client message id: lets the desktop show the phone's bubble with the same identity. */
  otid: string;
  /** Search policy for this turn; falls back to the desktop's current composer mode. */
  searchMode?: "auto" | "always" | "off";
  /** Voice conversation turn: turn the model's thinking off for a quick spoken reply. */
  fast?: boolean;
  model?: string;
  /** Names of desktop presets selected for this one portal turn. */
  presets?: string[];
};

export type PortalBridge = {
  publish: (event: AppEvent) => void;
  /** Record a user message so phone watchers get its bubble immediately. */
  noteUserMessage: (conversationId: string, text: string, otid: string) => void;
  close: () => void;
};

// The renderer's own sends (IPC `sendMessage`) do not pass through the bridge's
// HTTP send, so ipc.ts reports them through this hook for phone watchers.
type LocalSend = { conversationId: string; text: string; otid: string };
let localSendHandler: ((input: LocalSend) => void) | null = null;

export function registerLocalSendHandler(handler: (input: LocalSend) => void): void {
  localSendHandler = handler;
}

export function noteLocalUserSend(input: LocalSend): void {
  try {
    localSendHandler?.(input);
  } catch {
    // A phone-watching extra must never break a desktop send.
  }
}

type Subscriber = { conversationId: string; res: http.ServerResponse };

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function readJson(req: http.IncomingMessage, limit = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as unknown;
        resolve(data && typeof data === "object" ? (data as Record<string, unknown>) : {});
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  res.end(text);
}

export function startPortalBridge(options: {
  port: number;
  send: (input: PortalSendInput) => Promise<{ conversationId: string }>;
  activeAgent: () => string | null;
  activeConversation?: () => string | null;
  /** Current desktop composer search mode (auto/always/off). */
  activeSearchMode?: () => "auto" | "always" | "off";
  /** Fired once the turn is accepted: (conversationId, message text, message otid). */
  onSent?: (conversationId: string, text: string, otid: string) => void;
  /** Progress updates posted by local tools/scripts for a conversation. */
  onProgress?: (conversationId: string, progress: { percent: number; label: string; message?: string; done?: boolean; ts?: number }) => void;
  /** Stop a running turn (phone's stop button). */
  stop?: (conversationId: string) => void | Promise<void>;
  /** Web search for the phone's voice chat (uses the app's browser search). */
  search?: (query: string) => Promise<Array<{ title: string; url: string; snippet: string }>>;
  /** Live desktop conversations for the phone's on-demand Chats sheet. */
  listPortalConversations?: (agentId: string) => Promise<Array<Record<string, unknown>>>;
  /** Live transcript for one conversation, converted to portal row shapes. */
  loadPortalConversation?: (
    conversationId: string,
    limit: number,
  ) => Promise<{
    ok: boolean;
    conversation?: Record<string, unknown>;
    rows?: Array<Record<string, unknown>>;
    cwd?: string | null;
    contextWindowLimit?: number | null;
    contextPromptBudget?: number | null;
    maxTokens?: number | null;
    approvals?: Array<Record<string, unknown>>;
    error?: string;
  }>;
  /** Authoritative delete from the phone; removes the desktop local conversation. */
  deletePortalConversation?: (conversationId: string) => Promise<void>;
  /** Confirm a phone-sent message was stored in the desktop transcript. */
  verifyPortalMessage?: (conversationId: string, probe: string) => Promise<{ ok: boolean; messageId?: string }>;
  /** Whether a conversation still exists and its revision stamp. */
  portalConversationState?: (conversationId: string) => Promise<{ exists: boolean; rev?: string }>;
  /** Live model/engine/API status for the phone status bar. */
  getPortalState?: () => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Connected API models with catalog metadata for the phone Cookbook. */
  getPortalApiModels?: (query: { q?: string; provider?: string; limit?: number }) => Promise<Record<string, unknown>> | Record<string, unknown>;
  /** Select/persist an API model (or other listed model) from the phone. */
  selectPortalModel?: (handle: string) => Promise<{ ok: boolean; model?: string; error?: string }>;
  /** Answer a pending tool approval or AskUserQuestion from the phone. */
  respondPortalApproval?: (
    conversationId: string,
    requestId: string,
    decision: Record<string, unknown>,
  ) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
  log?: (line: string) => void;
}): PortalBridge {
  const subscribers = new Set<Subscriber>();

  // ---- per-conversation phone event log -------------------------------------
  // The same events a phone gets when IT starts the turn, kept in a replayable
  // buffer so the phone can also watch turns started from the desktop (or
  // anywhere else): GET /portal/tail?conversationId=&after=N replays them.
  type PhoneEvent = { seq: number; name: string; data: Record<string, unknown> };
  type PhoneTurn = {
    events: PhoneEvent[];
    seq: number;
    active: boolean;
    startedAt: number;
    textSent: Record<string, number>;
    toolsSeen: Set<string>;
    toolsDone: Set<string>;
  };
  const phoneTurns = new Map<string, PhoneTurn>();

  function phoneTurn(conversationId: string): PhoneTurn {
    let turn = phoneTurns.get(conversationId);
    if (!turn) {
      turn = {
        events: [],
        seq: 0,
        active: false,
        startedAt: Date.now(),
        textSent: {},
        toolsSeen: new Set<string>(),
        toolsDone: new Set<string>(),
      };
      phoneTurns.set(conversationId, turn);
    }
    return turn;
  }

  function emitPhone(conversationId: string, name: string, data: Record<string, unknown>): void {
    const turn = phoneTurn(conversationId);
    turn.seq += 1;
    turn.events.push({ seq: turn.seq, name, data });
    if (turn.events.length > 900) turn.events.splice(0, turn.events.length - 900);
  }

  function ingest(event: AppEvent): void {
    const conversationId =
      "conversationId" in event ? (event as { conversationId?: string }).conversationId : undefined;
    if (!conversationId) return;
    if (event.type === "turn.started") {
      const previous = phoneTurns.get(conversationId);
      phoneTurns.set(conversationId, {
        events: [],
        seq: previous?.seq ?? 0,
        active: true,
        startedAt: Date.now(),
        textSent: {},
        toolsSeen: new Set<string>(),
        toolsDone: new Set<string>(),
      });
      emitPhone(conversationId, "init", { conversationId });
      return;
    }
    const turn = phoneTurn(conversationId);
    if (event.type === "turn.rows") {
      for (const row of event.rows as Array<Record<string, unknown>>) {
        if (!row || typeof row !== "object") continue;
        const kind = row.kind;
        const key = String(row.key ?? "");
        // User rows are announced by noteUserMessage() when the send happens;
        // the transcript's own user rows arrive late and would duplicate them.
        if (kind === "user") {
          continue;
        } else if (kind === "assistant" || kind === "reasoning") {
          const full = String(row.text ?? "");
          const previous = turn.textSent[key] ?? 0;
          if (full.length > previous) {
            turn.textSent[key] = full.length;
            emitPhone(conversationId, kind === "assistant" ? "text" : "think", {
              delta: full.slice(previous),
              key,
              messageId: String(row.messageId ?? ""),
            });
          }
        } else if (kind === "tool_call") {
          const tid = String(row.toolCallId || key || "");
          if (!tid) continue;
          if (!turn.toolsSeen.has(tid)) {
            turn.toolsSeen.add(tid);
            let inputText: string;
            try {
              inputText = typeof row.toolInput === "string" ? row.toolInput : JSON.stringify(row.toolInput ?? {});
            } catch {
              inputText = String(row.toolInput ?? "");
            }
            emitPhone(conversationId, "tool", {
              id: tid,
              name: String(row.toolName || "tool"),
              input: inputText.slice(0, 600),
            });
          }
          const result = row.result as { content?: string; isError?: boolean } | undefined;
          if (result && typeof result === "object" && !turn.toolsDone.has(tid)) {
            turn.toolsDone.add(tid);
            emitPhone(conversationId, "tool_result", {
              id: tid,
              error: Boolean(result.isError),
              text: String(result.content ?? "").slice(0, 600),
            });
          } else if (row.status === "complete" && !turn.toolsDone.has(tid)) {
            turn.toolsDone.add(tid);
            emitPhone(conversationId, "tool_result", { id: tid, error: false, text: "" });
          }
        }
      }
    } else if (event.type === "turn.activity") {
      if (event.activity) {
        const label = event.activity === "Starting" || event.activity === "Booting model" ? "Booting up" : event.activity;
        emitPhone(conversationId, "status", { text: label });
      }
    } else if (event.type === "approval.requested") {
      const request = event.request as unknown as Record<string, unknown>;
      emitPhone(conversationId, "question", { request });
      emitPhone(conversationId, "status", { text: "Waiting for your answer" });
    } else if (event.type === "approval.resolved") {
      emitPhone(conversationId, "question_done", { requestId: String(event.requestId ?? "") });
    } else if (event.type === "turn.finished") {
      turn.active = false;
      emitPhone(conversationId, "done", {
        ok: !event.error,
        error: event.error ?? null,
        conversationId,
        durationMs: Math.max(0, Date.now() - turn.startedAt),
        usage: null,
      });
    }
  }

  function noteUserMessage(conversationId: string, text: string, otid: string): void {
    if (!conversationId || !text) return;
    const turn = phoneTurn(conversationId);
    if (!turn.active) {
      turn.active = true;
      turn.startedAt = Date.now();
    }
    emitPhone(conversationId, "user", { text, otid: otid || crypto.randomUUID() });
  }

  function publish(event: AppEvent): void {
    ingest(event);
    const conversationId =
      "conversationId" in event ? (event as { conversationId?: string }).conversationId : undefined;
    if (!conversationId || subscribers.size === 0) return;
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const sub of [...subscribers]) {
      if (sub.conversationId !== conversationId) continue;
      try {
        sub.res.write(payload);
        if (event.type === "turn.finished") {
          sub.res.end();
          subscribers.delete(sub);
        }
      } catch {
        subscribers.delete(sub);
      }
    }
  }

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const peer = req.socket.remoteAddress ?? "";
        const forwarded = req.headers["x-forwarded-for"] ?? req.headers["forwarded"];
        if (!LOOPBACK.has(peer) || forwarded) {
          sendJson(res, 404, { error: "not found" });
          return;
        }
        const url = new URL(req.url ?? "/", "http://127.0.0.1");
        if (req.method === "GET" && url.pathname === "/portal/ping") {
          sendJson(res, 200, { ok: true, agentId: options.activeAgent(), conversationId: options.activeConversation ? options.activeConversation() : null, searchMode: options.activeSearchMode ? options.activeSearchMode() : "off" });
          return;
        }
        if (req.method === "POST" && url.pathname === "/portal/stop") {
          const body = await readJson(req);
          const conversationId = typeof body.conversationId === "string" ? body.conversationId : "";
          if (!conversationId) {
            sendJson(res, 400, { ok: false, error: "conversationId required" });
            return;
          }
          try {
            await options.stop?.(conversationId);
            sendJson(res, 200, { ok: true });
          } catch (error) {
            sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "GET" && url.pathname === "/portal/search") {
          const query = (url.searchParams.get("q") ?? "").trim();
          if (!query) {
            sendJson(res, 400, { error: "q required" });
            return;
          }
          try {
            const hits = (await options.search?.(query)) ?? [];
            sendJson(res, 200, { hits: hits.slice(0, 6) });
          } catch (error) {
            sendJson(res, 200, { hits: [], error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "GET" && url.pathname === "/portal/conversations") {
          try {
            const agentId = (url.searchParams.get("agentId") || options.activeAgent() || "").trim();
            const conversations = agentId && options.listPortalConversations ? await options.listPortalConversations(agentId) : [];
            sendJson(res, 200, { ok: true, conversations });
          } catch (error) {
            sendJson(res, 500, { ok: false, conversations: [], error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "GET" && url.pathname === "/portal/conversation") {
          const conversationId = (url.searchParams.get("conversationId") || "").trim();
          const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get("limit") || 300) || 300));
          if (!conversationId) {
            sendJson(res, 400, { ok: false, error: "conversationId required" });
            return;
          }
          try {
            const result = (await options.loadPortalConversation?.(conversationId, limit)) ?? { ok: false, error: "bridge unsupported" };
            sendJson(res, result.ok ? 200 : 404, result);
          } catch (error) {
            sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "POST" && url.pathname === "/portal/delete") {
          const body = await readJson(req);
          const conversationId = typeof body.conversationId === "string" ? body.conversationId.trim() : "";
          if (!conversationId) {
            sendJson(res, 400, { ok: false, error: "conversationId required" });
            return;
          }
          try {
            await options.deletePortalConversation?.(conversationId);
            sendJson(res, 200, { ok: true });
          } catch (error) {
            sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "POST" && url.pathname === "/portal/verify") {
          const body = await readJson(req);
          const conversationId = typeof body.conversationId === "string" ? body.conversationId.trim() : "";
          const probe = typeof body.probe === "string" ? body.probe : "";
          if (!conversationId) {
            sendJson(res, 400, { ok: false, error: "conversationId required" });
            return;
          }
          try {
            const result = (await options.verifyPortalMessage?.(conversationId, probe)) ?? { ok: false };
            sendJson(res, 200, result);
          } catch (error) {
            sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "GET" && url.pathname === "/portal/watch") {
          const conversationId = (url.searchParams.get("conversationId") || "").trim();
          try {
            const result = conversationId && options.portalConversationState ? await options.portalConversationState(conversationId) : { exists: false };
            sendJson(res, 200, { ok: true, ...result });
          } catch (error) {
            sendJson(res, 500, { ok: false, exists: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "GET" && url.pathname === "/portal/tail") {
          const cid = url.searchParams.get("conversationId") ?? "";
          const after = Number(url.searchParams.get("after") ?? "0") || 0;
          const turn = cid ? phoneTurns.get(cid) : undefined;
          if (!cid || !turn) {
            sendJson(res, 200, { events: [], next: after, active: false, known: false });
            return;
          }
          sendJson(res, 200, {
            events: turn.events.filter((item) => item.seq > after),
            next: turn.seq,
            active: turn.active,
            known: true,
          });
          return;
        }
        if (req.method === "POST" && url.pathname === "/portal/progress") {
          const body = await readJson(req);
          const conversationId = String(body.conversationId ?? "");
          const percent = Math.max(0, Math.min(100, Number(body.percent ?? 0)));
          const progress = {
            percent,
            label: String(body.label ?? "WORKING"),
            message: body.message !== undefined ? String(body.message) : "",
            done: body.done === true,
            ts: Date.now(),
          };
          if (conversationId) options.onProgress?.(conversationId, progress);
          sendJson(res, 200, { ok: true });
          return;
        }
        if (req.method === "POST" && url.pathname === "/portal/send") {
          const body = await readJson(req);
          const text = String(body.text ?? "").trim();
          const agentId = String(body.agentId ?? options.activeAgent() ?? "").trim();
          const conversationId =
            typeof body.conversationId === "string" && body.conversationId ? body.conversationId : null;
          if (!text || !agentId) {
            sendJson(res, 400, { error: "text and agentId are required" });
            return;
          }
          const cwd = typeof body.cwd === "string" && body.cwd ? body.cwd : process.cwd();
          const otid = typeof body.otid === "string" && body.otid ? body.otid : crypto.randomUUID();
          const searchMode =
            body.searchMode === "auto" || body.searchMode === "always" || body.searchMode === "off"
              ? body.searchMode
              : options.activeSearchMode?.() ?? "off";
          const presets = Array.isArray(body.presets)
            ? body.presets.filter((name): name is string => typeof name === "string" && Boolean(name.trim()))
            : [];
          try {
            const summary = await options.send({
              agentId,
              conversationId,
              text,
              cwd,
              otid,
              searchMode,
              ...(body.fast === true ? { fast: true } : {}),
              ...(typeof body.model === "string" && body.model ? { model: body.model } : {}),
              ...(presets.length ? { presets } : {}),
            });
            noteUserMessage(summary.conversationId, visibleUserText(text), otid);
            options.onSent?.(summary.conversationId, text, otid);
            sendJson(res, 200, { ok: true, conversationId: summary.conversationId });
          } catch (error) {
            sendJson(res, 502, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "GET" && url.pathname === "/portal/events") {
          const conversationId = url.searchParams.get("conversationId") ?? "";
          if (!conversationId) {
            sendJson(res, 400, { error: "conversationId required" });
            return;
          }
          const sub: Subscriber = { conversationId, res };
          subscribers.add(sub);
          res.writeHead(200, {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store",
            Connection: "close",
            "X-Accel-Buffering": "no",
          });
          res.write(`event: connected\ndata: ${JSON.stringify({ conversationId })}\n\n`);
          req.on("close", () => {
            subscribers.delete(sub);
          });
          return;
        }
        if (req.method === "POST" && url.pathname === "/portal/approval") {
          try {
            const body = await readJson(req);
            const conversationId = typeof body.conversationId === "string" ? body.conversationId.trim() : "";
            const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
            const decision =
              body.decision && typeof body.decision === "object"
                ? (body.decision as Record<string, unknown>)
                : null;
            if (!conversationId || !requestId || !decision) {
              sendJson(res, 400, { ok: false, error: "conversationId, requestId and decision required" });
              return;
            }
            const result = (await options.respondPortalApproval?.(conversationId, requestId, decision)) ?? {
              ok: false,
              error: "approval response unsupported",
            };
            sendJson(res, result.ok ? 200 : 400, result);
          } catch (error) {
            sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "GET" && url.pathname === "/portal/state") {
          try {
            const state = (await options.getPortalState?.()) ?? { ok: false, error: "state unsupported" };
            sendJson(res, 200, { ok: true, ...state });
          } catch (error) {
            sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "GET" && url.pathname === "/portal/api-models") {
          try {
            const q = (url.searchParams.get("q") ?? "").trim();
            const provider = (url.searchParams.get("provider") ?? "").trim();
            const limit = Math.max(1, Math.min(2000, Number(url.searchParams.get("limit") || 1000) || 1000));
            const result = (await options.getPortalApiModels?.({ q, provider, limit })) ?? {
              ok: false,
              models: [],
              providers: [],
              error: "API model browsing unsupported",
            };
            sendJson(res, 200, result);
          } catch (error) {
            sendJson(res, 500, { ok: false, models: [], providers: [], error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (req.method === "POST" && url.pathname === "/portal/select-model") {
          try {
            const body = await readJson(req);
            const model = typeof body.model === "string" ? body.model.trim() : "";
            if (!model) {
              sendJson(res, 400, { ok: false, error: "model required" });
              return;
            }
            const result = (await options.selectPortalModel?.(model)) ?? { ok: false, error: "model selection unsupported" };
            sendJson(res, result.ok ? 200 : 400, result);
          } catch (error) {
            sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        sendJson(res, 404, { error: "not found" });
      } catch (error) {
        try {
          sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
        } catch {
          // response already closed
        }
      }
    })();
  });
  server.on("error", (error) => options.log?.(`portal bridge: ${error.message}`));
  server.listen(options.port, "127.0.0.1");

  return {
    publish,
    noteUserMessage,
    close: () => {
      for (const sub of subscribers) {
        try {
          sub.res.end();
        } catch {
          // already closed
        }
      }
      subscribers.clear();
      server.close();
    },
  };
}
