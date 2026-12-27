import { describe, expect, it } from "vitest";
import {
  buildCpuModel,
  cpuFolderOf,
  pcbRoute,
  projectCpuPoint,
} from "../../src/ui/components/memoryCpuLayout";
import type { MemoryCommit, MemoryFile } from "../../src/electron/types";

const NOW = new Date("2026-12-27T00:00:00Z").getTime();
const DAY = 86_400_000;

function file(path: string, content: string, size = 2048, kind: MemoryFile["kind"] = "markdown"): MemoryFile {
  return { path, system: false, description: `desc ${path}`, content, size, kind };
}
function commit(timestamp: number, files: string[]): MemoryCommit {
  return { sha: `sha${timestamp}`, message: "update", timestamp, author: null, files };
}

describe("CPU die memory layout", () => {
  const files: MemoryFile[] = [
    file("persona.md", "Who the agent is. See [[human]].", 3000),
    file("human.md", "Who the human is.", 2800),
    file("ai/aiview.md", "Camera app. See [[welding/welding]].", 4096),
    file("ai/local-setup.md", "Local setup and models.", 2200),
    file("ai/MEMORY.md", "# AI index", 512),
    file("welding/welding.md", "Welding notes.", 2000),
    file("skills/code/SKILL.md", "Skill instructions.", 1800),
    file("profile.png", "", 500, "image"),
    file("stale.md", "A stale root note.", 700),
  ];
  const commits: MemoryCommit[] = [
    commit(NOW - 1 * DAY, ["persona.md", "ai/aiview.md"]),
    commit(NOW - 2 * DAY, ["human.md", "ai/aiview.md"]),
    commit(NOW - 12 * DAY, ["welding/welding.md", "skills/code/SKILL.md"]),
    commit(NOW - 100 * DAY, ["profile.png"]),
  ];

  it("normalizes root files to system and folders to their first segment", () => {
    expect(cpuFolderOf("persona.md")).toBe("system");
    expect(cpuFolderOf("ai/aiview.md")).toBe("ai");
    expect(cpuFolderOf("skills/code/SKILL.md")).toBe("skills");
  });

  it("places persona and human in the central socket and excludes them from banks", () => {
    const model = buildCpuModel(files, commits, { now: NOW });
    const persona = model.chips.find((chip) => chip.path === "persona.md")!;
    const human = model.chips.find((chip) => chip.path === "human.md")!;
    expect(persona.anchor).toBe(true);
    expect(human.anchor).toBe(true);
    expect(persona.kind).toBe("core");
    expect(human.kind).toBe("core");
    const pkg = model.centerPackage;
    for (const anchor of [persona, human]) {
      expect(Math.abs(anchor.x)).toBeLessThan(pkg.w / 2);
      expect(Math.abs(anchor.z)).toBeLessThan(pkg.d / 2);
    }
    expect(model.banks.some((bank) => bank.folder === "core")).toBe(false);
    expect(new Set(model.banks.map((bank) => bank.folder))).toEqual(
      new Set(["system", "ai", "skills", "welding"]),
    );
  });

  it("lays out every non-anchor file inside its bank and bounded board", () => {
    const model = buildCpuModel(files, commits, { now: NOW });
    expect(model.chips).toHaveLength(files.length);
    for (const chip of model.chips) {
      expect(chip.x).toBeGreaterThanOrEqual(model.bounds.minX);
      expect(chip.x).toBeLessThanOrEqual(model.bounds.maxX);
      expect(chip.z).toBeGreaterThanOrEqual(model.bounds.minZ);
      expect(chip.z).toBeLessThanOrEqual(model.bounds.maxZ);
      if (!chip.anchor) {
        const bank = model.banks.find((item) => item.folder === chip.folder)!;
        expect(Math.abs(chip.x - bank.x)).toBeLessThanOrEqual(bank.w / 2);
        expect(Math.abs(chip.z - bank.z)).toBeLessThanOrEqual(bank.d / 2);
      }
    }
    const bankLabels = model.banks.map((bank) => bank.count);
    expect(bankLabels.reduce((sum, count) => sum + count, 0)).toBe(files.length - 2);
  });

  it("wires core, bank hierarchy and explicit reference traces", () => {
    const model = buildCpuModel(files, commits, { now: NOW });
    expect(model.traces.some((trace) => trace.id === "core:persona-human" && trace.kind === "core")).toBe(true);
    expect(model.traces.some((trace) => trace.id === "persona.md->bank:ai" && trace.kind === "hierarchy")).toBe(true);
    expect(model.traces.some((trace) => trace.kind === "reference" && trace.id.includes("ai/aiview.md"))).toBe(true);
    expect(model.stats.anchors).toBe(2);
    expect(model.stats.total).toBe(files.length);
    expect(model.stats.references).toBeGreaterThanOrEqual(2);
  });

  it("derives freshness, staleness, edit counts and kinds from git history", () => {
    const model = buildCpuModel(files, commits, { now: NOW });
    const aiView = model.chips.find((chip) => chip.path === "ai/aiview.md")!;
    const stale = model.chips.find((chip) => chip.path === "stale.md")!;
    const skill = model.chips.find((chip) => chip.path === "skills/code/SKILL.md")!;
    const image = model.chips.find((chip) => chip.path === "profile.png")!;
    expect(aiView.editCount).toBe(2);
    expect(aiView.fresh).toBeGreaterThan(0.7);
    expect(stale.lastEdited).toBeNull();
    expect(stale.stale).toBe(1);
    expect(skill.kind).toBe("skill");
    expect(image.kind).toBe("image");
    expect(model.stats.stale).toBeGreaterThanOrEqual(2);
  });

  it("routes PCB traces with horizontal/vertical/45-degree segments", () => {
    const points = pcbRoute(-50, -10, 40, 30, 0);
    expect(points[0]).toEqual({ x: -50, z: -10 });
    expect(points.at(-1)).toEqual({ x: 40, z: 30 });
    for (let i = 1; i < points.length; i += 1) {
      const dx = Math.abs(points[i]!.x - points[i - 1]!.x);
      const dz = Math.abs(points[i]!.z - points[i - 1]!.z);
      expect(dx < 0.001 || dz < 0.001 || Math.abs(dx - dz) < 0.001).toBe(true);
    }
  });


  it("keeps large subfolders as compact near-square banks and splits big folders into buckets", () => {
    const many: MemoryFile[] = [
      file("persona.md", "core", 1000),
      file("human.md", "human", 1000),
      ...Array.from({ length: 600 }, (_, index) =>
        file(`reference/part${index % 3}/file-${index}.md`, `content ${index}`, 1200),
      ),
    ];
    const model = buildCpuModel(many, [], { now: NOW });
    const buckets = model.banks.map((item) => item.folder);
    expect(buckets).toContain("reference/part0");
    expect(buckets).toContain("reference/part1");
    expect(buckets).toContain("reference/part2");
    for (const bank of model.banks.filter((item) => item.folder.startsWith("reference/"))) {
      expect(bank.count).toBe(200);
      expect(bank.cols).toBeGreaterThan(10);
      expect(bank.rows).toBeLessThan(40);
      expect(bank.w).toBeLessThan(700);
      expect(bank.d).toBeLessThan(700);
      const aspect = Math.max(bank.w, bank.d) / Math.min(bank.w, bank.d);
      expect(aspect).toBeLessThan(1.8);
      const bankChips = model.chips.filter((chip) => chip.bucket === bank.folder);
      expect(bankChips).toHaveLength(200);
      expect(
        bankChips.every(
          (chip) => Math.abs(chip.x - bank.x) <= bank.w / 2 && Math.abs(chip.z - bank.z) <= bank.d / 2,
        ),
      ).toBe(true);
    }
  });

  it("projects board points orthographically with uniform scale", () => {
    const camera = { yaw: -0.5, pitch: 0.9, zoom: 2, unit: 2, cx: 400, cy: 300 };
    const near = projectCpuPoint({ x: 20, z: -40, y: 2 }, camera, { x: 0, z: 0 });
    const far = projectCpuPoint({ x: 20, z: 40, y: 2 }, camera, { x: 0, z: 0 });
    expect(Number.isFinite(near.sx)).toBe(true);
    expect(Number.isFinite(near.sy)).toBe(true);
    expect(near.scale).toBe(2);
    expect(far.scale).toBe(2);
    expect(near.depth).not.toBe(far.depth);
  });
});
