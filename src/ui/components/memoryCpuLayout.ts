/*
 * Pure layout/model builder for the CPU-die memory visualizer: memory files as
 * silicon chiplets on a cyberpunk PCB, folders as circuit banks, links as
 * routed copper traces with traveling signal pulses, and core memory as the
 * central processor dies. No React or canvas here so layout/links are testable.
 */
import type { MemoryCommit, MemoryFile } from "../types";
import { memoryEdges, type MemoryEdge } from "./memoryLayout";

export type CpuChipKind = "core" | "index" | "note" | "skill" | "image";
export type CpuTraceKind = "core" | "hierarchy" | "reference";

export type CpuChip = {
  path: string;
  label: string;
  folder: string;
  /** Bank bucket key (top folder or top/subfolder for large folders). */
  bucket: string;
  kind: CpuChipKind;
  description: string;
  sizeKb: number;
  weight: number;
  lastEdited: number | null;
  editCount: number;
  fresh: number;
  stale: number;
  x: number;
  z: number;
  w: number;
  d: number;
  height: number;
  color: string;
  seed: number;
  anchor: boolean;
};

export type CpuBank = {
  folder: string;
  label: string;
  color: string;
  x: number;
  z: number;
  w: number;
  d: number;
  count: number;
  cols: number;
  rows: number;
  port: { x: number; z: number };
};

export type CpuTrace = {
  id: string;
  kind: CpuTraceKind;
  /** Rendering tier: core link, core-to-bank trunk, bank-to-chip, or reference. */
  level: "core" | "trunk" | "chip" | "reference";
  bankKey?: string;
  fromPath?: string;
  toPath?: string;
  points: Array<{ x: number; z: number }>;
  color: string;
  width: number;
  speed: number;
  phase: number;
};

export type CpuModel = {
  chips: CpuChip[];
  banks: CpuBank[];
  traces: CpuTrace[];
  /** Reference-link counts aggregated between bucket banks (for overview buses). */
  bucketLinks: Array<{ from: string; to: string; count: number }>;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  centerPackage: { x: number; z: number; w: number; d: number };
  stats: { total: number; anchors: number; links: number; references: number; stale: number; edits: number };
};

export const CPU_FOLDER_COLORS = [
  "#63e6d6",
  "#ff5edb",
  "#7aa7ff",
  "#ffd166",
  "#c792ea",
  "#8ce99a",
  "#ff9f43",
  "#5ad1e6",
  "#f472b6",
  "#a3e635",
] as const;

const CELL_W = 18;
const CELL_D = 14;
const BANK_HEADER = 19;
const BANK_PAD = 7;
const BANK_GAP = 12;
const CENTER_W = 96;
const CENTER_D = 64;
const BOARD_MARGIN = 20;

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

export function cpuFolderOf(path: string): string {
  const clean = normPath(path);
  if (clean.includes("/")) return clean.split("/")[0] || "system";
  return "system";
}

function isHuman(file: { path: string }): boolean {
  const path = normPath(file.path);
  return /(^|\/)human[^/]*\.md$/i.test(path) || /\/human\//i.test(path);
}

function isPersona(file: { path: string }): boolean {
  return /(^|\/)persona\.md$/i.test(normPath(file.path));
}

