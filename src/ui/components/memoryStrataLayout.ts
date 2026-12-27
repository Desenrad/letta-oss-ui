/*
 * Pure layout/model builder for the Strata memory visualizer (phase 1 of the
 * 3D memory-map research): memory as a geological sediment column where height
 * is recency, folders are mineral veins, and edits/staleness are encoded on
 * each crystal. No React or canvas here, so it can be tested on its own.
 */
import type { MemoryCommit, MemoryFile } from "../types";

export type StrataNodeKind = "core" | "index" | "note" | "skill" | "image";

export type StrataNode = {
  path: string;
  label: string;
  folder: string;
  folderColor: string;
  kind: StrataNodeKind;
  description: string;
  sizeKb: number;
  weight: number;
  lastEdited: number | null;
  editCount: number;
  fresh: number;
  stale: number;
  /** Unit-cylinder position: angle around the column, height from -1.15..1.15. */
  angle: number;
  radius: number;
  y: number;
  x: number;
  z: number;
};

export type StrataFolder = {
  name: string;
  color: string;
  count: number;
};

export type StrataModel = {
  nodes: StrataNode[];
  folders: StrataFolder[];
  links: Array<{ from: string; to: string }>;
  minEdited: number;
  maxEdited: number;
  now: number;
  editTotal: number;
  coreCount: number;
  staleCount: number;
};

export const STRATA_FOLDER_COLORS = [
  "#63e6d6",
  "#7aa7ff",
  "#ffd166",
  "#c792ea",
  "#8ce99a",
  "#ffa94d",
  "#ff8fab",
  "#94a3b8",
  "#f6e05e",
  "#4fd1c5",
] as const;

const CORE_NAMES = new Set(["persona.md", "human.md", "onboarding.md", "MEMORY.md"]);

function hash(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function normPath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").trim();
}

export function folderOf(path: string): string {
  const clean = normPath(path);
  if (clean.includes("/")) return clean.split("/")[0] || "core";
  if (CORE_NAMES.has(clean)) return "core";
  return "root";
}

