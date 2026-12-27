/*
 * CPU-die memory visualizer: memory files as silicon chiplets on a cyberpunk
 * PCB. Core memory sits in the central processor socket, folders become circuit
 * banks, links become 45-degree routed copper traces with animated signal
 * pulses, and recency/edits/staleness drive LED glow and package detail.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { MemoryCommit, MemoryFile } from "../types";
import { buildCpuModel, pcbRoute, projectCpuPoint, type CpuBank, type CpuChip } from "./memoryCpuLayout";

type Props = {
  files: MemoryFile[];
  commits: MemoryCommit[];
  onOpen: (path: string) => void;
};

type Camera = {
  yaw: number;
  pitch: number;
  zoom: number;
  focusX: number;
  focusZ: number;
  panX: number;
  panZ: number;
};

const INITIAL_CAMERA: Camera = {
  yaw: -0.52,
  pitch: 0.94,
  zoom: 1,
  focusX: 0,
  focusZ: 0,
  panX: 0,
  panZ: 0,
};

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
  if (folder !== "all" && chip.bucket !== folder && chip.folder !== folder) return false;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return (
    chip.path.toLowerCase().includes(q) ||
    chip.description.toLowerCase().includes(q) ||
    chip.folder.toLowerCase().includes(q) ||
    chip.bucket.toLowerCase().includes(q) ||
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
  const dragRef = useRef<{ x: number; y: number; moved: number; mode: "orbit" | "pan" } | null>(null);
  const hoverRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const queryRef = useRef("");
  const folderRef = useRef("all");
  const autoRef = useRef(true);
  const glowRef = useRef(true);
  const reducedRef = useRef(false);
  const drawRef = useRef<(() => void) | null>(null);
  const viewUnitRef = useRef(1);
  const hitRef = useRef<Array<{ chip: CpuChip; sx: number; sy: number; radius: number }>>([]);
  const bankHitRef = useRef<Array<{ bank: CpuBank; poly: Array<{ sx: number; sy: number }> }>>([]);
  const focusRef = useRef<string | null>(null);

  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("all");
  const [autoOrbit, setAutoOrbit] = useState(true);
  const [glowOn, setGlowOn] = useState(true);
  const [focusBank, setFocusBank] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  queryRef.current = query;
  folderRef.current = folder;
  autoRef.current = autoOrbit;
  glowRef.current = glowOn;
  selectedRef.current = selected;
  focusRef.current = focusBank;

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
    // Quarter-resolution bloom buffer: bright-pass + blur then additive
    // composite; feature-tested because older Safari lacks ctx.filter.
    const bloomCanvas = document.createElement("canvas");
    const bloomCtx = bloomCanvas.getContext("2d");
    const bloomSupported = Boolean(bloomCtx && "filter" in bloomCtx);
    let frameMsAvg = 16;
    let slowFrames = 0;
    let glowAutoOff = false;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let raf = 0;
    let visible = true;
    let lastNow = performance.now();
    let viewZoomSmoothed = 1;

    const boardExtentX = (model.bounds.maxX - model.bounds.minX) / 2;
    const boardExtentZ = (model.bounds.maxZ - model.bounds.minZ) / 2;
    const farExtent = Math.max(Math.hypot(boardExtentX, boardExtentZ), 72);
    const tourTargets = [
      { x: center.x, z: center.z },
      ...model.banks.map((bank) => ({ x: bank.x, z: bank.z })),
    ];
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
      bloomCanvas.width = Math.max(1, Math.floor(width / 4));
      bloomCanvas.height = Math.max(1, Math.floor(height / 4));
    };

    const draw = (nowMs: number) => {
      if (!width || !height) return;
      const dt = Math.min(0.08, Math.max(0, (nowMs - lastNow) / 1000));
      lastNow = nowMs;
      frameMsAvg += (dt * 1000 - frameMsAvg) * 0.05;
      if (frameMsAvg > 32) slowFrames += 1;
      else slowFrames = Math.max(0, slowFrames - 1);
      if (slowFrames > 24 && !glowAutoOff) glowAutoOff = true;
      const camera = cameraRef.current;
      const nowSeconds = nowMs / 1000;
      const dense = model.chips.length > 140 || model.traces.length > 260;
      const requestedFocus = focusRef.current;
      const focusedBank = requestedFocus
        ? (model.banks.find((bank) => bank.folder === requestedFocus) ?? null)
        : null;
      const focusedBankName = focusedBank ? requestedFocus : null;
      const smooth = (value: number) => {
        const x = Math.max(0, Math.min(1, value));
        return x * x * (3 - 2 * x);
      };
      const unit = (Math.min(width, height) * 0.4) / farExtent;
      let targetViewZoom = 1;
      let targetFocusX = 0;
      let targetFocusZ = 0;
      if (focusedBank && !autoRef.current) {
        targetFocusX = focusedBank.x - center.x;
        targetFocusZ = focusedBank.z - center.z;
        const minDim = Math.min(width, height);
        targetViewZoom = Math.max(
          1.1,
          Math.min(5.4, (minDim * 0.82) / Math.max(1, unit * Math.max(focusedBank.w, focusedBank.d))),
        );
      } else if (autoRef.current && !reducedRef.current && dragRef.current === null && tourTargets.length > 0) {
        const beatSeconds = 22;
        const cycle = tourTargets.length * beatSeconds;
        const cycleT = ((nowSeconds % cycle) + cycle) % cycle;
        const beat = Math.floor(cycleT / beatSeconds);
        const localT = cycleT - beat * beatSeconds;
        let targetScale = 0;
        if (localT < 3) targetScale = smooth(localT / 3);
        else if (localT < 9) targetScale = 1;
        else if (localT < 12) targetScale = 1 - smooth((localT - 9) / 3);
        const stop = tourTargets[beat % tourTargets.length]!;
        targetFocusX = (stop.x - center.x) * targetScale;
        targetFocusZ = (stop.z - center.z) * targetScale;
        targetViewZoom = 1 + 0.62 * targetScale;
        camera.yaw += dt * 0.04;
      }
      const followEase = 1 - Math.exp(-dt * 3.4);
      camera.focusX += (targetFocusX - camera.focusX) * followEase;
      camera.focusZ += (targetFocusZ - camera.focusZ) * followEase;
      if (reducedRef.current) viewZoomSmoothed = targetViewZoom;
      else viewZoomSmoothed += (targetViewZoom - viewZoomSmoothed) * (1 - Math.exp(-dt * 4.2));
      const proj = {
        yaw: camera.yaw,
        pitch: camera.pitch,
        zoom: camera.zoom * viewZoomSmoothed,
        unit,
        cx: width / 2,
        cy: height / 2,
      };
      viewUnitRef.current = unit;
      const viewCenter = {
        x: center.x + camera.focusX + camera.panX,
        z: center.z + camera.focusZ + camera.panZ,
      };
      const project = (x: number, z: number, y = 0) => projectCpuPoint({ x, z, y }, proj, viewCenter);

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
      // Ground-pour hatch clipped to the board
      ctx.strokeStyle = "rgba(99,230,214,0.035)";
      ctx.lineWidth = 1;
      for (let d = -height; d < width + height; d += 14) {
        ctx.beginPath();
        ctx.moveTo(d, 0);
        ctx.lineTo(d + height, height);
        ctx.stroke();
      }
      // Hardware decor layer: SMD passives along the board margins, gold via
      // rings, fiducials, and teardrop feet at trace endpoints.
      const drawWorldQuad = (
        cx: number,
        cz: number,
        w: number,
        d: number,
        y: number,
        fill: string,
        stroke?: string,
      ) => {
        const pts = [
          project(cx - w / 2, cz - d / 2, y),
          project(cx + w / 2, cz - d / 2, y),
          project(cx + w / 2, cz + d / 2, y),
          project(cx - w / 2, cz + d / 2, y),
        ];
        ctx.beginPath();
        pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.sx, p.sy) : ctx.lineTo(p.sx, p.sy)));
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        if (stroke) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
      };
      const marginEdges: Array<"left" | "right" | "top" | "bottom"> = ["left", "right", "top", "bottom"];
      const passiveCount = dense ? 12 : 24;
      for (let i = 0; i < passiveCount; i += 1) {
        const edge = marginEdges[i % 4]!;
        const seed = hashValue(`passive:${i}`);
        const horizontal = edge === "left" || edge === "right" ? seed > 0.4 : seed <= 0.4;
        const w = horizontal ? 7.2 : 3.0;
        const d = horizontal ? 3.0 : 7.2;
        const x =
          edge === "left"
            ? model.bounds.minX + 5 + (i % 3) * 3
            : edge === "right"
              ? model.bounds.maxX - 5 - (i % 3) * 3
              : model.bounds.minX + 20 + seed * (model.bounds.maxX - model.bounds.minX - 40);
        const z =
          edge === "top"
            ? model.bounds.minZ + 5 + (i % 3) * 3
            : edge === "bottom"
              ? model.bounds.maxZ - 5 - (i % 3) * 3
              : model.bounds.minZ + 20 + seed * (model.bounds.maxZ - model.bounds.minZ - 40);
        drawWorldQuad(x, z, w, d, 0.25, "#171d26", "rgba(150,180,190,0.2)");
        // metallic end caps
        if (horizontal) {
          drawWorldQuad(x - w * 0.36, z, w * 0.24, d * 0.92, 0.32, "#b79b5f");
          drawWorldQuad(x + w * 0.36, z, w * 0.24, d * 0.92, 0.32, "#b79b5f");
        } else {
          drawWorldQuad(x, z - d * 0.36, w * 0.92, d * 0.24, 0.32, "#b79b5f");
          drawWorldQuad(x, z + d * 0.36, w * 0.92, d * 0.24, 0.32, "#b79b5f");
        }
      }
      const viaCount = dense ? 16 : 34;
      for (let i = 0; i < viaCount; i += 1) {
        const seedX = hashValue(`via:x:${i}`);
        const seedZ = hashValue(`via:z:${i}`);
        const edge = i % 4;
        const x =
          edge === 0
            ? model.bounds.minX + 3 + hashValue(`via:inner:${i}`) * 13
            : edge === 1
              ? model.bounds.maxX - 3 - hashValue(`via:inner:${i}`) * 13
              : model.bounds.minX + 12 + seedX * (model.bounds.maxX - model.bounds.minX - 24);
        const z =
          edge === 2
            ? model.bounds.minZ + 3 + hashValue(`via:innery:${i}`) * 13
            : edge === 3
              ? model.bounds.maxZ - 3 - hashValue(`via:innery:${i}`) * 13
              : model.bounds.minZ + 12 + seedZ * (model.bounds.maxZ - model.bounds.minZ - 24);
        if (Math.hypot(x - center.x, z - center.z) < 54) continue;
        const via = project(x, z, 0.45);
        ctx.beginPath();
        ctx.arc(via.sx, via.sy, Math.max(2, 2.7 * via.scale), 0, Math.PI * 2);
        ctx.fillStyle = "#08111a";
        ctx.fill();
        ctx.strokeStyle = "rgba(214,176,92,0.7)";
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(via.sx, via.sy, Math.max(0.6, 0.8 * via.scale), 0, Math.PI * 2);
        ctx.fillStyle = "#05090f";
        ctx.fill();
      }
      // Fiducials near three board corners
      for (const [fx, fz] of [
        [model.bounds.maxX - 12, model.bounds.minZ + 10],
        [model.bounds.minX + 12, model.bounds.maxZ - 10],
        [model.bounds.maxX - 12, model.bounds.maxZ - 10],
      ]) {
        const f = project(fx, fz, 0.2);
        ctx.beginPath();
        ctx.arc(f.sx, f.sy, Math.max(2, 3.1 * f.scale), 0, Math.PI * 2);
        ctx.fillStyle = "rgba(255,209,102,0.75)";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(f.sx, f.sy, Math.max(0.8, 1.2 * f.scale), 0, Math.PI * 2);
        ctx.fillStyle = "#071018";
        ctx.fill();
      }
      // Board-space scan sweep: tracks the substrate instead of the screen.
      if (!reducedRef.current) {
        const sweepT = ((nowSeconds * 0.085) % 1 + 1) % 1;
        const sweepX =
          model.bounds.minX - 18 + sweepT * (model.bounds.maxX - model.bounds.minX + 36);
        const a = project(sweepX, model.bounds.minZ - 10, 0.4);
        const b = project(sweepX + 22, model.bounds.maxZ + 16, 0.4);
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.strokeStyle = "rgba(99,230,214,0.08)";
        ctx.lineWidth = 46;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.strokeStyle = "rgba(154,245,220,0.24)";
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      ctx.restore();
      // Neon board rim + corner brackets
      ctx.beginPath();
      topCorners.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
      ctx.closePath();
      ctx.strokeStyle = "rgba(99,230,214,0.48)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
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

      // Everything drawn on the CPU (package, banks, traces, chips, glows) is
      // clipped to the board silhouette so tall chiplets never break out of the
      // CPU border when viewed at a narrow angle.
      ctx.save();
      ctx.beginPath();
      topCorners.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
      ctx.closePath();
      ctx.clip();
      // Central processor socket: the reasoning core (persona + human)
      const pkg = model.centerPackage;
      const quadAt = (cx: number, cz: number, w: number, d: number, y: number) => [
        project(cx - w / 2, cz - d / 2, y),
        project(cx + w / 2, cz - d / 2, y),
        project(cx + w / 2, cz + d / 2, y),
        project(cx - w / 2, cz + d / 2, y),
      ];
      const fillQuad = (pts: ReturnType<typeof quadAt>, fill: string, stroke?: string, width = 1) => {
        ctx.beginPath();
        pts.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        if (stroke) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = width;
          ctx.stroke();
        }
      };
      // Layered package stack: organic substrate -> fine-wiring interposer -> dies.
      fillQuad(quadAt(pkg.x, pkg.z, pkg.w + 15, pkg.d + 12, -0.25), "rgba(4,17,22,0.97)", "rgba(99,230,214,0.22)", 1);
      fillQuad(quadAt(pkg.x, pkg.z, pkg.w + 6, pkg.d + 5, 0.55), "rgba(17,44,48,0.96)", "rgba(255,209,102,0.45)", 1.1);
      // Gold edge fingers on the interposer
      ctx.strokeStyle = "rgba(255,209,102,0.5)";
      ctx.lineWidth = 1;
      for (let x = pkg.x - pkg.w / 2 - 1; x <= pkg.x + pkg.w / 2 + 1; x += 4) {
        const a = project(x, pkg.z - pkg.d / 2 - 1, 0.55);
        const b = project(x, pkg.z - pkg.d / 2 - 3.2, 0.55);
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        ctx.lineTo(b.sx, b.sy);
        ctx.stroke();
      }
      const pkgCorners = quadAt(pkg.x, pkg.z, pkg.w, pkg.d, 1.05);
      fillQuad(pkgCorners, "rgba(7,21,29,0.97)", "rgba(255,209,102,0.62)", 1.5);
      // Inner glowing die field
      fillQuad(quadAt(pkg.x, pkg.z, pkg.w - 10, pkg.d - 10, 1.2), "rgba(4,14,20,0.65)", "rgba(99,230,245,0.18)", 0.8);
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
      ctx.fillText("U1 // SOC // MEMORY CORE", pkgTitle.sx - 62, pkgTitle.sy + 2);

      // Folder banks: DIMM-style modules with gold edge fingers and a key notch.
      bankHitRef.current = [];
      model.banks.forEach((bank, bankIndex) => {
        const isFocused = focusedBankName === bank.folder;
        const dimBank = focusedBankName && !isFocused ? 0.28 : 1;
        const corners = quadAt(bank.x, bank.z, bank.w, bank.d, 0.55);
        bankHitRef.current.push({ bank, poly: corners.map((corner) => ({ sx: corner.sx, sy: corner.sy })) });
        ctx.globalAlpha = dimBank;
        // module substrate pad + top plate
        fillQuad(
          quadAt(bank.x, bank.z, bank.w + 4, bank.d + 4, 0.2),
          "rgba(3,11,16,0.82)",
          "rgba(99,230,214,0.16)",
          0.8,
        );
        fillQuad(
          corners,
          isFocused ? rgba(bank.color, 0.1) : "rgba(6,18,26,0.6)",
          isFocused ? "rgba(255,255,255,0.65)" : rgba(bank.color, 0.42),
          isFocused ? 1.6 : 1,
        );
        fillQuad(quadAt(bank.x, bank.z, bank.w - 4, bank.d - 4, 0.68), rgba(bank.color, 0.035), undefined);
        if (!focusedBankName || isFocused) {
          // gold edge fingers along the inner edge facing the CPU
          const innerX = bank.x - Math.sign(bank.x || 1) * (bank.w / 2 - 1.5);
          ctx.fillStyle = "rgba(255,209,102,0.62)";
          const fingerStep = Math.max(4.4, bank.d / 22);
          for (let z = bank.z - bank.d / 2 + 6; z <= bank.z + bank.d / 2 - 6; z += fingerStep) {
            if (Math.abs(z - bank.z) < 3.2) continue;
            const a = project(innerX, z, 0.8);
            const b = project(innerX + Math.sign(bank.x || 1) * 2.4, z, 0.8);
            const h = Math.max(1.4, 1.6 * a.scale);
            ctx.fillRect(a.sx, a.sy - h / 2, b.sx - a.sx, h);
          }
          // key notch in the center of the connector edge
          const notch = project(innerX, bank.z, 0.85);
          ctx.fillStyle = "#08111a";
          ctx.beginPath();
          ctx.arc(notch.sx, notch.sy, Math.max(1.6, 2.1 * notch.scale), 0, Math.PI * 2);
          ctx.fill();
        }
        const header = project(bank.x - bank.w / 2 + 3, bank.z - bank.d / 2 + 9, 1.0);
        ctx.font = "8px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = rgba(bank.color, 0.9);
        const bankLabel = bank.folder.replace(/\//g, " / ").toUpperCase();
        ctx.fillText(
          `DIMM${bankIndex + 1} // ${bankLabel} [${bank.count}]${bank.count >= 12 ? " THRM" : ""}${isFocused ? " // FOCUS" : ""}`,
          header.sx,
          header.sy,
        );
        const port = project(bank.port.x, bank.port.z, 1.2);
        ctx.beginPath();
        ctx.arc(port.sx, port.sy, Math.max(2.5, 3.2 * port.scale), 0, Math.PI * 2);
        ctx.fillStyle = bank.color;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(port.sx, port.sy, Math.max(4, 5 * port.scale), 0, Math.PI * 2);
        ctx.strokeStyle = rgba(bank.color, 0.35);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.globalAlpha = 1;
      });

      // Traces by semantic level:
      // overview -> clean core buses + aggregated bucket-to-bucket reference
      // buses (thickness = link count); focus -> one bank's chip fanout and
      // internal references. This avoids 1,500 crossed chip-to-chip lines.
      const bankByBucket = new Map(model.banks.map((bank) => [bank.folder, bank]));
      const chipBucketByPath = new Map(model.chips.map((chip) => [chip.path, chip.bucket]));
      const strokePolyline = (
        pts: Array<{ sx: number; sy: number; scale: number }>,
        prefix: string,
        color: string,
        width: number,
        alpha: number,
      ) => {
        if (pts.length < 2) return;
        ctx.beginPath();
        pts.forEach((point, i) => (i === 0 ? ctx.moveTo(point.sx, point.sy) : ctx.lineTo(point.sx, point.sy)));
        ctx.strokeStyle = rgba(color, 0.12 * alpha);
        ctx.lineWidth = width * 2.8;
        ctx.stroke();
        ctx.strokeStyle = rgba(color, 0.72 * alpha);
        ctx.lineWidth = width;
        ctx.stroke();
        if (prefix) void prefix;
      };
      const strokePulse = (
        pts: Array<{ sx: number; sy: number; scale: number }>,
        progress: number,
        color: string,
        radius: number,
      ) => {
        if (pts.length < 2) return;
        const lengths: number[] = [];
        let total = 0;
        for (let i = 1; i < pts.length; i += 1) {
          const d = Math.hypot(pts[i]!.sx - pts[i - 1]!.sx, pts[i]!.sy - pts[i - 1]!.sy);
          lengths.push(d);
          total += d;
        }
        if (total <= 4) return;
        let remaining = (((progress % 1) + 1) % 1) * total;
        for (let i = 0; i < lengths.length; i += 1) {
          const seg = lengths[i]!;
          if (remaining <= seg || i === lengths.length - 1) {
            const t = seg > 0 ? Math.min(1, remaining / seg) : 0;
            const a = pts[i]!;
            const b = pts[i + 1]!;
            const px = a.sx + (b.sx - a.sx) * t;
            const py = a.sy + (b.sy - a.sy) * t;
            ctx.beginPath();
            ctx.arc(px, py, Math.max(1.2, radius * a.scale), 0, Math.PI * 2);
            ctx.fillStyle = "#ffffff";
            ctx.fill();
            ctx.beginPath();
            ctx.arc(px, py, Math.max(2.6, radius * 2 * a.scale), 0, Math.PI * 2);
            ctx.strokeStyle = rgba(color, 0.45);
            ctx.lineWidth = 0.9;
            ctx.stroke();
            break;
          }
          remaining -= seg;
        }
      };

      // Aggregated reference buses between bucket banks.
      model.bucketLinks.forEach((link, index) => {
        const a = bankByBucket.get(link.from);
        const b = bankByBucket.get(link.to);
        if (!a || !b) return;
        const pts = pcbRoute(
          a.port.x,
          a.port.z,
          b.port.x,
          b.port.z,
          Math.floor(hashValue(`${link.from}|${link.to}`) * 10),
        ).map((point) => project(point.x, point.z, 0.9));
        const connected =
          !focusedBankName || link.from === focusedBankName || link.to === focusedBankName;
        if (!connected) ctx.globalAlpha = 0.16;
        const width = 1 + Math.min(4.2, Math.log2(1 + link.count) * 0.95);
        strokePolyline(pts, "", "#ff5edb", width, connected ? 1 : 0.5);
        if (connected) {
          const progress = reducedRef.current
            ? ((index * 0.37) % 1)
            : ((nowSeconds * 0.16 + index * 0.19) % 1);
          strokePulse(pts, progress, "#ff5edb", 1.6);
        }
        if (link.count >= 3) {
          const mid = pts[Math.floor(pts.length / 2)]!;
          ctx.font = "7px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.fillStyle = "rgba(255,150,230,0.78)";
          ctx.fillText(`x${link.count}`, mid.sx + 4, mid.sy - 4);
        }
        ctx.globalAlpha = 1;
      });

      // Core die link + trunk buses from the core to each bucket bank.
      model.traces.forEach((trace, index) => {
        if (trace.level !== "core" && trace.level !== "trunk") return;
        const highlight =
          trace.level === "core" ||
          !focusedBankName ||
          trace.bankKey === focusedBankName;
        const pts = trace.points.map((point) => project(point.x, point.z, 0.65));
        if (!highlight) ctx.globalAlpha = 0.2;
        strokePolyline(
          pts,
          trace.id,
          trace.color,
          Math.max(0.9, trace.width * (trace.level === "core" ? 1.25 : 1)),
          highlight ? 1 : 0.45,
        );
        if (highlight) {
          const progress = reducedRef.current
            ? trace.phase
            : ((nowSeconds * trace.speed * 0.4 + trace.phase + index * 0.13) % 1);
          strokePulse(pts, progress, trace.color, 1.5);
        }
        ctx.globalAlpha = 1;
      });

      if (focusedBankName && focusedBank) {
        // Bank-to-chip fanout inside the focused module, batched into one path.
        const bankChipTraces = model.traces.filter(
          (trace) => trace.level === "chip" && trace.bankKey === focusedBankName,
        );
        if (bankChipTraces.length > 0) {
          ctx.beginPath();
          for (const trace of bankChipTraces) {
            const pts = trace.points.map((point) => project(point.x, point.z, 0.6));
            pts.forEach((point, i) => (i === 0 ? ctx.moveTo(point.sx, point.sy) : ctx.lineTo(point.sx, point.sy)));
          }
          ctx.strokeStyle = rgba(focusedBank.color, 0.26);
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
        // Internal reference links (both ends in the focused bucket).
        const internalRefs = model.traces.filter(
          (trace) =>
            trace.level === "reference" &&
            chipBucketByPath.get(trace.fromPath ?? "") === focusedBankName &&
            chipBucketByPath.get(trace.toPath ?? "") === focusedBankName,
        );
        if (internalRefs.length > 0) {
          ctx.beginPath();
          for (const trace of internalRefs) {
            const pts = trace.points.map((point) => project(point.x, point.z, 0.7));
            pts.forEach((point, i) => (i === 0 ? ctx.moveTo(point.sx, point.sy) : ctx.lineTo(point.sx, point.sy)));
          }
          ctx.strokeStyle = "rgba(255,94,219,0.14)";
          ctx.lineWidth = 1.8;
          ctx.stroke();
          ctx.strokeStyle = "rgba(255,94,219,0.42)";
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
      }

      // Chiplets (memory files), far to near, with pixel-size LOD tiers:
      // plain -> batched colored quads (one path per color/alpha), standard ->
      // simple extruded package, hero -> full package art and labels. Labels
      // appear only for anchors, forced selection/search, or when zoomed in.
      const projectedChips = model.chips
        .map((chip, index) => {
          const basis = project(chip.x, chip.z, chip.height);
          const base = project(chip.x, chip.z, 0);
          return {
            chip,
            index,
            depth: basis.depth,
            scale: basis.scale,
            sx: basis.sx,
            sy: basis.sy,
            bx: base.sx,
            by: base.sy,
          };
        })
        .sort((a, b) => b.depth - a.depth);
      hitRef.current = [];
      type PlainBatch = { color: string; alpha: number; polys: Array<Array<{ sx: number; sy: number }>> };
      const plainBatches = new Map<string, PlainBatch>();
      const addPlainQuad = (color: string, alpha: number, pts: Array<{ sx: number; sy: number }>) => {
        const key = `${color}|${alpha}`;
        let batch = plainBatches.get(key);
        if (!batch) {
          batch = { color, alpha, polys: [] };
          plainBatches.set(key, batch);
        }
        batch.polys.push(pts.map((p) => ({ sx: p.sx, sy: p.sy })));
      };
      const sideShades = [
        "rgba(2,7,12,0.96)",
        "rgba(10,27,35,0.94)",
        "rgba(1,5,9,0.98)",
        "rgba(7,20,27,0.95)",
      ];
      const localDense = focusedBank ? focusedBank.count > 140 : dense;
      for (const entry of projectedChips) {
        const { chip, index, scale, sx, sy } = entry;
        if (focusedBankName && chip.bucket !== focusedBankName && !chip.anchor) continue;
        const matched = chipMatches(chip, queryRef.current, folderRef.current);
        const selectedNow = selectedRef.current === chip.path;
        const hoveredNow = hoverRef.current === chip.path;
        const searching = Boolean(queryRef.current.trim()) || folderRef.current !== "all";
        const dim = searching ? (matched ? 1 : 0.14) : 1;
        const pxPerWorld = scale * unit;
        const chipPx = Math.max(chip.w, chip.d) * pxPerWorld;
        const queryMatch = Boolean(queryRef.current.trim() && matched);
        const forced =
          selectedNow ||
          hoveredNow ||
          (queryMatch && (Boolean(focusedBankName) || model.chips.length <= 140));
        const overviewPlain =
          !focusedBankName &&
          dense &&
          !chip.anchor &&
          !forced &&
          camera.zoom * viewZoomSmoothed < 1.7;
        const hero = forced || chip.anchor || (!overviewPlain && chipPx >= (localDense ? 64 : 34));
        const standard = hero || (!overviewPlain && chipPx >= (localDense ? 34 : 16));
        const showLabel =
          forced ||
          (hero && chipPx >= (localDense ? 42 : 28)) ||
          (chip.anchor && chipPx >= 20);
        const showTag = hero && (forced || chipPx >= (localDense ? 54 : 26));
        const showDesignator = hero && (forced || chipPx >= (localDense ? 80 : 44));
        const thermal = chip.sizeKb >= 12 || chip.editCount >= 10;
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

        if (!standard) {
          addPlainQuad(desat(chip.color, 0.35 + chip.stale * 0.35), dim, topCorners);
          hitRef.current.push({ chip, sx, sy, radius: Math.max(5, chipPx * 0.55) });
          continue;
        }

        if (!hero) {
          ctx.globalAlpha = dim;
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
            ctx.fillStyle = sideShades[i]!;
            ctx.fill();
          }
          ctx.beginPath();
          topCorners.forEach((corner, i) => (i === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
          ctx.closePath();
          ctx.fillStyle = desat(chip.color, 0.42 + chip.stale * 0.34);
          ctx.fill();
          ctx.strokeStyle = rgba(chip.color, 0.55);
          ctx.lineWidth = 0.7;
          ctx.stroke();
          ctx.globalAlpha = 1;
          hitRef.current.push({ chip, sx, sy, radius: Math.max(7, chipPx * 0.62) });
          continue;
        }

        // Hero package: full detail.
        ctx.globalAlpha = dim * 0.42;
        ctx.fillStyle = "#010307";
        ctx.beginPath();
        corners.forEach((corner, i) => {
          const ox = corner.sx + 2.2 + (i === 1 || i === 2 ? 1.4 : 0);
          const oy = corner.sy + 2.4 + (i >= 2 ? 1.4 : 0);
          if (i === 0) ctx.moveTo(ox, oy);
          else ctx.lineTo(ox, oy);
        });
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = dim;
        if (thermal) {
          const pulse = reducedRef.current ? 0.5 : 0.5 + 0.25 * Math.sin(nowSeconds * 2.4 + chip.seed);
          const heat = ctx.createRadialGradient(sx, sy, 0, sx, sy, Math.max(18, halfW * scale * unit * 1.55));
          heat.addColorStop(0, `rgba(255,159,67,${0.34 * pulse})`);
          heat.addColorStop(1, "rgba(255,159,67,0)");
          ctx.fillStyle = heat;
          ctx.beginPath();
          ctx.arc(sx, sy, Math.max(18, halfW * scale * unit * 1.55), 0, Math.PI * 2);
          ctx.fill();
        } else if (chip.fresh > 0.3) {
          const aura = ctx.createRadialGradient(sx, sy, 0, sx, sy, Math.max(16, halfW * scale * unit * 1.5));
          aura.addColorStop(0, rgba(chip.color, 0.18 * chip.fresh));
          aura.addColorStop(1, rgba(chip.color, 0));
          ctx.fillStyle = aura;
          ctx.beginPath();
          ctx.arc(sx, sy, Math.max(16, halfW * scale * unit * 1.5), 0, Math.PI * 2);
          ctx.fill();
        }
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
          ctx.fillStyle = sideShades[i]!;
          ctx.fill();
        }
        ctx.beginPath();
        topCorners.forEach((corner, i) => (i === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
        ctx.closePath();
        const staleMix = chip.stale;
        const topFill = ctx.createLinearGradient(
          topCorners[0]!.sx,
          topCorners[0]!.sy,
          topCorners[2]!.sx,
          topCorners[2]!.sy,
        );
        topFill.addColorStop(0, desat(chip.color, 0.2 + staleMix * 0.36));
        topFill.addColorStop(0.5, desat(chip.color, 0.48 + staleMix * 0.3));
        topFill.addColorStop(1, desat(chip.color, 0.78 + staleMix * 0.16));
        ctx.fillStyle = topFill;
        ctx.fill();
        ctx.strokeStyle = selectedNow || hoveredNow ? "#ffffff" : rgba(chip.color, 0.9);
        ctx.lineWidth = selectedNow ? 1.8 : hoveredNow ? 1.4 : 1;
        ctx.stroke();
        if (staleMix > 0.35) {
          const patinaCount = 3 + Math.floor(hashValue(`patina:${chip.path}`) * 3);
          for (let p = 0; p < patinaCount; p += 1) {
            const seed = hashValue(`patina:${chip.path}:${p}`);
            const fx = chip.x + (seed - 0.5) * chip.w * 0.62;
            const fz = chip.z + (hashValue(`patina:z:${chip.path}:${p}`) - 0.5) * chip.d * 0.62;
            const spot = project(fx, fz, chip.height + 0.12);
            ctx.beginPath();
            ctx.arc(spot.sx, spot.sy, Math.max(1.2, 2.1 * scale * (0.6 + seed * 0.6)), 0, Math.PI * 2);
            ctx.fillStyle = `rgba(116,158,132,${0.25 + staleMix * 0.32})`;
            ctx.fill();
          }
        }
        const inset = 0.72;
        const innerCorners = [
          project(chip.x - halfW * inset, chip.z - halfD * inset, chip.height + 0.15),
          project(chip.x + halfW * inset, chip.z - halfD * inset, chip.height + 0.15),
          project(chip.x + halfW * inset, chip.z + halfD * inset, chip.height + 0.15),
          project(chip.x - halfW * inset, chip.z + halfD * inset, chip.height + 0.15),
        ];
        ctx.beginPath();
        innerCorners.forEach((corner, i) => (i === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
        ctx.closePath();
        ctx.fillStyle = "rgba(4,14,22,0.78)";
        ctx.fill();
        ctx.strokeStyle = rgba(chip.color, 0.45);
        ctx.lineWidth = 0.7;
        ctx.stroke();
        if (chipPx >= 42 || forced) {
          ctx.strokeStyle = chip.stale > 0.55 ? "rgba(148,132,92,0.46)" : "rgba(255,209,102,0.68)";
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
          const pinOne = project(chip.x - halfW * 0.82, chip.z - halfD * 0.82, chip.height + 0.4);
          ctx.beginPath();
          ctx.arc(pinOne.sx, pinOne.sy, Math.max(1.1, 1.4 * scale), 0, Math.PI * 2);
          ctx.fillStyle = "rgba(255,209,102,0.75)";
          ctx.fill();
          const led = project(chip.x - halfW * 0.68, chip.z - halfD * 0.45, chip.height + 0.35);
          ctx.beginPath();
          ctx.arc(led.sx, led.sy, Math.max(1.4, 1.9 * scale), 0, Math.PI * 2);
          ctx.fillStyle =
            chip.stale > 0.65
              ? "rgba(95,116,108,0.55)"
              : chip.fresh > 0.3
                ? "#9af5dc"
                : rgba(chip.color, 0.85);
          if (!reducedRef.current && chip.fresh > 0.25) {
            ctx.globalAlpha = dim * (0.65 + 0.35 * Math.sin(nowSeconds * 3.2 + chip.seed));
          }
          ctx.fill();
          ctx.globalAlpha = dim;
          const editTicks = Math.min(5, chip.editCount);
          for (let tick = 0; tick < editTicks; tick += 1) {
            const tickPt = project(
              chip.x + (halfW * 0.35 + tick * 1.3),
              chip.z - halfD * 0.62,
              chip.height + 0.35,
            );
            ctx.fillStyle = "rgba(255,209,102,0.82)";
            ctx.fillRect(tickPt.sx, tickPt.sy - 1, Math.max(1.2, 1.2 * scale), 2.2);
          }
          if (chip.editCount > 5) {
            const rev = project(chip.x + halfW * 0.86, chip.z - halfD * 0.62, chip.height + 0.35);
            ctx.font = "6px ui-monospace, SFMono-Regular, Menlo, monospace";
            ctx.fillStyle = "rgba(255,209,102,0.95)";
            ctx.fillText(`R${chip.editCount}`, rev.sx + 2, rev.sy + 1);
          }
          if (thermal) {
            const warn = project(chip.x, chip.z - halfD - 2.4, chip.height + 0.5);
            ctx.font = "7px ui-monospace, SFMono-Regular, Menlo, monospace";
            ctx.fillStyle = "rgba(255,159,67,0.95)";
            ctx.fillText("THRM", warn.sx - 11, warn.sy);
          }
        }
        const labelPoint = project(chip.x, chip.z, chip.height + 0.1);
        if (showTag) {
          const tag = kindTag(chip.kind);
          ctx.font = "7px ui-monospace, SFMono-Regular, Menlo, monospace";
          const tagW = ctx.measureText(tag).width;
          ctx.fillStyle = "rgba(2,7,12,0.85)";
          ctx.fillRect(labelPoint.sx - tagW / 2 - 2, sy - 1, tagW + 4, 8);
          ctx.fillStyle = rgba(chip.color, 0.95);
          ctx.textAlign = "center";
          ctx.fillText(tag, labelPoint.sx, sy + 5);
          ctx.textAlign = "start";
        }
        if (showLabel) {
          const fontSize = Math.max(8, Math.min(11, 9.4 * Math.min(1.25, Math.max(0.8, scale))));
          ctx.font = `${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
          ctx.textAlign = "center";
          const label = truncate(chip.label, chip.anchor ? 18 : 16);
          const textW = ctx.measureText(label).width;
          const labelY = labelPoint.sy - 5;
          ctx.fillStyle = "rgba(2,7,12,0.78)";
          ctx.fillRect(labelPoint.sx - textW / 2 - 3, labelY - fontSize + 1, textW + 6, fontSize + 2);
          ctx.fillStyle =
            selectedNow || hoveredNow
              ? "#ffffff"
              : queryRef.current && matched
                ? "#9af5dc"
                : "rgba(225,245,250,0.92)";
          ctx.fillText(label, labelPoint.sx, labelY);
          ctx.textAlign = "start";
        }
        if (showDesignator) {
          const desig = `U${index + 1}`;
          ctx.font = "6px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.fillStyle = "rgba(148,196,204,0.7)";
          ctx.fillText(desig, topCorners[1]!.sx - 12, topCorners[1]!.sy + 9);
        }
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
      // Flush batched plain-LOD chips: one fill per color/alpha bucket.
      for (const batch of plainBatches.values()) {
        ctx.globalAlpha = batch.alpha;
        ctx.fillStyle = batch.color;
        ctx.beginPath();
        for (const poly of batch.polys) {
          poly.forEach((p, i) => (i === 0 ? ctx.moveTo(p.sx, p.sy) : ctx.lineTo(p.sx, p.sy)));
          ctx.closePath();
        }
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.restore();
      // Redraw the board rim on top of the clipped contents.
      ctx.beginPath();
      topCorners.forEach((corner, index) => (index === 0 ? ctx.moveTo(corner.sx, corner.sy) : ctx.lineTo(corner.sx, corner.sy)));
      ctx.closePath();
      ctx.strokeStyle = "rgba(99,230,214,0.55)";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Quarter-resolution bloom: bright-pass + blur + additive composite.
      // Feature-tested; auto-disables if frame times stay slow.
      if (glowRef.current && !glowAutoOff && bloomSupported && bloomCtx && !dragRef.current) {
        const bw = bloomCanvas.width;
        const bh = bloomCanvas.height;
        bloomCtx.setTransform(1, 0, 0, 1, 0, 0);
        bloomCtx.clearRect(0, 0, bw, bh);
        bloomCtx.filter = "brightness(1.38) contrast(1.75) saturate(1.18)";
        bloomCtx.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, bw, bh);
        bloomCtx.filter = "none";
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = 0.58;
        ctx.imageSmoothingEnabled = true;
        try {
          ctx.filter = "blur(4px)";
        } catch {
          // filter unsupported: still composite the soft low-res bright pass
        }
        ctx.drawImage(bloomCanvas, 0, 0, width, height);
        ctx.restore();
      }

      // Corner telemetry HUD on canvas
      ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = "rgba(99,230,214,0.4)";
      ctx.fillText(`TX ${model.stats.links} // REF ${model.stats.references} // DIE ${model.stats.total}`, 16, height - 16);
      ctx.fillStyle = reducedRef.current ? "rgba(148,163,184,0.5)" : "rgba(255,94,219,0.55)";
      const glowStatus = glowRef.current ? (glowAutoOff ? " // GLOW AUTO-OFF" : " // BLOOM") : " // GLOW OFF";
      ctx.fillText(
        reducedRef.current ? `STATIC MODE${glowStatus}` : autoRef.current ? `LOOP TOUR // LIVE${glowStatus}` : `MANUAL VIEW${glowStatus}`,
        width - 236,
        height - 16,
      );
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
  }, [query, folder, autoOrbit, glowOn, hovered, selected]);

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

  const hitTestBank = (clientX: number, clientY: number): CpuBank | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    for (let i = bankHitRef.current.length - 1; i >= 0; i -= 1) {
      const entry = bankHitRef.current[i]!;
      let inside = false;
      const poly = entry.poly;
      for (let a = 0, b = poly.length - 1; a < poly.length; b = a, a += 1) {
        const pa = poly[a]!;
        const pb = poly[b]!;
        if (
          pa.sy > y !== pb.sy > y &&
          x < ((pb.sx - pa.sx) * (y - pa.sy)) / (pb.sy - pa.sy || 1e-6) + pa.sx
        ) {
          inside = !inside;
        }
      }
      if (inside) return entry.bank;
    }
    return null;
  };

  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      x: event.clientX,
      y: event.clientY,
      moved: 0,
      mode: event.button === 2 || event.shiftKey ? "pan" : "orbit",
    };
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
      if (drag.mode === "pan") {
        // Right-drag / Shift-drag pans the view so every bank of a large CPU
        // can be reached while zoomed in.
        const worldPerPx = 1 / Math.max(0.0001, viewUnitRef.current * camera.zoom * 0.95);
        const x1c = -dx * worldPerPx;
        const z1c = -dy * worldPerPx / Math.max(0.35, Math.sin(camera.pitch));
        const cos = Math.cos(camera.yaw);
        const sin = Math.sin(camera.yaw);
        camera.panX += x1c * cos + z1c * sin;
        camera.panZ += -x1c * sin + z1c * cos;
      } else {
        camera.yaw += dx * 0.008;
        camera.pitch = Math.min(1.45, Math.max(-1.45, camera.pitch - dy * 0.006));
      }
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
    if (!drag) return;
    if (drag.moved > 5) {
      // A drag takes manual control of the camera; the showcase loop can be
      // resumed with the Loop button.
      setAutoOrbit(false);
      return;
    }
    const focused = focusRef.current;
    const hit = hitTest(event.clientX, event.clientY);
    if (hit) {
      if (!focused && hit.bucket !== "core") {
        // Overview: clicking a chip module zooms into that bucket.
        setFocus(hit.bucket);
        return;
      }
      selectedRef.current = hit.path;
      setSelected(hit.path);
    } else {
      const bank = hitTestBank(event.clientX, event.clientY);
      if (bank) {
        setFocus(bank.folder);
        return;
      }
      if (focused) {
        setFocus(null);
        return;
      }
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
    camera.zoom = Math.min(6, Math.max(0.25, camera.zoom - event.deltaY * 0.0013));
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
        camera.pitch = Math.min(1.45, camera.pitch + 0.07);
        break;
      case "ArrowDown":
        camera.pitch = Math.max(-1.45, camera.pitch - 0.07);
        break;
      case "+":
      case "=":
        camera.zoom = Math.min(6, camera.zoom + 0.14);
        break;
      case "-":
      case "_":
        camera.zoom = Math.max(0.25, camera.zoom - 0.14);
        break;
      case "Escape":
        cameraRef.current = { ...INITIAL_CAMERA };
        selectedRef.current = null;
        setSelected(null);
        focusRef.current = null;
        setFocusBank(null);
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

  const setFocus = (bucket: string | null) => {
    focusRef.current = bucket;
    setFocusBank(bucket);
    selectedRef.current = null;
    setSelected(null);
    const camera = cameraRef.current;
    camera.panX = 0;
    camera.panZ = 0;
    camera.zoom = 1;
    if (bucket) setAutoOrbit(false);
    drawRef.current?.();
  };

  const resetView = () => {
    cameraRef.current = { ...INITIAL_CAMERA };
    selectedRef.current = null;
    setSelected(null);
    focusRef.current = null;
    setFocusBank(null);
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
          onContextMenu={(event) => event.preventDefault()}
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
            onChange={(event) => {
              const value = event.target.value;
              setFolder(value);
              if (value === "all") setFocus(null);
              else if (value !== "core") setFocus(value);
            }}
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
            title="Toggle choreographed looping camera tour for presentation"
            aria-pressed={autoOrbit}
          >
            {autoOrbit ? "Loop: on" : "Loop: off"}
          </button>
          <button
            type="button"
            onClick={() => setGlowOn((value) => !value)}
            className={`h-7 rounded-md border px-2 text-[10px] font-medium transition-colors ${
              glowOn
                ? "border-cyan-300/40 bg-cyan-300/12 text-cyan-200"
                : "border-cyan-300/15 text-slate-400 hover:bg-white/10"
            }`}
            title="Toggle Canvas 2D bloom glow pass"
            aria-pressed={glowOn}
          >
            {glowOn ? "Glow: on" : "Glow: off"}
          </button>
          {focusBank ? (
            <button
              type="button"
              onClick={() => {
                setFolder("all");
                setFocus(null);
              }}
              className="h-7 rounded-md border border-fuchsia-300/40 bg-fuchsia-400/10 px-2 text-[10px] font-medium text-fuchsia-200 hover:bg-fuchsia-400/20"
              title="Back to the full CPU board"
            >
              Back to CPU
            </button>
          ) : null}
          <button
            type="button"
            onClick={resetView}
            className="h-7 rounded-md border border-cyan-300/15 px-2 text-[10px] text-slate-300 hover:bg-white/10"
            title="Reset camera and selection (Esc)"
          >
            Reset view
          </button>
          <span className="px-1 text-[10px] tabular-nums text-cyan-100/60">
            {focusBank ? `FOCUS ${focusBank} - ` : ""}{visibleCount}/{model.stats.total} chips | {model.banks.length} banks | {model.bucketLinks.length} buses</span>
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
        <span className="text-cyan-200/80">CPU DIE</span> - drag orbit, right-drag pan, wheel zoom, click bank to focus</div>
    </div>
  );
}
