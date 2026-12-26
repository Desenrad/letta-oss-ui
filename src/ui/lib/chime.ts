/* Small synthesized UI notification chimes (load/done/unload/error), WebAudio-only. */
import loadSource from "../assets/sfx/model-load.mp3";
import unloadSource from "../assets/sfx/model-unload.mp3";
import errorSource from "../assets/sfx/error.mp3";
import notifySource from "../assets/sfx/notify.mp3";

/**
 * App sounds, played through Web Audio. Each kind has its own clip and its own
 * pitch range, so a model loading and unloading are audibly distinct events
 * rather than one tone repeated until the ear filters it out.
 *
 * The context is created on first play (a user gesture almost always precedes
 * it) and reused afterwards, since browsers refuse to start a second one.
 */
export type Chime = "load" | "unload" | "error" | "notify";

const SOURCES: Record<Chime, string> = {
  load: loadSource,
  unload: unloadSource,
  error: errorSource,
  notify: notifySource,
};

/**
 * How far either way the pitch moves, as a fraction of the original rate. Kept
 * small: the load chime plays at the same moment every time, so a wide range
 * reads as the sound being wrong rather than as variety.
 */
const VARIATION: Record<Chime, number> = {
  load: 0.015,
  unload: 0.015,
  error: 0,
  notify: 0,
};

/** Each clip already has its own pitch; nothing is shifted on top of it. */
const BASE_RATE: Record<Chime, number> = {
  load: 1,
  unload: 1,
  error: 1,
  notify: 1,
};

let context: AudioContext | null = null;
const buffers = new Map<Chime, Promise<AudioBuffer>>();

function ensureContext(): AudioContext | null {
  if (context) return context;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  context = new Ctor();
  return context;
}

function loadBuffer(ctx: AudioContext, kind: Chime): Promise<AudioBuffer> {
  let buffer = buffers.get(kind);
  if (!buffer) {
    buffer = fetch(SOURCES[kind])
      .then((response) => response.arrayBuffer())
      .then((data) => ctx.decodeAudioData(data));
    buffers.set(kind, buffer);
  }
  return buffer;
}

export async function playChime(kind: Chime = "load"): Promise<void> {
  const ctx = ensureContext();
  if (!ctx) return;
  // Electron can leave the context suspended until something asks it to run.
  if (ctx.state === "suspended") await ctx.resume();
  const decoded = await loadBuffer(ctx, kind);
  const gain = ctx.createGain();
  // The sources are soft UI sounds; nothing should ever clip over the app.
  gain.gain.value = kind === "error" ? 0.4 : 0.5;
  gain.connect(ctx.destination);
  const node = ctx.createBufferSource();
  node.buffer = decoded;
  node.playbackRate.value =
    BASE_RATE[kind] + (Math.random() * 2 - 1) * VARIATION[kind];
  node.connect(gain);
  node.start();
}
