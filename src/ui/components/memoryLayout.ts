/**
 * Where memory files go in the 3D map. Pure math, no three.js: the renderer
 * only draws what this decides, so the layout can be tested without a canvas.
 *
 * Folders anchor the space - files in the same directory share a region - and
 * a short relaxation pass tightens linked files toward each other without ever
 * letting a cluster leave its anchor. Files nothing points at and nothing
 * indexes are pushed to an outer shell, so they never sit among the ones that
 * matter. The same files always produce the same positions.
 */

export type Vec3 = { x: number; y: number; z: number };

export type MemoryFile = { path: string; content: string };

export type MemoryEdge = { from: string; to: string };

export type LaidOutNode = {
  path: string;
  label: string;
  /** One level down: "system", "reference/projects", ... */
  folder: string;
  /** In an index or referenced by something: not an outer-shell dot. */
  relevant: boolean;
  position: Vec3;
  /** 0-1, from file size: how big the dot is. */
  weight: number;
};

export type MemoryLayout = {
  nodes: LaidOutNode[];
  edges: MemoryEdge[];
  folders: Array<{ folder: string; count: number; position: Vec3 }>;
  /** Radius of the relevant cluster, for framing the camera. */
  radius: number;
};

/** `[[path]]` references and relative markdown links between memory files. */
export function referencesIn(content: string): string[] {
  const found = new Set<string>();
  for (const match of content.matchAll(/\[\[([^\]]+)\]\]/g)) {
    if (match[1]) found.add(match[1].trim());
  }
  for (const match of content.matchAll(/\]\(([^)#]+?\.md)\)/g)) {
    if (match[1]) found.add(match[1].trim());
  }
  return [...found];
}

const folderOf = (path: string) => {
  const parts = path.split("/");
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "";
};

const labelOf = (path: string) => path.split("/").pop() ?? path;

/** The edges of the graph: references resolved to files, de-duplicated. */
export function memoryEdges(files: MemoryFile[]): MemoryEdge[] {
  const byPath = new Set(files.map((file) => file.path));
  const byName = new Map(files.map((file) => [labelOf(file.path), file.path]));
  const edges: MemoryEdge[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    for (const reference of referencesIn(file.content)) {
      const to = byPath.has(reference) ? reference : byName.get(reference.split("/").pop() ?? reference);
      if (!to || to === file.path) continue;
      const key = `${file.path}->${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ from: file.path, to });
    }
  }
  return edges;
}

/**
 * Relevance is about being part of the memory's structure, not about being
 * big: a file counts when something links to it, or when an index file
 * mentions it (indexes are the files loaded into the agent's prompt, so this
 * is "the agent can actually reach it").
 */
export function classifyRelevance(files: MemoryFile[], edges: MemoryEdge[]): Set<string> {
  const relevant = new Set<string>();
  for (const edge of edges) relevant.add(edge.to);
  for (const file of files) {
    if (!/(^|\/)MEMORY\.md$/.test(file.path)) continue;
    const text = file.content;
    for (const other of files) {
      if (other.path === file.path) continue;
      const name = labelOf(other.path);
      if (text.includes(other.path) || text.includes(name)) relevant.add(other.path);
    }
  }
  return relevant;
}

/** Deterministic points on a sphere: the same index always lands in the same spot. */
function fibonacciSphere(index: number, count: number, radius: number): Vec3 {
  if (count <= 1) return { x: 0, y: 0, z: 0 };
  const golden = Math.PI * (3 - Math.sqrt(5));
  const y = 1 - (index / (count - 1)) * 2;
  const ring = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = golden * index;
  return { x: Math.cos(theta) * ring * radius, y: y * radius, z: Math.sin(theta) * ring * radius };
}

/**
 * Lay the memory out in 3D.
 *
 * - Top-level folders sit on a ring around the origin, one per folder, so
 *   `system/` is always across from `notes/` rather than wherever an index lands.
 * - Files orbit their own folder's anchor on a Fibonacci sphere, sized by how
 *   many files share the folder.
 * - Linked files pull together for a bounded number of passes, but every node
 *   has a spring back to its anchor, so a cluster can tighten, never wander.
 * - Irrelevant files are placed on an outer shell after the relevant ones, so
 *   adding an orphan never moves the meaningful map.
 */
export function layoutMemory(files: MemoryFile[], edges: MemoryEdge[] = memoryEdges(files)): MemoryLayout {
  const relevant = classifyRelevance(files, edges);
  const topFolders = [...new Set(files.map((file) => folderOf(file.path).split("/")[0] ?? ""))].sort();
  const anchorRadius = 26;
  const anchors = new Map<string, Vec3>();
  topFolders.forEach((folder, index) => {
    const angle = (index / Math.max(1, topFolders.length)) * Math.PI * 2;
    anchors.set(folder, {
      x: Math.cos(angle) * anchorRadius,
      y: topFolders.length > 1 ? Math.sin(angle * 2) * 6 : 0,
      z: Math.sin(angle) * anchorRadius,
    });
  });

  const byFolder = new Map<string, MemoryFile[]>();
  for (const file of files) {
    const top = folderOf(file.path).split("/")[0] ?? "";
    byFolder.set(top, [...(byFolder.get(top) ?? []), file]);
  }

  const maxSize = Math.max(1, ...files.map((file) => file.content.length));
  const positions = new Map<string, Vec3>();
  const nodes: LaidOutNode[] = [];
  const shellRadius = anchorRadius + 34;
  let orphanIndex = 0;
  const orphanCount = files.filter((file) => !relevant.has(file.path)).length;

  for (const [folder, members] of byFolder) {
    const anchor = anchors.get(folder) ?? { x: 0, y: 0, z: 0 };
    const clustered = members.filter((file) => relevant.has(file.path));
    const clusterRadius = 4 + Math.sqrt(clustered.length) * 4;
    clustered.forEach((file, index) => {
      const local = fibonacciSphere(index, clustered.length, clusterRadius);
      positions.set(file.path, { x: anchor.x + local.x, y: anchor.y + local.y, z: anchor.z + local.z });
    });
    for (const file of members) {
      if (relevant.has(file.path)) continue;
      // Spread the shell evenly, keeping siblings of one folder together.
      const spot = fibonacciSphere(orphanIndex, Math.max(orphanCount, 2), shellRadius);
      orphanIndex += 1;
      positions.set(file.path, spot);
    }
  }

  // Bounded relaxation: linked pairs pull toward each other, the anchor pulls
  // back. 50 passes is enough to tighten without a simulation loop.
  for (let pass = 0; pass < 50; pass += 1) {
    for (const edge of edges) {
      const a = positions.get(edge.from);
      const b = positions.get(edge.to);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const distance = Math.hypot(dx, dy, dz) || 1;
      const pull = Math.min(1.5, (distance - 8) * 0.04);
      if (pull <= 0) continue;
      a.x += (dx / distance) * pull;
      a.y += (dy / distance) * pull;
      a.z += (dz / distance) * pull;
      b.x -= (dx / distance) * pull;
      b.y -= (dy / distance) * pull;
      b.z -= (dz / distance) * pull;
    }
    for (const file of files) {
      const point = positions.get(file.path);
      if (!point || !relevant.has(file.path)) continue;
      const anchor = anchors.get(folderOf(file.path).split("/")[0] ?? "") ?? { x: 0, y: 0, z: 0 };
      point.x += (anchor.x - point.x) * 0.05;
      point.y += (anchor.y - point.y) * 0.05;
      point.z += (anchor.z - point.z) * 0.05;
    }
  }

  for (const file of files) {
    const position = positions.get(file.path) ?? { x: 0, y: 0, z: 0 };
    nodes.push({
      path: file.path,
      label: labelOf(file.path),
      folder: folderOf(file.path),
      relevant: relevant.has(file.path),
      position,
      weight: Math.min(1, Math.sqrt(file.content.length / maxSize)),
    });
  }

  const folders = [...byFolder].map(([folder, members]) => ({
    folder,
    count: members.length,
    position: anchors.get(folder) ?? { x: 0, y: 0, z: 0 },
  }));

  const radius = Math.max(
    1,
    ...nodes.filter((node) => node.relevant).map((node) => Math.hypot(node.position.x, node.position.y, node.position.z)),
  );

  return { nodes, edges, folders, radius };
}
