/*
 * Strata memory visualizer: a Canvas 2D geological column where height is
 * recency (top = recent), folders are mineral veins, edits are sediment bands,
 * and staleness erodes crystals toward rock grey. Phase 1 of the 3D memory-map
 * research, shipped as a map mode alongside the existing orbital map.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { MemoryCommit, MemoryFile } from "../types";
import {
  buildStrataModel,
  filterStrataNodes,
  nodeMatches,
  projectStrataPoint,
  type StrataNode,
} from "./memoryStrataLayout";

type Props = {
  files: MemoryFile[];
  commits: MemoryCommit[];
  onOpen: (path: string) => void;
};

type Camera = { yaw: number; pitch: number; dist: number };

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

function hashString(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function formatWhen(timestamp: number | null): string {
  if (!timestamp) return "edit time unknown";
  const diff = Date.now() - timestamp;
  const days = Math.floor(diff / 86_400_000);
  if (days <= 0) return "edited today";
  if (days === 1) return "edited yesterday";
  if (days < 30) return `edited ${days}d ago`;
  return `edited ${new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;
}

function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function drawCrystal(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string,
  node: StrataNode,
  selected: boolean,
  hovered: boolean,
): void {
  const kind = node.kind;
  ctx.save();
  ctx.translate(x, y);
  if (node.fresh > 0.18) {
    const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 2.4);
    halo.addColorStop(0, node.folderColor);
    halo.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalAlpha = Math.min(0.55, 0.16 + node.fresh * 0.4);
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, 0, size * 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.fillStyle = color;
  ctx.strokeStyle = selected || hovered ? "#ffffff" : "rgba(255,255,255,0.28)";
  ctx.lineWidth = selected ? 2 : hovered ? 1.6 : 1;
  ctx.beginPath();
  if (kind === "core") {
    // tall keystone prism
    ctx.moveTo(0, -size * 1.35);
    ctx.lineTo(size * 0.85, -size * 0.35);
    ctx.lineTo(size * 0.62, size * 1.1);
    ctx.lineTo(-size * 0.62, size * 1.1);
    ctx.lineTo(-size * 0.85, -size * 0.35);
    ctx.closePath();
  } else if (kind === "index") {
    // flat sediment tablet
    ctx.moveTo(-size * 1.1, -size * 0.45);
    ctx.lineTo(size * 1.1, -size * 0.45);
    ctx.lineTo(size * 0.82, size * 0.5);
    ctx.lineTo(-size * 0.82, size * 0.5);
    ctx.closePath();
  } else if (kind === "skill") {
    // gear-tooth crystal
    const teeth = 8;
    for (let i = 0; i < teeth * 2; i += 1) {
      const r = i % 2 === 0 ? size * 1.08 : size * 0.78;
      const a = (i / (teeth * 2)) * Math.PI * 2 - Math.PI / 2;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  } else if (kind === "image") {
    ctx.rect(-size, -size * 0.72, size * 2, size * 1.44);
  } else {
    // note shard: asymmetric faceted crystal
    ctx.moveTo(0, -size * 1.15);
    ctx.lineTo(size * 0.92, size * 0.12);
    ctx.lineTo(size * 0.38, size * 1.05);
    ctx.lineTo(-size * 0.72, size * 0.62);
    ctx.lineTo(-size * 0.88, -size * 0.48);
    ctx.closePath();
  }
  ctx.fill();
  ctx.stroke();
  // Facet highlight line
  ctx.globalAlpha = 0.36;
  ctx.strokeStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(-size * 0.22, -size * 0.72);
  ctx.lineTo(size * 0.32, size * 0.2);
  ctx.stroke();
  ctx.restore();

  // Edit bands: one tick ring per edit, capped so heavily edited files stay legible.
  const bands = Math.min(6, node.editCount);
  if (bands > 0) {
    ctx.save();
    ctx.translate(x, y);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.42;
    ctx.lineWidth = 1;
    for (let i = 0; i < bands; i += 1) {
      ctx.beginPath();
      ctx.arc(0, 0, size * 1.28 + i * 2.5, -0.9, 0.9);
      ctx.stroke();
    }
    ctx.restore();
  }
}

export function MemoryStrata({ files, commits, onOpen }: Props) {
  const model = useMemo(() => buildStrataModel(files, commits), [files, commits]);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraRef = useRef<Camera>({ yaw: 0.62, pitch: 0.42, dist: 4.2 });
  const dragRef = useRef<{ x: number; y: number; moved: number } | null>(null);
  const hoverRef = useRef<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const queryRef = useRef("");
  const folderRef = useRef("all");
  const asOfRef = useRef<number | undefined>(undefined);
  const projectRef = useRef<Array<{ node: StrataNode; sx: number; sy: number; radius: number }>>([]);
  const drawRef = useRef<(() => void) | null>(null);
  const reducedRef = useRef(false);

  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("all");
  const [asOfFraction, setAsOfFraction] = useState(1);
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState("");

  const hasHistory = model.maxEdited > 0 && model.minEdited > 0 && model.maxEdited > model.minEdited;
  const asOf = hasHistory && asOfFraction < 1 ? model.minEdited + (model.maxEdited - model.minEdited) * asOfFraction : undefined;
  queryRef.current = query;
  folderRef.current = folder;
  asOfRef.current = asOf;
  selectedRef.current = selected;

  const detailNode = model.nodes.find((node) => node.path === (hovered ?? selected)) ?? null;
  const visibleCount = filterStrataNodes(model.nodes, { query, folder, asOf }).length;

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
    const dust = Array.from({ length: 70 }, (_, index) => ({
      x: hashString(`x${index}`),
      y: hashString(`y${index}`),
      r: 0.4 + hashString(`r${index}`) * 1.2,
      speed: 0.00004 + hashString(`s${index}`) * 0.00009,
      phase: hashString(`p${index}`) * Math.PI * 2,
    }));

    const resize = () => {
      const rect = host.getBoundingClientRect();
      width = Math.max(200, Math.floor(rect.width));
      height = Math.max(180, Math.floor(rect.height));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (time = 0) => {
      if (!width || !height) return;
      const camera = cameraRef.current;
      const filter = { query: queryRef.current, folder: folderRef.current, asOf: asOfRef.current };
      const visibleNodes = filterStrataNodes(model.nodes, filter);
      const visibleMap = new Map(visibleNodes.map((node) => [node.path, node]));

      // Rock matrix background + dot grid + drifting dust
      const bg = ctx.createLinearGradient(0, 0, 0, height);
      bg.addColorStop(0, "#101a2e");
      bg.addColorStop(0.52, "#0b1220");
      bg.addColorStop(1, "#070c16");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "rgba(99,230,214,0.055)";
      for (let x = 18; x < width; x += 34) {
        for (let y = 18; y < height; y += 34) ctx.fillRect(x, y, 1.2, 1.2);
      }
      if (!reducedRef.current) {
        for (const mote of dust) {
          const y = ((mote.y + time * mote.speed) % 1) * height;
          const x = (mote.x + Math.sin(time * 0.0002 + mote.phase) * 0.015) * width;
          ctx.globalAlpha = 0.12 + 0.18 * Math.sin(time * 0.001 + mote.phase) ** 2;
          ctx.fillStyle = "#9af5dc";
          ctx.beginPath();
          ctx.arc(x, height - y, mote.r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }

      // Time strata: horizontal rings around the column, labelled with dates.
      const R = 1.04;
      const ringCount = 8;
      for (let i = 0; i <= ringCount; i += 1) {
        const y = -1.15 + (i / ringCount) * 2.3;
        ctx.beginPath();
        for (let a = 0; a <= 56; a += 1) {
          const t = (a / 56) * Math.PI * 2;
          const p = projectStrataPoint({ x: Math.cos(t) * R, y, z: Math.sin(t) * R }, camera, width, height);
          if (a === 0) ctx.moveTo(p.sx, p.sy);
          else ctx.lineTo(p.sx, p.sy);
        }
        ctx.strokeStyle = i === ringCount ? "rgba(255,209,102,0.34)" : "rgba(99,230,214,0.16)";
        ctx.lineWidth = i === ringCount ? 1.4 : 1;
        ctx.stroke();
        if (hasHistory && (i === 0 || i === 2 || i === 4 || i === 6 || i === ringCount)) {
          const when = model.minEdited + (i / ringCount) * (model.maxEdited - model.minEdited);
          const p = projectStrataPoint({ x: R, y, z: 0 }, camera, width, height);
          ctx.fillStyle = "rgba(148,163,184,0.7)";
          ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.fillText(i === ringCount ? "now" : formatDate(when), p.sx + 8, p.sy + 3);
        }
      }

      // Folder mineral veins: vertical arcs at each folder's sector.
      const folderIndex = new Map(model.folders.map((item, index) => [item.name, index]));
      for (const folderInfo of model.folders) {
        const idx = folderIndex.get(folderInfo.name) ?? 0;
        const angle = (idx / Math.max(1, model.folders.length)) * Math.PI * 2;
        const active = folderRef.current === "all" || folderRef.current === folderInfo.name;
        ctx.beginPath();
        for (let step = 0; step <= 40; step += 1) {
          const y = -1.2 + (step / 40) * 2.4;
          const wobble = Math.sin(step * 0.45 + idx * 1.7) * 0.045;
          const p = projectStrataPoint(
            { x: Math.cos(angle + wobble) * 1.01, y, z: Math.sin(angle + wobble) * 1.01 },
            camera,
            width,
            height,
          );
          if (step === 0) ctx.moveTo(p.sx, p.sy);
          else ctx.lineTo(p.sx, p.sy);
        }
        ctx.strokeStyle = desat(folderInfo.color, active ? 0.05 : 0.7);
        ctx.globalAlpha = active ? 0.32 : 0.1;
        ctx.lineWidth = active ? 1.6 : 1;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      // Reference filaments (only between visible nodes)
      for (const link of model.links) {
        const from = visibleMap.get(link.from);
        const to = visibleMap.get(link.to);
        if (!from || !to) continue;
        const a = projectStrataPoint(from, camera, width, height);
        const b = projectStrataPoint(to, camera, width, height);
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy);
        const mx = (a.sx + b.sx) / 2;
        const my = (a.sy + b.sy) / 2 + Math.min(40, Math.abs(a.sx - b.sx) * 0.08 + 10);
        ctx.quadraticCurveTo(mx, my, b.sx, b.sy);
        const selectedInvolved =
          selectedRef.current === from.path ||
          selectedRef.current === to.path ||
          hoverRef.current === from.path ||
          hoverRef.current === to.path;
        ctx.strokeStyle = selectedInvolved ? "rgba(154,245,220,0.42)" : "rgba(154,245,220,0.12)";
        ctx.lineWidth = selectedInvolved ? 1.2 : 0.8;
        ctx.stroke();
      }

      // Crystals, far to near
      const projected: Array<{ node: StrataNode; sx: number; sy: number; depth: number; scale: number; radius: number }> = [];
      for (const node of visibleNodes) {
        const p = projectStrataPoint(node, camera, width, height);
        projected.push({ node, sx: p.sx, sy: p.sy, depth: p.depth, scale: p.scale, radius: 0 });
      }
      projected.sort((a, b) => b.depth - a.depth);
      projectRef.current = [];
      for (const entry of projected) {
        const { node, sx, sy, scale } = entry;
        const baseSize = (6.5 + node.weight * 10.5) * Math.min(1.25, Math.max(0.72, scale));
        const selectedNow = selectedRef.current === node.path;
        const hoveredNow = hoverRef.current === node.path;
        const matched = nodeMatches(node, filter);
        const color = desat(node.folderColor, node.stale * 0.72);
        ctx.globalAlpha = matched ? 1 : 0.18;
        if (!matched || queryRef.current) {
          // non-matches and filtered-out are not drawn in the hit map
        }
        if (hoveredNow || selectedNow) {
          ctx.save();
          ctx.strokeStyle = selectedNow ? "#ffd166" : "#63e6d6";
          ctx.globalAlpha = 0.9;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(sx, sy, baseSize * 2.05, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
        drawCrystal(ctx, sx, sy, baseSize, color, node, selectedNow, hoveredNow);
        ctx.globalAlpha = 1;
        // Labels: hovered/selected always, fresh+large or close zoom get a small label.
        const showLabel = selectedNow || hoveredNow || (scale > 1.05 && (node.fresh > 0.35 || node.weight > 0.45));
        if (showLabel) {
          ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.textBaseline = "middle";
          const text = node.label;
          const w = ctx.measureText(text).width;
          const lx = sx + baseSize + 8;
          const ly = sy - baseSize - 4;
          ctx.fillStyle = "rgba(7,12,22,0.82)";
          ctx.beginPath();
          ctx.roundRect(lx - 4, ly - 8, w + 8, 16, 4);
          ctx.fill();
          ctx.fillStyle = selectedNow || hoveredNow ? "#ffffff" : "rgba(226,232,240,0.92)";
          ctx.fillText(text, lx, ly);
          ctx.textBaseline = "alphabetic";
        }
        projectRef.current.push({ node, sx, sy, radius: Math.max(12, baseSize * 1.8) });
      }
    };

    drawRef.current = () => draw(performance.now());
    resize();
    draw(0);
    const observer = new ResizeObserver(() => {
      resize();
      draw(performance.now());
    });
    observer.observe(host);
    const intersection = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true;
        if (visible && !raf) raf = requestAnimationFrame(loop);
      },
      { threshold: 0.02 },
    );
    intersection.observe(host);

    const loop = (time: number) => {
      raf = 0;
      if (visible && !reducedRef.current) {
        draw(time);
        raf = requestAnimationFrame(loop);
      }
    };
    if (!reducedRef.current) raf = requestAnimationFrame(loop);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer.disconnect();
      intersection.disconnect();
      drawRef.current = null;
    };
  }, [model, hasHistory]);

  // Redraw immediately in reduced-motion mode or when filters/selection change.
  useEffect(() => {
    if (reducedRef.current) drawRef.current?.();
  }, [query, folder, asOfFraction, hovered, selected]);

  const hitTest = (clientX: number, clientY: number): StrataNode | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: { node: StrataNode; distance: number } | null = null;
    for (const item of projectRef.current) {
      const distance = Math.hypot(item.sx - x, item.sy - y);
      if (distance <= item.radius && (!best || distance < best.distance)) best = { node: item.node, distance };
    }
    return best?.node ?? null;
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
      camera.pitch = Math.min(1.15, Math.max(-0.15, camera.pitch + dy * 0.006));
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
      setNotice("");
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
    camera.dist = Math.min(8, Math.max(2.2, camera.dist + event.deltaY * 0.0018));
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
        camera.pitch = Math.min(1.15, camera.pitch + 0.08);
        break;
      case "ArrowDown":
        camera.pitch = Math.max(-0.15, camera.pitch - 0.08);
        break;
      case "+":
      case "=":
        camera.dist = Math.max(2.2, camera.dist - 0.35);
        break;
      case "-":
      case "_":
        camera.dist = Math.min(8, camera.dist + 0.35);
        break;
      case "Escape":
        cameraRef.current = { yaw: 0.62, pitch: 0.42, dist: 4.2 };
        selectedRef.current = null;
        setSelected(null);
        setNotice("");
        break;
      case "Enter": {
        const path = selectedRef.current ?? (hoverRef.current || null);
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

  const resetCamera = () => {
    cameraRef.current = { yaw: 0.62, pitch: 0.42, dist: 4.2 };
    selectedRef.current = null;
    setSelected(null);
    if (reducedRef.current) drawRef.current?.();
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#070c16]">
      <div
        ref={hostRef}
        tabIndex={0}
        role="application"
        aria-label="Strata memory map: geological memory column. Drag to orbit, scroll to zoom, arrow keys orbit, Enter opens the selected memory file, Escape resets."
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

      {/* Top-left filters and time scrub */}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex flex-wrap items-start justify-between gap-2">
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-xl border border-white/10 bg-[#0b1220]/85 p-1.5 text-[11px] text-slate-200 shadow-lg backdrop-blur">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search memory..."
            aria-label="Search memory map"
            className="h-7 w-40 rounded-md border border-white/10 bg-black/25 px-2 text-[11px] text-slate-100 outline-none placeholder:text-slate-500 focus:border-accent/60"
          />
          <select
            value={folder}
            onChange={(event) => setFolder(event.target.value)}
            aria-label="Filter folder"
            className="h-7 rounded-md border border-white/10 bg-[#0b1220] px-1.5 text-[11px] text-slate-200 outline-none focus:border-accent/60"
          >
            <option value="all">All folders</option>
            {model.folders.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name} ({item.count})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={resetCamera}
            className="h-7 rounded-md border border-white/10 px-2 text-[10px] text-slate-300 hover:bg-white/10"
            title="Reset orbit and selection (Esc)"
          >
            Reset view
          </button>
          <span className="px-1 text-[10px] tabular-nums text-slate-400">
            {visibleCount}/{model.nodes.length} crystals · {model.editTotal} edits
          </span>
        </div>
        <div className="pointer-events-auto flex max-w-[45%] flex-wrap justify-end gap-1 rounded-xl border border-white/10 bg-[#0b1220]/80 p-1.5 text-[10px] text-slate-300 shadow-lg backdrop-blur">
          {model.folders.map((item) => (
            <span key={item.name} className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: item.color }} aria-hidden="true" />
              {item.name}
            </span>
          ))}
        </div>
      </div>

      {/* Selected/hovered crystal details */}
      {detailNode ? (
        <div className="pointer-events-auto absolute bottom-16 left-3 z-10 w-[290px] rounded-xl border border-white/10 bg-[#0b1220]/92 p-3 text-[11px] text-slate-200 shadow-xl backdrop-blur">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate font-mono text-xs font-semibold text-white">{detailNode.path}</div>
              <div className="mt-0.5 text-[10px] text-slate-400">
                {detailNode.folder} · {detailNode.kind} · {detailNode.sizeKb.toFixed(1)} KB
              </div>
            </div>
            <span
              className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full"
              style={{ background: desat(detailNode.folderColor, detailNode.stale * 0.72) }}
              aria-hidden="true"
            />
          </div>
          <p className="mt-2 line-clamp-2 text-slate-300">{detailNode.description}</p>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-slate-400">
            <span>{formatWhen(detailNode.lastEdited)}</span>
            <span>{detailNode.editCount} edits</span>
            <span>{detailNode.lastEdited ? `${Math.round(detailNode.fresh * 100)}% fresh` : "recency unknown"}</span>
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-[10px] text-slate-500">Double-click crystal or press Enter to open</span>
            <button
              type="button"
              className="rounded-md border border-accent/40 bg-accent/15 px-2 py-0.5 text-[10px] font-medium text-accent hover:bg-accent/25"
              onClick={() => {
                onOpen(detailNode.path);
                setNotice(`Opened ${detailNode.label}`);
              }}
            >
              Open file
            </button>
          </div>
        </div>
      ) : null}
      {notice ? (
        <div className="pointer-events-none absolute bottom-16 right-3 z-10 rounded-md border border-white/10 bg-[#0b1220]/90 px-2 py-1 text-[10px] text-slate-300">
          {notice}
        </div>
      ) : null}

      {/* Time scrub */}
      <div className="pointer-events-auto absolute inset-x-3 bottom-3 z-10 flex items-center gap-3 rounded-xl border border-white/10 bg-[#0b1220]/85 px-3 py-2 text-[10px] text-slate-300 shadow-lg backdrop-blur">
        <span className="shrink-0 font-medium uppercase tracking-wide text-slate-400">Time scrub</span>
        <input
          type="range"
          min={0}
          max={1000}
          step={1}
          value={Math.round(asOfFraction * 1000)}
          disabled={!hasHistory}
          onChange={(event) => setAsOfFraction(Number(event.target.value) / 1000)}
          aria-label="As-of time on the Strata memory column"
          className="min-w-0 flex-1 accent-[#63e6d6] disabled:opacity-40"
          title={hasHistory ? "Replay memory at an earlier point in git history" : "No git history available for this memory repo yet"}
        />
        <span className="w-28 shrink-0 text-right font-mono tabular-nums text-slate-400">
          {!hasHistory ? "no history" : asOfFraction >= 1 ? "now" : formatDate(model.minEdited + (model.maxEdited - model.minEdited) * asOfFraction)}
        </span>
        <span className="hidden shrink-0 text-[10px] text-slate-500 sm:inline">top = recent · desaturated = stale</span>
      </div>
    </div>
  );
}
