/*
 * Top-right "hardware" chip: opens the live GPU/CPU/RAM readout and local
 * model/engine controls. Reads hardware/fit data from the bridge; presentation
 * only, no persistent state.
 */
import { useCallback, useState } from "react";
import type { BenchmarkResult, FitReport, ModelInfo, RebuildResult } from "../../electron/types";
import { useAppStore } from "../store";

const VERDICT_STYLE: Record<string, string> = {
  fits: "bg-success-light text-success",
  offload: "bg-warning-light text-warning",
  "too-big": "bg-error-light text-error",
};

const VERDICT_LABEL: Record<string, string> = {
  fits: "fits",
  offload: "offload",
  "too-big": "too big",
};

/**
 * What this machine can actually run. The verdict is deliberately blunt: a model
 * that would spill is labelled with the spill, not hidden behind a spinner.
 */
export function HardwarePanel() {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<FitReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bench, setBench] = useState<BenchmarkResult | null>(null);
  const [benching, setBenching] = useState(false);
  const [caps, setCaps] = useState<Record<string, ModelInfo> | null>(null);
  const [building, setBuilding] = useState<string | null>(null);
  const [built, setBuilt] = useState<RebuildResult | null>(null);
  const setModel = useAppStore((state) => state.setModel);

  const load = useCallback(async () => {
    setError(null);
    try {
      setReport(await window.bridge.getFitReport());
      setCaps(await window.bridge.getModelCapabilities());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  // Probed on demand rather than on mount: it shells out to nvidia-smi and asks
  // Ollama for its model list, and nothing needs that on a cold start.
  const label = report
    ? report.vramGb > 0
      ? `${report.vramGb.toFixed(0)} GB VRAM`
      : "no NVIDIA GPU"
    : "hardware";

  return (
    <>
      <button
        type="button"
        className="rounded-full border border-border bg-surface-secondary/90 px-2.5 py-1 text-[11px] text-ink-600 shadow-soft backdrop-blur hover:bg-surface-tertiary"
        onClick={() => {
          setOpen(true);
          void load();
        }}
        title="What this machine can run"
      >
        {label}
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4"
          onClick={() => setOpen(false)}
        >
          <div
            className="flex max-h-[80vh] w-full max-w-2xl flex-col gap-3 overflow-auto rounded-xl border border-border bg-surface p-4 shadow-elevated"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-sm font-semibold">Local model fit</h2>
              <button type="button" className="text-xs text-ink-600 hover:text-accent" onClick={() => setOpen(false)}>
                close
              </button>
            </div>

            <div className="flex flex-wrap gap-2 text-[11px] text-ink-600">
              <span className="rounded-full bg-surface-tertiary px-2 py-1">
                GPU {report?.gpuName ?? "unknown"}
              </span>
              <span className="rounded-full bg-surface-tertiary px-2 py-1">
                VRAM {report ? report.vramUsedGb.toFixed(1) : "?"} /{" "}
                {report ? report.vramGb.toFixed(1) : "?"} GB
              </span>
              <span className="rounded-full bg-surface-tertiary px-2 py-1">
                RAM {report ? report.ramGb.toFixed(0) : "?"} GB
              </span>
              <button
                type="button"
                className="rounded-full bg-surface-tertiary px-2 py-1 hover:text-accent"
                onClick={() => void load()}
              >
                refresh
              </button>
              <button
                type="button"
                className="rounded-full bg-surface-tertiary px-2 py-1 hover:text-accent disabled:opacity-50"
                disabled={benching || !report || report.models.length === 0}
                onClick={() => {
                  const target =
                    report?.models.find((model) => model.loadedGb !== undefined) ?? report?.models[0];
                  if (!target) return;
                  setBenching(true);
                  setBench(null);
                  void window.bridge
                    .benchmarkModel(`ollama/${target.name}`)
                    .then((result) => setBench(result))
                    .catch(() => undefined)
                    .finally(() => setBenching(false));
                }}
              >
                {benching ? "measuring..." : "measure speed"}
              </button>
            </div>

            {error ? <p className="text-xs text-error">{error}</p> : null}

            {bench ? (
              <p className="rounded-lg bg-surface-tertiary px-3 py-2 font-mono text-[11px] text-ink-700">
                {bench.model} · load {(bench.loadMs / 1000).toFixed(1)}s · prefill{" "}
                {bench.prefillTokPerSec} tok/s · decode {bench.decodeTokPerSec} tok/s ·{" "}
                {bench.promptTokens} in, {bench.outTokens} out
              </p>
            ) : null}

            {report && !report.ollamaRunning ? (
              <p className="text-xs text-warning">
                Ollama is not answering on 127.0.0.1:11434, so there are no installed models to measure.
              </p>
            ) : null}

            {report && report.models.length ? (
              <table className="w-full text-left text-xs">
                <thead className="text-ink-500">
                  <tr>
                    <th className="py-1 font-medium">model</th>
                    <th className="py-1 font-medium">size</th>
                    <th className="py-1 font-medium">verdict</th>
                    <th className="py-1 font-medium">what it means</th>
                  </tr>
                </thead>
                <tbody>
                  {report.models.map((model) => (
                    <tr key={model.name} className="border-t border-border align-top">
                      <td className="py-1.5 pr-2 font-mono text-[11px] text-ink-800">{model.name}</td>
                      <td className="py-1.5 pr-2 tabular-nums text-ink-600">
                        {model.sizeGb.toFixed(1)} GB
                        {model.loadedGb !== undefined ? (
                          <span className="block text-[10px] text-accent">
                            loaded {model.loadedGb.toFixed(1)}
                            {model.loadedVramGb !== undefined
                              ? ` · gpu ${model.loadedVramGb.toFixed(1)}`
                              : ""}
                          </span>
                        ) : null}
                      </td>
                      <td className="py-1.5 pr-2">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                            VERDICT_STYLE[model.verdict] ?? ""
                          }`}
                        >
                          {VERDICT_LABEL[model.verdict] ?? model.verdict}
                        </span>
                      </td>
                      <td className="py-1.5 text-ink-600">{model.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}

            {report
              ? report.models
                  .filter((model) => model.loadedGb !== undefined)
                  .map((model) => {
                    const info = caps?.[model.name];
                    const native = info?.nativeWindow ?? null;
                    const current = info?.window ?? null;
                    const sizes = [8192, 16384, 32768, 40960, 49152, 65536].filter(
                      (size) => native === null || size <= native,
                    );
                    return (
                      <div key={model.name} className="rounded-lg border border-border px-3 py-2">
                        <p className="text-xs font-medium text-ink-800">
                          Context for <span className="font-mono">{model.name}</span>
                          {current ? (
                            <span className="ml-1 text-muted">
                              now {current.toLocaleString()}, max{" "}
                              {native ? native.toLocaleString() : "unknown"}
                            </span>
                          ) : null}
                        </p>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {sizes.map((size) => (
                            <button
                              key={size}
                              type="button"
                              disabled={building !== null}
                              onClick={() => {
                                setBuilding(model.name);
                                setBuilt(null);
                                void window.bridge
                                  .rebuildModelContext(`ollama/${model.name}`, size)
                                  .then((result) => {
                                    setBuilt(result);
                                    // Switch the chat to the rebuilt variant, so the
                                    // window change takes effect on the next message.
                                    if (result.ok) setModel(result.model);
                                    return load();
                                  })
                                  .catch(() => undefined)
                                  .finally(() => setBuilding(null));
                              }}
                              className={`rounded-full px-2 py-0.5 text-[11px] disabled:opacity-50 ${
                                current === size
                                  ? "bg-accent text-brand-content"
                                  : "bg-surface-tertiary text-muted hover:text-ink-800"
                              }`}
                            >
                              {Math.round(size / 1024)}k
                            </button>
                          ))}
                        </div>
                        {building === model.name ? (
                          <p className="mt-1 text-[11px] text-muted">
                            rebuilding at the new window and measuring...
                          </p>
                        ) : null}
                        {built ? (
                          <p className="mt-1 font-mono text-[11px] text-ink-700">
                            {built.ok
                              ? `${built.model} · ${built.sizeGb.toFixed(2)} GB total · ${built.vramGb.toFixed(
                                  2,
                                )} on GPU · ${built.decodeTokPerSec} tok/s`
                              : `failed: ${built.error ?? "unknown error"}`}
                          </p>
                        ) : null}
                      </div>
                    );
                  })
              : null}

            <p className="text-[11px] leading-relaxed text-ink-500">
              Weights are measured from the files on disk. The verdict reserves 1.5 GB of VRAM for
              the desktop and treats 70 percent of RAM as usable. Context is not included in the
              verdict, because it depends on the architecture, so the size line and the message give
              you the number to add.
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}
