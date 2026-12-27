import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureBundledSkills } from "../../src/electron/libs/bundledSkills";

const temps: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "letta-bundled-skills-"));
  temps.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("bundled deep-research skill seeding", () => {
  it("seeds SKILL.md, scripts and the revision marker into a clean home", () => {
    const home = tempDir();
    const sourceDir = join(process.cwd(), "src", "electron", "bundled-skills");
    const result = ensureBundledSkills({ home, sourceDir });
    expect(result.seeded).toContain("deep-research");
    const skill = join(home, ".letta", "skills", "deep-research", "SKILL.md");
    expect(existsSync(skill)).toBe(true);
    expect(readFileSync(skill, "utf8")).toContain("Completion Gate (mandatory)");
    expect(readFileSync(skill, "utf8")).toContain("Harness Notes (OSS-UI)");
    expect(existsSync(join(home, ".letta", "skills", "deep-research", "scripts", "research_session.py"))).toBe(true);
    expect(existsSync(join(home, ".letta", "skills", "deep-research", ".harness-version"))).toBe(true);
  });

  it("preserves edits when the bundled revision has already been seeded", () => {
    const home = tempDir();
    const sourceDir = join(process.cwd(), "src", "electron", "bundled-skills");
    ensureBundledSkills({ home, sourceDir });
    const skill = join(home, ".letta", "skills", "deep-research", "SKILL.md");
    writeFileSync(skill, "my custom deep research skill\n", "utf8");
    const second = ensureBundledSkills({ home, sourceDir });
    expect(second.seeded).toEqual([]);
    expect(readFileSync(skill, "utf8")).toBe("my custom deep research skill\n");
  });

  it("backs up an unknown pre-existing copy before installing the canonical skill", () => {
    const home = tempDir();
    const dir = join(home, ".letta", "skills", "deep-research");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), "custom user skill without gate\n", "utf8");
    const sourceDir = join(process.cwd(), "src", "electron", "bundled-skills");
    const result = ensureBundledSkills({ home, sourceDir });
    expect(result.seeded).toContain("deep-research");
    expect(readFileSync(join(dir, "SKILL.md.user-backup"), "utf8")).toBe("custom user skill without gate\n");
    expect(readFileSync(join(dir, "SKILL.md"), "utf8")).toContain("Completion Gate (mandatory)");
  });
});
