import { describe, expect, it } from "vitest";
import { classifyRelevance, layoutMemory, memoryEdges, type MemoryFile } from "../../src/ui/components/memoryLayout";

const files: MemoryFile[] = [
  { path: "MEMORY.md", content: "- [persona](system/persona.md)\n- [projects](reference/projects/MEMORY.md)" },
  { path: "system/persona.md", content: "who the agent is; see [[system/human/miro.md]]" },
  { path: "system/human/miro.md", content: "the human profile" },
  { path: "reference/projects/MEMORY.md", content: "index of projects" },
  { path: "reference/projects/aiview.md", content: "the camera app; see [[system/persona.md]]" },
  // Nothing links here and no index mentions it: an orphan.
  { path: "notes/scratch.md", content: "an unreferenced note" },
];

describe("memoryEdges", () => {
  it("resolves [[path]] and markdown links, de-duplicated, without self loops", () => {
    const edges = memoryEdges(files);
    expect(edges).toContainEqual({ from: "MEMORY.md", to: "system/persona.md" });
    expect(edges).toContainEqual({ from: "system/persona.md", to: "system/human/miro.md" });
    expect(edges).toContainEqual({ from: "reference/projects/aiview.md", to: "system/persona.md" });
    expect(edges.filter((edge) => edge.from === edge.to)).toHaveLength(0);
  });
});

describe("classifyRelevance", () => {
  it("keeps indexed and referenced files, drops the unreachable one", () => {
    const relevant = classifyRelevance(files, memoryEdges(files));
    expect(relevant.has("system/persona.md")).toBe(true);
    expect(relevant.has("system/human/miro.md")).toBe(true);
    expect(relevant.has("reference/projects/MEMORY.md")).toBe(true);
    expect(relevant.has("notes/scratch.md")).toBe(false);
  });
});

describe("layoutMemory", () => {
  it("is deterministic: the same files give the same positions", () => {
    const first = layoutMemory(files);
    const second = layoutMemory(files);
    expect(first.nodes.map((node) => node.position)).toEqual(second.nodes.map((node) => node.position));
  });

  it("keeps files of one top-level folder nearer each other than another folder", () => {
    const layout = layoutMemory(files);
    const at = (path: string) => layout.nodes.find((node) => node.path === path)!.position;
    const distance = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
      Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const sameFolder = distance(at("system/persona.md"), at("system/human/miro.md"));
    const otherFolder = distance(at("system/persona.md"), at("notes/scratch.md"));
    expect(sameFolder).toBeLessThan(otherFolder);
  });

  it("puts unreferenced files on the outer shell, further out than the relevant ones", () => {
    const layout = layoutMemory(files);
    const length = (node: (typeof layout.nodes)[number]) => Math.hypot(node.position.x, node.position.y, node.position.z);
    const orphan = layout.nodes.find((node) => node.path === "notes/scratch.md")!;
    const relevant = layout.nodes.filter((node) => node.relevant);
    expect(orphan.relevant).toBe(false);
    expect(Math.min(...relevant.map(length))).toBeLessThan(length(orphan));
  });

  it("gives every top-level folder an anchor with its file count", () => {
    const layout = layoutMemory(files);
    const folders = new Map(layout.folders.map((folder) => [folder.folder, folder.count]));
    // Indexes are excluded; root/system core files group under system.
    expect(folders.get("system")).toBe(2);
    expect(folders.get("reference")).toBe(1);
    expect(folders.get("notes")).toBe(1);
  });

  it("places the human core anchor beside the persona at the center", () => {
    const layout = layoutMemory(files);
    const persona = layout.nodes.find((node) => node.path === "system/persona.md")!;
    const human = layout.nodes.find((node) => node.path === "system/human/miro.md")!;
    expect(persona.position).toEqual({ x: 0, y: 0, z: 0 });
    expect(Math.hypot(human.position.x, human.position.y, human.position.z)).toBeLessThan(6);
    expect(layout.edges).toContainEqual({ from: "system/persona.md", to: "system/human/miro.md" });
  });

  it("keeps the persona at the center and connects every file through a folder hub", () => {
    const layout = layoutMemory(files);
    const persona = layout.nodes.find((node) => node.path === "system/persona.md")!;
    expect(persona.kind).toBe("persona");
    expect(persona.position).toEqual({ x: 0, y: 0, z: 0 });
    expect(layout.nodes.some((node) => node.kind === "folder")).toBe(true);
    expect(layout.edges).toContainEqual({ from: "system/persona.md", to: "folder:system" });
    for (const node of layout.nodes.filter((item) => item.kind === "file")) {
      const connected = layout.edges.some((edge) => edge.from === node.path || edge.to === node.path);
      expect(connected, node.path).toBe(true);
    }
  });

  it("keeps rendered circles from overlapping or nesting", () => {
    const layout = layoutMemory(files);
    for (let i = 0; i < layout.nodes.length; i += 1) {
      for (let j = i + 1; j < layout.nodes.length; j += 1) {
        const a = layout.nodes[i]!;
        const b = layout.nodes[j]!;
        const distance = Math.hypot(
          a.position.x - b.position.x,
          a.position.y - b.position.y,
          a.position.z - b.position.z,
        );
        expect(distance, `${a.path} vs ${b.path}`).toBeGreaterThan(a.radius + b.radius);
      }
    }
  });
});
