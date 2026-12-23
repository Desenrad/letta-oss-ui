import { useEffect, useRef, useState } from "react";
import { layoutMemory, type MemoryFile } from "./memoryLayout";

type Props = {
  files: MemoryFile[];
  onOpen: (path: string) => void;
  showOrphans: boolean;
};

/** A theme token as a css color string, read live so every theme carries over. */
function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/**
 * The memory as an interactive 3D space: folders anchor clusters, linked files
 * sit near each other, and files nothing reaches float on an outer shell.
 * three.js is imported lazily - the modal is the only place that pays for it.
 *
 * Controls (three's OrbitControls): scroll zooms toward the cursor, left-drag
 * rotates, right-drag pans, double-click focuses a file or frames everything.
 */
export function MemoryMap3D({ files, onOpen, showOrphans }: Props) {
  const host = useRef<HTMLDivElement | null>(null);
  const labels = useRef<HTMLDivElement | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const hoverRef = useRef<string | null>(null);

  useEffect(() => {
    hoverRef.current = hover;
  }, [hover]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let disposed = false;
    let frame = 0;
    let cleanup: (() => void) | undefined;

    const layout = layoutMemory(files);
    const visible = showOrphans ? layout.nodes : layout.nodes.filter((node) => node.relevant);

    void (async () => {
      // Lazy: three is ~165 KB and only the map needs it.
      const THREE = await import("three");
      const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
      if (disposed) return;

      const accent = token("--color-accent", "#ff2e88");
      const border = token("--color-border", "#23233a");
      const muted = token("--color-ink-600", "#8b9bb3");

      const width = element.clientWidth || 640;
      const height = element.clientHeight || 420;
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 2000);
      const framing = layout.radius * 2.4 + 24;
      camera.position.set(framing * 0.7, framing * 0.45, framing * 0.7);

      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
      renderer.setSize(width, height);
      element.appendChild(renderer.domElement);

      const controls = new OrbitControls(camera, renderer.domElement);
      // Scroll zooms toward the cursor instead of the screen center.
      controls.zoomToCursor = true;
      controls.enableDamping = true;
      controls.dampingFactor = 0.12;
      controls.minDistance = 4;
      controls.maxDistance = framing * 4;

      // One shared geometry, one material per state: a dozen to a few hundred
      // spheres is trivial to draw, and the shared geometry keeps memory flat.
      const sphere = new THREE.SphereGeometry(1, 16, 12);
      const materials = {
        relevant: new THREE.MeshBasicMaterial({ color: accent, transparent: true, opacity: 0.85 }),
        orphan: new THREE.MeshBasicMaterial({ color: muted, transparent: true, opacity: 0.3 }),
        hover: new THREE.MeshBasicMaterial({ color: accent }),
        folder: new THREE.MeshBasicMaterial({ color: border }),
      };
      const nodes = visible.map((node) => {
        const radius = node.relevant ? 1.1 + node.weight * 1.4 : 0.6;
        const mesh = new THREE.Mesh(sphere, node.relevant ? materials.relevant : materials.orphan);
        mesh.position.set(node.position.x, node.position.y, node.position.z);
        mesh.scale.setScalar(radius);
        mesh.userData = { path: node.path, radius, relevant: node.relevant };
        scene.add(mesh);
        return { node, mesh };
      });

      // Folder anchors: a small marker at each cluster's center, sized by count.
      for (const folder of layout.folders) {
        const marker = new THREE.Mesh(sphere, materials.folder);
        marker.position.set(folder.position.x, folder.position.y, folder.position.z);
        marker.scale.setScalar(0.5 + Math.sqrt(folder.count) * 0.35);
        marker.userData = { folder: folder.folder };
        scene.add(marker);
      }

      // Every edge in one geometry: one draw call, not one per line.
      const byPath = new Map(nodes.map((entry) => [entry.node.path, entry.mesh.position]));
      const points: number[] = [];
      for (const edge of layout.edges) {
        const from = byPath.get(edge.from);
        const to = byPath.get(edge.to);
        if (!from || !to) continue;
        points.push(from.x, from.y, from.z, to.x, to.y, to.z);
      }
      const edgeGeometry = new THREE.BufferGeometry();
      edgeGeometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
      const edgeLines = new THREE.LineSegments(
        edgeGeometry,
        new THREE.LineBasicMaterial({ color: border, transparent: true, opacity: 0.8 }),
      );
      scene.add(edgeLines);

      // Hover picking.
      const raycaster = new THREE.Raycaster();
      const pointer = new THREE.Vector2();
      const canvas = renderer.domElement;
      const pick = (event: PointerEvent) => {
        const box = canvas.getBoundingClientRect();
        pointer.set(((event.clientX - box.left) / box.width) * 2 - 1, -((event.clientY - box.top) / box.height) * 2 + 1);
        raycaster.setFromCamera(pointer, camera);
        const hit = raycaster.intersectObjects(nodes.map((entry) => entry.mesh), false)[0];
        return hit?.object.userData.path as string | undefined;
      };

      // Click opens a file, but only when it was a click: a drag that orbits
      // the scene must not open whatever was under the pointer at release.
      let down: { x: number; y: number; path?: string } | null = null;
      const onPointerDown = (event: PointerEvent) => {
        if (event.button !== 0) return;
        down = { x: event.clientX, y: event.clientY, path: pick(event) };
      };
      const onPointerUp = (event: PointerEvent) => {
        if (event.button !== 0 || !down) return;
        const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
        const path = down.path;
        down = null;
        if (moved <= 5 && path) onOpen(path);
      };
      const onPointerMove = (event: PointerEvent) => {
        if (down) return;
        const path = pick(event);
        if (path !== hoverRef.current) setHover(path ?? null);
        canvas.style.cursor = path ? "pointer" : "grab";
      };
      // Double-click focuses: the camera target and dolly move to the file, or
      // back out to frame everything on empty space.
      const onDoubleClick = (event: MouseEvent) => {
        const path = pick(event as unknown as PointerEvent);
        const entry = nodes.find((item) => item.node.path === path);
        const target = entry?.mesh.position;
        if (entry && target) {
          controls.target.copy(target);
          camera.position.copy(target).add(new THREE.Vector3(0, 2, 12));
          controls.update();
        } else {
          controls.target.set(0, 0, 0);
          camera.position.set(framing * 0.7, framing * 0.45, framing * 0.7);
          controls.update();
        }
      };
      canvas.addEventListener("pointerdown", onPointerDown);
      canvas.addEventListener("pointerup", onPointerUp);
      canvas.addEventListener("pointermove", onPointerMove);
      canvas.addEventListener("dblclick", onDoubleClick);

      // Labels as DOM, projected each frame: they inherit the theme's text
      // styles for free and stay crisp, unlike canvas sprites.
      const labelHost = labels.current;
      const labelElements = new Map<string, HTMLDivElement>();
      const labelFor = (path: string) => {
        let node = labelElements.get(path);
        if (!node && labelHost) {
          node = document.createElement("div");
          node.textContent = path.split("/").pop() ?? path;
          node.className = "pointer-events-none absolute whitespace-nowrap rounded bg-surface/80 px-1 text-[10px] text-ink-600";
          labelHost.appendChild(node);
          labelElements.set(path, node);
        }
        return node;
      };

      const projected = new THREE.Vector3();
      const render = () => {
        if (disposed) return;
        controls.update();
        renderer.render(scene, camera);
        const current = hoverRef.current;
        const box = canvas.getBoundingClientRect();
        // Only the hovered file and the highest-degree files get labels; past
        // ~200 nodes the DOM transforms, not the draw calls, are the cost.
        for (const { node, mesh } of nodes) {
          const label = labelFor(node.path);
          if (!label) continue;
          const shown = node.path === current || (!current && node.relevant && layout.edges.filter((edge) => edge.to === node.path).length >= 2);
          if (!shown) {
            label.style.display = "none";
            continue;
          }
          projected.copy(mesh.position).project(camera);
          if (projected.z > 1) {
            label.style.display = "none";
            continue;
          }
          label.style.display = "block";
          label.style.left = `${((projected.x + 1) / 2) * box.width}px`;
          label.style.top = `${((1 - projected.y) / 2) * box.height - 10}px`;
        }
        frame = requestAnimationFrame(render);
      };
      render();

      const onResize = () => {
        const w = element.clientWidth;
        const h = element.clientHeight;
        if (!w || !h) return;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      };
      const resizer = new ResizeObserver(onResize);
      resizer.observe(element);

      cleanup = () => {
        cancelAnimationFrame(frame);
        resizer.disconnect();
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointerup", onPointerUp);
        canvas.removeEventListener("pointermove", onPointerMove);
        canvas.removeEventListener("dblclick", onDoubleClick);
        controls.dispose();
        sphere.dispose();
        edgeGeometry.dispose();
        for (const material of Object.values(materials)) material.dispose();
        (edgeLines.material as import("three").LineBasicMaterial).dispose();
        // Without this every open of the modal leaks a WebGL context, and the
        // browser only allows a handful before killing the oldest.
        renderer.dispose();
        renderer.forceContextLoss();
        canvas.remove();
        for (const label of labelElements.values()) label.remove();
      };
    })();

    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [files, onOpen, showOrphans]);

  return (
    <div className="relative h-full w-full">
      <div ref={host} className="h-full w-full" />
      <div ref={labels} className="pointer-events-none absolute inset-0 overflow-hidden" />
      {hover ? (
        <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-surface/90 px-2 py-1 text-[11px] text-ink-600">
          {hover} · click to open
        </div>
      ) : null}
    </div>
  );
}
