import { useEffect, useRef, useState } from "react";

const ROWS = 7;
/** Physical width of one character cell, so the shape is not stretched. */
const CELL_W = 0.55;
/** The triangle fits the grid's height; width follows from the aspect. */
const RADIUS = (ROWS - 1) / 1.5;
const COLS = Math.ceil((Math.sqrt(3) * RADIUS + 1) / CELL_W);
/** Density ramp, dim to bright: the glyph stands in for how lit a cell is. */
const RAMP = ["1", "7", "0", "8"];
/** Digits change at this pace: fast enough to read as motion, cheap to draw. */
const FRAME_MS = 40;
/** Radians per second: half the natural pace, so the spin reads calm. */
const SPEED = 0.35;
/** Direction the light comes from, in grid units. */
const LIGHT: Point = [-0.5, 0.75];

type Point = [number, number];

/** The three corners of the triangle at a given rotation. */
function corners(angle: number): [Point, Point, Point] {
  const point = (i: number): Point => {
    const a = angle + Math.PI / 2 + (i * 2 * Math.PI) / 3;
    return [Math.cos(a) * RADIUS, Math.sin(a) * RADIUS];
  };
  return [point(0), point(1), point(2)];
}

/**
 * One frame of the logo. For every cell: is it inside the triangle, how much
 * light reaches it, and which glyph that brightness maps to. The light is
 * fixed and the triangle turns under it, so the bright face sweeps around as
 * it rotates, like a lit solid rather than a spinning outline.
 */
function frame(angle: number): string {
  const pts = corners(angle);
  const edges = pts.map((p, i) => {
    const q = pts[(i + 1) % 3] as Point;
    const ex = q[0] - p[0];
    const ey = q[1] - p[1];
    const len = Math.hypot(ex, ey) || 1;
    let nx = -ey / len;
    let ny = ex / len;
    // Point the normal inward, toward the centroid at the origin.
    if (nx * p[0] + ny * p[1] < 0) {
      nx = -nx;
      ny = -ny;
    }
    return { n: [nx, ny] as Point, d: nx * p[0] + ny * p[1] };
  });

  const lines: string[] = [];
  for (let row = 0; row < ROWS; row++) {
    let line = "";
    for (let col = 0; col < COLS; col++) {
      const x = (col + 0.5 - COLS / 2) * CELL_W;
      const y = ROWS / 2 - row - 0.5;
      let inside = true;
      let edge = Infinity;
      let shade = 0;
      for (const { n, d } of edges) {
        const dist = d - (n[0] * x + n[1] * y);
        if (dist < 0) inside = false;
        edge = Math.min(edge, dist);
        const facing = Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1]);
        // Three faces share the light, so each contributes a third.
        shade += (facing / 3) * Math.max(0, 1 - dist * 0.4);
      }
      if (!inside) {
        line += " ";
        continue;
      }
      // Fade right at the outline so the silhouette stays crisp.
      const rim = Math.min(1, edge * 2);
      const brightness = Math.min(1, 0.2 + shade * 1.6) * rim;
      line += RAMP[Math.min(RAMP.length - 1, Math.floor(brightness * RAMP.length))];
    }
    lines.push(line.replace(/\s+$/, ""));
  }
  return lines.join("\n");
}

/**
 * The agent as a small digital triangle: it turns only while the agent is
 * working and freezes on its last frame when idle, so motion means "busy".
 */
export function TriangleLogo({ running }: { running: boolean }) {
  const [art, setArt] = useState(() => frame(0));
  const angle = useRef(0);

  useEffect(() => {
    if (!running) return;
    // Motion is decoration; leave it out for people who asked for less of it.
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    let raf = 0;
    let last = performance.now();
    let since = 0;
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      angle.current = (angle.current + dt * SPEED) % (Math.PI * 2);
      since += dt * 1000;
      if (since >= FRAME_MS) {
        since = 0;
        setArt(frame(angle.current));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [running]);

  return (
    <pre
      role="img"
      aria-label={running ? "Agent working" : "Agent idle"}
      className="shrink-0 select-none font-mono text-[7px] leading-[6px] text-accent transition-opacity duration-300"
      style={{ opacity: running ? 1 : 0.55 }}
    >
      {art}
    </pre>
  );
}
