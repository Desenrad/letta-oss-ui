export type AudioGraph = {
  ctx: AudioContext;
  analyser: AnalyserNode;
  source: MediaElementAudioSourceNode;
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
    const source = ctx.createMediaElementSource(element);
    source.connect(analyser);
    analyser.connect(ctx.destination);
    const graph: AudioGraph = { ctx, analyser, source, data: new Uint8Array(analyser.frequencyBinCount) };
    graphs.set(element, graph);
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