function kindOf(file: MemoryFile, anchor: boolean): CpuChipKind {
  if (anchor) return "core";
  const path = normPath(file.path);
  if (file.kind === "image") return "image";
  if (/(^|\/)skills?\//i.test(path)) return "skill";
  if (/(^|\/)MEMORY\.md$/i.test(path)) return "index";
  return "note";
}

/** A PCB route with 45-degree bends: H -> diagonal -> V (or V -> diagonal -> H). */
export function pcbRoute(
  sx: number,
  sz: number,
  ex: number,
  ez: number,
  seed = 0,
): Array<{ x: number; z: number }> {
  const dx = ex - sx;
  const dz = ez - sz;
  const ax = Math.abs(dx);
  const az = Math.abs(dz);
  const sxSign = dx >= 0 ? 1 : -1;
  const szSign = dz >= 0 ? 1 : -1;
  if (ax < 0.5 || az < 0.5) return [{ x: sx, z: sz }, { x: ex, z: ez }];
  if (seed % 2 === 0) {
    const diag = Math.min(ax, az);
    const horizontal = ax - diag;
    const mid = { x: sx + sxSign * horizontal, z: sz };
    const bend = { x: ex, z: sz + szSign * diag };
    return [{ x: sx, z: sz }, mid, bend, { x: ex, z: ez }].filter(
      (point, index, list) => index === 0 || point.x !== list[index - 1]!.x || point.z !== list[index - 1]!.z,
    );
  }
  const diag = Math.min(ax, az);
  const vertical = az - diag;
  const mid = { x: sx, z: sz + szSign * vertical };
  const bend = { x: sx + sxSign * diag, z: ez };
  return [{ x: sx, z: sz }, mid, bend, { x: ex, z: ez }].filter(
    (point, index, list) => index === 0 || point.x !== list[index - 1]!.x || point.z !== list[index - 1]!.z,
  );
}

export function buildCpuModel(
  files: MemoryFile[],
  commits: MemoryCommit[],
  options: { now?: number; edges?: MemoryEdge[] } = {},
): CpuModel {
  const now = options.now ?? Date.now();
  const normalized = [...files]
    .map((file) => ({ ...file, path: normPath(file.path) }))
    .filter((file) => file.path.length > 0)
    .sort((a, b) => a.path.localeCompare(b.path));

  const history = new Map<string, { lastEdited: number; editCount: number }>();
  for (const commit of commits) {
    if (!commit.timestamp) continue;
    for (const raw of commit.files ?? []) {
      const path = normPath(raw);
      if (!path) continue;
      const current = history.get(path) ?? { lastEdited: 0, editCount: 0 };
      current.editCount += 1;
      current.lastEdited = Math.max(current.lastEdited, commit.timestamp);
      history.set(path, current);
    }
  }

  const personaFile = normalized.find((file) => isPersona(file)) ?? null;
  const humanFile =
    personaFile && isHuman(personaFile)
      ? personaFile
      : normalized.find((file) => isHuman(file) && file.path !== personaFile?.path) ?? null;
  const anchorPaths = new Set([personaFile?.path, humanFile?.path].filter((path): path is string => Boolean(path)));
  const rest = normalized.filter((file) => !anchorPaths.has(file.path));

  // Bucket large top-level folders by their immediate subfolder so a 500-file
  // reference vault becomes readable modules (reference/lessons,
  // reference/projects, reference/research, ...) instead of one giant block.
  // Small subfolders stay in their top folder; skills remain one bank because
  // they are mostly many tiny skill folders.
  const subCounts = new Map<string, number>();
  for (const file of rest) {
    const parts = file.path.split("/");
    if (parts.length >= 3) {
      const key = `${parts[0]}/${parts[1]}`;
      subCounts.set(key, (subCounts.get(key) ?? 0) + 1);
    }
  }
  // Per top folder, keep at most 8 large sub-buckets (largest first) so a
  // folder with dozens of subdirectories cannot explode into dozens of banks.
  const splitSubs = new Map<string, Set<string>>();
  const subsByTop = new Map<string, Array<[string, number]>>();
  for (const [sub, count] of subCounts) {
    if (count < 10) continue;
    const top = sub.split("/")[0] ?? sub;
    const list = subsByTop.get(top) ?? [];
    list.push([sub, count]);
    subsByTop.set(top, list);
  }
  for (const [top, list] of subsByTop) {
    list.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    splitSubs.set(top, new Set(list.slice(0, 8).map(([sub]) => sub)));
  }
  const bucketOf = (file: MemoryFile): string => {
    const top = cpuFolderOf(file.path);
    if (top === "skills" || top === "system") return top;
    const parts = file.path.split("/");
    if (parts.length >= 3) {
      const sub = `${parts[0]}/${parts[1]}`;
      if (splitSubs.get(top)?.has(sub)) return sub;
    }
    return top;
  };
  const bucketNames = [...new Set(rest.map(bucketOf))].sort((a, b) => {
    const topA = a.split("/")[0] ?? a;
    const topB = b.split("/")[0] ?? b;
    if (topA === "system") return -1;
    if (topB === "system") return 1;
    return topA.localeCompare(topB) || a.localeCompare(b);
  });
  const colorFor = new Map<string, string>();
  const usedColors = new Set<string>();
  for (const name of bucketNames) {
    let index = Math.floor(hash(`color:${name}`) * CPU_FOLDER_COLORS.length) % CPU_FOLDER_COLORS.length;
    let tries = 0;
    while (usedColors.has(CPU_FOLDER_COLORS[index]!) && tries < CPU_FOLDER_COLORS.length) {
      index = (index + 1) % CPU_FOLDER_COLORS.length;
      tries += 1;
    }
    const color = CPU_FOLDER_COLORS[index]!;
    usedColors.add(color);
    colorFor.set(name, color);
  }
  const bucketCounts = new Map<string, number>();
  for (const file of rest) {
    const bucket = bucketOf(file);
    bucketCounts.set(bucket, (bucketCounts.get(bucket) ?? 0) + 1);
  }

  const maxContent = Math.max(1, ...normalized.map((file) => file.content.length));
  const weightOf = (file: MemoryFile) => Math.min(1, Math.sqrt(file.content.length / maxContent));
  const freshnessOf = (file: MemoryFile) => {
    const record = history.get(file.path);
    const lastEdited = record?.lastEdited ?? null;
    const ageDays = lastEdited ? Math.max(0, (now - lastEdited) / 86_400_000) : 180;
    return {
      lastEdited,
      editCount: record?.editCount ?? 0,
      fresh: lastEdited ? Math.max(0, 1 - ageDays / 21) : 0,
      stale: lastEdited ? Math.min(1, Math.max(0, (ageDays - 21) / 90)) : 1,
    };
  };

  const chips: CpuChip[] = [];
  const pushChip = (file: MemoryFile, placement: { x: number; z: number; w: number; d: number; height: number }, anchor: boolean) => {
    const folder = anchor ? "core" : cpuFolderOf(file.path);
    const bucket = anchor ? "core" : bucketOf(file);
    const kind = kindOf(file, anchor);
    const fresh = freshnessOf(file);
    const weight = weightOf(file);
    const sizeKb = Math.max(0.05, file.size / 1024);
    const description =
      file.description?.trim() ||
      file.content
        .split(/\r?\n/)
        .map((line) => line.replace(/^#+\s*/, "").trim())
        .find((line) => line.length > 0)?.slice(0, 140) ||
      "No description";
    chips.push({
      path: file.path,
      label: file.path.split("/").pop() ?? file.path,
      folder,
      bucket,
      kind,
      description,
      sizeKb,
      weight,
      lastEdited: fresh.lastEdited,
      editCount: fresh.editCount,
      fresh: fresh.fresh,
      stale: fresh.stale,
      x: placement.x,
      z: placement.z,
      w: placement.w,
      d: placement.d,
      height: placement.height,
      color: anchor ? "#ffd166" : (colorFor.get(bucket) ?? "#63e6d6"),
      seed: Math.floor(hash(file.path) * 100000),
      anchor,
    });
  };

  // Central socket: persona and human are the two main processor dies.
  const centerX = 0;
  const centerZ = 0;
  const anchorSlots: Array<{ file: MemoryFile | null; x: number; w: number; d: number }> = [];
  if (personaFile) anchorSlots.push({ file: personaFile, x: humanFile ? -19 : 0, w: 25, d: 17 });
  if (humanFile && humanFile !== personaFile) anchorSlots.push({ file: humanFile, x: personaFile ? 18 : 0, w: 22, d: 16 });
  for (const slot of anchorSlots) {
    if (!slot.file) continue;
    pushChip(slot.file, { x: slot.x, z: 0, w: slot.w, d: slot.d, height: 5 }, true);
  }
  if (chips.length === 0 && rest.length > 0) {
    // No persona/human: the first file becomes the central die so the map is never anchorless.
    const fallback = rest.shift()!;
    pushChip(fallback, { x: 0, z: 0, w: 22, d: 15, height: 4 }, true);
    anchorPaths.add(fallback.path);
  }

  type BankDraft = {
    folder: string;
    color: string;
    files: MemoryFile[];
    cols: number;
    rows: number;
    w: number;
    d: number;
    x: number;
    z: number;
  };
  const bankDrafts: BankDraft[] = bucketNames
    .map((folder): BankDraft | null => {
      const list = rest.filter((file) => bucketOf(file) === folder);
      if (list.length === 0) return null;
      // Adaptive near-square grid: a 500-file folder used to become a 3-column,
      // 2,400-unit-tall tower; now it stays a compact square bank that fits in
      // one camera frame and can be read at LOD.
      const cols =
        list.length <= 2
          ? Math.max(1, list.length)
          : list.length <= 4
            ? 2
            : Math.min(40, Math.ceil(Math.sqrt(list.length * 0.8)));
      const rows = Math.ceil(list.length / cols);
      const w = Math.max(46, cols * CELL_W + BANK_PAD * 2);
      const d = BANK_HEADER + rows * CELL_D + BANK_PAD * 2;
      return { folder, color: colorFor.get(folder)!, files: list, cols, rows, w, d, x: 0, z: 0 };
    })
    .filter((bank): bank is BankDraft => bank !== null)
    .sort((a, b) => b.d - a.d || a.folder.localeCompare(b.folder));

  // Balance banks left and right of the central socket, then stack each side.
  const left: BankDraft[] = [];
  const right: BankDraft[] = [];
  let leftHeight = 0;
  let rightHeight = 0;
  for (const bank of bankDrafts) {
    if (leftHeight <= rightHeight) {
      left.push(bank);
      leftHeight += bank.d + BANK_GAP;
    } else {
      right.push(bank);
      rightHeight += bank.d + BANK_GAP;
    }
  }
  const positionSide = (list: BankDraft[], side: -1 | 1) => {
    const total = list.reduce((sum, bank) => sum + bank.d, 0) + BANK_GAP * Math.max(0, list.length - 1);
    let cursor = -total / 2;
    for (const bank of list) {
      bank.z = cursor + bank.d / 2;
      bank.x = side * (CENTER_W / 2 + BANK_GAP + bank.w / 2);
      cursor += bank.d + BANK_GAP;
    }
  };
  positionSide(left, -1);
  positionSide(right, 1);

  const banks: CpuBank[] = [];
  for (const bank of bankDrafts) {
    const portX = bank.x - Math.sign(bank.x || 1) * (bank.w / 2 - 3);
    const portZ = bank.z;
    banks.push({
      folder: bank.folder,
      label: bank.folder,
      color: bank.color,
      x: bank.x,
      z: bank.z,
      w: bank.w,
      d: bank.d,
      count: bank.files.length,
      cols: bank.cols,
      rows: bank.rows,
      port: { x: portX, z: portZ },
    });
    const gridW = bank.cols * CELL_W;
    const left = bank.x - gridW / 2 + CELL_W / 2;
    const top = bank.z - bank.d / 2 + BANK_HEADER + CELL_D / 2;
    bank.files.forEach((file, index) => {
      const col = index % bank.cols;
      const row = Math.floor(index / bank.cols);
      const weight = weightOf(file);
      const w = 11 + weight * 3;
      const d = 6.4 + weight * 2.4;
      const height = /skills?\//i.test(file.path) ? 2.5 : file.kind === "image" ? 2.1 : 1.9;
      pushChip(
        file,
        { x: left + col * CELL_W, z: top + row * CELL_D, w, d, height },
        false,
      );
    });
  }

  // Bounds of the PCB substrate around every chip, bank, and the central socket.
  let minX = -CENTER_W / 2;
  let maxX = CENTER_W / 2;
  let minZ = -CENTER_D / 2;
  let maxZ = CENTER_D / 2;
  for (const bank of banks) {
    minX = Math.min(minX, bank.x - bank.w / 2);
    maxX = Math.max(maxX, bank.x + bank.w / 2);
    minZ = Math.min(minZ, bank.z - bank.d / 2);
    maxZ = Math.max(maxZ, bank.z + bank.d / 2);
  }
  const bounds = {
    minX: minX - BOARD_MARGIN,
    maxX: maxX + BOARD_MARGIN,
    minZ: minZ - BOARD_MARGIN,
    maxZ: maxZ + BOARD_MARGIN,
  };

  const chipByPath = new Map(chips.map((chip) => [chip.path, chip]));
  const traces: CpuTrace[] = [];
  const seenTraces = new Set<string>();
  const addTrace = (
    id: string,
    kind: CpuTraceKind,
    from: { x: number; z: number },
    to: { x: number; z: number },
    color: string,
    width: number,
    speed = 0.24,
    meta: Partial<Pick<CpuTrace, "level" | "bankKey" | "fromPath" | "toPath">> = {},
  ) => {
    if (seenTraces.has(id)) return;
    const points = pcbRoute(from.x, from.z, to.x, to.z, Math.floor(hash(id) * 10));
    if (points.length < 2) return;
    seenTraces.add(id);
    traces.push({
      id,
      kind,
      level: meta.level ?? (kind === "reference" ? "reference" : kind === "core" ? "core" : "trunk"),
      ...meta,
      points,
      color,
      width,
      speed: speed * (0.75 + hash(`${id}:speed`) * 0.55),
      phase: hash(`${id}:phase`),
    });
  };

  const personaChip = personaFile ? chipByPath.get(personaFile.path) : undefined;
  const humanChip = humanFile ? chipByPath.get(humanFile.path) : undefined;
  const centerChip = personaChip ?? humanChip ?? chips.find((chip) => chip.anchor);
  if (personaChip && humanChip && personaChip !== humanChip) {
    addTrace("core:persona-human", "core", personaChip, humanChip, "#ffd166", 2.3, 0.2, {
      level: "core",
    });
  }
  for (const bank of banks) {
    if (centerChip) {
      addTrace(
        `${centerChip.path}->bank:${bank.folder}`,
        "hierarchy",
        centerChip,
        bank.port,
        bank.color,
        1.35,
        0.2,
        { level: "trunk", bankKey: bank.folder },
      );
    }
    if (
      humanChip &&
      humanChip !== centerChip &&
      bank.folder !== "system"
    ) {
      addTrace(
        `${humanChip.path}->bank:${bank.folder}`,
        "hierarchy",
        humanChip,
        bank.port,
        bank.color,
        1.1,
        0.22,
        { level: "trunk", bankKey: bank.folder },
      );
    }
    for (const chip of chips.filter((item) => !item.anchor && item.bucket === bank.folder)) {
      addTrace(
        `bank:${bank.folder}->${chip.path}`,
        "hierarchy",
        bank.port,
        chip,
        bank.color,
        0.85,
        0.26,
        { level: "chip", bankKey: bank.folder },
      );
    }
  }

  const explicit = options.edges ?? memoryEdges(normalized);
  let referenceCount = 0;
  const bucketLinkCounts = new Map<string, number>();
  for (const edge of explicit) {
    const from = chipByPath.get(normPath(edge.from));
    const to = chipByPath.get(normPath(edge.to));
    if (!from || !to || from.path === to.path) continue;
    const id = `ref:${from.path}->${to.path}`;
    if (seenTraces.has(`hierarchy:${from.path}->${to.path}`)) continue;
    addTrace(id, "reference", from, to, "#ff5edb", 0.75, 0.32, {
      level: "reference",
      fromPath: from.path,
      toPath: to.path,
    });
    referenceCount += 1;
    if (from.bucket !== to.bucket) {
      const [a, b] = from.bucket < to.bucket ? [from.bucket, to.bucket] : [to.bucket, from.bucket];
      const key = `${a}|${b}`;
      bucketLinkCounts.set(key, (bucketLinkCounts.get(key) ?? 0) + 1);
    }
  }
  const bucketLinks = [...bucketLinkCounts.entries()]
    .map(([key, count]) => {
      const [from, to] = key.split("|");
      return { from: from ?? "", to: to ?? "", count };
    })
    .sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));

  const stale = chips.filter((chip) => chip.stale >= 0.6).length;
  return {
    chips,
    banks,
    traces,
    bucketLinks,
    bounds,
    centerPackage: { x: centerX, z: centerZ, w: CENTER_W, d: CENTER_D },
    stats: {
      total: chips.length,
      anchors: chips.filter((chip) => chip.anchor).length,
      links: traces.length,
      references: referenceCount,
      stale,
      edits: chips.reduce((sum, chip) => sum + chip.editCount, 0),
    },
  };
}

export type CpuProjectionCamera = { yaw: number; pitch: number; zoom: number; unit: number; cx: number; cy: number };

export function projectCpuPoint(
  point: { x: number; z: number; y?: number },
  camera: CpuProjectionCamera,
  center: { x: number; z: number },
): { sx: number; sy: number; depth: number; scale: number } {
  const x = point.x - center.x;
  const z = point.z - center.z;
  const y = point.y ?? 0;
  const cy = Math.cos(camera.yaw);
  const sy = Math.sin(camera.yaw);
  const x1 = x * cy - z * sy;
  const z1 = x * sy + z * cy;
  const cp = Math.cos(camera.pitch);
  const sp = Math.sin(camera.pitch);
  const y2 = y * cp - z1 * sp;
  const z2 = y * sp + z1 * cp;
  // Orthographic axonometric projection: parallel edges stay parallel and
  // chips keep the same size across the board, so a large die never warps
  // into a trapezoid at narrow viewing angles.
  const scale = camera.zoom;
  return {
    sx: camera.cx + x1 * camera.unit * scale,
    sy: camera.cy - y2 * camera.unit * scale,
    depth: z2,
    scale,
  };
}