function kindOf(file: MemoryFile): StrataNodeKind {
  const path = normPath(file.path);
  if (file.kind === "image") return "image";
  if (/(^|\/)skills?\//i.test(path)) return "skill";
  if (/(^|\/)MEMORY\.md$/i.test(path)) return "index";
  if (!path.includes("/") && CORE_NAMES.has(path)) return "core";
  return "note";
}

function makeLinks(files: MemoryFile[]): Array<{ from: string; to: string }> {
  const byPath = new Map(files.map((file) => [normPath(file.path), normPath(file.path)]));
  const byBase = new Map<string, string[]>();
  for (const file of files) {
    const path = normPath(file.path);
    const base = path.split("/").pop() ?? path;
    byBase.set(base.toLowerCase(), [...(byBase.get(base.toLowerCase()) ?? []), path]);
  }
  const links: Array<{ from: string; to: string }> = [];
  const seen = new Set<string>();
  for (const file of files) {
    const from = normPath(file.path);
    for (const piece of file.content.split("[[").slice(1)) {
      const close = piece.indexOf("]]");
      if (close < 0) continue;
      const raw = normPath(piece.slice(0, close).split(/[|#]/)[0] ?? "");
      if (!raw) continue;
      const variants = [raw, `${raw}.md`, raw.replace(/\.md$/i, "")];
      const target =
        variants
          .map((variant) => byPath.get(variant) ?? byPath.get(`${folderOf(from)}/${variant}`))
          .find(Boolean) ??
        (byBase.get(raw.split("/").pop()?.toLowerCase() ?? "")?.length === 1
          ? byBase.get(raw.split("/").pop()?.toLowerCase() ?? "")?.[0]
          : undefined);
      if (!target || target === from) continue;
      const key = `${from}->${target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      links.push({ from, to: target });
    }
  }
  return links.slice(0, 240);
}

export function buildStrataModel(
  files: MemoryFile[],
  commits: MemoryCommit[],
  options: { now?: number } = {},
): StrataModel {
  const now = options.now ?? Date.now();
  const sortedCommits = [...commits].filter((commit) => commit.timestamp > 0).sort((a, b) => b.timestamp - a.timestamp);
  const history = new Map<string, { lastEdited: number; editCount: number }>();
  for (const commit of sortedCommits) {
    for (const raw of commit.files ?? []) {
      const path = normPath(raw);
      if (!path) continue;
      const current = history.get(path) ?? { lastEdited: 0, editCount: 0 };
      current.editCount += 1;
      current.lastEdited = Math.max(current.lastEdited, commit.timestamp);
      history.set(path, current);
    }
  }

  const normalized = [...files]
    .map((file) => ({ ...file, path: normPath(file.path) }))
    .filter((file) => file.path.length > 0)
    .sort((a, b) => a.path.localeCompare(b.path));

  const folderNames = [...new Set(normalized.map((file) => folderOf(file.path)))].sort((a, b) => {
    if (a === "core") return -1;
    if (b === "core") return 1;
    return a.localeCompare(b);
  });
  const folderColor = new Map(folderNames.map((name, index) => [name, STRATA_FOLDER_COLORS[index % STRATA_FOLDER_COLORS.length]!]));

  const editedTimes = normalized
    .map((file) => history.get(file.path)?.lastEdited ?? 0)
    .filter((time) => time > 0);
  const minEdited = editedTimes.length > 0 ? Math.min(...editedTimes) : now - 30 * 86_400_000;
  const maxEdited = editedTimes.length > 0 ? Math.max(...editedTimes) : now;
  const span = Math.max(1, maxEdited - minEdited);

  const folderIndex = new Map(folderNames.map((name, index) => [name, index]));
  const perFolderCount = new Map<string, number>();
  let editTotal = 0;
  let coreCount = 0;
  let staleCount = 0;

  const nodes: StrataNode[] = normalized.map((file) => {
    const folder = folderOf(file.path);
    const color = folderColor.get(folder)!;
    const kind = kindOf(file);
    const record = history.get(file.path);
    const lastEdited = record?.lastEdited ?? null;
    const editCount = record?.editCount ?? 0;
    editTotal += editCount;
    if (kind === "core") coreCount += 1;
    const sizeKb = Math.max(0.05, file.size / 1024);
    // Age in days drives glow (fresh) and erosion (stale); unknown edit times
    // sink to the bottom and desaturate instead of pretending to be fresh.
    const ageDays = lastEdited ? Math.max(0, (now - lastEdited) / 86_400_000) : 180;
    const fresh = lastEdited ? Math.max(0, 1 - ageDays / 21) : 0;
    const stale = lastEdited ? Math.min(1, Math.max(0, (ageDays - 21) / 90)) : 1;
    if (stale >= 0.6) staleCount += 1;

    const folderPos = folderIndex.get(folder) ?? 0;
    const inFolder = perFolderCount.get(folder) ?? 0;
    perFolderCount.set(folder, inFolder + 1);
    const folderSector = (folderPos / Math.max(1, folderNames.length)) * Math.PI * 2;
    const angle = folderSector + inFolder * 2.399963 + (hash(file.path) - 0.5) * 0.55;
    const radius = 0.38 + hash(file.path) * 0.52;
    // top = recent, deep = oldest; unknown sits at the base
    const y = lastEdited ? 1.15 - ((maxEdited - lastEdited) / span) * 2.3 : -1.15;
    const weight = Math.min(1, Math.log1p(sizeKb) / Math.log1p(12));
    const description =
      file.description?.trim() ||
      file.content
        .split(/\r?\n/)
        .map((line) => line.replace(/^#+\s*/, "").trim())
        .find((line) => line.length > 0)?.slice(0, 120) ||
      "No description";

    return {
      path: file.path,
      label: file.path.split("/").pop() ?? file.path,
      folder,
      folderColor: color,
      kind,
      description,
      sizeKb,
      weight,
      lastEdited,
      editCount,
      fresh,
      stale,
      angle,
      radius,
      y,
      x: Math.cos(angle) * radius,
      z: Math.sin(angle) * radius,
    };
  });

  const counts = new Map<string, number>();
  for (const node of nodes) counts.set(node.folder, (counts.get(node.folder) ?? 0) + 1);
  return {
    nodes,
    folders: folderNames.map((name) => ({
      name,
      color: folderColor.get(name)!,
      count: counts.get(name) ?? 0,
    })),
    links: makeLinks(normalized),
    minEdited: editedTimes.length > 0 ? minEdited : 0,
    maxEdited: editedTimes.length > 0 ? maxEdited : 0,
    now,
    editTotal,
    coreCount,
    staleCount,
  };
}

export type StrataFilter = {
  asOf?: number;
  query?: string;
  folder?: string;
};

export function nodeMatches(node: StrataNode, filter: StrataFilter): boolean {
  if (filter.folder && filter.folder !== "all" && node.folder !== filter.folder) return false;
  // Files edited after the as-of timestamp are not in memory yet.
  if (filter.asOf !== undefined && node.lastEdited !== null && node.lastEdited > filter.asOf) return false;
  const query = (filter.query ?? "").trim().toLowerCase();
  if (!query) return true;
  return (
    node.path.toLowerCase().includes(query) ||
    node.description.toLowerCase().includes(query) ||
    node.folder.toLowerCase().includes(query)
  );
}

export function filterStrataNodes(nodes: StrataNode[], filter: StrataFilter = {}): StrataNode[] {
  return nodes.filter((node) => nodeMatches(node, filter));
}

/** Perspective projection matching the prototype's orbiting-cylinder camera. */
export function projectStrataPoint(
  point: { x: number; y: number; z: number },
  camera: { yaw: number; pitch: number; dist: number },
  width: number,
  height: number,
): { sx: number; sy: number; depth: number; scale: number } {
  const cy = Math.cos(camera.yaw);
  const sy = Math.sin(camera.yaw);
  const x1 = point.x * cy - point.z * sy;
  const z1 = point.x * sy + point.z * cy;
  const cp = Math.cos(camera.pitch);
  const sp = Math.sin(camera.pitch);
  const y2 = point.y * cp - z1 * sp;
  const z2 = point.y * sp + z1 * cp;
  const zc = z2 + camera.dist;
  const f = 3.2 / Math.max(0.2, zc);
  const unit = Math.min(width, height) * 0.42;
  return {
    sx: width / 2 + x1 * f * unit,
    sy: height / 2 - y2 * f * unit,
    depth: zc,
    scale: f,
  };
}
