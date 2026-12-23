import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Fit = typeof import("../../src/electron/libs/fit");

let home: string;
let fit: Fit;

vi.mock("electron", () => ({
  app: { getPath: () => home },
}));

const SHARDS = [
  "Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-00001-of-00002.gguf",
  "Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-00002-of-00002.gguf",
];

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "oss-ui-resolve-"));
  // The scan reads USERPROFILE, not electron's app path: point it at the temp
  // home so the test never sees the real model library.
  vi.stubEnv("USERPROFILE", home);
  // LM Studio's library is one of the scanned folders; put the shard set there
  // exactly as a download leaves it, two directories deep.
  const dir = join(home, ".lmstudio", "models", "ISTA-DASLab", "Qwen4-35B-A3B-GSQ-RCO-GGUF");
  mkdirSync(dir, { recursive: true });
  for (const name of SHARDS) writeFileSync(join(dir, name), "gguf");
  vi.resetModules();
  fit = await import("../../src/electron/libs/fit");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("resolveGgufPath", () => {
  it("resolves a saved handle that kept the shard count to the first shard", () => {
    expect(fit.resolveGgufPath(SHARDS[0]!)).toBe(join(home, ".lmstudio", "models", "ISTA-DASLab", "Qwen4-35B-A3B-GSQ-RCO-GGUF", SHARDS[0]!));
  });

  it("resolves the short chip form with the shard suffix dropped", () => {
    expect(fit.resolveGgufPath("Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS.gguf")).toContain(SHARDS[0]!);
  });

  it("resolves the bare alias without the extension", () => {
    expect(fit.resolveGgufPath("Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS-00001-of-00002")).toContain(SHARDS[0]!);
  });

  it("resolves a path under a made-up llama.cpp prefix", () => {
    expect(fit.resolveGgufPath(`llama.cpp/${SHARDS[0]}`)).toContain(SHARDS[0]!);
  });

  it("returns null for a name that is not on disk", () => {
    expect(fit.resolveGgufPath("No-Such-Model.gguf")).toBeNull();
  });
});
