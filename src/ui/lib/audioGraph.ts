export type AudioGraph = {
  ctx: AudioContext;
  analyser: AnalyserNode;
  source: AudioNode;
  data: Uint8Array;
};

const graphs = new WeakMap<HTMLMediaElement, AudioGraph>();
let activeElement: HTMLMediaElement | null = null;

/**
 * Route a media element through a shared Web Audio graph for real level data.
 * Must be called from the play click so AudioContext can resume inside the
 * user gesture; otherwise the element can be silenced by a suspended context.
 */
export function ensureAudioGraph(element: HTMLMediaElement): AudioGraph | null {
  const existing = graphs.get(element);
  if (existing) return existing;
  try {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    const ctx = new Ctor();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;
    let source: AudioNode;
    // Prefer captureStream: the <audio> element keeps outputting directly to the
    // system, so a suspended Web Audio graph can never silence playback.
    const capture = (element as HTMLMediaElement & { captureStream?: () => MediaStream }).captureStream;
    const stream = typeof capture === "function" ? capture.call(element) : null;
    if (stream && stream.getAudioTracks().length > 0) {
      source = ctx.createMediaStreamSource(stream);
      source.connect(analyser);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      analyser.connect(silent);
      silent.connect(ctx.destination);
    } else {
      source = ctx.createMediaElementSource(element);
      source.connect(analyser);
      analyser.connect(ctx.destination);
    }
    const graph: AudioGraph = { ctx, analyser, source, data: new Uint8Array(analyser.frequencyBinCount) };
    graphs.set(element, graph);
    try {
      (window as unknown as { __lastAudioGraph?: AudioGraph }).__lastAudioGraph = graph;
    } catch {
      // debug only
    }
    return graph;
  } catch {
    return null;
  }
}

/** Stop whichever other audio was playing, then unlock the graph for this one. */
export function primeAudioPlayback(element: HTMLMediaElement): void {
  if (activeElement && activeElement !== element) {
    try {
      activeElement.pause();
    } catch {
      // ignore
    }
  }
  activeElement = element;
  const graph = ensureAudioGraph(element);
  if (graph) {
    try {
      void graph.ctx.resume();
    } catch {
      // ignore
    }
  }
}

export function getAudioGraph(element: HTMLMediaElement): AudioGraph | null {
  return graphs.get(element) ?? null;
}
