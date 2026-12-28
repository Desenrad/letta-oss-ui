/*
 * Bundled skills shipped with OSS-UI. The harness seeds these into the shared
 * Letta global skills directory (~/.letta/skills) so every agent created or
 * used by the app gets the same reliable skill without depending on a
 * per-machine manual install.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const BUNDLED_SKILLS_REVISION = "2026-12-27";
const MARKER = ".harness-version";
const BUNDLED_SKILL_NAMES = ["deep-research"] as const;

function sourceCandidates(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  return [
    // dev + packaged app.asar: dist-electron/libs -> repo/app root -> src/electron/bundled-skills
    join(here, "..", "..", "src", "electron", "bundled-skills"),
    join(process.cwd(), "src", "electron", "bundled-skills"),
  ];
}

function findSourceDir(override?: string): string | null {
  if (override) return existsSync(override) ? override : null;
  for (const candidate of sourceCandidates()) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function readIfExists(path: string): string | null {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  } catch {
    return null;
  }
}

function copyDirFiles(from: string, to: string): void {
  if (!existsSync(from)) return;
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from)) {
    if (entry === "sessions" || entry.startsWith(".")) continue;
    const source = join(from, entry);
    const target = join(to, entry);
    try {
      if (statSync(source).isDirectory()) {
        copyDirFiles(source, target);
      } else {
        copyFileSync(source, target);
      }
    } catch {
      // best effort per file
    }
  }
}

export type BundledSkillsResult = {
  sourceDir: string | null;
  targetDir: string;
  seeded: string[];
};

/**
 * Seed/refresh bundled skills into the global skills directory.
 * Existing user edits are preserved while the revision marker matches; an
 * unknown pre-existing skill without our revision marker is backed up before
 * the canonical version is written. Pass home/sourceDir in tests.
 */
export function ensureBundledSkills(options: { home?: string; sourceDir?: string } = {}): BundledSkillsResult {
  const home = options.home ?? homedir();
  const lettaHome = process.env.LETTA_HOME?.trim() || join(home, ".letta");
  const targetDir = join(lettaHome, "skills");
  const sourceDir = findSourceDir(options.sourceDir);
  const seeded: string[] = [];
  if (!sourceDir) return { sourceDir: null, targetDir, seeded };

  for (const name of BUNDLED_SKILL_NAMES) {
    const from = join(sourceDir, name);
    const canonical = readIfExists(join(from, "SKILL.md"));
    if (!canonical) continue;
    const to = join(targetDir, name);
    const markerPath = join(to, MARKER);
    const marker = readIfExists(markerPath)?.trim();
    if (marker === BUNDLED_SKILLS_REVISION) continue;

    const existing = readIfExists(join(to, "SKILL.md"));
    if (existing && existing !== canonical && !existing.includes("Completion Gate (mandatory)")) {
      try {
        writeFileSync(join(to, "SKILL.md.user-backup"), existing, "utf8");
      } catch {
        // backup is best effort
      }
    }
    try {
      mkdirSync(to, { recursive: true });
      writeFileSync(join(to, "SKILL.md"), canonical, "utf8");
      const scriptsFrom = join(from, "scripts");
      if (existsSync(scriptsFrom)) copyDirFiles(scriptsFrom, join(to, "scripts"));
      writeFileSync(markerPath, `${BUNDLED_SKILLS_REVISION}\n`, "utf8");
      seeded.push(name);
    } catch {
      // A filesystem problem must never prevent the app from starting.
    }
  }
  return { sourceDir, targetDir, seeded };
}
