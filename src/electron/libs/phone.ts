/* Detect Tailscale and expose a private MagicDNS phone link without leaking LAN IPs. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { PhoneLinkInfo } from "../types.js";

const execFileAsync = promisify(execFile);

function tailscaleCandidates(): string[] {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const programFiles = process.env.ProgramFiles || "C:\\Program Files";
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    candidates.push(join(programFiles, "Tailscale", "tailscale.exe"));
    candidates.push(join(localAppData, "Tailscale", "tailscale.exe"));
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Tailscale.app/Contents/MacOS/Tailscale");
  }
  candidates.push("tailscale");
  return [...new Set(candidates)].filter((candidate) => candidate === "tailscale" || existsSync(candidate));
}

async function runTailscale(args: string[]): Promise<string | null> {
  for (const binary of tailscaleCandidates()) {
    try {
      const { stdout } = await execFileAsync(binary, args, {
        timeout: 5_000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      });
      return String(stdout || "");
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (code === "ENOENT") continue;
      // Tailscale returns non-zero when stopped/not logged in; its JSON may still be on stdout.
      const stdout = (error as { stdout?: unknown }).stdout;
      if (typeof stdout === "string" && stdout.trim()) return stdout;
    }
  }
  return null;
}

function portalTarget(): { origin: string; port: string } {
  try {
    const url = new URL(process.env.OSS_UI_PORTAL_URL || "http://127.0.0.1:9880");
    return { origin: url.origin, port: url.port || (url.protocol === "https:" ? "443" : "80") };
  } catch {
    return { origin: "http://127.0.0.1:9880", port: "9880" };
  }
}

async function portalRunning(target: { origin: string }): Promise<boolean> {
  try {
    const response = await fetch(`${target.origin}/login`, {
      redirect: "manual",
      signal: AbortSignal.timeout(1_500),
    });
    return response.status > 0;
  } catch {
    return false;
  }
}

function parseServeMapping(raw: string | null, hostname: string | null, portalPort: string): { configured: boolean; externalPort: string | null } {
  if (!raw) return { configured: false, externalPort: null };
  try {
    const doc = JSON.parse(raw) as {
      Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
    };
    for (const [webKey, entry] of Object.entries(doc.Web || {})) {
      const handlers = Object.values(entry?.Handlers || {});
      const matches = handlers.some((handler) => {
        const proxy = String(handler?.Proxy || "");
        return proxy.endsWith(`127.0.0.1:${portalPort}`) || proxy.endsWith(`localhost:${portalPort}`);
      });
      if (!matches) continue;
      const port = webKey.slice(webKey.lastIndexOf(":") + 1);
      if (!hostname || webKey.toLowerCase().startsWith(hostname.toLowerCase())) {
        return { configured: true, externalPort: port || "443" };
      }
    }
  } catch {
    // fall through
  }
  return { configured: false, externalPort: null };
}

export async function getPhoneLinkInfo(): Promise<PhoneLinkInfo> {
  const target = portalTarget();
  const portalPort = target.port;
  const portal = await portalRunning(target);
  const statusRaw = await runTailscale(["status", "--json"]);
  if (!statusRaw) {
    return {
      tailscaleInstalled: false,
      tailscaleOnline: false,
      state: "not-installed",
      hostname: null,
      phoneUrl: null,
      serveConfigured: false,
      portalRunning: portal,
      detail: "Tailscale is not detected on this PC.",
      portalPort,
      servePort: null,
      serveCommand: portalPort === "9880" ? "tailscale serve --bg http://127.0.0.1:9880" : `tailscale serve --bg --https=8443 http://127.0.0.1:${portalPort}`,
    };
  }
  let parsed: {
    BackendState?: string;
    Self?: { DNSName?: string; Online?: boolean };
  } = {};
  try {
    parsed = JSON.parse(statusRaw);
  } catch {
    return {
      tailscaleInstalled: true,
      tailscaleOnline: false,
      state: "error",
      hostname: null,
      phoneUrl: null,
      serveConfigured: false,
      portalRunning: portal,
      detail: "Could not read Tailscale status.",
      portalPort,
      servePort: null,
      serveCommand: portalPort === "9880" ? "tailscale serve --bg http://127.0.0.1:9880" : `tailscale serve --bg --https=8443 http://127.0.0.1:${portalPort}`,
    };
  }
  const backendState = String(parsed.BackendState || "");
  const online = backendState === "Running" && parsed.Self?.Online !== false;
  const dns = String(parsed.Self?.DNSName || "").replace(/\.$/, "").trim().toLowerCase();
  // Only ever expose the MagicDNS .ts.net name; never return LAN or tailnet IPs.
  const hostname = dns.endsWith(".ts.net") && /^[a-z0-9][a-z0-9.-]*\.ts\.net$/.test(dns) ? dns : null;
  const serveOutput = online ? await runTailscale(["serve", "status", "--json"]) : null;
  const mapping = parseServeMapping(serveOutput, hostname, portalPort);
  const serveConfigured = mapping.configured;
  const servePort = mapping.externalPort;
  const desiredPort = servePort || (portalPort === "9880" ? "443" : "8443");
  const serveCommand =
    desiredPort === "443"
      ? `tailscale serve --bg http://127.0.0.1:${portalPort}`
      : `tailscale serve --bg --https=${desiredPort} http://127.0.0.1:${portalPort}`;
  const state: PhoneLinkInfo["state"] = !online
    ? backendState === "NeedsLogin"
      ? "needs-login"
      : "stopped"
    : hostname
      ? "ready"
      : "error";
  return {
    tailscaleInstalled: true,
    tailscaleOnline: online,
    state,
    hostname,
    phoneUrl:
      state === "ready" && hostname && serveConfigured
        ? servePort && servePort !== "443"
          ? `https://${hostname}:${servePort}`
          : `https://${hostname}`
        : null,
    serveConfigured,
    portalRunning: portal,
    portalPort,
    servePort,
    serveCommand,
    detail: !online
      ? backendState === "NeedsLogin"
        ? "Tailscale is installed but needs you to sign in."
        : "Tailscale is installed but not connected."
      : !hostname
        ? "Tailscale is connected, but MagicDNS did not return a .ts.net name."
        : serveConfigured
          ? "Phone access is ready through Tailscale."
          : "Tailscale is connected, but HTTPS Serve is not proxying to the mobile portal yet.",
  };
}
