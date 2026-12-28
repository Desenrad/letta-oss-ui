import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Settings = typeof import("../../src/electron/libs/settings");

let userData: string;
let settings: Settings;

vi.mock("electron", () => ({
  app: { getPath: () => userData },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  },
}));

const savedFile = () => readFileSync(join(userData, "settings.json"), "utf8");

/** Load the module again, as a restarted app would. */
async function restart() {
  vi.resetModules();
  settings = await import("../../src/electron/libs/settings");
}

beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), "oss-ui-settings-"));
  for (const name of [
    "LETTA_BACKEND",
    "LETTA_API_KEY",
    "LETTA_BASE_URL",
    "LETTA_SERVER_URL",
    "LETTA_SERVER_TOKEN",
    "LETTA_APP_SERVER_TOKEN",
  ]) {
    vi.stubEnv(name, "");
  }
  await restart();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(userData, { recursive: true, force: true });
});

describe("local only", () => {
  it("always reports the local backend, whatever the environment says", async () => {
    vi.stubEnv("LETTA_BACKEND", "REMOTE");
    vi.stubEnv("LETTA_API_KEY", "sk-env");
    vi.stubEnv("LETTA_SERVER_URL", "ws://server:4500");
    await restart();
    expect(settings.getConnectionConfig()).toMatchObject({
      backend: "local",
      apiKey: "",
      serverUrl: "",
      apiBaseUrl: "",
    });
  });

  it("ignores a stored cloud backend", async () => {
    settings.updateSettings({ backend: "cloud" });
    await restart();
    expect(settings.getConnectionConfig().backend).toBe("local");
  });

  it("never reports a cloud API key as configured", () => {
    settings.updateSettings({ apiKey: "sk-secret" });
    expect(settings.getSettings().hasApiKey).toBe(false);
    expect(savedFile()).not.toContain("sk-secret");
  });
});

describe("agent selection", () => {
  const DEV = "agent-local-dev";

  it("remembers an explicitly selected agent across a restart", async () => {
    settings.updateSettings({ agentId: DEV });
    await restart();
    expect(settings.getSettings().agentId).toBe(DEV);
  });

  it("keeps the preference when only unrelated settings change", async () => {
    settings.updateSettings({ agentId: DEV });
    settings.updateSettings({ permissionMode: "acceptEdits" });
    await restart();
    expect(settings.getSettings().agentId).toBe(DEV);
  });
});

describe("search settings", () => {
  it("round-trips the SearXNG URL and the Brave key", async () => {
    settings.updateSettings({
      searxngUrl: " http://127.0.0.1:8080 ",
      braveApiKey: "BSA-key",
    });
    await restart();
    const config = settings.getSearchConfig();
    expect(config.searxngUrl).toBe("http://127.0.0.1:8080");
    expect(config.braveApiKey).toBe("BSA-key");
  });
});

describe("defaults", () => {
  it("starts with sane values for a fresh install", () => {
    const current = settings.getSettings();
    expect(current.backend).toBe("local");
    expect(current.permissionMode).toBe("standard");
    expect(current.liteMode).toBe(false);
    expect(current.searxngUrl).toBe("");
  });

  it("does not ask for a reconnect when a setting changes", () => {
    expect(settings.updateSettings({ permissionMode: "unrestricted" }).connectionChanged).toBe(
      false,
    );
  });
});

describe("voice capture timings", () => {
  it("uses the documented defaults on a fresh profile", () => {
    const fresh = settings.getSettings();
    expect(fresh.voicePauseMs).toBe(3000);
    expect(fresh.voiceNoSpeechMs).toBe(9000);
    expect(fresh.voiceMaxRecordMs).toBe(60000);
    expect(fresh.voiceFollowupMs).toBe(15000);
    expect(fresh.voiceRmsThreshold).toBe(0.012);
  });

  it("clamps out-of-range timings and persists them", async () => {
    settings.updateSettings({
      voicePauseMs: 50,
      voiceNoSpeechMs: 999999,
      voiceMaxRecordMs: 10,
      voiceFollowupMs: 999999,
      voiceRmsThreshold: 1,
    });
    await restart();
    const saved = settings.getSettings();
    expect(saved.voicePauseMs).toBe(800);
    expect(saved.voiceNoSpeechMs).toBe(30000);
    expect(saved.voiceMaxRecordMs).toBe(15000);
    expect(saved.voiceFollowupMs).toBe(60000);
    expect(saved.voiceRmsThreshold).toBe(0.06);
  });
});
