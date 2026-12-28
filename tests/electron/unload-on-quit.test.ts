// End-to-end check of the quit-time unload path: real model servers, then the
// exact functions main.ts calls on quit (getLoadedModels -> unloadModel).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

const binary = "C:/Users/PC/Documents/models/llama-cpp-b13331/llama-server.exe";
const gguf =
  "C:/Users/PC/.lmstudio/models/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF/Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf";
// fit.ts talks to Ollama on its fixed endpoint, so the test must too.
const OLLAMA = "http://127.0.0.1:11434";
// Never 8099: that is where a real llama-server usually runs, and this test
// unloads everything it finds. The probe list is configurable, so use a port of
// our own and leave a running server alone. This must run before fit.ts is
// imported, because imports are hoisted above every other statement and fit.ts
// reads the list once at module load -- hence the dynamic import in unloadAll.
const PORT = 8399;
process.env.OSS_UI_LLAMA_PORTS = String(PORT);
const { getLoadedModels, unloadModel } = await import("../../src/electron/libs/fit");

/** Exactly what unloadLoadedModels does on quit. */
async function unloadAll(): Promise<Array<{ ok: boolean; model: string } | undefined>> {
  const report = await getLoadedModels();
  return Promise.all(report.models.map((model) => unloadModel(model.name).catch(() => undefined)));
}

// Real server/model prerequisites only exist on a dev machine; CI has neither.
const hasLocalLlama = existsSync(binary) && existsSync(gguf);
const describeLocal = hasLocalLlama ? describe : describe.skip;

describeLocal("unload on quit", () => {
  it("stops a served llama-server that the app did not spawn", { timeout: 180_000 }, async () => {
    expect(existsSync(binary)).toBe(true);
    const child = spawn(binary, ["-m", gguf, "--host", "127.0.0.1", "--port", String(PORT), "-ngl", "0", "-c", "2048"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();

    // Wait until it answers, like loadModel does.
    let up = false;
    for (let i = 0; i < 240 && !up; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      up = (await getLoadedModels()).models.some((model) => model.port === PORT);
    }
    expect(up).toBe(true);

    const results = await unloadAll();
    expect(results.some((result) => result?.ok)).toBe(true);

    const after = await getLoadedModels();
    expect(after.models.some((model) => model.port === PORT)).toBe(false);
  });

  it("evicts an Ollama model reported by bare name", { timeout: 180_000 }, async () => {
    const reachable = await fetch(`${OLLAMA}/api/ps`, { signal: AbortSignal.timeout(2_000) }).then(
      (response) => response.ok,
      () => false,
    );
    if (!reachable) return;

    // Only unload what this test loaded: skip if a model is already resident.
    const resident = (await (await fetch(`${OLLAMA}/api/ps`)).json()) as { models?: unknown[] };
    if ((resident.models?.length ?? 0) > 0) return;

    const model = "qwen3:8b";
    const load = await fetch(`${OLLAMA}/api/generate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, prompt: "hi", stream: false, keep_alive: "5m" }),
      signal: AbortSignal.timeout(150_000),
    });
    if (!load.ok) return;

    // The quit path only knows names, never the word "ollama".
    const name = (((await (await fetch(`${OLLAMA}/api/ps`)).json()) as {
      models: Array<{ name: string }>;
    }).models[0] ?? {}).name;
    expect(name).toBeTruthy();

    const result = await unloadModel(name!);
    expect(result.ok).toBe(true);

    const after = (await (await fetch(`${OLLAMA}/api/ps`)).json()) as { models?: unknown[] };
    expect(after.models?.length ?? 0).toBe(0);
  });

  it("unloads a served model picked by its alias without .gguf", { timeout: 180_000 }, async () => {
    expect(existsSync(binary)).toBe(true);
    const child = spawn(binary, ["-m", gguf, "--host", "127.0.0.1", "--port", String(PORT), "-ngl", "0", "-c", "2048"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();

    let up = false;
    for (let i = 0; i < 240 && !up; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      up = (await getLoadedModels()).models.some((model) => model.port === PORT);
    }
    expect(up).toBe(true);

    // What the app remembers and the picker shows: the file name without
    // ".gguf". The server reports the name with it, and a mismatch here left
    // the model loaded after quit.
    const served = (await getLoadedModels()).models.find((model) => model.port === PORT);
    const alias = (served?.file ?? "").replace(/\.gguf$/i, "");
    expect(alias).toBeTruthy();

    const result = await unloadModel(alias);
    expect(result.ok).toBe(true);

    const after = await getLoadedModels();
    expect(after.models.some((model) => model.port === PORT)).toBe(false);
  });
});
