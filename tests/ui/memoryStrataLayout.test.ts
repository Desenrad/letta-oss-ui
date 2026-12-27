import { describe, expect, it } from "vitest";
import {
  buildStrataModel,
  filterStrataNodes,
  folderOf,
  projectStrataPoint,
} from "../../src/ui/components/memoryStrataLayout";
import type { MemoryCommit, MemoryFile } from "../../src/electron/types";

const NOW = new Date("2026-12-27T00:00:00Z").getTime();
const DAY = 86_400_000;

function file(path: string, content: string, size = 2048): MemoryFile {
  return { path, system: false, description: `desc ${path}`, content, size, kind: "markdown" };
}
function commit(timestamp: number, files: string[]): MemoryCommit {
  return { sha: `sha${timestamp}`, message: "update", timestamp, author: null, files };
}

describe("Strata memory layout", () => {
  const files: MemoryFile[] = [
    file("persona.md", "How I work. See [[welding/certifications]].", 3000),
    file("human.md", "Who you are.", 2800),
    file("welding/certifications.md", "Level 5 passed; pipe pending.", 4096),
    file("welding/MEMORY.md", "# Welding index", 1024),
    file("business/financials.md", "Savings and credit.", 2500),
    file("skills/deep-research/SKILL.md", "Research workflow.", 1800),
    file("note.md", "A root note.", 500),
  ];
  const commits: MemoryCommit[] = [
    commit(NOW - 1 * DAY, ["persona.md", "welding/certifications.md"]),
    commit(NOW - 3 * DAY, ["persona.md", "business/financials.md"]),
    commit(NOW - 10 * DAY, ["welding/certifications.md", "skills/deep-research/SKILL.md"]),
    commit(NOW - 100 * DAY, ["human.md"]),
  ];

  it("classifies folders and kinds from paths", () => {
    expect(folderOf("persona.md")).toBe("core");
    expect(folderOf("welding/certifications.md")).toBe("welding");
    expect(folderOf("skills/deep-research/SKILL.md")).toBe("skills");
    expect(folderOf("note.md")).toBe("root");
  });

  it("derives recency, edit counts, staleness and height ordering from git history", () => {
    const model = buildStrataModel(files, commits, { now: NOW });
    const persona = model.nodes.find((node) => node.path === "persona.md")!;
    const human = model.nodes.find((node) => node.path === "human.md")!;
    const certs = model.nodes.find((node) => node.path === "welding/certifications.md")!;
    const skill = model.nodes.find((node) => node.path === "skills/deep-research/SKILL.md")!;
    const index = model.nodes.find((node) => node.path === "welding/MEMORY.md")!;

    expect(persona.editCount).toBe(2);
    expect(persona.lastEdited).toBe(NOW - DAY);
    expect(persona.kind).toBe("core");
    expect(certs.editCount).toBe(2);
    expect(certs.fresh).toBeGreaterThan(0.7);
    expect(certs.stale).toBeLessThan(0.2);
    expect(human.editCount).toBe(1);
    expect(human.stale).toBeGreaterThan(0.7);
    expect(skill.kind).toBe("skill");
    expect(index.kind).toBe("index");
    // recent edits sit near the top (larger y); stale/unknown sit deeper.
    expect(certs.y).toBeGreaterThan(human.y);
    expect(certs.y).toBeGreaterThan(skill.y);
    // welding/MEMORY.md has no git file entry -> unknown recency at the base.
    expect(index.lastEdited).toBeNull();
    expect(index.y).toBeCloseTo(-1.15, 5);
    expect(model.folders.map((item) => item.name)).toContain("core");
    expect(model.staleCount).toBeGreaterThanOrEqual(2);
    expect(model.editTotal).toBe(7);
  });

  it("builds explicit links from wiki-style references", () => {
    const model = buildStrataModel(files, commits, { now: NOW });
    expect(model.links).toContainEqual({
      from: "persona.md",
      to: "welding/certifications.md",
    });
  });

  it("filters by as-of time, query and folder", () => {
    const model = buildStrataModel(files, commits, { now: NOW });
    const oldOnly = filterStrataNodes(model.nodes, { asOf: NOW - 5 * DAY });
    expect(oldOnly.some((node) => node.path === "persona.md")).toBe(false);
    expect(oldOnly.some((node) => node.path === "human.md")).toBe(true);
    expect(oldOnly.some((node) => node.path === "welding/certifications.md")).toBe(false);
    expect(oldOnly.some((node) => node.path === "skills/deep-research/SKILL.md")).toBe(true);
    expect(filterStrataNodes(model.nodes, { query: "financials" }).map((node) => node.path)).toEqual([
      "business/financials.md",
    ]);
    expect(filterStrataNodes(model.nodes, { folder: "welding" }).every((node) => node.folder === "welding")).toBe(true);
  });

  it("projects a point with perspective and near objects scaling larger", () => {
    const camera = { yaw: 0, pitch: 0, dist: 4 };
    const near = projectStrataPoint({ x: 0, y: 0, z: -1 }, camera, 800, 600);
    const far = projectStrataPoint({ x: 0, y: 0, z: 1 }, camera, 800, 600);
    expect(near.scale).toBeGreaterThan(far.scale);
    expect(near.sx).toBeCloseTo(400, 5);
    expect(near.sy).toBeCloseTo(300, 5);
  });
});
