/*
 * CPU-die memory visualizer: memory files as silicon chiplets on a cyberpunk
 * PCB. Core memory sits in the central processor socket, folders become circuit
 * banks, links become 45-degree routed copper traces with animated signal
 * pulses, and recency/edits/staleness drive LED glow and package detail.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { MemoryCommit, MemoryFile } from "../types";
import { buildCpuModel, projectCpuPoint, type CpuChip } from "./memoryCpuLayout";

type Props = {
  files: MemoryFile[];
  commits: MemoryCommit[];
  onOpen: (path: string) => void;
};

type Camera = { yaw: number; pitch: number; zoom: number };

const INITIAL_CAMERA: Camera = { yaw: -0.52, pitch: 0.94, zoom: 1 };

function hashValue(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

function desat(hex: string, amount: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return hex;
  const n = Number.parseInt(clean, 16);
  let r = (n >> 16) & 255;
  let g = (n >> 8) & 255;
  let b = n & 255;
  const lum = 0.3 * r + 0.59 * g + 0.11 * b;
  r = Math.round(r + (lum - r) * amount);
  g = Math.round(g + (lum - g) * amount);
  b = Math.round(b + (lum - b) * amount);
  return `rgb(${r},${g},${b})`;
}

function rgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return hex;
  const n = Number.parseInt(clean, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}...` : text;
}

function formatWhen(timestamp: number | null): string {
  if (!timestamp) return "edit time unknown";
  const days = Math.floor((Date.now() - timestamp) / 86_400_000);
  if (days <= 0) return "edited today";
  if (days === 1) return "edited yesterday";
  if (days < 30) return `edited ${days}d ago`;
  return `edited ${new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
}

function chipMatches(chip: CpuChip, query: string, folder: string): boolean {
  if (folder !== "all" && chip.folder !== folder) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    chip.path.toLowerCase().includes(q) ||
    chip.description.toLowerCase().includes(q) ||
    chip.folder.toLowerCase().includes(q) ||
    chip.kind.toLowerCase().includes(q)
  );
}

function kindTag(kind: CpuChip["kind"]): string {
  switch (kind) {
    case "core":
      return "CORE";
    case "skill":
      return "SKILL";
    case "image":
      return "IMG";
    case "index":
      return "IO";
    default:
      return "MEM";
  }
}

export function MemoryCpu({ files, commits, onOpen }: Props) {
  const model = useMemo(() => buildCpuModel(files, commits), [files, commits]);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraRef = useRef<Camera>({ ...INITIAL_CAMERA });
  const dragRef = useRef<{ x: number; y: number; moved: number } | null>(null);
  const hoverRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const queryRef = useRef("");
  const folderRef = useRef("all");
  const autoRef = useRef(true);
  const reducedRef = useRef(false);
  const drawRef = useRef<(() => void) | null>(null);
  const hitRef = useRef<Array<{ chip: CpuChip; sx: number; sy: number; radius: number }>>([]);

  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("all");
  const [autoOrbit, setAutoOrbit] = useState(true);
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  queryRef.current = query;
  folderRef.current = folder;
  autoRef.current = autoOrbit;
  selectedRef.current = selected;

  const center = useMemo(
    () => ({
      x: (model.bounds.minX + model.bounds.maxX) / 2,
      z: (model.bounds.minZ + model.bounds.maxZ) / 2,
    }),
    [model],
  );
  const detailChip = model.chips.find((chip) => chip.path === (hovered ?? selected)) ?? null;
  const visibleCount = model.chips.filter((chip) => chipMatches(chip, query, folder)).length;

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedRef.current = media.matches;
    const onChange = () => {
      reducedRef.current = media.matches;
      drawRef.current?.();
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let raf = 0;
    let visible = true;
    let lastNow = performance.now();

    const boardExtentX = (model.bounds.maxX - model.bounds.minX) / 2;
    const boardExtentZ = (model.bounds.maxZ - model.bounds.minZ) / 2;
    const farExtent = Math.max(boardExtentX, boardExtentZ, 72);
    const boardCorners = [
      { x: model.bounds.minX, z: model.bounds.minZ },
      { x: model.bounds.maxX, z: model.bounds.minZ },
      { x: model.bounds.maxX, z: model.bounds.maxZ },
      { x: model.bounds.minX, z: model.bounds.maxZ },
    ];

    const resize = () => {
      const rect = host.getBoundingClientRect();
      width = Math.max(240, Math.floor(rect.width));
      height = Math.max(200, Math.floor(rect.height));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (nowMs: number) => {
      if (!width || !height) return;
      const dt = Math.min(0.08, Math.max(0, (nowMs - lastNow) / 1000));
      lastNow = nowMs;
      const camera = cameraRef.current;
      if (autoRef.current && !reducedRef.current && dragRef.current === null) {
        camera.yaw += dt * 0.075;
      }
      const unit = (Math.min(width, height) * 0.46) / farExtent;
      const proj = { yaw: camera.yaw, pitch: camera.pitch, zoom: camera.zoom, unit, cx: width / 2, cy: height / 2 };
      const project = (x: number, z: number, y = 0) => projectCpuPoint({ x, z, y }, proj, center);
      const nowSeconds = nowMs / 1000;

      // Deep cyberpunk void + horizon glow
      const bg = ctx.createLinearGradient(0, 0, 0, height);
      bg.addColorStop(0, "#050910");
      bg.addColorStop(0.55, "#07131c");
      bg.addColorStop(1, "#03060c");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);
      const glow = ctx.createRadialGradient(width * 0.5, height * 0.52, 0, width * 0.5, height * 0.52, Math.max(width, height) * 0.65);
      glow.addColorStop(0, "rgba(40,160,180,0.14)");
      glow.addColorStop(0.5, "rgba(90,40,130,0.06)");
      glow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "rgba(99,230,214,0.06)";
      for (let x = 18; x < width; x += 32) {
        for (let y = 16; y < height; y += 32) ctx.fillRect(x, y, 1, 1);
      }

      // PCB substrate: side thickness then top face
      const topCorners = boardCorners.map((corner) => project(corner.x, corner.z, 0));
      const bottomCorners = boardCorners.map((corner) => project(corner.x, corner.z, -4));
      ctx.fillStyle = "#020509";
      ctx.beginPath();
      for (let i = 0; i < 4; i += 1) {
        const a = topCorners[i]!;
        const b = topCorners[(i + 1) % 4]!;
        const c = bottomCorners[(i + 1) % 4]!;
        const d = bottomCorners[i]!;
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.lineTo(c.sx, c.sy);
        ctx.lineTo(d.sx, d.sy);
        ctx.closePath();
        ctx.fill();
      }
      const boardFill = ctx.createLinearGradient(0, 0, width, height);
      boardFill.addColorStop(0, "#0b1d27");
      boardFill.addColorStop(0.48, "#081622");
      boardFill.addColorStop(1, "#0d1628");
      ctx.beginPath();
      topCorners.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
      ctx.closePath();
      ctx.fillStyle = boardFill;
      ctx.fill();
      ctx.save();
      ctx.clip();
      // PCB copper texture grid
      const gridStep = 20;
      for (let x = Math.ceil(model.bounds.minX / gridStep) * gridStep; x <= model.bounds.maxX; x += gridStep) {
        const a = project(x, model.bounds.minZ, 0);
        const b = project(x, model.bounds.maxZ, 0);
        ctx.strokeStyle = "rgba(83,180,190,0.07)";
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();
      }
      for (let z = Math.ceil(model.bounds.minZ / gridStep) * gridStep; z <= model.bounds.maxZ; z += gridStep) {
        const a = project(model.bounds.minX, z, 0);
        const b = project(model.bounds.maxX, z, 0);
        ctx.strokeStyle = "rgba(83,180,190,0.06)";
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();
      }
      // Decorative PCB traces around the periphery
      const margin = 10;
      for (let i = 0; i < 18; i += 1) {
        const seed = hashValue(`pcb:${i}`);
        const alongX = i % 2 === 0;
        const edge = i % 4;
        const start = alongX
          ? {
              x: edge < 2 ? model.bounds.minX + 4 : model.bounds.maxX - 4,
              z: model.bounds.minZ + 7 + seed * (model.bounds.maxZ - model.bounds.minZ - 14),
            }
          : {
              x: model.bounds.minX + 7 + seed * (model.bounds.maxX - model.bounds.minX - 14),
              z: edge < 2 ? model.bounds.minZ + 4 : model.bounds.maxZ - 4,
            };
        const end = alongX
          ? {
              x: (edge < 2 ? model.bounds.minX : model.bounds.maxX) + (edge < 2 ? 1 : -1) * (model.bounds.maxX - model.bounds.minX) * (0.2 + seed * 0.35),
              z: start.z + (seed * 2 - 1) * 24,
            }
          : {
              x: start.x + (seed * 2 - 1) * 24,
              z: (edge < 2 ? model.bounds.minZ : model.bounds.maxZ) + (edge < 2 ? 1 : -1) * (model.bounds.maxZ - model.bounds.minZ) * (0.18 + seed * 0.32),
            };
        end.x = Math.max(model.bounds.minX + margin, Math.min(model.bounds.maxX - margin, end.x));
        end.z = Math.max(model.bounds.minZ + margin, Math.min(model.bounds.maxZ - margin, end.z));
        const points = [
          start,
          ...(alongX
            ? [{ x: start.x + (end.x - start.x) * 0.35, z: start.z }, { x: end.x - (end.x - start.x) * 0.25, z: end.z }, end]
            : [{ x: start.x, z: start.z + (end.z - start.z) * 0.35 }, { x: end.x, z: end.z - (end.z - start.z) * 0.25 }, end]),
        ];
        ctx.beginPath();
        points.forEach((point, index) => {
          const p = project(point.x, point.z, 0);
          if (index === 0) ctx.moveTo(p.sx, p.sy);
          else ctx.lineTo(p.sx, p.sy);
        });
        ctx.strokeStyle = i % 3 === 0 ? "rgba(255,94,219,0.10)" : "rgba(99,230,214,0.10)";
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
      // Sweeping scanline for the loop-presentable showcase feel
      if (!reducedRef.current) {
        const sweep = ((nowSeconds * 0.08) % 1) * (width * 1.4) - width * 0.2;
        const sweepGrad = ctx.createLinearGradient(sweep - 90, 0, sweep + 90, 0);
        sweepGrad.addColorStop(0, "rgba(99,230,214,0)");
        sweepGrad.addColorStop(0.5, "rgba(99,230,214,0.075)");
        sweepGrad.addColorStop(1, "rgba(99,230,214,0)");
        ctx.fillStyle = sweepGrad;
        ctx.fillRect(0, 0, width, height);
      }
      ctx.restore();
      // Neon board rim + corner brackets
      ctx.beginPath();
      topCorners.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
      ctx.closePath();
      ctx.strokeStyle = "rgba(99,230,214,0.42)";
      ctx.lineWidth = 1.5;
      ctx.shadowColor = "rgba(99,230,214,0.55)";
      ctx.shadowBlur = 10;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "rgba(255,94,219,0.35)";
      ctx.lineWidth = 1;
      for (let i = 0; i < 4; i += 1) {
        const corner = topCorners[i]!;
        const next = topCorners[(i + 1) % 4]!;
        const lx = corner.sx + (next.sx - corner.sx) * 0.08;
        const ly = corner.sy + (next.sy - corner.sy) * 0.08;
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.lineTo(corner.sx, corner.sy);
        ctx.stroke();
      }

      // Silkscreen text anchored to board corners
      const silk = (text: string, x: number, z: number, color: string, size = 10) => {
        const p = project(x, z, 0);
        ctx.font = `${size}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.fillStyle = color;
        ctx.fillText(text, p.sx, p.sy);
      };
      silk("LETTA // MEMORY SOC", model.bounds.minX + 10, model.bounds.minZ + 13, "rgba(120,225,235,0.58)", 11);
      silk("REV 2.6 // BUS LIVE", model.bounds.maxX - 114, model.bounds.minZ + 13, "rgba(255,94,219,0.48)", 9);
      silk("LPDDR // RECALL", model.bounds.minX + 10, model.bounds.maxZ - 7, "rgba(255,209,102,0.42)", 9);
      silk("CHIPLETS // AGENT MEMORY", model.bounds.maxX - 164, model.bounds.maxZ - 7, "rgba(120,225,235,0.4)", 9);
      for (const [mx, mz] of [
        [model.bounds.minX + 7, model.bounds.minZ + 7],
        [model.bounds.maxX - 7, model.bounds.minZ + 7],
        [model.bounds.maxX - 7, model.bounds.maxZ - 7],
        [model.bounds.minX + 7, model.bounds.maxZ - 7],
      ]) {
        const hole = project(mx, mz, 0);
        ctx.beginPath();
        ctx.arc(hole.sx, hole.sy, Math.max(3, 4.2 * hole.scale), 0, Math.PI * 2);
        ctx.fillStyle = "#04090f";
        ctx.fill();
        ctx.strokeStyle = "rgba(255,209,102,0.42)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Central processor socket: the reasoning core (persona + human)
      const pkg = model.centerPackage;
      const pkgCorners = [
        project(pkg.x - pkg.w / 2, pkg.z - pkg.d / 2, 0),
        project(pkg.x + pkg.w / 2, pkg.z - pkg.d / 2, 0),
        project(pkg.x + pkg.w / 2, pkg.z + pkg.d / 2, 0),
        project(pkg.x - pkg.w / 2, pkg.z + pkg.d / 2, 0),
      ];
      ctx.beginPath();
      pkgCorners.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
      ctx.closePath();
      const pkgGradient = ctx.createLinearGradient(pkgCorners[0]!.sx, pkgCorners[0]!.sy, pkgCorners[2]!.sx, pkgCorners[2]!.sy);
      pkgGradient.addColorStop(0, "rgba(16,42,48,0.96)");
      pkgGradient.addColorStop(0.5, "rgba(8,24,34,0.96)");
      pkgGradient.addColorStop(1, "rgba(20,18,42,0.96)");
      ctx.fillStyle = pkgGradient;
      ctx.fill();
      ctx.strokeStyle = "rgba(255,209,102,0.58)";
      ctx.lineWidth = 1.5;
      ctx.shadowColor = "rgba(255,209,102,0.4)";
      ctx.shadowBlur = 12;
      ctx.stroke();
      ctx.shadowBlur = 0;
      // Socket pins around package perimeter
      ctx.strokeStyle = "rgba(255,209,102,0.62)";
      ctx.lineWidth = 1;
      const pinStep = 5;
      for (let x = pkg.x - pkg.w / 2 + 6; x <= pkg.x + pkg.w / 2 - 6; x += pinStep) {
        for (const z of [pkg.z - pkg.d / 2, pkg.z + pkg.d / 2]) {
          const a = project(x, z, 0);
          const b = project(x, z + (z < pkg.z ? -2.8 : 2.8), 0);
          ctx.beginPath();
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
          ctx.stroke();
        }
      }
      for (let z = pkg.z - pkg.d / 2 + 6; z <= pkg.z + pkg.d / 2 - 6; z += pinStep) {
        for (const x of [pkg.x - pkg.w / 2, pkg.x + pkg.w / 2]) {
          const a = project(x, z, 0);
          const b = project(x + (x < pkg.x ? -2.8 : 2.8), z, 0);
          ctx.beginPath();
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
          ctx.stroke();
        }
      }
      const pkgTitle = project(pkg.x, pkg.z - pkg.d / 2 + 6, 0);
      ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = "rgba(255,209,102,0.68)";
      ctx.fillText("SOC // MEMORY CORE", pkgTitle.sx - 52, pkgTitle.sy + 2);

      // Folder banks
      for (const bank of model.banks) {
        const corners = [
          project(bank.x - bank.w / 2, bank.z - bank.d / 2, 0.4),
          project(bank.x + bank.w / 2, bank.z - bank.d / 2, 0.4),
          project(bank.x + bank.w / 2, bank.z + bank.d / 2, 0.4),
          project(bank.x - bank.w / 2, bank.z + bank.d / 2, 0.4),
        ];
        ctx.beginPath();
        corners.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
        ctx.closePath();
        ctx.fillStyle = rgba(bank.color, 0.045);
        ctx.fill();
        ctx.strokeStyle = rgba(bank.color, 0.32);
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
        const header = project(bank.x - bank.w / 2 + 3, bank.z - bank.d / 2 + 9, 0.8);
        ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = rgba(bank.color, 0.85);
        ctx.fillText(`BANK // ${bank.folder.toUpperCase()} [${bank.count}]`, header.sx, header.sy);
        const port = project(bank.port.x, bank.port.z, 1.2);
        ctx.beginPath();
        ctx.arc(port.sx, port.sy, Math.max(2.5, 3.2 * port.scale), 0, Math.PI * 2);
        ctx.fillStyle = bank.color;
        ctx.shadowColor = bank.color;
        ctx.shadowBlur = 8;
        ctx.fill();
        ctx.shadowBlur = 0;
      }

      // Copper traces and animated signal pulses
      for (const trace of model.traces) {
        const pts = trace.points.map((point) => project(point.x, point.z, 0.6));
        if (pts.length < 2) continue;
        const width = Math.max(0.8, trace.width * (trace.kind === "core" ? 1.35 : 1));
        ctx.beginPath();
        pts.forEach((point, index) => (index === 0 ? ctx.moveTo(point.sx, point.sy) : ctx.lineTo(point.sx, point.sy)));
        ctx.strokeStyle = rgba(trace.color, trace.kind === "reference" ? 0.2 : 0.24);
        ctx.lineWidth = width * 2.6;
        ctx.stroke();
        ctx.strokeStyle = rgba(trace.color, trace.kind === "reference" ? 0.64 : 0.72);
        ctx.lineWidth = width;
        ctx.stroke();
        for (const point of pts.slice(1, -1)) {
          ctx.beginPath();
          ctx.arc(point.sx, point.sy, Math.max(1.6, width * 1.8), 0, Math.PI * 2);
          ctx.fillStyle = "#08111a";
          ctx.fill();
          ctx.strokeStyle = rgba(trace.color, 0.75);
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }
        // Traveling packets: two phase-offset pulses per trace.
        const lengths: number[] = [];
        let total = 0;
        for (let i = 1; i < pts.length; i += 1) {
          const d = Math.hypot(pts[i]!.sx - pts[i - 1]!.sx, pts[i]!.sy - pts[i - 1]!.sy);
          lengths.push(d);
          total += d;
        }
        if (total > 4) {
          for (let packet = 0; packet < 2; packet += 1) {
            const progress = reducedRef.current
              ? trace.phase
              : (((nowSeconds * trace.speed * 0.42 + trace.phase + packet * 0.5) % 1) + 1) % 1;
            let remaining = progress * total;
            for (let i = 0; i < lengths.length; i += 1) {
              const seg = lengths[i]!;
              if (remaining <= seg || i === lengths.length - 1) {
                const t = seg > 0 ? Math.min(1, remaining / seg) : 0;
                const a = pts[i]!;
                const b = pts[i + 1]!;
                const px = a.sx + (b.sx - a.sx) * t;
                const py = a.sy + (b.sy - a.sy) * t;
                ctx.beginPath();
                ctx.arc(px, py, Math.max(1.8, 2.6 * a.scale), 0, Math.PI * 2);
                ctx.fillStyle = "#ffffff";
                ctx.shadowColor = trace.color;
                ctx.shadowBlur = 14;
                ctx.fill();
                ctx.shadowBlur = 0;
                ctx.beginPath();
                ctx.arc(px, py, Math.max(3.6, 5 * a.scale), 0, Math.PI * 2);
                ctx.strokeStyle = rgba(trace.color, 0.55);
                ctx.lineWidth = 1;
                ctx.stroke();
                break;
              }
              remaining -= seg;
            }
          }
        }
      }

      // Chiplets (memory files), far to near
      const projectedChips = model.chips
        .map((chip) => {
          const basis = project(chip.x, chip.z, chip.height);
          const base = project(chip.x, chip.z, 0);
          return { chip, depth: basis.depth, scale: basis.scale, sx: basis.sx, sy: basis.sy, bx: base.sx, by: base.sy };
        })
        .sort((a, b) => b.depth - a.depth);
      hitRef.current = [];
      for (const entry of projectedChips) {
        const { chip, scale, sx, sy } = entry;
        const matched = chipMatches(chip, queryRef.current, folderRef.current);
        const selectedNow = selectedRef.current === chip.path;
        const hoveredNow = hoverRef.current === chip.path;
        const dim = queryRef.current || folderRef.current !== "all" ? (matched ? 1 : 0.14) : 1;

        const halfW = chip.w / 2;
        const halfD = chip.d / 2;
        const corners = [
          project(chip.x - halfW, chip.z - halfD, 0),
          project(chip.x + halfW, chip.z - halfD, 0),
          project(chip.x + halfW, chip.z + halfD, 0),
          project(chip.x - halfW, chip.z + halfD, 0),
        ];
        const topCorners = [
          project(chip.x - halfW, chip.z - halfD, chip.height),
          project(chip.x + halfW, chip.z - halfD, chip.height),
          project(chip.x + halfW, chip.z + halfD, chip.height),
          project(chip.x - halfW, chip.z + halfD, chip.height),
        ];
        ctx.globalAlpha = dim;
        // Package side walls
        ctx.fillStyle = "rgba(3,9,15,0.92)";
        for (let i = 0; i < 4; i += 1) {
          const a = corners[i]!;
          const b = corners[(i + 1) % 4]!;
          const c = topCorners[(i + 1) % 4]!;
          const d = topCorners[i]!;
          ctx.beginPath();
          ctx.moveTo(a.sx, a.sy);
          ctx.lineTo(b.sx, b.sy);
          ctx.lineTo(c.sx, c.sy);
          ctx.lineTo(d.sx, d.sy);
          ctx.closePath();
          ctx.fill();
        }
        // Package top face
        ctx.beginPath();
        topCorners.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
        ctx.closePath();
        const topFill = ctx.createLinearGradient(topCorners[0]!.sx, topCorners[0]!.sy, topCorners[2]!.sx, topCorners[2]!.sy);
        topFill.addColorStop(0, desat(chip.color, 0.56 + chip.stale * 0.25));
        topFill.addColorStop(0.5, desat(chip.color, 0.72 + chip.stale * 0.2));
        topFill.addColorStop(1, "rgba(6,16,24,0.98)");
        ctx.fillStyle = topFill;
        if (chip.fresh > 0.25) {
          ctx.shadowColor = chip.color;
          ctx.shadowBlur = 8 + chip.fresh * 12;
        }
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = selectedNow || hoveredNow ? "#ffffff" : rgba(chip.color, 0.9);
        ctx.lineWidth = selectedNow ? 1.8 : hoveredNow ? 1.4 : 1;
        ctx.stroke();
        // Inner die window
        const inset = 0.72;
        const innerCorners = [
          project(chip.x - halfW * inset, chip.z - halfD * inset, chip.height + 0.15),
          project(chip.x + halfW * inset, chip.z - halfD * inset, chip.height + 0.15),
          project(chip.x + halfW * inset, chip.z + halfD * inset, chip.height + 0.15),
          project(chip.x - halfW * inset, chip.z + halfD * inset, chip.height + 0.15),
        ];
        ctx.beginPath();
        innerCorners.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
        ctx.closePath();
        ctx.fillStyle = "rgba(4,14,22,0.78)";
        ctx.fill();
        ctx.strokeStyle = rgba(chip.color, 0.45);
        ctx.lineWidth = 0.7;
        ctx.stroke();
        // Gold package pins on left and right edges
        ctx.strokeStyle = "rgba(255,209,102,0.62)";
        ctx.lineWidth = 0.9;
        for (let p = -1; p <= 1; p += 1) {
          const pz = chip.z + p * halfD * 0.5;
          const leftA = project(chip.x - halfW, pz, chip.height * 0.45);
          const leftB = project(chip.x - halfW - 2.3, pz, chip.height * 0.45);
          const rightA = project(chip.x + halfW, pz, chip.height * 0.45);
          const rightB = project(chip.x + halfW + 2.3, pz, chip.height * 0.45);
          ctx.beginPath();
          ctx.moveTo(leftA.sx, leftA.sy);
          ctx.lineTo(leftB.sx, leftB.sy);
          ctx.moveTo(rightA.sx, rightA.sy);
          ctx.lineTo(rightB.sx, rightB.sy);
          ctx.stroke();
        }
        // LED + edit ticks
        const led = project(chip.x - halfW * 0.68, chip.z - halfD * 0.45, chip.height + 0.35);
        ctx.beginPath();
        ctx.arc(led.sx, led.sy, Math.max(1.4, 1.9 * scale), 0, Math.PI * 2);
        ctx.fillStyle =
          chip.stale > 0.65 ? "rgba(148,163,184,0.55)" : chip.fresh > 0.3 ? "#9af5dc" : rgba(chip.color, 0.85);
        if (!reducedRef.current && chip.fresh > 0.25) {
          ctx.globalAlpha = dim * (0.65 + 0.35 * Math.sin(nowSeconds * 3.2 + chip.seed));
        }
        ctx.fill();
        ctx.globalAlpha = dim;
        const editTicks = Math.min(5, chip.editCount);
        for (let t = 0; t < editTicks; t += 1) {
          const tick = project(chip.x + (halfW * 0.35 + t * 1.3), chip.z - halfD * 0.62, chip.height + 0.35);
          ctx.fillStyle = rgba(chip.color, 0.8);
          ctx.fillRect(tick.sx, tick.sy - 1, Math.max(1.2, 1.2 * scale), 2.2);
        }
        // Kind tag + label
        const labelPoint = project(chip.x, chip.z, chip.height + 0.1);
        const fontSize = Math.max(8, Math.min(11, 9.4 * Math.min(1.25, Math.max(0.8, scale))));
        ctx.font = `${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
        ctx.textAlign = "center";
        const label = truncate(chip.label, chip.anchor ? 18 : 16);
        const textW = ctx.measureText(label).width;
        const labelY = labelPoint.sy - 4;
        ctx.fillStyle = "rgba(2,7,12,0.75)";
        ctx.fillRect(labelPoint.sx - textW / 2 - 3, labelY - fontSize + 1, textW + 6, fontSize + 2);
        ctx.fillStyle = selectedNow || hoveredNow ? "#ffffff" : matched && queryRef.current ? "#9af5dc" : "rgba(225,245,250,0.92)";
        ctx.fillText(label, labelPoint.sx, labelY);
        const tag = kindTag(chip.kind);
        ctx.font = `7px ui-monospace, SFMono-Regular, Menlo, monospace`;
        const tagW = ctx.measureText(tag).width;
        ctx.fillStyle = "rgba(2,7,12,0.85)";
        ctx.fillRect(labelPoint.sx - tagW / 2 - 2, sy - 1, tagW + 4, 8);
        ctx.fillStyle = rgba(chip.color, 0.95);
        ctx.fillText(tag, labelPoint.sx, sy + 5);
        ctx.textAlign = "start";
        if (selectedNow || hoveredNow) {
          ctx.globalAlpha = 1;
          ctx.beginPath();
          ctx.arc(sx, sy, Math.max(12, halfW * scale * unit * 0.95), 0, Math.PI * 2);
          ctx.strokeStyle = selectedNow ? "#ffd166" : "#9af5dc";
          ctx.lineWidth = 1.4;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        hitRef.current.push({
          chip,
          sx,
          sy,
          radius: Math.max(15, Math.hypot(halfW, halfD) * scale * unit * 0.78),
        });
      }

      // Corner telemetry HUD on canvas
      ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = "rgba(99,230,214,0.4)";
      ctx.fillText(`TX ${model.stats.links} // REF ${model.stats.references} // DIE ${model.stats.total}`, 16, height - 16);
      ctx.fillStyle = reducedRef.current ? "rgba(148,163,184,0.5)" : "rgba(255,94,219,0.55)";
      ctx.fillText(reducedRef.current ? "STATIC MODE" : autoRef.current ? "LOOP PRESENTATION // LIVE" : "MANUAL VIEW", width - 188, height - 16);
    };

    drawRef.current = () => draw(performance.now());
    const loop = (time: number) => {
      raf = 0;
      if (visible) {
        draw(time);
        if (!reducedRef.current || autoRef.current) raf = requestAnimationFrame(loop);
      }
    };
    const start = () => {
      if (!raf) raf = requestAnimationFrame(loop);
    };
    resize();
    draw(performance.now());
    const observer = new ResizeObserver(() => {
      resize();
      draw(performance.now());
    });
    observer.observe(host);
    const intersection = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true;
        if (visible) start();
      },
      { threshold: 0.02 },
    );
    intersection.observe(host);
    start();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer.disconnect();
      intersection.disconnect();
      drawRef.current = null;
    };
  }, [model, center]);

  useEffect(() => {
    if (reducedRef.current) drawRef.current?.();
  }, [query, folder, autoOrbit, hovered, selected]);

  const hitTest = (clientX: number, clientY: number): CpuChip | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: { chip: CpuChip; distance: number } | null = null;
    for (const item of hitRef.current) {
      const distance = Math.hypot(item.sx - x, item.sy - y);
      if (distance <= item.radius && (!best || distance < best.distance)) best = { chip: item.chip, distance };
    }
    return best?.chip ?? null;
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY, moved: 0 };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag) {
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      drag.x = event.clientX;
      drag.y = event.clientY;
      const camera = cameraRef.current;
      camera.yaw += dx * 0.008;
      camera.pitch = Math.min(1.35, Math.max(0.35, camera.pitch - dy * 0.006));
      if (reducedRef.current) drawRef.current?.();
      return;
    }
    const hit = hitTest(event.clientX, event.clientY);
    const next = hit?.path ?? null;
    if (next !== hoverRef.current) {
      hoverRef.current = next;
      setHovered(next);
    }
  };
  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.moved > 5) return;
    const hit = hitTest(event.clientX, event.clientY);
    const next = hit?.path ?? null;
    if (next !== selectedRef.current) {
      selectedRef.current = next;
      setSelected(next);
    }
    if (reducedRef.current) drawRef.current?.();
  };
  const onDoubleClick = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = hitTest(event.clientX, event.clientY);
    const path = hit?.path ?? selectedRef.current;
    if (path) onOpen(path);
  };
  const onWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    const camera = cameraRef.current;
    camera.zoom = Math.min(3.2, Math.max(0.55, camera.zoom - event.deltaY * 0.0013));
    if (reducedRef.current) drawRef.current?.();
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const camera = cameraRef.current;
    let handled = true;
    switch (event.key) {
      case "ArrowLeft":
        camera.yaw -= 0.12;
        break;
      case "ArrowRight":
        camera.yaw += 0.12;
        break;
      case "ArrowUp":
        camera.pitch = Math.min(1.35, camera.pitch + 0.07);
        break;
      case "ArrowDown":
        camera.pitch = Math.max(0.35, camera.pitch - 0.07);
        break;
      case "+":
      case "=":
        camera.zoom = Math.min(3.2, camera.zoom + 0.14);
        break;
      case "-":
      case "_":
        camera.zoom = Math.max(0.55, camera.zoom - 0.14);
        break;
      case "Escape":
        cameraRef.current = { ...INITIAL_CAMERA };
        selectedRef.current = null;
        setSelected(null);
        break;
      case "Enter": {
        const path = selectedRef.current ?? hoverRef.current;
        if (path) onOpen(path);
        break;
      }
      default:
        handled = false;
    }
    if (handled) {
      event.preventDefault();
      if (reducedRef.current) drawRef.current?.();
    }
  };

  const resetView = () => {
    cameraRef.current = { ...INITIAL_CAMERA };
    selectedRef.current = null;
    setSelected(null);
    drawRef.current?.();
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#03060c]">
      <div
        ref={hostRef}
        tabIndex={0}
        role="application"
        aria-label="CPU Die memory map: memory files as silicon chiplets on a circuit board. Drag to orbit, scroll to zoom, arrow keys orbit, Enter opens the selected chip, Escape resets."
        onKeyDown={onKeyDown}
        className="h-full w-full outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/50"
      >
        <canvas
          ref={canvasRef}
          className="block h-full w-full cursor-grab active:cursor-grabbing"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            dragRef.current = null;
          }}
          onDoubleClick={onDoubleClick}
          onWheel={onWheel}
          onPointerLeave={() => {
            if (dragRef.current) return;
            hoverRef.current = null;
            setHovered(null);
          }}
        />
      </div>

      <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-start justify-between gap-2">
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-xl border border-cyan-300/20 bg-[#050d16]/88 p-1.5 text-[11px] text-slate-200 shadow-[0_0_24px_rgba(0,0,0,0.55)] backdrop-blur">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search chips..."
            aria-label="Search memory chips"
            className="h-7 w-36 rounded-md border border-cyan-300/15 bg-black/35 px-2 text-[11px] text-slate-100 outline-none placeholder:text-slate-500 focus:border-cyan-300/60"
          />
          <select
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
            aria-label="Filter chip bank"
            className="h-7 rounded-md border border-cyan-300/15 bg-[#06111c] px-1.5 text-[11px] text-slate-200 outline-none focus:border-cyan-300/60"
          >
            <option value="all">All banks</option>
            {[
              ...(model.chips.some((chip) => chip.folder === "core") ? [{ folder: "core", count: model.chips.filter((chip) => chip.folder === "core").length }] : []),
              ...model.banks.map((bank) => ({ folder: bank.folder, count: bank.count })),
            ].map((item) => (
              <option key={item.folder} value={item.folder}>
                {item.folder} ({item.count})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setAutoOrbit((value) => !value)}
            className={`h-7 rounded-md border px-2 text-[10px] font-medium transition-colors ${
              autoOrbit
                ? "border-fuchsia-300/45 bg-fuchsia-400/15 text-fuchsia-200"
                : "border-cyan-300/15 text-slate-300 hover:bg-white/10"
            }`}
            title="Toggle slow looping camera orbit for presentation"
            aria-pressed={autoOrbit}
          >
            {autoOrbit ? "Loop: on" : "Loop: off"}
          </button>
          <button
            type="button"
            onClick={resetView}
            className="h-7 rounded-md border border-cyan-300/15 px-2 text-[10px] text-slate-300 hover:bg-white/10"
            title="Reset camera and selection (Esc)"
          >
            Reset view
          </button>
          <span className="px-1 text-[10px] tabular-nums text-cyan-100/60">
            {visibleCount}/{model.stats.total} chips · {model.stats.links} traces · {model.stats.references} links
          </span>
        </div>
        <div className="pointer-events-auto flex max-w-[44%] flex-wrap justify-end gap-1 rounded-xl border border-cyan-300/15 bg-[#050d16]/80 p-1.5 text-[10px] text-slate-300 shadow-lg backdrop-blur">
          {model.banks.map((bank) => (
            <span key={bank.folder} className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: bank.color }} aria-hidden="true" />
              {bank.folder}
            </span>
          ))}
        </div>
      </div>

      {detailChip ? (
        <div className="pointer-events-auto absolute bottom-10 left-3 z-10 w-[300px] rounded-xl border border-cyan-300/20 bg-[#050d16]/92 p-3 text-[11px] text-slate-200 shadow-[0_0_28px_rgba(0,0,0,0.65)] backdrop-blur">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate font-mono text-xs font-semibold text-white">{detailChip.path}</div>
              <div className="mt-0.5 text-[10px] text-slate-400">
                {detailChip.folder} · {kindTag(detailChip.kind)} · {detailChip.sizeKb.toFixed(1)} KB
              </div>
            </div>
            <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: detailChip.color }} aria-hidden="true" />
          </div>
          <p className="mt-2 line-clamp-2 text-slate-300">{detailChip.description}</p>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-slate-400">
            <span>{formatWhen(detailChip.lastEdited)}</span>
            <span>{detailChip.editCount} edits</span>
            <span>{detailChip.lastEdited ? `${Math.round(detailChip.fresh * 100)}% fresh` : "recency unknown"}</span>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[10px] text-slate-500">Double-click chip or press Enter to open</span>
            <button
              type="button"
              className="rounded-md border border-cyan-300/40 bg-cyan-300/15 px-2 py-0.5 text-[10px] font-medium text-cyan-200 hover:bg-cyan-300/25"
              onClick={() => onOpen(detailChip.path)}
            >
              Open file
            </button>
          </div>
        </div>
      ) : null}

      <div className="pointer-events-none absolute bottom-3 right-3 z-10 rounded-lg border border-cyan-300/15 bg-[#050d16]/80 px-2.5 py-1.5 text-[10px] text-slate-400 backdrop-blur">
        <span className="text-cyan-200/80">CPU DIE</span> · drag orbit · wheel zoom · click select
      </div>
    </div>
  );
}
