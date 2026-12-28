/*
 * 3D memory map (Three.js) for the Memory view.
 *
 * Builds the scene from `layoutMemory`: InstancedMesh fresnel orbs with a
 * custom shader, inner-glow aura points, hierarchy/reference lines rendered
 * behind orbs, traveling spline dots, twinkling stars, a curved black-hole
 * bowl whose shadow/ring fade at the edges, and HTML bucket labels at one
 * height above the orbs. Also implements bucket edit-drag (jelly motion +
 * persisted offsets), camera orbit/fly/WASD easing, and applies MapAppearance
 * settings from MemoryMap. The bowl is centered on actual node bounds so
 * dragged buckets never leave it behind.
 */
import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { CloseIcon } from "./icons";
import { layoutMemory, type MemoryFile, type MemoryLayoutStyle } from "./memoryLayout";

type MapObjectPick = {
  uuid: string;
  name: string;
  type: string;
  geometry: string;
  material: string;
  renderOrder: number;
  visible: boolean;
  depthTest: string;
  depthWrite: string;
  transparent: string;
  blending: string;
  position: string;
  uniforms: string;
  shader: string;
  isStarfield?: boolean;
};

export type MapAppearance = {
  palette: "cosmic" | "solar" | "ocean" | "neon" | "mono";
  splineColor: string;
  splineOpacity: number;
  dotColor: string;
  dotOpacity: number;
  dotSpeed: number;
  dotAmount: number;
  labelColor: string;
  labelOpacity: number;
  orbOpacity: number;
  orbScale: number;
  orbGlow: number;
  auraOpacity: number;
  blackHoleOpacity: number;
  starOpacity: number;
};

export const DEFAULT_MAP_APPEARANCE: MapAppearance = {
  // Refined visual baseline (bucket offsets stay empty; they are per-user layout).
  palette: "mono",
  splineColor: "#ffffff",
  splineOpacity: 0.22,
  dotColor: "#ffffff",
  dotOpacity: 1,
  dotSpeed: 0.41,
  dotAmount: 0.93,
  labelColor: "",
  labelOpacity: 1,
  orbOpacity: 1,
  orbScale: 2.2,
  orbGlow: 2,
  auraOpacity: 1,
  blackHoleOpacity: 1,
  starOpacity: 1,
};

export type BucketOffsets = Record<string, { dx: number; dz: number }>;

const MAP_PALETTES: Record<MapAppearance["palette"], string[]> = {
  cosmic: ["#63e6d6", "#7aa7ff", "#c792ea", "#ffd166", "#ff8fab", "#8ce99a", "#ffa94d", "#74c0fc"],
  solar: ["#ffd166", "#ff9f1c", "#ff6b6b", "#f4a261", "#e76f51", "#ffb703", "#fb8500", "#ffd6a5"],
  ocean: ["#63e6d6", "#4dabf7", "#3bc9db", "#748ffc", "#38d9a9", "#22b8cf", "#5c7cfa", "#99e9f2"],
  neon: ["#ff4dd2", "#b197fc", "#63e6d6", "#ffd43b", "#ff6b6b", "#845ef7", "#20c997", "#f783ac"],
  mono: ["#e6eef5", "#b0bec5", "#cfd8dc", "#90a4ae", "#eceff1", "#78909c", "#ffffff", "#bdbdbd"],
};

type Props = {
  files: MemoryFile[];
  onOpen: (path: string) => void;
  showOrphans: boolean;
  layoutStyle?: MemoryLayoutStyle;
  onStats?: (stats: { fps: number; nodes: number }) => void;
  orbTheme?: "cosmic" | "iridescent";
  appearance?: MapAppearance;
  editing?: boolean;
  savedOffsets?: BucketOffsets;
  offsetsVersion?: number;
  onOffsetsChange?: (offsets: BucketOffsets) => void;
};

