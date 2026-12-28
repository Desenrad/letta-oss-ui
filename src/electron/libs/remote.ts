/* Phone portal host API: pending approvals, paired devices, and revoke actions. */
import type { RemoteHostState } from "../types.js";

function portalBase(): string {
  return (process.env.OSS_UI_PORTAL_URL ?? "http://127.0.0.1:9880").replace(/\/+$/, "");
}

async function getJson(path: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${portalBase()}${path}`, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(4_000),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new Error(String(body.error || `portal HTTP ${response.status}`));
  return body;
}

async function postJson(path: string, payload: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(`${portalBase()}${path}`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4_000),
    });
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!response.ok || body.ok === false) return { ok: false, error: body.error || `portal HTTP ${response.status}` };
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getRemoteState(): Promise<RemoteHostState> {
  try {
    const body = await getJson("/api/host/state");
    return {
      ok: true,
      requests: Array.isArray(body.requests) ? (body.requests as RemoteHostState["requests"]) : [],
      devices: Array.isArray(body.devices) ? (body.devices as RemoteHostState["devices"]) : [],
      blocks: Array.isArray(body.blocks) ? (body.blocks as RemoteHostState["blocks"]) : [],
    };
  } catch (error) {
    return { ok: false, requests: [], devices: [], error: error instanceof Error ? error.message : String(error) };
  }
}

export async function approveRemoteRequest(
  id: string,
  scope: "full" | "temp",
  durationSeconds?: number,
): Promise<{ ok: boolean; error?: string }> {
  return postJson("/api/host/approve", { id, scope, ...(scope === "temp" ? { durationSeconds: durationSeconds || 3600 } : {}) });
}

export async function denyRemoteRequest(id: string): Promise<{ ok: boolean; error?: string }> {
  return postJson("/api/host/deny", { id });
}

export async function revokeRemoteDevice(id: string): Promise<{ ok: boolean; error?: string }> {
  return postJson("/api/host/revoke", { id });
}

export async function unblockRemoteConnection(ip: string): Promise<{ ok: boolean; error?: string }> {
  return postJson("/api/host/unblock", { ip });
}

export async function archiveRemoteBlock(ip: string): Promise<{ ok: boolean; error?: string }> {
  return postJson("/api/host/archive-block", { ip });
}
