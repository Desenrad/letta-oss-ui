/* Voice subsystem bridge: voice list/settings, speech synthesis, transcription, mic/device tests and audio helpers. */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type VoiceResult = { ok: boolean; text?: string; error?: string };
export type VoiceSpeakResult = { ok: boolean; audioBase64?: string; error?: string };

/**
 * Voice uses the local LettaRemote voice service (faster-whisper + Piper) when
 * it is running. URL and token can be overridden with env vars; by default the
 * service and its token live in Documents/LettaRemote.
 */
function voiceConfig(): { base: string; token: string } | null {
  const base = (
    process.env.OSS_UI_VOICE_URL ||
    process.env.LETTA_REMOTE_URL ||
    "http://127.0.0.1:9880"
  ).replace(/\/+$/, "");
  let token = process.env.OSS_UI_VOICE_TOKEN || process.env.LETTA_REMOTE_TOKEN || "";
  if (!token) {
    const candidates = [
      ...(process.env.LETTA_REMOTE_CONFIG ? [process.env.LETTA_REMOTE_CONFIG] : []),
      join(homedir(), "Documents", "LettaRemote", "portal_config.json"),
      join(homedir(), "LettaRemote", "portal_config.json"),
    ];
    for (const candidate of candidates) {
      if (!existsSync(candidate)) continue;
      try {
        const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { token?: unknown };
        if (typeof parsed.token === "string" && parsed.token) {
          token = parsed.token;
          break;
        }
      } catch {
        // try the next location
      }
    }
  }
  return token ? { base, token } : null;
}

function unavailable(reason: string): { ok: false; error: string } {
  return { ok: false, error: reason };
}

export async function voiceTranscribe(audioBase64: string, contentType: string): Promise<VoiceResult> {
  const config = voiceConfig();
  if (!config) {
    return unavailable(
      "Voice service is not configured. Start LettaRemote, or set OSS_UI_VOICE_URL and OSS_UI_VOICE_TOKEN.",
    );
  }
  try {
    const audio = Buffer.from(audioBase64, "base64");
    if (audio.length === 0) return unavailable("empty recording");
    const response = await fetch(`${config.base}/api/voice/transcribe`, {
      method: "POST",
      headers: {
        Cookie: `lr_portal=${config.token}`,
        "Content-Type": contentType || "audio/webm",
        Origin: config.base,
      },
      body: audio,
      signal: AbortSignal.timeout(120_000),
    });
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean; text?: string; error?: string };
    if (!response.ok || body.ok === false) {
      return unavailable(body.error || `voice service HTTP ${response.status}`);
    }
    return { ok: true, text: String(body.text ?? "") };
  } catch (error) {
    return unavailable(`voice service unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function voiceSpeak(text: string): Promise<VoiceSpeakResult> {
  const config = voiceConfig();
  if (!config) {
    return unavailable(
      "Voice service is not configured. Start LettaRemote, or set OSS_UI_VOICE_URL and OSS_UI_VOICE_TOKEN.",
    );
  }
  const clean = String(text || "").trim().slice(0, 900);
  if (!clean) return { ok: true, audioBase64: "" };
  try {
    const response = await fetch(`${config.base}/api/voice/speak`, {
      method: "POST",
      headers: {
        Cookie: `lr_portal=${config.token}`,
        "Content-Type": "application/json",
        Origin: config.base,
      },
      body: JSON.stringify({ text: clean }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string };
      return unavailable(body.error || `voice service HTTP ${response.status}`);
    }
    const audio = Buffer.from(await response.arrayBuffer());
    return { ok: true, audioBase64: audio.toString("base64") };
  } catch (error) {
    return unavailable(`voice service unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export type VoiceOption = {
  name: string;
  language: string;
  style: string;
  description: string;
};

export type VoiceBackendOption = {
  id: string;
  label: string;
  note: string;
  default_voice: string;
  styles: string[];
  voices: VoiceOption[];
  available: boolean;
};

export type VoiceSettingsPayload = {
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
  backends: VoiceBackendOption[];
};

export type VoiceTestResult = {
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

function requireConfig(): { base: string; token: string } {
  const config = voiceConfig();
  if (!config) {
    throw new Error("Voice service is not configured. Start LettaRemote, or set OSS_UI_VOICE_URL and OSS_UI_VOICE_TOKEN.");
  }
  return config;
}

export async function getVoiceSettings(): Promise<VoiceSettingsPayload> {
  const config = requireConfig();
  const response = await fetch(`${config.base}/api/voice/settings`, {
    headers: { Cookie: `lr_portal=${config.token}`, Origin: config.base, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`voice service HTTP ${response.status}`);
  return (await response.json()) as VoiceSettingsPayload;
}

export async function setVoiceSettings(input: {
  backend: string;
  voice: string;
  style?: string;
  speed?: number;
  wake_name?: string;
}): Promise<VoiceSettingsPayload> {
  const config = requireConfig();
  const response = await fetch(`${config.base}/api/voice/settings`, {
    method: "POST",
    headers: { Cookie: `lr_portal=${config.token}`, Origin: config.base, "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await response.json().catch(() => ({}))) as VoiceSettingsPayload & { ok?: boolean; error?: string };
  if (!response.ok || body.ok === false) throw new Error(body.error || `voice service HTTP ${response.status}`);
  return body;
}

export async function stopVoice(): Promise<{ ok: boolean; error?: string }> {
  const config = requireConfig();
  const response = await fetch(`${config.base}/api/voice/unload`, {
    method: "POST",
    headers: { Cookie: `lr_portal=${config.token}`, Origin: config.base, "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!response.ok || body.ok === false) return { ok: false, error: body.error || `voice service HTTP ${response.status}` };
  return { ok: true };
}

export async function testVoice(): Promise<VoiceTestResult> {
  const config = requireConfig();
  const response = await fetch(`${config.base}/api/voice/test`, {
    method: "POST",
    headers: { Cookie: `lr_portal=${config.token}`, Origin: config.base, "Content-Type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(90_000),
  });
  return (await response.json()) as VoiceTestResult;
}