/** A theme token as a css color string, read live so every theme carries over. */
function token(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

function glowTexture(THREE: typeof import("three")): import("three").CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 96;
  canvas.height = 96;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.18, "rgba(255,255,255,0.72)");
  gradient.addColorStop(0.45, "rgba(255,255,255,0.22)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 96, 96);
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/**
 * The memory as an interactive 3D space. Persona sits at the center, folder
 * hubs radiate from it and own their files as a tree, and real references
 * (wikilinks, markdown links, index entries, inferred topic links) add extra
 * lines. Circles are small with additive glow halos and never overlap.
 */
export function MemoryMap3D({
  files,
  onOpen,
  showOrphans,
  layoutStyle = "orbital",
  onStats,
  orbTheme = "cosmic",
  appearance = DEFAULT_MAP_APPEARANCE,
  editing = false,
  savedOffsets = {},
  offsetsVersion = 0,
  onOffsetsChange,
}: Props) {
  const host = useRef<HTMLDivElement | null>(null);
  const labels = useRef<HTMLDivElement | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const hoverRef = useRef<string | null>(null);
  const developerMode = useAppStore((state) => state.developerMode);
  const [mapInspect, setMapInspect] = useState(false);
  const mapInspectRef = useRef(false);
  const [pickedMapObject, setPickedMapObject] = useState<MapObjectPick | null>(null);
  const [shellVisible, setShellVisible] = useState(false);
  const [flySpeedDisplay, setFlySpeedDisplay] = useState(1);
  const [mapHover, setMapHover] = useState<{ name: string; x: number; y: number } | null>(null);
  const mapDebugRef = useRef<{
    setVisible: (uuid: string, visible: boolean) => void;
    showAll: () => void;
    setShellVisible: (visible: boolean) => void;
  } | null>(null);
  useEffect(() => {
    mapInspectRef.current = mapInspect;
    if (!mapInspect) {
      setPickedMapObject(null);
      setMapHover(null);
      setShellVisible(false);
      mapDebugRef.current?.setShellVisible(false);
    }
  }, [mapInspect]);
  const onOpenRef = useRef(onOpen);
  const onStatsRef = useRef(onStats);
  const showOrphansRef = useRef(showOrphans);
  const orbThemeRef = useRef(orbTheme);
  const appearanceRef = useRef(appearance);
  const editingRef = useRef(editing);
  const savedOffsetsRef = useRef(savedOffsets);
  const onOffsetsChangeRef = useRef(onOffsetsChange);
  const orbScale = Math.max(0.45, Math.min(2.2, Number.isFinite(appearance.orbScale) ? appearance.orbScale : 1));
  const dotAmount = Math.max(0.2, Math.min(3, Number.isFinite(appearance.dotAmount) ? appearance.dotAmount : 1));
  const beginDragRef = useRef<(key: string, event: PointerEvent) => void>(() => undefined);
  const cameraRestoreRef = useRef<{
    p: [number, number, number];
    q: [number, number, number, number];
    radius?: number;
  } | null>(null);
  useEffect(() => {
    onOpenRef.current = onOpen;
    onStatsRef.current = onStats;
    showOrphansRef.current = showOrphans;
    orbThemeRef.current = orbTheme;
    appearanceRef.current = appearance;
    editingRef.current = editing;
    savedOffsetsRef.current = savedOffsets;
    onOffsetsChangeRef.current = onOffsetsChange;
  }, [onOpen, onStats, showOrphans, orbTheme, appearance, editing, savedOffsets, onOffsetsChange]);

  useEffect(() => {
    hoverRef.current = hover;
  }, [hover]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let disposed = false;
    let frame = 0;
    let cleanup: (() => void) | undefined;

    const layout = layoutMemory(files, undefined, layoutStyle, orbScale);
    // Apply saved bucket moves (relative to default layout) before building geometry.
    // Filled once the node bounds are known; used by double-click reset closure.
    let mapCenterX = 0;
    let mapCenterZ = 0;
    let resetFraming = 0;
    const initialOffsets = savedOffsetsRef.current ?? {};
    for (const bucket of layout.buckets) {
      const off = initialOffsets[bucket.key];
      if (!off) continue;
      bucket.position.x += off.dx;
      bucket.position.z += off.dz;
    }
    for (const node of layout.nodes) {
      if (!node.bucket) continue;
      const off = initialOffsets[node.bucket];
      if (!off) continue;
      node.position.x += off.dx;
      node.position.z += off.dz;
    }
    // Build every node once; toggling "Show unreferenced" only flips visibility,
    // so the camera/zoom is never reset. MEMORY.md indexes are filtered upstream.
    const visible = layout.nodes;
    const visibleSet = new Set(visible.map((node) => node.path));
    const edges = layout.edges.filter((edge) => visibleSet.has(edge.from) && visibleSet.has(edge.to));

    void (async () => {
      const THREE = await import("three");
      const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
      if (disposed) return;

      const accent = token("--color-accent", "#ff2e88");
      const border = token("--color-border", "#23233a");
      const muted = token("--color-ink-600", "#8b9bb3");
      const ink = token("--color-ink-900", "#e6eef5");

      // Frame the visible/relevant graph, not every hidden unreferenced dot:
      // unreferenced files live on outer shells (and follow saved bucket offsets),
      // so counting them makes large memory maps zoom way out and scales the
      // backdrop bowl far larger than the visible map.
      const framingVisible = visible.filter((node) => node.relevant);
      const framingSource = framingVisible.length > 0 ? framingVisible : visible;
      const visibleRadius = Math.max(
        12,
        ...framingSource.map((node) => Math.hypot(node.position.x, node.position.y, node.position.z)),
      );
      const width = element.clientWidth || 640;
      const height = element.clientHeight || 420;
      const scene = new THREE.Scene();
      const framing = visibleRadius * 1.75 + 22;
      const camera = new THREE.PerspectiveCamera(48, width / height, 0.1, Math.max(4000, framing * 24));
      camera.position.set(framing * 0.72, framing * 0.46, framing * 0.72);

      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
      renderer.setSize(width, height);
      element.appendChild(renderer.domElement);

      // Custom pivot model: keep OrbitControls' target locked a fixed distance in
      // front of the camera. Zoom therefore moves the camera through the scene
      // (not toward a far anchored target), and left-drag always pivots around the
      // spot ~22 units ahead of the view, even after zooming in close.
      const PIVOT_DISTANCE = 22;
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableZoom = false;
      controls.zoomToCursor = false;
      controls.enableDamping = true;
      controls.dampingFactor = 0.12;
      controls.minDistance = 2;
      controls.maxDistance = framing * 12;

      const sphere = new THREE.SphereGeometry(1, 16, 12);
      const paletteOf = (name: MapAppearance["palette"]) => MAP_PALETTES[name] ?? MAP_PALETTES.cosmic;
      // Dots are colored by top-level memory folder (skills/system/notes/reference/
      // attachments), with a stable palette hash for any other folder a user has.
      const bucketOf = (path: string) => {
        const raw = path.startsWith("folder:") ? path.slice(7) : path;
        const parts = raw.split("/").filter(Boolean);
        if (!path.includes("/") && !path.startsWith("folder:")) return "system";
        return parts[0] ?? "system";
      };
      const hashString = (value: string) => {
        let hash = 0;
        for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) | 0;
        return Math.abs(hash);
      };
      const bucketColors = new Map<string, import("three").Color>();
      const bucketColor = (path: string) => {
        const key = bucketOf(path);
        const palette = paletteOf(appearanceRef.current.palette);
        const cacheKey = `${appearanceRef.current.palette}:${key}`;
        let color = bucketColors.get(cacheKey);
        if (!color) {
          color = new THREE.Color(palette[hashString(key) % palette.length] ?? accent);
          bucketColors.set(cacheKey, color);
        }
        return color;
      };
      const glowMap = glowTexture(THREE);
      const glowMaterials: Array<{ material: import("three").SpriteMaterial; base: number }> = [];

      const addGlow = (position: import("three").Vector3, radius: number, color: string, opacity: number) => {
        const material = new THREE.SpriteMaterial({
          map: glowMap,
          color,
          transparent: true,
          opacity,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const sprite = new THREE.Sprite(material);
        sprite.name = "Orb glow sprite";
        sprite.position.copy(position);
        sprite.scale.setScalar(radius * 4.8);
        scene.add(sprite);
        glowMaterials.push({ material, base: opacity });
      };

      // One InstancedMesh with a fresnel rim shader replaces one Mesh per node:
      // 600 sphere draw calls -> 1, and each dot becomes a lit energy orb.
      const nodes = visible.map((node, index) => {
        const position = new THREE.Vector3(node.position.x, node.position.y, node.position.z);
        const color =
          node.kind === "persona"
            ? new THREE.Color(accent)
            : node.relevant
              ? bucketColor(node.path)
              : new THREE.Color(muted);
        const radius = node.radius;
        const isSystem = node.bucket === "system" || bucketOf(node.path) === "system";
        if (node.kind === "persona") addGlow(position, radius * 2.1, accent, 0.36);
        else if (isSystem) addGlow(position, radius * 2.35, "#ffd166", 0.30);
        else if (node.kind === "folder") addGlow(position, radius * 1.6, "#" + bucketColor(node.path).getHexString(), 0.10);
        return { node, index, position, radius, color };
      });
      const visibleLabelEntries = nodes.filter((entry) => entry.node.relevant);
      const labelEntries = visibleLabelEntries.length > 0 ? visibleLabelEntries : nodes;
      const labelTopY = Math.max(...labelEntries.map((entry) => entry.position.y + entry.radius), 0) + 7;
      const entriesByBucket = new Map<string, typeof nodes>();
      for (const entry of nodes) {
        const key = entry.node.bucket;
        if (!key) continue;
        entriesByBucket.set(key, [...(entriesByBucket.get(key) ?? []), entry]);
      }
      const orbCount = Math.max(1, nodes.length);
      const orbColors = new Float32Array(orbCount * 3);
      const orbPhases = new Float32Array(orbCount);
      const orbIndices = new Float32Array(orbCount);
      const orbRelevant = new Float32Array(orbCount);
      const orbBoost = new Float32Array(orbCount);
      const orbMesh = new THREE.InstancedMesh(sphere, new THREE.ShaderMaterial({
        transparent: true,
        uniforms: {
          uTime: { value: 0 },
          uIridescence: { value: 0 },
          uShowOrphans: { value: 1 },
          uHoverIndex: { value: -1 },
          uOpacity: { value: 1 },
          uGlow: { value: 1 },
          uRim: { value: new THREE.Color(accent) },
          uFogColor: { value: new THREE.Color(token("--color-surface", "#0b1016")) },
          uFogNear: { value: framing * 12 },
          uFogFar: { value: framing * 26 },
        },
        vertexShader: `
          attribute vec3 aColor;
          attribute float aPhase;
          attribute float aIndex;
          attribute float aRelevant;
          attribute float aBoost;
          uniform float uShowOrphans;
          uniform float uHoverIndex;
          uniform float uFogNear;
          uniform float uFogFar;
          varying vec3 vNormalW;
          varying vec3 vViewDir;
          varying vec3 vColor;
          varying float vPhase;
          varying float vHover;
          varying float vFog;
          varying float vBoost;
          void main() {
            if (aRelevant < 0.5 && uShowOrphans < 0.5) {
              gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
              return;
            }
            vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
            vNormalW = normalize(mat3(instanceMatrix) * normal);
            vViewDir = normalize(cameraPosition - world.xyz);
            vColor = aColor;
            vPhase = aPhase;
            vHover = abs(aIndex - uHoverIndex) < 0.5 ? 1.0 : 0.0;
            vBoost = aBoost;
            vFog = smoothstep(uFogNear, uFogFar, distance(cameraPosition, world.xyz));
            gl_Position = projectionMatrix * viewMatrix * world;
          }
        `,
        fragmentShader: `
          uniform vec3 uRim;
          uniform vec3 uFogColor;
          uniform float uTime;
          uniform float uIridescence;
          uniform float uOpacity;
          uniform float uGlow;
          varying vec3 vNormalW;
          varying vec3 vViewDir;
          varying vec3 vColor;
          varying float vPhase;
          varying float vHover;
          varying float vFog;
          varying float vBoost;
          void main() {
            vec3 N = normalize(vNormalW);
            vec3 V = normalize(vViewDir);
            float ndv = max(dot(N, V), 0.0);
            float fresnel = pow(1.0 - ndv, 2.4);
            float topLight = max(N.y, 0.0) * 0.24;
            vec3 base = vColor * (0.15 + topLight);
            float pulse = 0.86 + 0.14 * sin(uTime * 1.15 + vPhase * 6.2831);
            vec3 rimColor = mix(uRim, vColor, 0.55);
            float hue = sin(ndv * 6.2831 + uTime * 0.22 + vPhase * 0.65) * 0.5 + 0.5;
            vec3 iri = vec3(hue, sin(hue * 6.2831 + 2.094) * 0.5 + 0.5, sin(hue * 6.2831 + 4.188) * 0.5 + 0.5);
            rimColor = mix(rimColor, iri, uIridescence * 0.42);
            float rim = fresnel * (1.15 + vHover * 0.95) * pulse * (1.0 + vBoost * 1.35) * uGlow;
            vec3 col = base * (1.0 + vBoost * 0.45) + rimColor * rim + vColor * vBoost * 0.12;
            col = mix(col, uFogColor, vFog * 0.62);
            gl_FragColor = vec4(col, uOpacity);
          }
        `,
      }), orbCount);
      const nodeMatrix = new THREE.Matrix4();
      const nodeQuat = new THREE.Quaternion();
      const nodeScale = new THREE.Vector3();
      nodes.forEach((entry, i) => {
        orbColors[i * 3] = entry.color.r;
        orbColors[i * 3 + 1] = entry.color.g;
        orbColors[i * 3 + 2] = entry.color.b;
        orbPhases[i] = (i * 0.618033) % 1;
        orbIndices[i] = i;
        orbRelevant[i] = entry.node.relevant ? 1 : 0;
        orbBoost[i] =
          entry.node.kind === "persona"
            ? 1.5
            : entry.node.bucket === "system" || bucketOf(entry.node.path) === "system"
              ? 1.1
              : 0;
        nodeScale.setScalar(entry.radius);
        nodeMatrix.compose(entry.position, nodeQuat, nodeScale);
        orbMesh.setMatrixAt(i, nodeMatrix);
      });
      sphere.setAttribute("aColor", new THREE.InstancedBufferAttribute(orbColors, 3));
      sphere.setAttribute("aPhase", new THREE.InstancedBufferAttribute(orbPhases, 1));
      sphere.setAttribute("aIndex", new THREE.InstancedBufferAttribute(orbIndices, 1));
      sphere.setAttribute("aRelevant", new THREE.InstancedBufferAttribute(orbRelevant, 1));
      sphere.setAttribute("aBoost", new THREE.InstancedBufferAttribute(orbBoost, 1));
      orbMesh.instanceMatrix.needsUpdate = true;
      orbMesh.frustumCulled = false;
      orbMesh.renderOrder = 10;
      const orbMaterial = orbMesh.material as import("three").ShaderMaterial;
      scene.add(orbMesh);
      const nodeIndexByPath = new Map(nodes.map((entry) => [entry.node.path, entry.index]));

      // Soft shader halo/orb layer: one draw call for every node, giving dots a
      // nicer core+ring look without adding per-node sprites.
      const auraPositions: number[] = [];
      const auraColors: number[] = [];
      const auraSizes: number[] = [];
      for (const { node, position } of nodes) {
        const color = node.kind === "persona" ? new THREE.Color(accent) : bucketColor(node.path);
        auraPositions.push(position.x, position.y, position.z);
        auraColors.push(color.r, color.g, color.b);
        const systemBoost = node.bucket === "system" || bucketOf(node.path) === "system" ? 0.5 : 0;
        auraSizes.push(node.radius * (node.kind === "persona" ? 4.2 : node.kind === "folder" ? 3.6 : 3.5) + systemBoost);
      }
      const auraGeometry = new THREE.BufferGeometry();
      auraGeometry.setAttribute("position", new THREE.Float32BufferAttribute(auraPositions, 3));
      auraGeometry.setAttribute("color", new THREE.Float32BufferAttribute(auraColors, 3));
      auraGeometry.setAttribute("size", new THREE.Float32BufferAttribute(auraSizes, 1));
      const auraPositionAttr = auraGeometry.getAttribute("position") as import("three").BufferAttribute;
      const auraMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uOpacity: { value: 0.58 } },
        vertexShader: `
          attribute float size;
          attribute vec3 color;
          varying vec3 vColor;
          void main() {
            vColor = color;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = size * (270.0 / max(1.0, -mv.z));
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          uniform float uOpacity;
          varying vec3 vColor;
          void main() {
            vec2 p = gl_PointCoord - 0.5;
            float d = length(p) * 2.0;
            if (d > 1.0) discard;
            // Inner glow from the orb's center (no ring/halo): brightest at d=0.
            float core = pow(max(0.0, 1.0 - d), 2.2);
            float hot = smoothstep(0.5, 0.0, d);
            float alpha = (core * 0.55 + hot * 0.45) * uOpacity;
            gl_FragColor = vec4(vColor * (0.78 + hot * 0.55), alpha * 0.8);
          }
        `,
      });
      auraMaterial.depthTest = false;
      const auraPoints = new THREE.Points(auraGeometry, auraMaterial);
      auraPoints.renderOrder = 20;
      scene.add(auraPoints);

      // Edges: folder tree lines are quiet; file-to-file references glow accent.
      const byPath = new Map(
        nodes.map((entry) => [
          entry.node.path,
          { position: entry.position, userData: { radius: entry.radius, relevant: entry.node.relevant } },
        ]),
      );
      const hierarchyPoints: number[] = [];
      const referencePoints: number[] = [];
      const orphanPoints: number[] = [];
      const segment = (fromPath: string, toPath: string): number[] | null => {
        const from = byPath.get(fromPath);
        const to = byPath.get(toPath);
        if (!from || !to) return null;
        const direction = new THREE.Vector3().subVectors(to.position, from.position);
        const distance = direction.length();
        if (distance < 0.001) return null;
        direction.normalize();
        const fromRadius = Number(from.userData.radius) || 0.4;
        const toRadius = Number(to.userData.radius) || 0.4;
        const start = from.position.clone().addScaledVector(direction, fromRadius * 0.92);
        const end = to.position.clone().addScaledVector(direction, -toRadius * 0.92);
        return [start.x, start.y, start.z, end.x, end.y, end.z];
      };
      for (const edge of edges) {
        const pts = segment(edge.from, edge.to);
        if (!pts) continue;
        const isHierarchy =
          edge.from.startsWith("folder:") ||
          edge.to.startsWith("folder:") ||
          (edge.from === layout.center && edge.to.startsWith("folder:"));
        const fromRelevant = Boolean(byPath.get(edge.from)?.userData.relevant);
        const toRelevant = Boolean(byPath.get(edge.to)?.userData.relevant);
        if (!fromRelevant || !toRelevant) orphanPoints.push(...pts);
        else (isHierarchy ? hierarchyPoints : referencePoints).push(...pts);
      }
      const makeLines = (points: number[], color: string, opacity: number) => {
        if (points.length === 0) return null;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
        const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
        const lines = new THREE.LineSegments(geometry, material);
        // Lines draw behind the orb layer so they never cross over spheres/names.
        lines.renderOrder = 1;
        scene.add(lines);
        return { geometry, material, lines };
      };
      const hierarchyLines = makeLines(hierarchyPoints, border, 0.16);
      const referenceLines = makeLines(referencePoints, accent, 0.10);
      const orphanLines = makeLines(orphanPoints, border, 0.08);

      // Sparse, slow dots traveling outward along hierarchy lines (center -> folder -> file).
      const hierarchySegments: Array<[import("three").Vector3, import("three").Vector3]> = [];
      for (const edge of edges) {
        const isHierarchy =
          edge.from.startsWith("folder:") ||
          edge.to.startsWith("folder:") ||
          (edge.from === layout.center && edge.to.startsWith("folder:"));
        if (!isHierarchy) continue;
        const pts = segment(edge.from, edge.to);
        if (!pts) continue;
        let from = new THREE.Vector3(pts[0], pts[1], pts[2]);
        let to = new THREE.Vector3(pts[3], pts[4], pts[5]);
        if (to.length() < from.length()) [from, to] = [to, from];
        hierarchySegments.push([from, to]);
      }
      const particleBase = hierarchySegments.length ? Math.min(256, Math.max(48, hierarchySegments.length * 2)) : 0;
      const particleCount = particleBase ? Math.min(512, Math.max(8, Math.round(particleBase * dotAmount))) : 0;
      const particlePositions = new Float32Array(Math.max(1, particleCount) * 3);
      const particleColors = new Float32Array(Math.max(1, particleCount) * 3);
      const particleGeometry = new THREE.BufferGeometry();
      particleGeometry.setAttribute("position", new THREE.BufferAttribute(particlePositions, 3));
      particleGeometry.setAttribute("color", new THREE.BufferAttribute(particleColors, 3));
      const particleMaterial = new THREE.PointsMaterial({
        color: 0xffffff,
        vertexColors: true,
        size: 0.5,
        transparent: true,
        opacity: 0.82,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      });
      const particlePoints = new THREE.Points(particleGeometry, particleMaterial);
      particlePoints.renderOrder = 2;
      scene.add(particlePoints);
      const particles = Array.from({ length: particleCount }, (_, i) => ({
        segment: hierarchySegments[(i * 7 + 3) % hierarchySegments.length]!,
        t: (i * 0.137 + 0.08) % 1,
        speed: 0.018 + (i % 7) * 0.006,
      }));
      const updateParticles = (dt: number) => {
        for (let i = 0; i < particles.length; i += 1) {
          const dot = particles[i]!;
          dot.t += dot.speed * (appearanceRef.current.dotSpeed ?? 1) * dt;
          if (dot.t >= 1) dot.t = 0;
          const [from, to] = dot.segment;
          particlePositions[i * 3] = from.x + (to.x - from.x) * dot.t;
          particlePositions[i * 3 + 1] = from.y + (to.y - from.y) * dot.t;
          particlePositions[i * 3 + 2] = from.z + (to.z - from.z) * dot.t;
          // Fade from 80% toward the destination dot; material color tints.
          const fade = dot.t <= 0.8 ? 1 : Math.max(0, 1 - (dot.t - 0.8) / 0.2);
          particleColors[i * 3] = fade;
          particleColors[i * 3 + 1] = fade;
          particleColors[i * 3 + 2] = fade;
        }
        particleGeometry.attributes.position.needsUpdate = true;
        particleGeometry.attributes.color.needsUpdate = true;
      };

      // ---- Black hole bowl + accretion ring backdrop ------------------------
      // The black bowl is the black hole shadow; the glowing accretion ring sits
      // around its rim. Both stay centered on real map bounds (after saved bucket
      // offsets) and draw behind the map layers.
      const relevantEntries = nodes.filter((entry) => entry.node.relevant);
      const boundsEntries = relevantEntries.length > 0 ? relevantEntries : nodes;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const entry of boundsEntries) {
        minX = Math.min(minX, entry.position.x); maxX = Math.max(maxX, entry.position.x);
        minZ = Math.min(minZ, entry.position.z); maxZ = Math.max(maxZ, entry.position.z);
      }
      mapCenterX = Number.isFinite(minX) ? (minX + maxX) / 2 : 0;
      mapCenterZ = Number.isFinite(minZ) ? (minZ + maxZ) / 2 : 0;
      let mapRadius = 1;
      for (const entry of boundsEntries) mapRadius = Math.max(mapRadius, Math.hypot(entry.position.x - mapCenterX, entry.position.z - mapCenterZ));
      const minNodeY = Math.min(0, ...boundsEntries.map((entry) => entry.position.y - entry.radius));
      const rimY = minNodeY - 7;
      const bowlDepth = Math.max(14, mapRadius * 0.18);
      const diskInner = Math.max(63, mapRadius * 1.08);
      const diskOuter = Math.max(117, mapRadius * 1.68);
      const makeBowlGeometry = (inner: number, outer: number, radialRings: number, angularSegments: number) => {
        const positions: number[] = [];
        const indices: number[] = [];
        const innerClamped = Math.max(0.001, inner);
        for (let ri = 0; ri <= radialRings; ri += 1) {
          const tR = ri / radialRings;
          const radius = innerClamped + (outer - innerClamped) * tR;
          const norm = Math.min(1, radius / outer);
          const y = rimY - bowlDepth * (1 - norm * norm);
          for (let si = 0; si <= angularSegments; si += 1) {
            const angle = (si / angularSegments) * Math.PI * 2;
            positions.push(Math.cos(angle) * radius, y, Math.sin(angle) * radius);
          }
        }
        const stride = angularSegments + 1;
        for (let ri = 0; ri < radialRings; ri += 1) {
          for (let si = 0; si < angularSegments; si += 1) {
            const a = ri * stride + si;
            const b = a + 1;
            const c = a + stride;
            const d = c + 1;
            indices.push(a, c, b, b, c, d);
          }
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
        geometry.setIndex(indices);
        return geometry;
      };

      const shadowGeometry = makeBowlGeometry(0, diskInner * 1.02, 16, 120);
      const shadowMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        uniforms: { uRadius: { value: diskInner * 1.02 } },
        vertexShader: `
          varying vec2 vPos;
          void main() {
            vPos = position.xz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform float uRadius;
          varying vec2 vPos;
          void main() {
            float d = length(vPos) / uRadius;
            float solid = 1.0 - smoothstep(0.46, 1.0, d);
            float alpha = pow(max(0.0, solid), 1.55) * 0.92;
            if (alpha < 0.008) discard;
            gl_FragColor = vec4(0.0, 0.0, 0.0, alpha);
          }
        `,
      });
      const shadowDisk = new THREE.Mesh(shadowGeometry, shadowMaterial);
      shadowDisk.name = "Black hole shadow (bowl)";
      shadowDisk.position.set(mapCenterX, 0, mapCenterZ);
      shadowDisk.frustumCulled = false;
      shadowDisk.renderOrder = -18;
      scene.add(shadowDisk);

      const diskGeometry = makeBowlGeometry(diskInner, diskOuter, 18, 160);
      const diskMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uColor: { value: new THREE.Color(accent) },
          uTime: { value: 0 },
          uInner: { value: diskInner },
          uOuter: { value: diskOuter },
          uOpacity: { value: 1 },
        },
        vertexShader: `
          varying vec2 vPos;
          void main() {
            vPos = position.xz;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform vec3 uColor;
          uniform float uTime;
          uniform float uInner;
          uniform float uOuter;
          uniform float uOpacity;
          varying vec2 vPos;
          void main() {
            float r = length(vPos);
            float t = clamp((r - uInner) / (uOuter - uInner), 0.0, 1.0);
            float fadeIn = pow(smoothstep(0.0, 0.42, t), 1.4);
            float fadeOut = pow(1.0 - smoothstep(0.6, 1.0, t), 1.7);
            float profile = fadeIn * fadeOut;
            float ang = atan(vPos.y, vPos.x);
            float swirl1 = sin(ang * 3.0 + t * 20.0 - uTime * 0.85);
            float swirl2 = sin(ang * 5.0 - t * 13.0 + uTime * 0.45);
            float swirl = 0.62 + 0.24 * swirl1 + 0.16 * swirl2;
            float doppler = 0.5 + 0.5 * cos(ang - 0.55 - uTime * 0.12);
            doppler = 0.2 + 1.35 * doppler * doppler;
            float alpha = clamp(profile * swirl * doppler * 1.05, 0.0, 0.88);
            vec3 warm = vec3(1.0, 0.78, 0.46);
            vec3 cool = mix(uColor, vec3(0.88, 0.95, 1.0), 0.28);
            vec3 col = mix(cool, warm, 0.28 + 0.52 * (1.0 - t));
            gl_FragColor = vec4(col, alpha * uOpacity);
          }
        `,
      });
      const accretionDisk = new THREE.Mesh(diskGeometry, diskMaterial);
      accretionDisk.position.set(mapCenterX, 0, mapCenterZ);
      accretionDisk.frustumCulled = false;
      accretionDisk.renderOrder = -17;
      scene.add(accretionDisk);
      // Fit the initial view to the map (and its bowl) even when offsets moved it.
      const fitDistance = mapRadius * 1.75 + 22;
      resetFraming = fitDistance;
      if (cameraRestoreRef.current) {
        const saved = cameraRestoreRef.current;
        const savedRadius = Number(saved.radius ?? 0);
        const radiusRatio = savedRadius > 0 ? mapRadius / savedRadius : 0;
        if (savedRadius > 0 && radiusRatio > 0.7 && radiusRatio < 1.5) {
          camera.position.set(saved.p[0], saved.p[1], saved.p[2]);
          camera.quaternion.set(saved.q[0], saved.q[1], saved.q[2], saved.q[3]);
          const savedForward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
          controls.target.copy(camera.position).addScaledVector(savedForward, PIVOT_DISTANCE);
        } else {
          // Map size changed substantially (e.g. switching to a large-memory
          // agent): don't keep a close camera from the old map, or the backdrop
          // bowl surrounds/obscures the new map. Fall through to fresh framing.
          cameraRestoreRef.current = null;
        }
      }
      if (!cameraRestoreRef.current) {
        camera.position.set(mapCenterX + fitDistance * 0.72, fitDistance * 0.46, mapCenterZ + fitDistance * 0.72);
        controls.target.set(mapCenterX, 0, mapCenterZ);
      }

      // ---- Starfield --------------------------------------------------------
      // 480 points on a shell around the map; per-star size/tint/phase/speed and
      // an occasional bright twinkle. Additive, depth-write off, behind the bowl.
      // 2x starfield with varied size/brightness and occasional twinkle.
      const STAR_COUNT = 480;
      const starRadius = framing * 3.2;
      const starPositions: number[] = [];
      const starSizes: number[] = [];
      const starPhases: number[] = [];
      const starSpeeds: number[] = [];
      const starTints: number[] = [];
      for (let i = 0; i < STAR_COUNT; i += 1) {
        const azimuth = i * 2.399963;
        const elevation = Math.asin(((i * 37) % 200) / 100 - 1);
        starPositions.push(
          Math.cos(azimuth) * Math.cos(elevation) * starRadius,
          Math.sin(elevation) * starRadius,
          Math.sin(azimuth) * Math.cos(elevation) * starRadius,
        );
        starSizes.push(0.32 + ((i * 29) % 100) / 100 * 1.15);
        starPhases.push((i * 0.618033) % 1);
        starSpeeds.push(0.35 + ((i * 13) % 100) / 100 * 1.8);
        starTints.push(0.62 + ((i * 31) % 100) / 100 * 0.38);
      }
      const starGeometry = new THREE.BufferGeometry();
      starGeometry.setAttribute("position", new THREE.Float32BufferAttribute(starPositions, 3));
      starGeometry.setAttribute("aSize", new THREE.Float32BufferAttribute(starSizes, 1));
      starGeometry.setAttribute("aPhase", new THREE.Float32BufferAttribute(starPhases, 1));
      starGeometry.setAttribute("aSpeed", new THREE.Float32BufferAttribute(starSpeeds, 1));
      starGeometry.setAttribute("aTint", new THREE.Float32BufferAttribute(starTints, 1));
      const starMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uOpacity: { value: 0.28 },
          uColor: { value: new THREE.Color(ink) },
        },
        vertexShader: `
          attribute float aSize;
          attribute float aPhase;
          attribute float aSpeed;
          attribute float aTint;
          uniform float uTime;
          varying float vTint;
          varying float vFlicker;
          varying float vNearFade;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            float twinkle = 0.72 + 0.28 * sin(uTime * aSpeed + aPhase * 6.2831);
            float spark = pow(max(0.0, sin(uTime * (aSpeed * 0.6) + aPhase * 13.0)), 12.0) * 0.5;
            vFlicker = clamp(twinkle + spark, 0.22, 1.4);
            vTint = aTint;
            vNearFade = smoothstep(2.0, 24.0, -mv.z);
            gl_PointSize = clamp(aSize * (1100.0 / max(1.0, -mv.z)) * (0.8 + 0.4 * vFlicker), 1.2, 7.0);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          uniform float uOpacity;
          uniform vec3 uColor;
          varying float vTint;
          varying float vFlicker;
          varying float vNearFade;
          void main() {
            vec2 p = gl_PointCoord - 0.5;
            float d = length(p) * 2.0;
            if (d > 1.0) discard;
            float core = pow(max(0.0, 1.0 - d), 1.8);
            gl_FragColor = vec4(uColor * vTint * (0.75 + vFlicker * 0.25), core * uOpacity * vFlicker * vNearFade);
          }
        `,
      });
      const starPoints = new THREE.Points(starGeometry, starMaterial);
      starPoints.position.set(mapCenterX, 0, mapCenterZ);
      starPoints.renderOrder = -30;
      scene.add(starPoints);

      // Debug visualization of the starfield shell: a real sphere wireframe
      // shown from Inspect when the backdrop object is selected.
      const starShellGeometry = new THREE.SphereGeometry(starRadius, 24, 12);
      const starShellMaterial = new THREE.MeshBasicMaterial({
        color: accent,
        wireframe: true,
        transparent: true,
        opacity: 0.32,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const starShell = new THREE.Mesh(starShellGeometry, starShellMaterial);
      starShell.position.set(mapCenterX, 0, mapCenterZ);
      starShell.visible = false;
      starShell.renderOrder = 5;
      starShell.frustumCulled = false;
      starShell.name = "Starfield shell (debug wireframe)";
      scene.add(starShell);

      // ---- Fly-through space field -----------------------------------------
      // Thousands of dust motes and planet sprites live in a box that is wrapped
      // around the camera in the vertex shader. Each particle is drawn only at
      // its nearest periodic image and only inside a far radius, so flying fast
      // gives a dense space-simulator rush of planets and dust passing by while
      // keeping the draw cost flat.
      const FLIGHT_DUST = 5200;
      const FLIGHT_PLANETS = 180;
      const FLIGHT_TOTAL = FLIGHT_DUST + FLIGHT_PLANETS;
      const FLIGHT_BOX = 900;
      const FLIGHT_FAR = 400;
      let flightSeed = 0x9e3779b9;
      const flightRand = () => {
        flightSeed = (Math.imul(flightSeed, 1664525) + 1013904223) >>> 0;
        return flightSeed / 4294967296;
      };
      const flightPositions = new Float32Array(FLIGHT_TOTAL * 3);
      const flightSizes = new Float32Array(FLIGHT_TOTAL);
      const flightKinds = new Float32Array(FLIGHT_TOTAL);
      const flightColors = new Float32Array(FLIGHT_TOTAL * 3);
      const flightSeeds = new Float32Array(FLIGHT_TOTAL);
      const flightPhases = new Float32Array(FLIGHT_TOTAL);
      const dustPalette = [
        [0.82, 0.92, 1.0],
        [0.62, 0.86, 1.0],
        [1.0, 0.9, 0.72],
        [0.78, 1.0, 0.94],
        [0.92, 0.84, 1.0],
      ];
      const planetPalette = [
        [0.78, 0.65, 0.48],
        [0.48, 0.62, 0.78],
        [0.72, 0.48, 0.4],
        [0.45, 0.7, 0.64],
        [0.68, 0.58, 0.82],
        [0.82, 0.74, 0.52],
        [0.58, 0.66, 0.74],
      ];
      for (let i = 0; i < FLIGHT_TOTAL; i += 1) {
        flightPositions[i * 3] = (flightRand() - 0.5) * FLIGHT_BOX;
        flightPositions[i * 3 + 1] = (flightRand() - 0.5) * FLIGHT_BOX * 0.72;
        flightPositions[i * 3 + 2] = (flightRand() - 0.5) * FLIGHT_BOX;
        flightSeeds[i] = flightRand();
        flightPhases[i] = flightRand() * Math.PI * 2;
        if (i < FLIGHT_PLANETS) {
          flightKinds[i] = flightRand() < 0.22 ? 2 : 1;
          flightSizes[i] = 0.14 + flightRand() * 0.48;
          const palette = planetPalette[Math.floor(flightRand() * planetPalette.length)]!;
          flightColors[i * 3] = palette[0]!;
          flightColors[i * 3 + 1] = palette[1]!;
          flightColors[i * 3 + 2] = palette[2]!;
        } else {
          flightKinds[i] = 0;
          flightSizes[i] = 0.008 + flightRand() * 0.035;
          const palette = dustPalette[Math.floor(flightRand() * dustPalette.length)]!;
          flightColors[i * 3] = palette[0]!;
          flightColors[i * 3 + 1] = palette[1]!;
          flightColors[i * 3 + 2] = palette[2]!;
        }
      }
      const flightGeometry = new THREE.BufferGeometry();
      flightGeometry.setAttribute("position", new THREE.BufferAttribute(flightPositions, 3));
      flightGeometry.setAttribute("aSize", new THREE.BufferAttribute(flightSizes, 1));
      flightGeometry.setAttribute("aKind", new THREE.BufferAttribute(flightKinds, 1));
      flightGeometry.setAttribute("aColor", new THREE.BufferAttribute(flightColors, 3));
      flightGeometry.setAttribute("aSeed", new THREE.BufferAttribute(flightSeeds, 1));
      flightGeometry.setAttribute("aPhase", new THREE.BufferAttribute(flightPhases, 1));
      const flightMaterial = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.NormalBlending,
        uniforms: {
          uTime: { value: 0 },
          uOpacity: { value: 1 },
          uSpeed: { value: 0 },
          uBox: { value: FLIGHT_BOX },
          uFar: { value: FLIGHT_FAR },
          uProjectionScale: { value: 600 },
        },
        vertexShader: `
          attribute float aSize;
          attribute float aKind;
          attribute vec3 aColor;
          attribute float aSeed;
          attribute float aPhase;
          uniform float uTime;
          uniform float uSpeed;
          uniform float uBox;
          uniform float uFar;
          uniform float uProjectionScale;
          varying vec3 vColor;
          varying float vKind;
          varying float vFade;
          void main() {
            // Random local drift so the field floats even while the camera is still.
            float driftAmp = aKind < 0.5 ? 2.2 : 1.35;
            vec3 drift = vec3(
              sin(uTime * 0.55 + aPhase),
              sin(uTime * 0.78 + aPhase * 1.7),
              cos(uTime * 0.48 + aPhase * 0.6)
            ) * driftAmp;
            float drift2 = 0.55;
            drift += vec3(
              sin(uTime * 1.3 + aPhase * 2.3),
              cos(uTime * 1.1 + aPhase * 0.9),
              sin(uTime * 1.5 + aPhase * 3.1)
            ) * drift2;
            vec3 rel = mod(position + drift - cameraPosition + vec3(uBox * 0.5), vec3(uBox)) - vec3(uBox * 0.5);
            vec3 world = cameraPosition + rel;
            vec4 mv = viewMatrix * vec4(world, 1.0);
            float dist = length(rel);
            // Few particles while still; more of the pool fades in as camera speed rises.
            float density = mix(0.06, 1.0, clamp(uSpeed, 0.0, 1.0));
            float densityFade = smoothstep(0.0, 0.14, density - aSeed);
            float nearFade = aKind < 0.5 ? smoothstep(2.0, 6.0, dist) : smoothstep(7.0, 26.0, dist);
            float visible = smoothstep(uFar, uFar * 0.62, dist) * nearFade * densityFade;
            if (mv.z > -0.35 || visible <= 0.001) {
              gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
              gl_PointSize = 0.0;
              return;
            }
            float px = (aSize * 2.0 * uProjectionScale) / max(0.5, -mv.z);
            gl_PointSize = clamp(px, aKind < 0.5 ? 1.0 : 2.0, aKind < 0.5 ? 4.0 : 26.0);
            vColor = aColor;
            vKind = aKind;
            vFade = visible;
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform float uOpacity;
          varying vec3 vColor;
          varying float vKind;
          varying float vFade;
          void main() {
            vec2 p = gl_PointCoord - 0.5;
            float d = length(p) * 2.0;
            if (vKind < 0.5) {
              if (d > 1.0) discard;
              float core = pow(max(0.0, 1.0 - d), 2.2);
              float twinkle = 0.72 + 0.28 * sin(uTime * 3.0 + (vColor.r + vColor.g * 2.0 + vColor.b * 3.0) * 80.0);
              gl_FragColor = vec4(vColor * (0.7 + 0.5 * core), core * twinkle * vFade * uOpacity);
              return;
            }
            float ringValue = length(vec2(p.x / 0.52, p.y / 0.17));
            bool inRing = vKind > 1.5 && ringValue > 0.7 && ringValue < 1.08;
            if (d > 1.0 && !inRing) discard;
            float z = sqrt(max(0.0, 1.0 - d * d));
            vec3 n = vec3(p.x * 2.0, -p.y * 2.0, z);
            float shade = 0.32 + 0.76 * max(0.0, dot(n, normalize(vec3(-0.55, 0.65, 0.55))));
            float rim = pow(1.0 - z, 2.2) * 0.32;
            vec3 col = vColor * (shade + rim);
            float alpha = d < 1.0 ? smoothstep(1.0, 0.9, d) * vFade * uOpacity : 0.0;
            if (inRing) {
              float ringAlpha = smoothstep(1.08, 0.98, ringValue) * smoothstep(0.7, 0.8, ringValue);
              col = mix(col, vec3(0.95, 0.85, 0.66), ringAlpha * 0.85);
              alpha = max(alpha, ringAlpha * vFade * uOpacity * 0.9);
            }
            gl_FragColor = vec4(col, alpha);
          }
        `,
      });
      const flightPoints = new THREE.Points(flightGeometry, flightMaterial);
      flightPoints.frustumCulled = false;
      flightPoints.renderOrder = -18;
      scene.add(flightPoints);

      // Stable debug labels for the 3D element picker (Developer mode).
      orbMesh.name = "Memory orbs (instanced)";
      auraPoints.name = "Inner glow auras (points)";
      if (hierarchyLines) hierarchyLines.lines.name = "Hierarchy lines";
      if (referenceLines) referenceLines.lines.name = "Reference lines";
      if (orphanLines) orphanLines.lines.name = "Orphan lines";
      particlePoints.name = "Spline dots (points)";
      accretionDisk.name = "Accretion ring (glowing bowl edge)";
      starPoints.name = "Starfield (points)";
      flightPoints.name = "Fly-through planets and dust (points)";
      // Dedicated background layer: rendered in its own pass before the map so
      // the black-hole bowl, accretion ring, starfield and flight field can
      // never draw over orbs/lines regardless of camera angle or blending.
      for (const backdrop of [starPoints, shadowDisk, accretionDisk, flightPoints]) {
        backdrop.layers.set(1);
      }

      const raycaster = new THREE.Raycaster();
      raycaster.layers.enable(1);
      const pointer = new THREE.Vector2();
      const canvas = renderer.domElement;
      const mouse = { x: 0, y: 0, active: false };

      let hoverHighlight: import("three").Object3D | null = null;
      let hoverHighlightKey = "";
      let disposeHoverHighlight: (() => void) | null = null;
      const clearHoverHighlight = () => {
        if (hoverHighlight) scene.remove(hoverHighlight);
        disposeHoverHighlight?.();
        hoverHighlight = null;
        disposeHoverHighlight = null;
        hoverHighlightKey = "";
      };
      const setHoverHighlight = (hit: import("three").Intersection | null) => {
        const key = hit ? `${hit.object.uuid}:${hit.instanceId ?? ""}` : "";
        if (key === hoverHighlightKey) return;
        clearHoverHighlight();
        if (!hit) return;
        hoverHighlightKey = key;
        const object = hit.object;
        object.updateWorldMatrix(true, false);
        const lineMat = () =>
          new THREE.LineBasicMaterial({ color: accent, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false });
        let highlight: import("three").Object3D;
        let disposeMaterial: () => void = () => {};
        if ((object as import("three").InstancedMesh).isInstancedMesh && hit.instanceId !== undefined) {
          const instanced = object as import("three").InstancedMesh;
          const edges = new THREE.EdgesGeometry(instanced.geometry, 30);
          const material = lineMat();
          const lines = new THREE.LineSegments(edges, material);
          lines.matrixAutoUpdate = false;
          const instanceMatrix = new THREE.Matrix4();
          instanced.getMatrixAt(hit.instanceId, instanceMatrix);
          lines.matrix.copy(instanced.matrixWorld).multiply(instanceMatrix);
          highlight = lines;
          disposeMaterial = () => { edges.dispose(); material.dispose(); };
        } else if ((object as import("three").Mesh).isMesh) {
          const mesh = object as import("three").Mesh;
          const edges = new THREE.EdgesGeometry(mesh.geometry, 30);
          const material = lineMat();
          const lines = new THREE.LineSegments(edges, material);
          lines.matrixAutoUpdate = false;
          lines.matrix.copy(mesh.matrixWorld);
          highlight = lines;
          disposeMaterial = () => { edges.dispose(); material.dispose(); };
        } else if ((object as import("three").Points).isPoints) {
          const material = new THREE.PointsMaterial({
            color: accent,
            size: 3,
            sizeAttenuation: false,
            transparent: true,
            opacity: 0.95,
            depthTest: false,
            depthWrite: false,
          });
          const points = new THREE.Points((object as import("three").Points).geometry, material);
          points.matrixAutoUpdate = false;
          points.matrix.copy(object.matrixWorld);
          highlight = points;
          disposeMaterial = () => material.dispose();
        } else if ((object as import("three").LineSegments).isLineSegments || (object as import("three").Line).isLine) {
          const material = lineMat();
          const geometry = (object as import("three").Line).geometry;
          const lines = (object as import("three").LineSegments).isLineSegments
            ? new THREE.LineSegments(geometry, material)
            : new THREE.Line(geometry, material);
          lines.matrixAutoUpdate = false;
          lines.matrix.copy(object.matrixWorld);
          highlight = lines;
          disposeMaterial = () => material.dispose();
        } else {
          const box = new THREE.Box3().setFromObject(object);
          const material = lineMat();
          const helper = new THREE.Box3Helper(box, new THREE.Color(accent));
          helper.material = material;
          highlight = helper;
          disposeMaterial = () => material.dispose();
        }
        highlight.userData.inspectHighlight = true;
        highlight.renderOrder = 1000;
        highlight.frustumCulled = false;
        scene.add(highlight);
        hoverHighlight = highlight;
        disposeHoverHighlight = disposeMaterial;
      };

      const raycastMapAt = (clientX: number, clientY: number) => {
        const rect = canvas.getBoundingClientRect();
        const ndc = new THREE.Vector2(
          ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1,
          -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1,
        );
        raycaster.params.Points.threshold = 2.4;
        raycaster.params.Line.threshold = 0.6;
        raycaster.setFromCamera(ndc, camera);
        return (
          raycaster
            .intersectObjects(scene.children, true)
            .filter((item) => item.object.visible && !item.object.userData.inspectHighlight)[0] ?? null
        );
      };
      const describeMapObject = (object: import("three").Object3D, fallbackName?: string): MapObjectPick => {
        const renderable = object as import("three").Mesh;
        const materialValue = renderable.material as import("three").Material | import("three").Material[] | undefined;
        const material = Array.isArray(materialValue) ? materialValue[0] : materialValue;
        const shaderMaterial = material as import("three").ShaderMaterial | undefined;
        const uniforms = shaderMaterial?.uniforms
          ? Object.keys(shaderMaterial.uniforms).join(", ")
          : "-";
        const shader = shaderMaterial?.fragmentShader
          ? shaderMaterial.fragmentShader.replace(/\s+/g, " ").trim().slice(0, 220)
          : material?.type ?? "-";
        return {
          uuid: object.uuid,
          name: fallbackName || object.name || object.userData.mapLabel || `${object.type} (unlabelled)`,
          type: object.type,
          geometry: renderable.geometry?.type ?? "-",
          material: material?.type ?? "-",
          renderOrder: object.renderOrder,
          visible: object.visible,
          depthTest: material ? String(material.depthTest) : "-",
          depthWrite: material ? String(material.depthWrite) : "-",
          transparent: material ? String(material.transparent) : "-",
          blending: material ? String(material.blending) : "-",
          position: `(${object.position.x.toFixed(1)}, ${object.position.y.toFixed(1)}, ${object.position.z.toFixed(1)})`,
          uniforms,
          shader,
        };
      };
      const pickMapObject = (clientX: number, clientY: number): MapObjectPick => {
        const hit = raycastMapAt(clientX, clientY);
        if (hit) return describeMapObject(hit.object);
        // Clicking empty space / the backdrop picks the starfield sphere so its
        // shape can be inspected.
        return { ...describeMapObject(starPoints, "Starfield sphere (space backdrop)"), isStarfield: true };
      };
      mapDebugRef.current = {
        setVisible: (uuid, visible) => {
          const target = scene.getObjectByProperty("uuid", uuid);
          if (target) target.visible = visible;
        },
        showAll: () => {
          scene.traverse((child) => {
            child.visible = true;
          });
        },
        setShellVisible: (visible: boolean) => {
          starShell.visible = visible;
        },
      };
      let debugDown: { x: number; y: number } | null = null;
      const onDebugPointerDown = (event: PointerEvent) => {
        if (!mapInspectRef.current || event.button !== 0) return;
        debugDown = { x: event.clientX, y: event.clientY };
        event.stopPropagation();
      };
      const onDebugPointerUp = (event: PointerEvent) => {
        if (!mapInspectRef.current || !debugDown) return;
        const start = debugDown;
        debugDown = null;
        event.stopPropagation();
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return;
        clearHoverHighlight();
        const picked = pickMapObject(event.clientX, event.clientY);
        setPickedMapObject(picked);
        if (picked.isStarfield) {
          setShellVisible(true);
          mapDebugRef.current?.setShellVisible(true);
        }
      };
      const onDebugPointerMove = (event: PointerEvent) => {
        if (!mapInspectRef.current) return;
        const hit = raycastMapAt(event.clientX, event.clientY);
        setHoverHighlight(hit ?? ({ object: starPoints } as unknown as import("three").Intersection));
        const canvasRect = canvas.getBoundingClientRect();
        const hostRect = element.getBoundingClientRect();
        const target = hit
          ? describeMapObject(hit.object)
          : describeMapObject(starPoints, "Starfield sphere (space backdrop)");
        setMapHover({
          name: target.name,
          x: event.clientX - hostRect.left + Math.max(0, canvasRect.left - hostRect.left),
          y: event.clientY - hostRect.top + Math.max(0, canvasRect.top - hostRect.top),
        });
      };
      const onDebugPointerLeave = () => {
        if (!mapInspectRef.current) return;
        clearHoverHighlight();
        setMapHover(null);
      };
      canvas.addEventListener("pointerdown", onDebugPointerDown, true);
      canvas.addEventListener("pointerup", onDebugPointerUp, true);
      canvas.addEventListener("pointermove", onDebugPointerMove, true);
      canvas.addEventListener("pointerleave", onDebugPointerLeave, true);
      const heldKeys = new Set<string>();
      let leftHeld = false;
      const onKeyDown = (event: KeyboardEvent) => {
        const target = event.target as HTMLElement | null;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
        const key = event.key.toLowerCase();
        if (key === "w" || key === "a" || key === "s" || key === "d") heldKeys.add(key);
      };
      const onKeyUp = (event: KeyboardEvent) => heldKeys.delete(event.key.toLowerCase());
      const clearKeys = () => {
        heldKeys.clear();
        leftHeld = false;
      };
      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("keyup", onKeyUp);
      window.addEventListener("blur", clearKeys);

      type ActiveDrag = {
        key: string;
        start: { x: number; z: number };
        delta: { x: number; z: number };
        bucket: (typeof layout.buckets)[number];
        entries: typeof nodes;
        baseBucket: { x: number; y: number; z: number };
        basePositions: Map<number, import("three").Vector3>;
      };
      let activeDrag: ActiveDrag | null = null;
      const planePoint = (clientX: number, clientY: number): { x: number; z: number } | null => {
        const box = canvas.getBoundingClientRect();
        const ndc = new THREE.Vector2(((clientX - box.left) / box.width) * 2 - 1, -((clientY - box.top) / box.height) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
        const ray = raycaster.ray;
        if (Math.abs(ray.direction.y) < 0.0001) return null;
        const t = -ray.origin.y / ray.direction.y;
        if (t < 0) return null;
        return { x: ray.origin.x + ray.direction.x * t, z: ray.origin.z + ray.direction.z * t };
      };
      const beginDrag = (key: string, event: PointerEvent) => {
        const bucket = layout.buckets.find((item) => item.key === key);
        const start = planePoint(event.clientX, event.clientY);
        if (!bucket || !start) return;
        const entries = entriesByBucket.get(key) ?? [];
        activeDrag = {
          key,
          start,
          delta: { x: 0, z: 0 },
          bucket,
          entries,
          baseBucket: { ...bucket.position },
          basePositions: new Map(entries.map((entry) => [entry.index, entry.position.clone()])),
        };
        const onMove = (ev: PointerEvent) => {
          if (!activeDrag) return;
          const p = planePoint(ev.clientX, ev.clientY);
          if (!p) return;
          activeDrag.delta.x = p.x - activeDrag.start.x;
          activeDrag.delta.z = p.z - activeDrag.start.z;
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          const drag = activeDrag;
          activeDrag = null;
          if (!drag) return;
          if (Math.hypot(drag.delta.x, drag.delta.z) > 0.05) {
            const prior = savedOffsetsRef.current[drag.key] ?? { dx: 0, dz: 0 };
            onOffsetsChangeRef.current?.({
              ...savedOffsetsRef.current,
              [drag.key]: { dx: prior.dx + drag.delta.x, dz: prior.dz + drag.delta.z },
            });
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      };
      beginDragRef.current = beginDrag;
      const pick = (event: PointerEvent) => {
        const box = canvas.getBoundingClientRect();
        pointer.set(((event.clientX - box.left) / box.width) * 2 - 1, -((event.clientY - box.top) / box.height) * 2 + 1);
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObject(orbMesh, false);
        for (const hit of hits) {
          if (hit.instanceId === undefined) continue;
          const entry = nodes[hit.instanceId];
          if (!entry) continue;
          if (!showOrphansRef.current && !entry.node.relevant) continue;
          return entry.node.path;
        }
        return undefined;
      };

      let flySpeedTarget = 1;
      let flySpeed = 1;
      const flyVelocity = new THREE.Vector3();
      const desiredFly = new THREE.Vector3();
      const flyRight = new THREE.Vector3();
      const onWheel = (event: WheelEvent) => {
        event.preventDefault();
        // Wheel now changes flight speed instead of moving the camera.
        const direction = event.deltaY < 0 ? 1 : -1;
        const notches = Math.min(2, Math.max(0.4, Math.abs(event.deltaY) / 100));
        flySpeedTarget = Math.max(0.1, Math.min(25, flySpeedTarget * Math.exp(direction * notches * 0.3)));
        setFlySpeedDisplay(flySpeedTarget);
      };
      canvas.addEventListener("wheel", onWheel, { passive: false });

      let down: { x: number; y: number; path?: string } | null = null;
      const onPointerDown = (event: PointerEvent) => {
        if (event.button !== 0) return;
        leftHeld = true;
        down = { x: event.clientX, y: event.clientY, path: pick(event) };
      };
      const onPointerUp = (event: PointerEvent) => {
        if (event.button !== 0 || !down) return;
        leftHeld = false;
        const moved = Math.hypot(event.clientX - down.x, event.clientY - down.y);
        const path = down.path;
        down = null;
        if (moved <= 5 && path && !path.startsWith("folder:")) onOpenRef.current(path);
      };
      const onWindowPointerUp = (event: PointerEvent) => {
        if (event.button === 0) leftHeld = false;
      };
      window.addEventListener("pointerup", onWindowPointerUp);
      const onPointerMove = (event: PointerEvent) => {
        const box = canvas.getBoundingClientRect();
        mouse.x = event.clientX - box.left;
        mouse.y = event.clientY - box.top;
        mouse.active = true;
        if (down) return;
        const path = pick(event);
        if (path !== hoverRef.current) setHover(path ?? null);
        canvas.style.cursor = path && !path.startsWith("folder:") ? "pointer" : "grab";
      };
      const onPointerLeave = () => {
        mouse.active = false;
        if (hoverRef.current !== null) setHover(null);
      };
      const onDoubleClick = (event: MouseEvent) => {
        const path = pick(event as unknown as PointerEvent);
        const entry = nodes.find((item) => item.node.path === path);
        const target = entry?.position;
        if (entry && target) {
          controls.target.copy(target);
          camera.position.copy(target).add(new THREE.Vector3(0, 2, Math.max(4, framing * 0.18)));
          controls.update();
        } else {
          // Reset target/position computed in the bowl block via closure below.
          const resetTarget = { x: mapCenterX, z: mapCenterZ };
          const resetF = Math.max(1, resetFraming);
          controls.target.set(resetTarget.x, 0, resetTarget.z);
          camera.position.set(resetTarget.x + resetF * 0.72, resetF * 0.46, resetTarget.z + resetF * 0.72);
          controls.update();
        }
      };
      canvas.addEventListener("pointerdown", onPointerDown);
      canvas.addEventListener("pointerup", onPointerUp);
      canvas.addEventListener("pointermove", onPointerMove);
      canvas.addEventListener("pointerleave", onPointerLeave);
      canvas.addEventListener("dblclick", onDoubleClick);

      const labelHost = labels.current;
      const labelElements = new Map<string, HTMLDivElement>();
      const labelFor = (node: (typeof visible)[number]) => {
        let element = labelElements.get(node.path);
        if (!element && labelHost) {
          element = document.createElement("div");
          element.textContent = node.label;
          element.className = "pointer-events-none absolute whitespace-nowrap text-[10px]";
          labelHost.appendChild(element);
          labelElements.set(node.path, element);
        }
        return element;
      };

      const bucketLabelElements = new Map<string, HTMLDivElement>();
      const bucketLabelFor = (key: string, text: string) => {
        let element = bucketLabelElements.get(key);
        if (!element && labelHost) {
          element = document.createElement("div");
          element.textContent = text;
          element.className = "pointer-events-none absolute -translate-x-1/2 -translate-y-full whitespace-nowrap text-[10px] font-semibold uppercase tracking-[0.12em]";
          element.style.textShadow = "0 1px 3px rgba(0,0,0,0.95), 0 0 8px rgba(0,0,0,0.85)";
          element.addEventListener("pointerdown", (event) => {
            if (!editingRef.current) return;
            event.preventDefault();
            event.stopPropagation();
            beginDragRef.current(key, event);
          });
          labelHost.appendChild(element);
          bucketLabelElements.set(key, element);
        }
        return element;
      };

      const projected = new THREE.Vector3();
      const cameraForward = new THREE.Vector3();
      const frameStartPos = new THREE.Vector3();
      const frameDelta = new THREE.Vector3();
      let cameraSpeedSmoothed = 0;
      const lockPivot = () => {
        camera.getWorldDirection(cameraForward);
        controls.target.copy(camera.position).addScaledVector(cameraForward, PIVOT_DISTANCE);
      };
      let lastFrame = performance.now();
      let statFrames = 0;
      let statStarted = performance.now();
      let appliedPalette = appearanceRef.current.palette;
      // ---- Animation loop ---------------------------------------------------
      // Applies appearance uniforms, animates zoom/fly velocity, drag spring
      // physics, camera bounds, orbit controls, then projects HTML labels into
      // screen space (orbs first, then bucket names at one height above the map).
      const render = () => {
        if (disposed) return;
        const nowMs = performance.now();
        const dt = Math.min(0.1, (nowMs - lastFrame) / 1000);
        lastFrame = nowMs;
        statFrames += 1;
        if (nowMs - statStarted >= 1000) {
          const count = nodes.filter((entry) => showOrphansRef.current || entry.node.relevant).length;
          onStatsRef.current?.({ fps: Math.round((statFrames * 1000) / (nowMs - statStarted)), nodes: count });
          statFrames = 0;
          statStarted = nowMs;
        }
        const showOrphansNow = showOrphansRef.current;
        const app = appearanceRef.current;
        orbMaterial.uniforms.uTime.value = nowMs / 1000;
        orbMaterial.uniforms.uShowOrphans.value = showOrphansNow ? 1 : 0;
        orbMaterial.uniforms.uHoverIndex.value = nodeIndexByPath.get(hoverRef.current ?? "") ?? -1;
        orbMaterial.uniforms.uIridescence.value = orbThemeRef.current === "iridescent" ? 1 : 0;
        orbMaterial.uniforms.uOpacity.value = app.orbOpacity;
        orbMaterial.uniforms.uGlow.value = app.orbGlow;
        auraMaterial.uniforms.uOpacity.value = app.auraOpacity;
        for (const entry of glowMaterials) entry.material.opacity = entry.base * app.orbGlow;
        diskMaterial.uniforms.uOpacity.value = app.blackHoleOpacity;
        starMaterial.uniforms.uOpacity.value = app.starOpacity;
        starMaterial.uniforms.uTime.value = nowMs / 1000;
        particleMaterial.color.set(app.dotColor);
        particleMaterial.opacity = app.dotOpacity;
        const applySplineStyle = (
          lines: ReturnType<typeof makeLines>,
          factor: number,
        ) => {
          if (!lines) return;
          lines.material.color.set(app.splineColor);
          lines.material.opacity = app.splineOpacity * factor;
        };
        applySplineStyle(hierarchyLines, 1);
        applySplineStyle(referenceLines, 0.7);
        applySplineStyle(orphanLines, 0.5);
        if (app.palette !== appliedPalette) {
          appliedPalette = app.palette;
          bucketColors.clear();
          nodes.forEach((entry, i) => {
            const c =
              entry.node.kind === "persona"
                ? new THREE.Color(accent)
                : entry.node.relevant
                  ? bucketColor(entry.node.path)
                  : new THREE.Color(muted);
            orbColors[i * 3] = c.r;
            orbColors[i * 3 + 1] = c.g;
            orbColors[i * 3 + 2] = c.b;
            auraColors[i * 3] = c.r;
            auraColors[i * 3 + 1] = c.g;
            auraColors[i * 3 + 2] = c.b;
          });
          const orbColorAttr = sphere.getAttribute("aColor") as import("three").BufferAttribute;
          const auraColorAttr = auraGeometry.getAttribute("color") as import("three").BufferAttribute;
          orbColorAttr.needsUpdate = true;
          auraColorAttr.needsUpdate = true;
        }
        const draggingNow = activeDrag !== null;
        if (hierarchyLines) hierarchyLines.lines.visible = !draggingNow;
        if (referenceLines) referenceLines.lines.visible = !draggingNow;
        if (orphanLines) orphanLines.lines.visible = !draggingNow && showOrphansNow;
        particlePoints.visible = !draggingNow;
        updateParticles(dt);
        diskMaterial.uniforms.uTime.value = nowMs / 1000;
        accretionDisk.rotation.y = nowMs * 0.000012;
        flightMaterial.uniforms.uTime.value = nowMs / 1000;
        flightMaterial.uniforms.uOpacity.value = Math.min(1, app.starOpacity * 0.95 + 0.08);
        flightMaterial.uniforms.uProjectionScale.value =
          (element.clientHeight || height) /
          (2 * Math.tan((camera.fov * Math.PI) / 360));
        frameStartPos.copy(camera.position);
        flySpeed += (flySpeedTarget - flySpeed) * (1 - Math.exp(-10 * dt));
        // Hold left mouse + WASD: fly at the current wheel-set speed with
        // ~0.5s ease-in/ease-out. A strafes left (-right), D right (+right).
        camera.getWorldDirection(cameraForward);
        flyRight.crossVectors(cameraForward, camera.up).normalize();
        desiredFly.set(0, 0, 0);
        if (leftHeld && heldKeys.size > 0) {
          if (heldKeys.has("w")) desiredFly.add(cameraForward);
          if (heldKeys.has("s")) desiredFly.sub(cameraForward);
          if (heldKeys.has("a")) desiredFly.sub(flyRight);
          if (heldKeys.has("d")) desiredFly.add(flyRight);
          if (desiredFly.lengthSq() > 0) desiredFly.normalize().multiplyScalar(34 * flySpeed);
        }
        // Time constant ~0.16s: ~95% of target speed in about 0.48s, then eases
        // back to rest over the same window when keys/mouse are released.
        const flyEase = 1 - Math.exp(-dt / 0.16);
        flyVelocity.lerp(desiredFly, flyEase);
        if (flyVelocity.lengthSq() > 0.0001) camera.position.addScaledVector(flyVelocity, dt);
        // Re-center the pivot relative to the translated camera BEFORE controls
        // update, otherwise OrbitControls rotates toward the old target and A/D
        // becomes a curved pan instead of a camera strafe.
        lockPivot();
        controls.update();
        lockPivot();
        // Invisible outer wall: 3x the old limit. When the camera reaches it,
        // stop along the flight path instead of radially snapping the position,
        // so hitting the wall never rotates or slides the view angle.
        const wallRadius = framing * 9;
        const cameraDistance = camera.position.length();
        if (cameraDistance < 3) camera.position.setLength(3);
        else if (cameraDistance > wallRadius) {
          frameDelta.subVectors(camera.position, frameStartPos);
          const a = frameDelta.lengthSq();
          const b = 2 * frameStartPos.dot(frameDelta);
          const c = frameStartPos.lengthSq() - wallRadius * wallRadius;
          const discriminant = b * b - 4 * a * c;
          let t = 0;
          if (a > 1e-8 && discriminant >= 0) {
            const root = (-b + Math.sqrt(discriminant)) / (2 * a);
            t = Math.max(0, Math.min(1, root));
          }
          camera.position.copy(frameStartPos).addScaledVector(frameDelta, t);
          lockPivot();
        }
        const frameSpeed = dt > 0 ? camera.position.distanceTo(frameStartPos) / dt : 0;
        cameraSpeedSmoothed += (frameSpeed - cameraSpeedSmoothed) * (1 - Math.exp(-4.5 * dt));
        flightMaterial.uniforms.uSpeed.value = Math.min(
          1,
          Math.max(0, (cameraSpeedSmoothed - 2.5) / 40),
        );
        if (activeDrag) {
          const { entries, basePositions, baseBucket, delta, bucket } = activeDrag;
          const k = 1 - Math.exp(-13 * dt);
          for (const entry of entries) {
            const base = basePositions.get(entry.index);
            if (!base) continue;
            entry.position.x += (base.x + delta.x - entry.position.x) * k;
            entry.position.y += (base.y - entry.position.y) * k;
            entry.position.z += (base.z + delta.z - entry.position.z) * k;
            nodeScale.setScalar(entry.radius);
            nodeMatrix.compose(entry.position, nodeQuat, nodeScale);
            orbMesh.setMatrixAt(entry.index, nodeMatrix);
            auraPositionAttr.setXYZ(entry.index, entry.position.x, entry.position.y, entry.position.z);
          }
          bucket.position.x += (baseBucket.x + delta.x - bucket.position.x) * k;
          bucket.position.y += (baseBucket.y - bucket.position.y) * k;
          bucket.position.z += (baseBucket.z + delta.z - bucket.position.z) * k;
          orbMesh.instanceMatrix.needsUpdate = true;
          auraPositionAttr.needsUpdate = true;
        }
        renderer.autoClear = false;
        renderer.clear();
        camera.layers.set(1);
        renderer.render(scene, camera);
        camera.layers.set(0);
        renderer.render(scene, camera);
        // Preserve camera view across layout rebuilds (bucket move save / reset).
        const camState =
          cameraRestoreRef.current ?? (cameraRestoreRef.current = { p: [0, 0, 0], q: [0, 0, 0, 1] });
        camState.radius = mapRadius;
        camState.p[0] = camera.position.x;
        camState.p[1] = camera.position.y;
        camState.p[2] = camera.position.z;
        camState.q[0] = camera.quaternion.x;
        camState.q[1] = camera.quaternion.y;
        camState.q[2] = camera.quaternion.z;
        camState.q[3] = camera.quaternion.w;
        const current = hoverRef.current;
        const box = canvas.getBoundingClientRect();
        const fadeRadius = 128;
        for (const { node, position } of nodes) {
          if (!showOrphansNow && !node.relevant) {
            const hidden = labelElements.get(node.path);
            if (hidden) hidden.style.display = "none";
            continue;
          }
          projected.copy(position).project(camera);
          if (projected.z > 1) {
            const hidden = labelElements.get(node.path);
            if (hidden) hidden.style.display = "none";
            continue;
          }
          const sx = ((projected.x + 1) / 2) * box.width;
          const sy = ((1 - projected.y) / 2) * box.height - 10;
          const hovered = node.path === current;
          let opacity = 0;
          if (hovered) {
            opacity = 1;
          } else if (mouse.active) {
            const dist = Math.hypot(sx - mouse.x, sy - mouse.y);
            if (dist < fadeRadius) {
              const t = 1 - dist / fadeRadius;
              opacity = t * t * 0.32;
            }
          }
          if (opacity < 0.025) {
            const hidden = labelElements.get(node.path);
            if (hidden) hidden.style.display = "none";
            continue;
          }
          const label = labelFor(node);
          if (!label) continue;
          label.style.display = "block";
          label.style.opacity = opacity.toFixed(3);
          label.style.left = `${sx}px`;
          label.style.top = `${sy}px`;
          label.style.color = hovered ? "#ffffff" : muted;
          label.style.fontWeight = hovered ? "700" : node.kind === "persona" ? "600" : "400";
          label.style.fontSize = hovered ? "11px" : "10px";
          label.style.zIndex = hovered ? "8" : "1";
          label.style.textShadow = hovered
            ? "0 1px 2px #000, 0 0 4px #000, 0 0 10px rgba(0,0,0,0.95)"
            : "0 1px 2px rgba(0,0,0,0.85)";
        }
        // Bucket names: always camera-facing HTML labels above each group, fading
        // out when the mouse is near so file names remain readable.
        const projectedBucket = new THREE.Vector3();
        for (const bucket of layout.buckets) {
          const label = bucketLabelFor(bucket.key, bucket.label);
          if (!label) continue;
          projectedBucket.set(bucket.position.x, labelTopY, bucket.position.z).project(camera);
          if (projectedBucket.z > 1) {
            label.style.display = "none";
            continue;
          }
          const bx = ((projectedBucket.x + 1) / 2) * box.width;
          const by = ((1 - projectedBucket.y) / 2) * box.height;
          let opacity = 0.95;
          if (mouse.active && !editingRef.current) {
            const dist = Math.hypot(bx - mouse.x, by - mouse.y);
            if (dist < 155) opacity *= Math.min(1, Math.max(0, (dist - 38) / 112));
          }
          opacity *= app.labelOpacity;
          if (opacity < 0.02) {
            label.style.display = "none";
            continue;
          }
          label.style.display = "block";
          label.style.left = `${bx}px`;
          label.style.top = `${by}px`;
          label.style.opacity = opacity.toFixed(2);
          label.style.pointerEvents = editingRef.current ? "auto" : "none";
          label.style.cursor = editingRef.current ? "grab" : "default";
          label.style.color = app.labelColor || "#" + bucketColor(bucket.key).getHexString();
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

      // ---- Teardown ---------------------------------------------------------
      // Remove listeners, dispose every geometry/material/texture and the WebGL
      // context; React StrictMode/HMR re-runs the whole effect on config changes.
      cleanup = () => {
        cancelAnimationFrame(frame);
        resizer.disconnect();
        canvas.removeEventListener("pointerdown", onPointerDown);
        canvas.removeEventListener("pointerup", onPointerUp);
        canvas.removeEventListener("pointermove", onPointerMove);
        canvas.removeEventListener("pointerleave", onPointerLeave);
        canvas.removeEventListener("wheel", onWheel);
        canvas.removeEventListener("dblclick", onDoubleClick);
        window.removeEventListener("pointerup", onWindowPointerUp);
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", clearKeys);
        mapDebugRef.current = null;
        canvas.removeEventListener("pointerdown", onDebugPointerDown, true);
        canvas.removeEventListener("pointerup", onDebugPointerUp, true);
        canvas.removeEventListener("pointermove", onDebugPointerMove, true);
        canvas.removeEventListener("pointerleave", onDebugPointerLeave, true);
        clearHoverHighlight();
        controls.dispose();
        sphere.dispose();
        hierarchyLines?.geometry.dispose();
        hierarchyLines?.material.dispose();
        referenceLines?.geometry.dispose();
        referenceLines?.material.dispose();
        orphanLines?.geometry.dispose();
        orphanLines?.material.dispose();
        scene.remove(particlePoints);
        particleGeometry.dispose();
        particleMaterial.dispose();
        scene.remove(auraPoints);
        auraGeometry.dispose();
        auraMaterial.dispose();
        scene.remove(accretionDisk);
        scene.remove(shadowDisk);
        shadowGeometry.dispose();
        shadowMaterial.dispose();
        diskGeometry.dispose();
        diskMaterial.dispose();
        scene.remove(starShell);
        starShellGeometry.dispose();
        starShellMaterial.dispose();
        scene.remove(starPoints);
        starGeometry.dispose();
        starMaterial.dispose();
        scene.remove(flightPoints);
        flightGeometry.dispose();
        flightMaterial.dispose();
        for (const bucketLabel of bucketLabelElements.values()) bucketLabel.remove();
        scene.remove(orbMesh);
        orbMaterial.dispose();
        for (const entry of glowMaterials) entry.material.dispose();
        glowMap.dispose();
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
  }, [files, layoutStyle, offsetsVersion, orbScale, dotAmount]);

  return (
    <div className="relative h-full w-full" style={{ backgroundColor: "var(--color-surface)" }}>
      <div ref={host} className="h-full w-full" style={{ backgroundColor: "var(--color-surface)" }} />
      <div ref={labels} className="pointer-events-none absolute inset-0 overflow-hidden" />
      {developerMode && mapInspect && mapHover ? (
        <div
          className="pointer-events-none absolute z-30 rounded-md border border-accent/55 bg-surface/95 px-2 py-1 font-mono text-[10px] text-accent shadow-card backdrop-blur"
          style={{ left: mapHover.x + 12, top: mapHover.y + 12 }}
        >
          {mapHover.name}
        </div>
      ) : null}
      {developerMode ? (
        <div
          data-dev-inspector
          className="absolute right-3 top-3 z-40 flex max-w-[min(380px,48vw)] flex-col items-end gap-1.5"
        >
          <button
            type="button"
            onClick={() => {
              setMapInspect((value) => !value);
              setPickedMapObject(null);
            }}
            className={`inline-flex h-6 items-center rounded-full border px-2.5 text-[11px] font-medium transition-all ${
              mapInspect
                ? "border-accent bg-accent/15 text-accent shadow-[0_0_10px_rgba(154,245,220,0.25)]"
                : "border-border bg-surface-secondary/90 text-muted hover:border-accent/50 hover:text-ink-800"
            }`}
            title="Hover to highlight an element, then click to inspect its Three.js object/material"
          >
            {mapInspect ? "Click a map object..." : "Inspect 3D"}
          </button>
          {pickedMapObject ? (
            <div className="w-full rounded-xl border border-border bg-surface/95 p-2.5 text-[10px] text-ink-700 shadow-elevated backdrop-blur">
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-ink-900">{pickedMapObject.name}</span>
                <button
                  type="button"
                  aria-label="Close 3D inspector result"
                  className="rounded p-0.5 text-muted hover:text-ink-900"
                  onClick={() => setPickedMapObject(null)}
                >
                  <CloseIcon className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="grid gap-0.5 font-mono leading-snug">
                <div>type: {pickedMapObject.type}</div>
                <div>geometry: {pickedMapObject.geometry}</div>
                <div>material: {pickedMapObject.material}</div>
                <div>renderOrder: {pickedMapObject.renderOrder} ? visible: {String(pickedMapObject.visible)}</div>
                <div>depthTest: {pickedMapObject.depthTest} ? depthWrite: {pickedMapObject.depthWrite}</div>
                <div>transparent: {pickedMapObject.transparent} ? blending: {pickedMapObject.blending}</div>
                <div>position: {pickedMapObject.position}</div>
                <div>uniforms: {pickedMapObject.uniforms}</div>
              </div>
              <p className="mt-1.5 max-h-16 overflow-hidden break-words font-mono text-[9px] leading-snug text-muted">
                {pickedMapObject.shader}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {pickedMapObject.uuid ? (
                  <button
                    type="button"
                    className="rounded-md border border-border px-2 py-0.5 text-[10px] font-medium text-ink-800 hover:bg-surface-tertiary"
                    onClick={() => {
                      const next = !pickedMapObject.visible;
                      mapDebugRef.current?.setVisible(pickedMapObject.uuid, next);
                      setPickedMapObject({ ...pickedMapObject, visible: next });
                    }}
                  >
                    {pickedMapObject.visible ? "Hide object" : "Show object"}
                  </button>
                ) : null}
                {pickedMapObject.isStarfield ? (
                  <button
                    type="button"
                    className="rounded-md border border-accent/45 px-2 py-0.5 text-[10px] font-medium text-accent hover:bg-accent/10"
                    onClick={() => {
                      const next = !shellVisible;
                      setShellVisible(next);
                      mapDebugRef.current?.setShellVisible(next);
                    }}
                  >
                    {shellVisible ? "Hide sphere shell" : "Show sphere shell"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="rounded-md border border-border px-2 py-0.5 text-[10px] font-medium text-muted hover:bg-surface-tertiary hover:text-ink-800"
                  onClick={() => {
                    mapDebugRef.current?.showAll();
                    setPickedMapObject((current) => (current ? { ...current, visible: true } : current));
                  }}
                >
                  Show all hidden
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {hover ? (
        <div className="pointer-events-none absolute bottom-2 left-2 rounded bg-surface/90 px-2 py-1 text-[11px] text-ink-600">
          {hover.startsWith("folder:")
            ? `${hover.slice(7)} folder - double-click to focus`
            : `${hover} - click to open`}
        </div>
      ) : null}
      <div className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-4 rounded-xl border border-border bg-surface/85 px-3 py-2 text-[10px] text-muted backdrop-blur">
        <div className="flex items-center gap-2">
          <svg width="36" height="44" viewBox="0 0 36 44" fill="none" aria-hidden="true">
            <rect x="10" y="4" width="16" height="25" rx="8" stroke="currentColor" strokeWidth="1.4" />
            <path d="M18 4H14a4 4 0 0 0-4 4v5h8Z" fill="var(--color-accent)" />
            <path d="M18 4v9M10 13h16" stroke="currentColor" strokeWidth="1.2" />
            <path d="M18 8v3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <path d="M6 24c-3 7-1 12 3 15" stroke="var(--color-accent)" strokeWidth="1.5" strokeLinecap="round" />
            <path d="M9 39l-4.2-.8M9 39l-1.2-4" stroke="var(--color-accent)" strokeWidth="1.5" strokeLinecap="round" />
            <path d="M30 24c3 7 1 12-3 15" stroke="var(--color-accent)" strokeWidth="1.5" strokeLinecap="round" />
            <path d="M27 39l4.2-.8M27 39l1.2-4" stroke="var(--color-accent)" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <div>
            <div className="font-semibold text-ink-700">Left drag</div>
            <div>Orbit view</div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <svg width="36" height="44" viewBox="0 0 36 44" fill="none" aria-hidden="true">
            <rect x="10" y="4" width="16" height="25" rx="8" stroke="currentColor" strokeWidth="1.4" />
            <path d="M18 4h4a4 4 0 0 1 4 4v5h-8Z" fill="var(--color-accent)" />
            <path d="M18 4v9M10 13h16" stroke="currentColor" strokeWidth="1.2" />
            <path d="M18 8v3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            <path d="M18 33v9M18 33l-3 3M18 33l3 3M18 42l-3-3M18 42l3-3M10 37.5h16M10 37.5l3.5-3M10 37.5l3.5 3M26 37.5l-3.5-3M26 37.5l-3.5 3" stroke="var(--color-accent)" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
          <div>
            <div className="font-semibold text-ink-700">Right drag</div>
            <div>Pan view</div>
          </div>
        </div>
        <div className="text-muted-light">
          Wheel: fly speed {flySpeedDisplay < 1 ? flySpeedDisplay.toFixed(2) : flySpeedDisplay.toFixed(1)}? - Double-click: focus / reset
          <span className="block">
            Hold left click + <span className="font-semibold text-ink-700">WASD</span>: fly around the map
          </span>
        </div>
      </div>
    </div>
  );
}
