/*
 * Pure layout + graph builder for the memory map.
 *
 * Groups files into top-level/subfolder buckets, places persona/human core
 * anchors at the center (never MEMORY.md indexes), lays buckets on shells,
 * spreads files in golden-angle disks, builds hierarchy/reference/inferred
 * edges, and applies orbScale spacing. Returns nodes, buckets, edges and
 * folder hubs; MemoryMap3D turns this into the Three.js scene.
 */
/**
 * Where memory files go in the 3D map. Pure math, no three.js: the renderer
 * only draws what this decides, so the layout can be tested without a canvas.
 *
 * Structure:
 * - The persona file is the center of the space.
 * - Every top-level folder gets a hub node around the persona; all of that
 *   folder's files hang off the hub, so no file is ever left without a line.
 * - Files also connect to each other from real [[wikilinks]] / markdown links,
 *   folder index entries, and inferred keyword overlap for otherwise-unlinked
 *   files.
 * - Files never overlap: positions are relaxed with a minimum separation equal
 *   to the two rendered radii plus a margin.
 */

export type Vec3 = { x: number; y: number; z: number };

export type MemoryFile = { path: string; content: string };

export type MemoryEdge = { from: string; to: string };

export type MemoryNodeKind = "file" | "folder" | "persona";

export type LaidOutNode = {
  path: string;
  label: string;
  /** One level down: "system", "reference/projects", ... */
  folder: string;
  /** Dynamic map bucket this file belongs to (used by layout editing). */
  bucket?: string;
  /** In an index or referenced by something: not an outer-shell dot. */
  relevant: boolean;
  position: Vec3;
  /** 0-1, from file size: how big the dot is. */
  weight: number;
  kind: MemoryNodeKind;
  /** Drawn circle radius in world units (positions keep these apart). */
  radius: number;
};

export type MemoryLayout = {
  nodes: LaidOutNode[];
  edges: MemoryEdge[];
  folders: Array<{ folder: string; count: number; position: Vec3 }>;
  buckets: Array<{ key: string; label: string; count: number; position: Vec3 }>;
  /** Radius of the relevant cluster, for framing the camera. */
  radius: number;
  /** File path at the center (persona.md when present). */
  center: string | null;
};

const folderOf = (path: string) => {
  const parts = path.split("/");
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "";
};

const topFolderOf = (path: string) => path.split("/")[0] && path.includes("/") ? path.split("/")[0]! : "";

/** Root-level files are core system memory; normalize them into the system group. */
const memoryBucketTop = (path: string): string => {
  const top = topFolderOf(path);
  return top === "" || top === "root" ? "system" : top;
};

const labelOf = (path: string) => path.split("/").pop() ?? path;

