/* Modal viewer for non-text files (images/PDFs/audio/video) opened from attachments or the file pane. */
import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store";
import { useFilePreview } from "./Attachments";
import { mediaFileUrl } from "../lib/attachments";
import { AudioWaveform } from "./AudioWaveform";
import { sampleEdgeGlow } from "../lib/edgeGlow";

/**
 * In-app viewer for an attached file: photos, PDF (pdf.js bundled under
 * public/pdfjs), and plain text / docx / doc content extracted in the main
 * process. Opened from an attachment card or photo in the transcript.
 */

type PdfViewport = { width: number; height: number };
type PdfPage = {
  getViewport: (params: { scale: number }) => PdfViewport;
  render: (params: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }) => { promise: Promise<void> };
};
type PdfDocument = { numPages: number; getPage: (page: number) => Promise<PdfPage> };
type PdfJsLib = {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (src: Record<string, unknown>) => { promise: Promise<PdfDocument> };
};

let pdfLoader: Promise<PdfJsLib> | null = null;

function pdfBase(): string {
  return import.meta.env.BASE_URL ?? "/";
}

function loadPdfJs(): Promise<PdfJsLib> {
  const existing = (window as unknown as { pdfjsLib?: PdfJsLib }).pdfjsLib;
  if (existing) return Promise.resolve(existing);
  if (pdfLoader) return pdfLoader;
  pdfLoader = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `${pdfBase()}pdfjs/pdf.min.js`;
    script.onload = () => {
      const lib = (window as unknown as { pdfjsLib?: PdfJsLib }).pdfjsLib;
      if (!lib) {
        pdfLoader = null;
        reject(new Error("pdf.js failed to load"));
        return;
      }
      lib.GlobalWorkerOptions.workerSrc = `${pdfBase()}pdfjs/pdf.worker.min.js`;
      resolve(lib);
    };
    script.onerror = () => {
      pdfLoader = null;
      reject(new Error("pdf.js not available"));
    };
    document.head.appendChild(script);
  });
  return pdfLoader;
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function PdfView({ dataUrl }: { dataUrl: string }) {
  const [doc, setDoc] = useState<PdfDocument | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let live = true;
    setDoc(null);
    setPageNum(1);
    setError(null);
    loadPdfJs()
      .then((lib) => lib.getDocument({ data: dataUrlToBytes(dataUrl), isEvalSupported: false }).promise)
      .then((loaded) => {
        if (live) setDoc(loaded);
      })
      .catch((err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [dataUrl]);

  useEffect(() => {
    if (!doc || !canvasRef.current) return;
    let cancelled = false;
    const canvas = canvasRef.current;
    void doc
      .getPage(pageNum)
      .then((page) => {
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const available = canvas.parentElement?.clientWidth ?? 800;
        const cssWidth = Math.min(available - 8, 960);
        const ratio = window.devicePixelRatio || 1;
        const viewport = page.getViewport({ scale: (cssWidth / base.width) * ratio });
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        canvas.style.width = `${Math.floor(cssWidth)}px`;
        canvas.style.height = `${Math.floor((cssWidth * base.height) / base.width)}px`;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        void page.render({ canvasContext: ctx, viewport }).promise;
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [doc, pageNum]);

  if (error) return <p className="text-center text-sm text-error">could not open PDF: {error}</p>;
  if (!doc) return <p className="text-center font-mono text-xs text-muted">loading pdf…</p>;
  return (
    <div>
      <div className="mb-3 flex items-center justify-center gap-3 font-mono text-[10px] text-muted">
        <button type="button" className="chip" disabled={pageNum <= 1} onClick={() => setPageNum((value) => value - 1)}>
          ‹ prev
        </button>
        <span>
          {pageNum} / {doc.numPages}
        </span>
        <button type="button" className="chip" disabled={pageNum >= doc.numPages} onClick={() => setPageNum((value) => value + 1)}>
          next &gt;
        </button>
      </div>
      <div className="flex justify-center">
        <canvas ref={canvasRef} className="max-w-full border border-border bg-white" />
      </div>
    </div>
  );
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}

function MediaView({
  path,
  name,
  kind,
  onEdgeColor,
}: {
  path: string;
  name: string;
  kind: "audio" | "video";
  onEdgeColor?: (rgb: string | null) => void;
}) {
  const src = mediaFileUrl(path);
  const mediaRef = useRef<HTMLVideoElement & HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const seekingRef = useRef(false);
  const [muted, setMuted] = useState(() => {
    try {
      return window.localStorage.getItem("oss-ui.media.muted") !== "0";
    } catch {
      return true;
    }
  });
  const [error, setError] = useState("");

  useEffect(() => {
    if (kind !== "video" || !onEdgeColor) return;
    const timer = window.setInterval(() => {
      const element = mediaRef.current;
      if (element && element.readyState >= 2 && !element.paused) {
        onEdgeColor(sampleEdgeGlow(element as HTMLVideoElement));
      }
    }, 350);
    return () => window.clearInterval(timer);
  }, [kind, onEdgeColor, path]);

  useEffect(() => {
    setPlaying(false);
    setDuration(0);
    setPosition(0);
    setError("");
    seekingRef.current = false;
  }, [path]);

  useEffect(() => {
    try {
      window.localStorage.setItem("oss-ui.media.muted", muted ? "1" : "0");
    } catch {
      // storage is best effort
    }
    const element = mediaRef.current;
    if (element) element.muted = muted;
  }, [muted]);

  const togglePlay = () => {
    const element = mediaRef.current;
    if (!element) return;
    if (element.paused) {
      if (duration > 0 && element.currentTime >= duration - 0.05) element.currentTime = 0;
      void element
        .play()
        .then(() => setPlaying(true))
        .catch(() => setPlaying(false));
    } else {
      element.pause();
      setPlaying(false);
    }
  };

  const seekTo = (seconds: number) => {
    const element = mediaRef.current;
    if (!element) return;
    const limit = duration > 0 ? duration : Number.isFinite(element.duration) ? element.duration : 0;
    const next = Math.max(0, limit > 0 ? Math.min(seconds, limit) : seconds);
    try {
      element.currentTime = next;
      setPosition(next);
    } catch {
      // unseekable format: keep the playhead where it was
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.code === "Space") {
        event.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onLoadedMetadata = () => {
    const element = mediaRef.current;
    if (!element) return;
    const total = Number.isFinite(element.duration) ? element.duration : 0;
    setDuration(total);
    setPosition(0);
    element.muted = muted;
    if (kind === "video") element.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  };

  const onTimeUpdate = () => {
    if (seekingRef.current) return;
    const element = mediaRef.current;
    if (element) setPosition(element.currentTime);
  };

  const onEnded = () => {
    setPlaying(false);
    setPosition(duration);
  };

  const onError = () => {
    setPlaying(false);
    setError(kind === "video" ? "This video cannot be played here." : "This audio file cannot be played here.");
  };

  const shownPosition = Math.min(position, duration || position);
  const commonProps = {
    ref: mediaRef,
    src,
    crossOrigin: "anonymous" as const,
    playsInline: true,
    onLoadedMetadata,
    onTimeUpdate,
    onEnded,
    onError,
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
  };

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-3">
      {kind === "video" ? (
        <div className="overflow-hidden rounded-xl border border-border bg-black">
          <video
            {...commonProps}
            muted={muted}
            onClick={togglePlay}
            className="mx-auto block max-h-[68vh] w-full cursor-pointer bg-black object-contain"
          />
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border bg-surface-secondary px-6 py-12">
          <div className="font-mono text-[11px] uppercase tracking-[0.18em] text-accent">AUDIO</div>
          <AudioWaveform playing={playing} bars={40} className="w-full max-w-md py-3" />
          <div className="max-w-full truncate text-sm text-ink-800">{name}</div>
          <audio {...commonProps} className="hidden" />
        </div>
      )}
      {error ? (
        <p className="text-center text-xs text-error">{error}</p>
      ) : (
        <div className="flex items-center gap-3 rounded-xl border border-border bg-surface-secondary px-3 py-2">
          <button type="button" className="chip min-w-[64px]" onClick={togglePlay}>
            {playing ? "Pause" : "Play"}
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(0.001, duration)}
            step={0.05}
            value={shownPosition}
            aria-label="Playback position"
            onPointerDown={() => {
              seekingRef.current = true;
            }}
            onPointerUp={() => {
              seekingRef.current = false;
            }}
            onTouchStart={() => {
              seekingRef.current = true;
            }}
            onTouchEnd={() => {
              seekingRef.current = false;
            }}
            onChange={(event) => seekTo(Number(event.target.value))}
            onKeyUp={() => {
              seekingRef.current = false;
            }}
            className="h-1.5 min-w-0 flex-1 cursor-pointer accent-[var(--accent)]"
          />
          <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted">
            {formatClock(shownPosition)} / {formatClock(duration)}
          </span>
          <button type="button" className="chip min-w-[78px]" onClick={() => setMuted((value) => !value)}>
            {muted ? "Muted" : "Sound on"}
          </button>
        </div>
      )}
    </div>
  );
}

export function FileViewer() {
  const viewer = useAppStore((state) => state.fileViewer);
  const closeFileViewer = useAppStore((state) => state.closeFileViewer);
  const remote = /^https?:\/\//i.test(viewer?.path ?? "");
  const preview = useFilePreview(remote ? null : (viewer?.path ?? null));
  const [edge, setEdge] = useState<string | null>(null);

  useEffect(() => {
    setEdge(null);
  }, [viewer?.path]);

  if (!viewer) return null;
  const isMedia = remote || preview?.kind === "video" || preview?.kind === "image";
  const glow = edge
    ? `0 0 90px 18px rgba(${edge}, 0.48), 0 0 34px 8px rgba(${edge}, 0.32), 0 14px 44px rgba(0, 0, 0, 0.55)`
    : "0 14px 44px rgba(0, 0, 0, 0.55)";
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-6 backdrop-blur-[17px]"
      role="dialog"
      aria-modal="true"
      aria-label={viewer.name}
      onClick={closeFileViewer}
    >
      <div
        className={`relative flex max-h-[80vh] max-w-[80vw] flex-col overflow-hidden rounded-2xl border bg-surface/95 transition-shadow duration-300 ${
          isMedia ? "w-auto" : "w-[80vw]"
        }`}
        style={{ boxShadow: glow, borderColor: edge ? `rgba(${edge}, 0.55)` : undefined }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex flex-none items-center justify-between gap-3 border-b border-border bg-surface-secondary/90 px-4 py-2.5">
          <span className="truncate font-mono text-xs text-accent">{viewer.name}</span>
          <button type="button" className="chip" onClick={closeFileViewer}>
            close
          </button>
        </div>
        <div className={`min-h-0 flex-1 overflow-auto ${isMedia ? "flex items-center justify-center" : "p-4"}`}>
          {remote ? (
            <img
              src={viewer.path}
              alt={viewer.name}
              onLoad={(event) => setEdge(sampleEdgeGlow(event.currentTarget))}
              className="block max-h-[calc(80vh-46px)] max-w-[80vw] object-contain"
            />
          ) : !preview ? (
            <p className="p-6 text-center font-mono text-xs text-muted">loading?</p>
          ) : !preview.ok ? (
            <p className="p-6 text-center text-sm text-error">{preview.error ?? "could not preview this file"}</p>
          ) : preview.kind === "image" && preview.dataUrl ? (
            <img
              src={preview.dataUrl}
              alt={viewer.name}
              onLoad={(event) => setEdge(sampleEdgeGlow(event.currentTarget))}
              className="block max-h-[calc(80vh-46px)] max-w-[80vw] object-contain"
            />
          ) : preview.kind === "pdf" && preview.dataUrl ? (
            <PdfView dataUrl={preview.dataUrl} />
          ) : preview.kind === "video" ? (
            <MediaView path={viewer.path} name={viewer.name} kind="video" onEdgeColor={setEdge} />
          ) : preview.text !== undefined ? (
            <pre className="whitespace-pre-wrap break-words rounded-xl border border-border bg-surface-secondary p-3 font-mono text-xs text-ink-800">
              {preview.text || "(empty file)"}
            </pre>
          ) : (
            <p className="p-6 text-center text-sm text-muted">{preview.error ?? "no preview for this file type"}</p>
          )}
        </div>
      </div>
    </div>
  );
}
