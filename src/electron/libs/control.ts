/* Direct client for app-server protocol calls the SDK does not wrap (providers, memory files); lazily connects/reconnects to the running app server. */
import { createAppServerClient, type AppServerClient } from "@letta-ai/letta-code/app-server-client";

/**
 * A direct connection to the Letta app server for the parts of its protocol
 * the SDK does not wrap yet: model provider setup and agent memory files.
 *
 * It runs beside the SDK client, on the same server. The connection opens on
 * first use and reopens if it drops.
 */

export type ControlTarget = { url: string; authToken?: string };

type Reply = { type: string; request_id?: string; success?: boolean; error?: string };

let target: ControlTarget | null = null;
let connection: Promise<AppServerClient> | null = null;

export function setControlTarget(next: ControlTarget | null): void {
  const previous = connection;
  target = next;
  connection = null;
  void previous?.then((client) => client.close()).catch(() => undefined);
}

function connect(): Promise<AppServerClient> {
  if (!target) return Promise.reject(new Error("Not connected to Letta."));
  if (connection) return connection;

  const opening: Promise<AppServerClient> = createAppServerClient(target)
    .connect()
    .then((client) => {
      client.onDisconnect(() => {
        if (connection === opening) connection = null;
      });
      return client;
    });
  opening.catch(() => {
    if (connection === opening) connection = null;
  });
  connection = opening;
  return opening;
}

function isReply(message: unknown, type: string, requestId: string): message is Reply {
  const reply = message as Reply | null;
  return reply?.type === type && reply.request_id === requestId;
}

/** Send one command and wait for its response. Throws if the server reports failure. */
export async function request<TResponse extends Reply>(
  type: string,
  body: Record<string, unknown>,
): Promise<TResponse> {
  const client = await connect();
  const requestId = client.nextRequestId(type);
  const response = await client.requestRaw<Reply & Record<string, unknown>>(
    { type, request_id: requestId, ...body },
    {
      predicate: (message): message is Reply & Record<string, unknown> =>
        isReply(message, `${type}_response`, requestId),
    },
  );
  if (response.success === false) throw new Error(response.error ?? `${type} failed.`);
  return response as unknown as TResponse;
}

/** Send a command whose response arrives in chunks, each ending with `done`. */
export async function requestChunks<TResponse extends Reply & { done: boolean }>(
  type: string,
  body: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<TResponse[]> {
  const client = await connect();
  const requestId = client.nextRequestId(type);

  return new Promise((resolve, reject) => {
    const chunks: TResponse[] = [];
    const finish = (error?: Error) => {
      clearTimeout(timer);
      stopListening();
      stopWatching();
      if (error) reject(error);
      else resolve(chunks);
    };
    const timer = setTimeout(() => finish(new Error(`${type} timed out.`)), timeoutMs);
    const stopWatching = client.onDisconnect(() => finish(new Error("Lost the connection to Letta.")));
    const stopListening = client.onMessage((message) => {
      if (!isReply(message, `${type}_response`, requestId)) return;
      const chunk = message as TResponse;
      if (chunk.success === false) {
        finish(new Error(chunk.error ?? `${type} failed.`));
        return;
      }
      chunks.push(chunk);
      if (chunk.done) finish();
    });
    client.sendRaw({ type, request_id: requestId, ...body });
  });
}

/** Which harness backend the server runs: "local" stores agents on its machine. */
export async function serverBackend(): Promise<string | null> {
  try {
    const client = await connect();
    return (await client.info()).backend ?? null;
  } catch {
    return null;
  }
}

/** Start a manual reflection (Dream) pass for a conversation. */
export async function runDream(
  agentId: string,
  conversationId: string,
  args = "",
): Promise<{ ok: boolean; output?: string; error?: string }> {
  try {
    const reply = await request<Reply & { output?: string }>("execute_command", {
      runtime: { agent_id: agentId, conversation_id: conversationId || "default" },
      command_id: "reflect",
      args,
    });
    return { ok: true, output: reply.output ?? "Started a reflection pass." };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Ask the app server to compact a conversation's in-context messages. */
export async function compactConversation(conversationId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await request("conversation_compact", { conversation_id: conversationId, body: {} });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export type ReflectionSettingsView = {
  agent_id: string;
  trigger: "off" | "step-count" | "compaction-event";
  step_count: number;
  merge: "auto" | "explicit";
  merge_instructions: string;
};

export async function getReflectionSettings(
  agentId: string,
  conversationId: string,
): Promise<ReflectionSettingsView | null> {
  const reply = await request<Reply & { reflection_settings?: ReflectionSettingsView | null }>(
    "get_reflection_settings",
    { runtime: { agent_id: agentId, conversation_id: conversationId || "default" } },
  );
  const settings = reply.reflection_settings ?? null;
  // Harness default is 25 steps; OSS-UI ships with Dream every 30 steps by default.
  if (settings && settings.trigger === "step-count" && settings.step_count === 25) {
    const migrated = { ...settings, step_count: 30 };
    void setReflectionSettings(agentId, conversationId, migrated).catch(() => undefined);
    return migrated;
  }
  return settings;
}

export async function setReflectionSettings(
  agentId: string,
  conversationId: string,
  settings: {
    trigger: "off" | "step-count" | "compaction-event";
    step_count: number;
    merge: "auto" | "explicit";
    merge_instructions: string;
  },
): Promise<{ ok: boolean; settings?: ReflectionSettingsView | null; error?: string }> {
  try {
    const reply = await request<Reply & { reflection_settings?: ReflectionSettingsView | null }>(
      "set_reflection_settings",
      {
        runtime: { agent_id: agentId, conversation_id: conversationId || "default" },
        settings,
        scope: "both",
      },
    );
    return { ok: true, settings: reply.reflection_settings ?? null };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