/** `[[path]]` references and relative markdown links between memory files. */
export function referencesIn(content: string): string[] {
  const found = new Set<string>();
  for (const match of content.matchAll(/\[\[([^\]]+)\]\]/g)) {
    if (match[1]) found.add(match[1].split("|")[0]!.trim());
  }
  for (const match of content.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
    const target = (match[1] ?? "").trim().split(/\s+/)[0] ?? "";
    if (!target) continue;
    if (/^(?:https?:|mailto:|data:|#)/i.test(target)) continue;
    found.add(target);
  }
  return [...found];
}

function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

function resolveReference(
  reference: string,
  fromPath: string,
  byPath: Set<string>,
  byBasename: Map<string, string[]>,
): string | null {
  let raw = String(reference || "").trim().replace(/^<|>$/g, "").split("#")[0]?.split("?")[0] ?? "";
  if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // keep as written
  }
  raw = raw.replace(/\\/g, "/").replace(/^\/+/, "").replace(/^\.\//, "");
  const variants = [raw];
  if (!/\.md$/i.test(raw)) variants.push(`${raw}.md`);
  const sourceDir = folderOf(fromPath);
  const candidates: string[] = [];
  for (const variant of variants) {
    if (sourceDir) candidates.push(normalizePath(`${sourceDir}/${variant}`));
    candidates.push(normalizePath(variant));
  }
  for (const candidate of candidates) {
    if (byPath.has(candidate)) return candidate;
  }
  for (const variant of variants) {
    const base = variant.split("/").pop() ?? variant;
    const matches = byBasename.get(base.toLowerCase());
    if (!matches || matches.length === 0) continue;
    if (matches.length === 1) return matches[0]!;
    // Prefer a match in the same directory, then the shortest path.
    const sameDir = matches.find((candidate) => folderOf(candidate) === sourceDir);
    if (sameDir) return sameDir;
    return [...matches].sort((a, b) => a.length - b.length)[0]!;
  }
  return null;
}

export function memoryEdges(files: MemoryFile[]): MemoryEdge[] {
  const byPath = new Set(files.map((file) => file.path));
  const byBasename = new Map<string, string[]>();
  for (const file of files) {
    const base = labelOf(file.path).toLowerCase();
    byBasename.set(base, [...(byBasename.get(base) ?? []), file.path]);
  }
  const edges: MemoryEdge[] = [];
  const seen = new Set<string>();
  const add = (from: string, to: string) => {
    if (!from || !to || from === to) return;
    const key = `${from}->${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    edges.push({ from, to });
  };
  for (const file of files) {
    for (const reference of referencesIn(file.content)) {
      const to = resolveReference(reference, file.path, byPath, byBasename);
      if (to) add(file.path, to);
    }
  }
  // Folder indexes often describe files without linking them; connect those too.
  for (const file of files) {
    if (!/(^|\/)MEMORY\.md$/.test(file.path)) continue;
    for (const other of files) {
      if (other.path === file.path) continue;
      if (file.content.includes(other.path) || file.content.includes(labelOf(other.path))) add(file.path, other.path);
    }
  }
  return edges;
}

export function classifyRelevance(files: MemoryFile[], edges: MemoryEdge[]): Set<string> {
  const relevant = new Set<string>();
  for (const edge of edges) relevant.add(edge.to);
  for (const file of files) {
    if (!/(^|\/)MEMORY\.md$/.test(file.path)) continue;
    const text = file.content;
    for (const other of files) {
      if (other.path === file.path) continue;
      if (text.includes(other.path) || text.includes(labelOf(other.path))) relevant.add(other.path);
    }
  }
  return relevant;
}


function nodeRadius(node: Pick<LaidOutNode, "kind" | "relevant" | "weight">): number {
  if (node.kind === "persona") return 0.95;
  if (node.kind === "folder") return 0.58;
  return node.relevant ? 0.24 + node.weight * 0.92 : 0.16;
}

function fileRadius(relevant: boolean, weight: number): number {
  return nodeRadius({ kind: "file", relevant, weight });
}

function folderLabel(folder: string): string {
  return folder ? `${folder}/` : "memory/";
}

/** Words that say nothing about what a file is about. */
const STOP_WORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "into", "when", "what", "your", "have", "will",
  "about", "after", "before", "over", "under", "then", "than", "they", "them", "their", "there", "were",
  "been", "being", "also", "only", "more", "most", "less", "like", "just", "some", "such", "very", "not",
  "are", "was", "you", "his", "her", "its", "our", "out", "all", "any", "can", "how", "why", "who", "use",
  "used", "using", "file", "files", "memory", "notes", "note", "index", "description", "name", "true",
  "false", "keep", "kept", "when", "where", "which", "should", "could", "would", "open", "read", "write",
  "path", "paths", "md", "format", "short", "line", "lines", "work", "first", "last", "next", "one", "two",
]);

function tokensOf(file: MemoryFile): Set<string> {
  const tokens = new Set<string>();
  const source = `${file.path} ${file.content.slice(0, 3000)}`.toLowerCase();
  for (const word of source.match(/[a-z][a-z0-9_-]{3,}/g) ?? []) {
    if (STOP_WORDS.has(word)) continue;
    tokens.add(word);
  }
  return tokens;
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) if (large.has(token)) shared += 1;
  if (shared === 0) return 0;
  return shared / Math.sqrt(a.size * b.size);
}

export type MemoryLayoutStyle = "orbital" | "sphere" | "clusters";

export function layoutMemory(
  files: MemoryFile[],
  explicitEdges: MemoryEdge[] = memoryEdges(files),
  style: MemoryLayoutStyle = "orbital",
  orbScale = 1,
): MemoryLayout {
  // Index files are navigation, not content; keep them out of the graph itself.
  files = files.filter((file) => !/(^|\/)MEMORY\.md$/i.test(file.path));
  const radiusScale = Math.max(0.45, Math.min(2.2, Number.isFinite(orbScale) ? orbScale : 1));
  const relevant = classifyRelevance(files, explicitEdges);

  // Center: the agent persona when present, else a human core file, else a core
  // system file. Never an index file. Works across other people's Letta agents.
  const humanOf = (file: { path: string }) => /(^|\/)human[^/]*\.md$/i.test(file.path) || /\/human\//i.test(file.path);
  const persona =
    files.find((file) => /(^|\/)persona\.md$/i.test(file.path) && file.path.includes("/")) ??
    files.find((file) => /(^|\/)persona\.md$/i.test(file.path)) ??
    files.find((file) => humanOf(file)) ??
    files.find((file) => memoryBucketTop(file.path) === "system") ??
    files[0] ??
    null;
  const centerPath = persona?.path ?? null;
  const humanFile = persona && humanOf(persona) ? persona : files.find((file) => humanOf(file) && file.path !== centerPath) ?? null;
  const humanPath = humanFile?.path ?? null;

  const topFolders = [...new Set(files.map((file) => memoryBucketTop(file.path)))].sort();
  const hubId = (folder: string) => `folder:${folder || "root"}`;

  // Solar-system shells: core memory near the center, skills on an inner shell
  // around the persona, notes/attachments mid-distance, reference on the outer
  // shell. Any new top-level folder gets a dynamic outer shell. Golden-angle
  // placement spreads hubs evenly around the orbital plane in 3D.
  const shellRank = (folder: string): number => {
    if (folder === "system" || folder === "" || folder === "root") return 0;
    if (folder === "skills") return 1;
    if (folder === "attachments") return 2;
    if (folder === "notes") return 3;
    if (folder === "reference") return 4;
    return 5;
  };
  const orderedFolders = [...topFolders].sort((a, b) => shellRank(a) - shellRank(b) || a.localeCompare(b));
  const baseShell = (folder: string): number => {
    if (folder === "system" || folder === "" || folder === "root") return 7;
    if (folder === "skills") return 15;
    if (folder === "attachments") return 22;
    if (folder === "notes") return 29;
    if (folder === "reference") return 42;
    return 35;
  };
  const hubPositions = new Map<string, Vec3>();
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  orderedFolders.forEach((folder, index) => {
    const extra = Math.floor(index / 5) * 10 * radiusScale;
    const radius = (baseShell(folder) + extra) * Math.sqrt(radiusScale);
    const angle = index * goldenAngle;
    // Flat orbital plane (XZ): a solar-system disk with persona at the center.
    hubPositions.set(folder, {
      x: Math.cos(angle) * radius,
      y: 0,
      z: Math.sin(angle) * radius,
    });
  });

  const maxSize = Math.max(1, ...files.map((file) => file.content.length));
  const weightOf = (file: MemoryFile) => Math.min(1, Math.sqrt(file.content.length / maxSize));
  const positions = new Map<string, Vec3>();
  const radii = new Map<string, number>();
  const nodesByPath = new Map<string, LaidOutNode>();

  const pushNode = (node: LaidOutNode) => {
    const scaled = { ...node, radius: node.radius * radiusScale };
    nodesByPath.set(scaled.path, scaled);
    positions.set(scaled.path, scaled.position);
    radii.set(scaled.path, scaled.radius);
  };

  // Persona at the center.
  if (centerPath && persona) {
    const isPersona = /(^|\/)persona\.md$/i.test(centerPath);
    pushNode({
      path: centerPath,
      label: labelOf(centerPath),
      folder: folderOf(centerPath),
      relevant: true,
      position: { x: 0, y: 0, z: 0 },
      weight: weightOf(persona),
      kind: isPersona ? "persona" : "file",
      radius: isPersona ? nodeRadius({ kind: "persona", relevant: true, weight: 1 }) : fileRadius(true, weightOf(persona)),
    });
    if (!isPersona) radii.set(centerPath, fileRadius(relevant.has(centerPath), weightOf(persona)));
  }
  // Human core memory is the second central anchor, alongside persona.md.
  const humanAnchorPosition: Vec3 = { x: 2.8 * radiusScale, y: 0, z: 0 };
  if (humanPath && humanFile) {
    pushNode({
      path: humanPath,
      label: labelOf(humanPath),
      folder: folderOf(humanPath),
      relevant: true,
      position: { ...humanAnchorPosition },
      weight: weightOf(humanFile),
      kind: "file",
      radius: Math.max(0.62, fileRadius(true, weightOf(humanFile))),
    });
  }

  // Folder hubs around the persona.
  const folderNodes: Array<{ folder: string; path: string; count: number; position: Vec3 }> = [];
  for (const folder of topFolders) {
    const position = hubPositions.get(folder)!;
    const id = hubId(folder);
    const members = files.filter((file) => memoryBucketTop(file.path) === folder);
    pushNode({
      path: id,
      label: folderLabel(folder),
      folder,
      relevant: true,
      position: { ...position },
      weight: Math.min(1, Math.sqrt(members.length) / 8),
      kind: "folder",
      radius: nodeRadius({ kind: "folder", relevant: true, weight: 0 }),
    });
    folderNodes.push({ folder, path: id, count: members.length, position });
  }

  // Flat solar-system layout: hidden dynamic buckets are derived from folder
  // paths (work/projects, notes/debugging, reference/research, skills, ...).
  // Each bucket sits on its own orbit ring around the persona; its files spread
  // as a flat golden-angle disk around the bucket center. No hard-coded topics,
  // so any user's folder structure gets sensible buckets automatically.
  const orphans: MemoryFile[] = [];
  const bucketFiles = new Map<string, MemoryFile[]>();
  const filesByTop = new Map<string, MemoryFile[]>();
  for (const file of files) {
    if (file.path === centerPath || file.path === humanPath || !relevant.has(file.path)) continue;
    const top = memoryBucketTop(file.path);
    filesByTop.set(top, [...(filesByTop.get(top) ?? []), file]);
  }
  // Hidden buckets are dynamic per user: small top-level folders (and all of
  // skills, which is one procedure per subfolder) stay one bucket; large folders
  // split by subfolder only when a subfolder has at least 3 files.
  for (const [top, list] of filesByTop) {
    const useSubfolders = top !== "skills" && list.length > 14;
    const subCounts = new Map<string, number>();
    for (const file of list) {
      const sub = folderOf(file.path) || top || "root";
      subCounts.set(sub, (subCounts.get(sub) ?? 0) + 1);
    }
    for (const file of list) {
      const sub = folderOf(file.path) || top || "root";
      const key = useSubfolders && (subCounts.get(sub) ?? 0) >= 3 ? sub : top || "root";
      bucketFiles.set(key, [...(bucketFiles.get(key) ?? []), file]);
    }
  }
  const bucketKeys = [...bucketFiles.keys()].sort((a, b) => {
    const topA = memoryBucketTop(`${a}/_`);
    const topB = memoryBucketTop(`${b}/_`);
    return shellRank(topA) - shellRank(topB) || a.localeCompare(b);
  });
  const bucketCenter = new Map<string, Vec3>();
  const ringCursor = new Map<string, number>();
  const diskSpacing = 2.0 * radiusScale;
  bucketKeys.forEach((key, index) => {
    const top = memoryBucketTop(`${key}/_`);
    const members = bucketFiles.get(key) ?? [];
    const diskRadius = members.length <= 1 ? 2.4 : diskSpacing * Math.sqrt(members.length - 1) + 1.4;
    const cursor = ringCursor.get(top) ?? baseShell(top) * Math.sqrt(radiusScale);
    const radius = cursor + diskRadius;
    ringCursor.set(top, radius + diskRadius + 5);
    const angle = index * goldenAngle + shellRank(top) * 0.55;
    if (style === "sphere") {
      const y = Math.sin(index * 1.618) * Math.max(4, radius * 0.45);
      bucketCenter.set(key, {
        x: Math.cos(angle) * Math.sqrt(Math.max(1, radius * radius - y * y)),
        y,
        z: Math.sin(angle) * Math.sqrt(Math.max(1, radius * radius - y * y)),
      });
    } else {
      bucketCenter.set(key, {
        x: Math.cos(angle) * radius,
        y: 0,
        z: Math.sin(angle) * radius,
      });
    }
  });
  const fibonacciPoint = (index: number, count: number): Vec3 => {
    const y = count <= 1 ? 0 : 1 - ((index + 0.5) / count) * 2;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = index * goldenAngle;
    return { x: Math.cos(theta) * ring, y, z: Math.sin(theta) * ring };
  };
  for (const key of bucketKeys) {
    const center = bucketCenter.get(key)!;
    const members = bucketFiles.get(key) ?? [];
    const spacing = diskSpacing;
    members.forEach((file, index) => {
      const radiusAt = members.length === 1 ? 0 : spacing * Math.sqrt(index + 0.35);
      const radius = fileRadius(true, weightOf(file));
      let offset: Vec3;
      if (style === "sphere") {
        const dir = fibonacciPoint(index, members.length);
        const r = spacing * 1.1 * Math.cbrt(index + 0.5);
        offset = { x: dir.x * r, y: dir.y * r, z: dir.z * r };
      } else if (style === "clusters") {
        const dir = fibonacciPoint(index, members.length);
        offset = { x: dir.x * radiusAt * 0.7, y: dir.y * radiusAt * 0.7, z: dir.z * radiusAt * 0.7 };
      } else {
        const angle = index * goldenAngle;
        offset = { x: Math.cos(angle) * radiusAt, y: 0, z: Math.sin(angle) * radiusAt };
      }
      pushNode({
        path: file.path,
        label: labelOf(file.path),
        folder: folderOf(file.path),
        bucket: key,
        relevant: true,
        position: {
          x: center.x + offset.x,
          y: center.y + offset.y,
          z: center.z + offset.z,
        },
        weight: weightOf(file),
        kind: "file",
        radius,
      });
    });
  }
  for (const folder of topFolders) {
    const hub = hubPositions.get(folder)!;
    const members = files.filter(
      (file) =>
        memoryBucketTop(file.path) === folder &&
        file.path !== centerPath &&
        file.path !== humanPath,
    );
    for (const file of members) {
      if (relevant.has(file.path)) continue;
      orphans.push(file);
      // Placeholder until the outer-shell pass below; keep them connected to their hub.
      let nearestBucket = folder || "system";
      let nearestDist = Infinity;
      for (const [bucketKey, center] of bucketCenter) {
        const d = Math.hypot(hub.x - center.x, hub.z - center.z);
        if (d < nearestDist) {
          nearestDist = d;
          nearestBucket = bucketKey;
        }
      }
      pushNode({
        path: file.path,
        label: labelOf(file.path),
        folder: folderOf(file.path),
        bucket: nearestBucket,
        relevant: false,
        position: { x: hub.x, y: hub.y, z: hub.z },
        weight: weightOf(file),
        kind: "file",
        radius: fileRadius(false, weightOf(file)),
      });
    }
  }

  // Hierarchy edges: persona -> folder hubs -> every file in the folder.
  const allEdges: MemoryEdge[] = [];
  const seenEdges = new Set<string>();
  const addEdge = (from: string, to: string) => {
    if (!from || !to || from === to) return;
    const key = `${from}->${to}`;
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    allEdges.push({ from, to });
  };
  const hierarchy: MemoryEdge[] = [];
  if (centerPath && humanPath) {
    addEdge(centerPath, humanPath);
    hierarchy.push({ from: centerPath, to: humanPath });
  }
  if (centerPath) {
    for (const folder of folderNodes) {
      const key = `${centerPath}->${folder.path}`;
      if (!seenEdges.has(key)) {
        seenEdges.add(key);
        allEdges.push({ from: centerPath, to: folder.path });
        hierarchy.push({ from: centerPath, to: folder.path });
      }
      // Human core memory is a second origin for external/project knowledge;
      // system/core stays rooted on the persona itself.
      if (humanPath && folder.folder !== "system") {
        addEdge(humanPath, folder.path);
        hierarchy.push({ from: humanPath, to: folder.path });
      }
    }
    // Direct lines from the persona to every core system file (human, rules, etc.)
    for (const file of files) {
      if (
        file.path === centerPath ||
        file.path === humanPath ||
        memoryBucketTop(file.path) !== "system"
      ) {
        continue;
      }
      addEdge(centerPath, file.path);
      hierarchy.push({ from: centerPath, to: file.path });
    }
  }
  for (const folder of folderNodes) {
    for (const file of files) {
      if (memoryBucketTop(file.path) !== folder.folder || file.path === centerPath) continue;
      const key = `${centerPath ?? ""}->${folder.path}`;
      const pairKey = `${folder.path}->${file.path}`;
      if (seenEdges.has(pairKey)) continue;
      // Add every hierarchy edge, even when the hub was already linked.
      seenEdges.add(pairKey);
      allEdges.push({ from: folder.path, to: file.path });
      hierarchy.push({ from: folder.path, to: file.path });
      void key;
    }
  }
  // Skills are the agent's own procedures: connect each skill file directly to
  // the persona as well as to the skills hub so they visibly belong to the agent.
  if (centerPath) {
    const skillsHub = folderNodes.find((folder) => folder.folder === "skills");
    if (skillsHub) {
      for (const file of files) {
        if (memoryBucketTop(file.path) !== "skills" || file.path === centerPath) continue;
        addEdge(centerPath, file.path);
        hierarchy.push({ from: centerPath, to: file.path });
      }
    }
  }
  for (const edge of explicitEdges) addEdge(edge.from, edge.to);

  // Index files connect to files they describe even if not explicitly linked.
  for (const file of files) {
    if (!/(^|\/)MEMORY\.md$/.test(file.path)) continue;
    for (const other of files) {
      if (other.path === file.path) continue;
      if (file.content.includes(other.path) || file.content.includes(labelOf(other.path))) addEdge(file.path, other.path);
    }
  }

  // Infer links for files that have no file-to-file edges: connect the closest
  // topical sibling (shared rare words in path/content), max two links.
  const fileEdgeCount = new Map<string, number>();
  for (const edge of allEdges) {
    if (edge.from.startsWith("folder:") || edge.to.startsWith("folder:")) continue;
    fileEdgeCount.set(edge.from, (fileEdgeCount.get(edge.from) ?? 0) + 1);
    fileEdgeCount.set(edge.to, (fileEdgeCount.get(edge.to) ?? 0) + 1);
  }
  const tokenSets = new Map(files.map((file) => [file.path, tokensOf(file)]));
  for (const file of files) {
    if (file.path === centerPath) continue;
    if ((fileEdgeCount.get(file.path) ?? 0) > 0) continue;
    const fileTop = memoryBucketTop(file.path);
    const candidates = files
      .filter((other) => other.path !== file.path && other.path !== centerPath)
      .map((other) => {
        const raw = similarity(tokenSets.get(file.path)!, tokenSets.get(other.path)!);
        const sameTop = memoryBucketTop(other.path) === fileTop;
        return {
          path: other.path,
          // Same-folder topical links are expected; cross-folder inferred links
          // require a much stronger overlap so lessons don't spam project files.
          score: raw + (sameTop ? 0.12 : 0),
          threshold: sameTop ? 0.16 : 0.36,
        };
      })
      .filter((entry) => entry.score >= entry.threshold)
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, 2);
    for (const candidate of candidates) {
      addEdge(file.path, candidate.path);
      addEdge(candidate.path, file.path);
      fileEdgeCount.set(file.path, (fileEdgeCount.get(file.path) ?? 0) + 1);
    }
  }

  // Relax positions: linked files pull toward each other, anchors pull back,
  // and every pair of rendered circles is pushed apart so nothing overlaps.
  const movable = [...positions.keys()].filter((path) => {
    if (path === centerPath || path === humanPath) return false;
    const node = nodesByPath.get(path);
    return !(node?.kind === "file" && !node.relevant);
  });
  const anchorFor = (path: string): Vec3 | null => {
    const node = nodesByPath.get(path);
    if (!node) return null;
    if (node.kind === "folder") return node.position;
    if (node.kind === "persona") return { x: 0, y: 0, z: 0 };
    const top = memoryBucketTop(path);
    return bucketCenter.get(folderOf(path) || top || "root") ?? bucketCenter.get(top) ?? hubPositions.get(top) ?? null;
  };
  const pullEdges = allEdges.filter((edge) => !edge.from.startsWith("folder:") && !edge.to.startsWith("folder:"));
  const clampToAnchor = (path: string, strength: number) => {
    if (path === centerPath || path === humanPath) return;
    const point = positions.get(path);
    const anchor = anchorFor(path);
    if (!point || !anchor) return;
    point.x += (anchor.x - point.x) * strength;
    point.y += (anchor.y - point.y) * strength;
    point.z += (anchor.z - point.z) * strength;
  };
  const relaxPasses = files.length > 250 ? 10 : files.length > 120 ? 24 : 55;
  for (let pass = 0; pass < relaxPasses; pass += 1) {
    for (const edge of pullEdges) {
      const a = positions.get(edge.from);
      const b = positions.get(edge.to);
      if (!a || !b) continue;
      const aFixed = edge.from === centerPath || edge.from === humanPath;
      const bFixed = edge.to === centerPath || edge.to === humanPath;
      if (aFixed && bFixed) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const distance = Math.hypot(dx, dy, dz) || 1;
      const target = 7;
      const pull = Math.min(0.8, (distance - target) * 0.012);
      if (pull <= 0) continue;
      if (!aFixed) {
        a.x += (dx / distance) * pull;
        a.y += (dy / distance) * pull;
        a.z += (dz / distance) * pull;
      }
      if (!bFixed) {
        b.x -= (dx / distance) * pull;
        b.y -= (dy / distance) * pull;
        b.z -= (dz / distance) * pull;
      }
    }
    for (const path of movable) clampToAnchor(path, 0.025);
    // Pairwise separation: circles cannot overlap or nest inside another.
    for (let i = 0; i < movable.length; i += 1) {
      const aPath = movable[i]!;
      const a = positions.get(aPath);
      if (!a) continue;
      const aRadius = radii.get(aPath) ?? 0.4;
      for (let j = i + 1; j < movable.length; j += 1) {
        const bPath = movable[j]!;
        const b = positions.get(bPath);
        if (!b) continue;
        const bRadius = radii.get(bPath) ?? 0.4;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dz = b.z - a.z;
        let distance = Math.hypot(dx, dy, dz);
        const minimum = aRadius + bRadius + 0.9;
        if (distance >= minimum) continue;
        if (distance < 0.001) {
          dx = ((i + 1) * 0.37) % 1 || 0.3;
          dy = ((j + 1) * 0.53) % 1 || 0.2;
          dz = 0.5;
          distance = Math.hypot(dx, dy, dz);
        }
        const push = (minimum - distance) * 0.5;
        const nx = dx / distance;
        const ny = dy / distance;
        const nz = dz / distance;
        if (aPath !== centerPath) {
          a.x -= nx * push;
          a.y -= ny * push;
          a.z -= nz * push;
        }
        b.x += nx * push;
        b.y += ny * push;
        b.z += nz * push;
      }
    }
    // Keep the orbital layout a flat disk; sphere/clusters keep depth.
    if (style === "orbital") for (const point of positions.values()) point.y *= 0.35;
    // Keep persona exactly centered (if it is a persona, not a regular file).
    if (centerPath && nodesByPath.get(centerPath)?.kind === "persona") positions.set(centerPath, { x: 0, y: 0, z: 0 });
    if (humanPath) positions.set(humanPath, { ...humanAnchorPosition });
  }

  // Orphans: outer shell, far from the meaningful cluster, still linked to hub.
  if (orphans.length > 0) {
    let maxRelevant = 1;
    for (const node of nodesByPath.values()) {
      if (!node.relevant) continue;
      const p = positions.get(node.path);
      if (p) maxRelevant = Math.max(maxRelevant, Math.hypot(p.x, p.y, p.z));
    }
    const shellRadius = maxRelevant + 12;
    orphans.forEach((file, index) => {
      const angle = index * goldenAngle;
      const radius = shellRadius + (orphans.length > 1 ? Math.floor(index / 8) * 3.2 : 0);
      positions.set(file.path, {
        x: Math.cos(angle) * radius,
        y: 0,
        z: Math.sin(angle) * radius,
      });
    });
  }

  // Final physics pass over every circle (persona, folder hubs, files, orphans):
  // nothing may overlap or nest inside another circle, including after the
  // orphan shell is placed.
  const allPaths = [...positions.keys()];
  const finalPasses = files.length > 250 ? 5 : files.length > 120 ? 12 : 30;
  for (let pass = 0; pass < finalPasses; pass += 1) {
    let moved = false;
    for (let i = 0; i < allPaths.length; i += 1) {
      const aPath = allPaths[i]!;
      const a = positions.get(aPath);
      if (!a) continue;
      const aRadius = radii.get(aPath) ?? 0.4;
      for (let j = i + 1; j < allPaths.length; j += 1) {
        const bPath = allPaths[j]!;
        const b = positions.get(bPath);
        if (!b) continue;
        const bRadius = radii.get(bPath) ?? 0.4;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dz = b.z - a.z;
        let distance = Math.hypot(dx, dy, dz);
        const minimum = aRadius + bRadius + 0.9;
        if (distance >= minimum) continue;
        if (distance < 0.001) {
          dx = 0.31 + ((i + j) % 7) * 0.05;
          dy = 0.27 + ((i * 3 + j) % 5) * 0.04;
          dz = 0.43;
          distance = Math.hypot(dx, dy, dz);
        }
        const push = minimum - distance + 0.02;
        const nx = dx / distance;
        const ny = dy / distance;
        const nz = dz / distance;
        if (aPath === centerPath || aPath === humanPath) {
          b.x += nx * push;
          b.y += ny * push;
          b.z += nz * push;
        } else if (bPath === centerPath || bPath === humanPath) {
          a.x -= nx * push;
          a.y -= ny * push;
          a.z -= nz * push;
        } else {
          a.x -= nx * push * 0.5;
          a.y -= ny * push * 0.5;
          a.z -= nz * push * 0.5;
          b.x += nx * push * 0.5;
          b.y += ny * push * 0.5;
          b.z += nz * push * 0.5;
        }
        moved = true;
      }
    }
    if (style === "orbital") for (const point of positions.values()) point.y *= 0.35;
    if (centerPath && nodesByPath.get(centerPath)?.kind === "persona") positions.set(centerPath, { x: 0, y: 0, z: 0 });
    if (humanPath) positions.set(humanPath, { ...humanAnchorPosition });
    if (!moved) break;
  }
  if (centerPath && nodesByPath.get(centerPath)?.kind === "persona") positions.set(centerPath, { x: 0, y: 0, z: 0 });
  if (humanPath) positions.set(humanPath, { ...humanAnchorPosition });
  // Flatten residual vertical drift only for the flat orbital plane.
  if (style === "orbital") for (const point of positions.values()) point.y = Math.max(-1.5, Math.min(1.5, point.y));

  const nodeList: LaidOutNode[] = [...nodesByPath.values()].map((node) => {
    const position = positions.get(node.path) ?? node.position;
    return { ...node, position };
  });
  const layoutPositions = new Map(nodeList.map((node) => [node.path, node.position]));
  for (const node of nodeList) node.position = layoutPositions.get(node.path)!;

  const nodes = nodeList.sort((a, b) => {
    if (a.kind === "persona") return -1;
    if (b.kind === "persona") return 1;
    if (a.kind === "folder" && b.kind !== "folder") return -1;
    if (b.kind === "folder" && a.kind !== "folder") return 1;
    return a.path.localeCompare(b.path);
  });

  const folders = folderNodes.map((folder) => ({
    folder: folder.folder,
    count: folder.count,
    position: positions.get(folder.path) ?? folder.position,
  }));

  const radius = Math.max(
    1,
    ...nodes.filter((node) => node.relevant && node.kind !== "folder").map((node) => Math.hypot(node.position.x, node.position.y, node.position.z)),
  );

  const buckets = bucketKeys.map((key) => ({
    key,
    // Nested reference buckets read cleaner without the redundant REFERENCE / prefix.
    label: key.startsWith("reference/") ? key.slice("reference/".length).replace("/", " / ") : key.replace("/", " / "),
    count: bucketFiles.get(key)?.length ?? 0,
    position: bucketCenter.get(key) ?? { x: 0, y: 0, z: 0 },
  }));
  return { nodes, edges: allEdges, folders, buckets, radius, center: centerPath };
}
