/*
 * Top-right "hardware" chip: live task-manager-style monitor (CPU/RAM, every
 * NVIDIA GPU, power/temp/clocks, GPU + top processes, local LLM runtime stats
 * and rolling token speeds). Refreshes once a second while open.
 */
import { useEffect, useMemo, useState } from "react";
import type { HardwareStats } from "../../electron/types";
import { useAppStore } from "../store";

const HISTORY_POINTS = 90;

function formatMb(mb: number | null | undefined): string {
  if (mb === null || mb === undefined || !Number.isFinite(mb)) return "-";
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

function formatUptime(sec: number): string {
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  return [days ? `${days}d` : "", hours ? `${hours}h` : "", `${minutes}m`].filter(Boolean).join(" ");
}

function pctText(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? "-" : `${Math.round(value)}%`;
}

function Sparkline({
  values,
  color = "var(--color-accent)",
  fixedMax = 100,
}: {
  values: number[];
  color?: string;
  fixedMax?: number;
}) {
  const H = 72;
  const innerTop = 6;
  const innerBottom = H - 5;
  if (values.length < 2) {
    return (
      <div
        className="flex w-full items-center justify-center rounded-lg border border-border/60 bg-surface/40 text-[10px] text-muted"
        style={{ height: H }}
      >
        collecting samples…
      </div>
    );
  }
  const max = Math.max(1, fixedMax);
  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * 100;
    const ratio = Math.max(0, Math.min(1, value / max));
    const y = innerBottom - ratio * (innerBottom - innerTop);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  return (
    <svg
      viewBox={`0 0 100 ${H}`}
      preserveAspectRatio="none"
      className="block w-full rounded-lg border border-border/60 bg-surface/40"
      style={{ height: H }}
      aria-hidden="true"
    >
      {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
        const y = innerBottom - ratio * (innerBottom - innerTop);
        return (
          <line
            key={ratio}
            x1="0"
            x2="100"
            y1={y}
            y2={y}
            style={{ stroke: "var(--color-border)" }}
            strokeWidth="0.7"
            strokeDasharray={ratio === 0 || ratio === 1 ? undefined : "2 3"}
            vectorEffect="non-scaling-stroke"
            opacity={ratio === 0 ? 0.9 : 0.45}
          />
        );
      })}
      <polygon points={`0,${innerBottom} ${points.join(" ")} 100,${innerBottom}`} style={{ fill: color, opacity: 0.16 }} />
      <polyline
        points={points.join(" ")}
        fill="none"
        style={{ stroke: color }}
        strokeWidth="2.2"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function Bar({ value, color = "var(--color-accent)" }: { value: number | null; color?: string }) {
  const pct = Math.max(0, Math.min(100, value ?? 0));
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-surface-tertiary">
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

function StatCell({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-2">
      <div className="text-[9px] uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-0.5 font-mono text-[11px] font-semibold tabular-nums text-ink-900">{value}</div>
      {sub ? <div className="text-[9px] text-muted">{sub}</div> : null}
    </div>
  );
}

export function HardwarePanel() {
  const [open, setOpen] = useState(false);
  const [stats, setStats] = useState<HardwareStats | null>(null);
  const [history, setHistory] = useState<Record<string, number[]>>({});
  const [liveError, setLiveError] = useState<string | null>(null);
  const modelSpeeds = useAppStore((state) => state.modelSpeeds);
  const liveModelSpeeds = useAppStore((state) => state.liveModelSpeeds);
  const performanceStatus = useAppStore((state) => state.performanceStatus);
  const settings = useAppStore((state) => state.settings);

  // Poll sensors only while the panel is open.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      try {
        const next = await window.bridge.getHardwareStats();
        if (cancelled) return;
        setStats(next);
        setLiveError(null);
        setHistory((previous) => {
          const updated = { ...previous };
          const push = (key: string, value: number | null | undefined, max = 100) => {
            if (value === null || value === undefined || !Number.isFinite(value)) return;
            updated[key] = [...(updated[key] ?? []), Math.max(0, Math.min(max, value))].slice(-HISTORY_POINTS);
          };
          push("cpu", next.cpu.usagePct);
          push("ram", next.memory.usagePct);
          for (const gpu of next.gpus) {
            const memPct =
              gpu.memoryTotalMb && gpu.memoryUsedMb !== null
                ? (gpu.memoryUsedMb / gpu.memoryTotalMb) * 100
                : gpu.memoryUtilPct;
            push(`gpu:${gpu.index}:util`, gpu.utilizationPct);
            push(`gpu:${gpu.index}:mem`, memPct);
            push(`gpu:${gpu.index}:temp`, gpu.temperatureC, 110);
            push(`gpu:${gpu.index}:power`, gpu.powerDrawW, gpu.powerLimitW ?? 400);
          }
          return updated;
        });
      } catch (cause) {
        if (!cancelled) setLiveError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!cancelled) timer = window.setTimeout(() => void tick(), 1000);
      }
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [open]);

  const speedRows = useMemo(() => {
    const names = new Set([...Object.keys(modelSpeeds), ...Object.keys(liveModelSpeeds)]);
    return [...names]
      .map((name) => {
        const stored = modelSpeeds[name];
        const live = liveModelSpeeds[name];
        const tokens = (stored?.tokens ?? 0) + (live?.tokens ?? 0);
        const seconds = (stored?.seconds ?? 0) + (live?.seconds ?? 0);
        return {
          name,
          avg: seconds > 0 ? tokens / seconds : null,
          liveTps: live && live.seconds > 0 ? live.tokens / live.seconds : null,
        };
      })
      .sort((a, b) => (b.liveTps ?? b.avg ?? 0) - (a.liveTps ?? a.avg ?? 0))
      .slice(0, 6);
  }, [modelSpeeds, liveModelSpeeds]);

  const activePerf = stats?.engines.performanceMode ?? performanceStatus;
  const loadedModels = stats?.engines.loadedModels ?? [];
  const strataModels = stats?.engines.strataModels ?? [];
  const gpuCount = stats?.gpus.length ?? 0;
  const gpuGridClass =
    gpuCount <= 1
      ? "grid-cols-1"
      : gpuCount === 2
        ? "grid-cols-1 min-[700px]:grid-cols-2"
        : "grid-cols-1 min-[700px]:grid-cols-2 min-[1080px]:grid-cols-3";
  const statGridClass = gpuCount >= 3 ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-4";

  const loadedRows = [
    ...strataModels.map((name) => ({
      key: `strata:${name}`,
      name,
      detail: "Strata · loaded on GPU",
    })),
    ...loadedModels.map((model) => ({
      key: `local:${model.name}`,
      name: model.name,
      detail: `${model.vramGb.toFixed(1)} GB GPU · ${model.sizeGb.toFixed(1)} GB total${model.port ? ` · :${model.port}` : ""}`,
    })),
  ];

  return (
    <>
      <button
        type="button"
        data-tour="hardware-panel"
        className="rounded-full border border-border bg-surface-secondary/90 px-2.5 py-1 text-[11px] text-ink-600 shadow-soft backdrop-blur hover:bg-surface-tertiary"
        onClick={() => setOpen(true)}
        title="Live hardware monitor, GPU graphs and local LLM runtime"
      >
        hardware
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 p-4"
          onClick={() => setOpen(false)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-6xl flex-col gap-3 overflow-hidden rounded-xl border border-border bg-surface p-4 shadow-elevated"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-sm font-semibold text-ink-900">Hardware monitor</h2>
              <div className="flex items-center gap-2 text-[11px] text-muted">
                {stats ? (
                  <span className="font-mono">
                    {stats.hostname} · {stats.platform} · up {formatUptime(stats.uptimeSec)}
                  </span>
                ) : null}
                <button type="button" className="text-ink-600 hover:text-accent" onClick={() => setOpen(false)}>
                  close
                </button>
              </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
              {liveError ? (
                <p className="rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-xs text-error">
                  Hardware probe failed: {liveError}
                </p>
              ) : null}
              {!stats ? (
                <p className="py-8 text-center text-xs text-muted">Reading hardware sensors...</p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-1.5 text-[10px]">
                    <span className={`rounded-full px-2 py-1 font-medium ${activePerf?.active ? "bg-warning/15 text-warning" : "bg-surface-tertiary text-muted"}`}>
                      Performance Mode: {activePerf?.active ? activePerf.game ?? activePerf.reason : "off"}
                    </span>
                    <span className="rounded-full bg-surface-tertiary px-2 py-1 text-ink-700">
                      Engine: {stats.engines.localEngine}
                    </span>
                    <span className="rounded-full bg-surface-tertiary px-2 py-1 text-ink-700">
                      Active model: <span className="font-mono">{stats.engines.activeModel || "none"}</span>
                    </span>
                    <span className="rounded-full bg-surface-tertiary px-2 py-1 text-ink-700">
                      Context: {settings?.contextWindowLimit ? `${Math.round(settings.contextWindowLimit / 1024)}k` : "auto fit"}
                    </span>
                    <span className="rounded-full bg-surface-tertiary px-2 py-1 text-ink-700">
                      App RSS: {formatMb(stats.engines.appRssMb)}
                    </span>
                  </div>

                  <div className="grid gap-3 md:grid-cols-2">
                    <section className="rounded-xl border border-border bg-surface-secondary p-3">
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-xs font-semibold text-ink-800">CPU</h3>
                          <p className="truncate text-[10px] text-muted" title={stats.cpu.model}>
                            {stats.cpu.model} · {stats.cpu.cores} threads
                          </p>
                        </div>
                        <span className="font-mono text-2xl font-semibold tabular-nums text-accent">
                          {pctText(stats.cpu.usagePct)}
                        </span>
                      </div>
                      <div className="mt-2">
                        <Sparkline values={history.cpu ?? []} />
                      </div>
                    </section>

                    <section className="rounded-xl border border-border bg-surface-secondary p-3">
                      <div className="flex items-baseline justify-between gap-2">
                        <div>
                          <h3 className="text-xs font-semibold text-ink-800">System memory</h3>
                          <p className="text-[10px] text-muted">
                            {formatMb(stats.memory.usedMb)} used of {formatMb(stats.memory.totalMb)} · {formatMb(stats.memory.freeMb)} free
                          </p>
                        </div>
                        <span className="font-mono text-2xl font-semibold tabular-nums text-accent">
                          {pctText(stats.memory.usagePct)}
                        </span>
                      </div>
                      <div className="mt-2">
                        <Sparkline values={history.ram ?? []} color="var(--color-warning)" />
                      </div>
                      <div className="mt-1.5">
                        <Bar value={stats.memory.usagePct} color="var(--color-warning)" />
                      </div>
                    </section>
                  </div>

                  <section className={`grid gap-3 ${gpuGridClass}`}>
                    {gpuCount === 0 ? (
                      <div className="rounded-xl border border-border bg-surface-secondary p-4 text-xs text-muted">
                        No NVIDIA GPU detected via nvidia-smi. CPU and system stats still update live.
                      </div>
                    ) : (
                      stats.gpus.map((gpu) => {
                        const memPct =
                          gpu.memoryTotalMb && gpu.memoryUsedMb !== null
                            ? (gpu.memoryUsedMb / gpu.memoryTotalMb) * 100
                            : gpu.memoryUtilPct;
                        const recentValues = history[`gpu:${gpu.index}:util`] ?? [];
                        const recentMem = history[`gpu:${gpu.index}:mem`] ?? [];
                        const avgUtil = recentValues.length
                          ? recentValues.reduce((sum, value) => sum + value, 0) / recentValues.length
                          : null;
                        const maxTemp = Math.max(0, ...(history[`gpu:${gpu.index}:temp`] ?? []));
                        const maxPower = Math.max(0, ...(history[`gpu:${gpu.index}:power`] ?? []));
                        return (
                          <section key={gpu.index} className="rounded-xl border border-border bg-surface-secondary p-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <h3 className="truncate text-xs font-semibold text-ink-900" title={gpu.name}>
                                  GPU {gpu.index} · {gpu.name}
                                </h3>
                                <p className="text-[10px] text-muted">
                                  driver {gpu.driverVersion ?? "-"} · {gpu.processes.length} GPU process
                                  {gpu.processes.length === 1 ? "" : "es"}
                                </p>
                              </div>
                              <div className="text-right">
                                <div className="font-mono text-2xl font-semibold tabular-nums text-accent">
                                  {pctText(gpu.utilizationPct)}
                                </div>
                                <div className="text-[10px] text-muted">GPU load</div>
                              </div>
                            </div>
                            <div className={`mt-2 grid gap-1.5 ${statGridClass}`}>
                              <StatCell
                                label="VRAM"
                                value={`${formatMb(gpu.memoryUsedMb)} / ${formatMb(gpu.memoryTotalMb)}`}
                                sub={memPct !== null ? `${Math.round(memPct)}%` : undefined}
                              />
                              <StatCell
                                label="Temp"
                                value={gpu.temperatureC !== null ? `${Math.round(gpu.temperatureC)}°C` : "-"}
                                sub={maxTemp ? `max ${Math.round(maxTemp)}°C` : undefined}
                              />
                              <StatCell
                                label="Power"
                                value={gpu.powerDrawW !== null ? `${gpu.powerDrawW.toFixed(0)} W` : "-"}
                                sub={gpu.powerLimitW !== null ? `limit ${gpu.powerLimitW.toFixed(0)} W` : undefined}
                              />
                              <StatCell
                                label="Fan / SM"
                                value={gpu.fanPct !== null ? `${Math.round(gpu.fanPct)}%` : "-"}
                                sub={
                                  gpu.clockSmMhz !== null
                                    ? `${Math.round(gpu.clockSmMhz)}/${gpu.clockMaxSmMhz ? Math.round(gpu.clockMaxSmMhz) : "-"} MHz`
                                    : undefined
                                }
                              />
                            </div>
                            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                              <div>
                                <div className="mb-1 flex justify-between text-[10px] text-muted">
                                  <span>GPU utilization</span>
                                  <span>{avgUtil !== null ? `avg ${pctText(avgUtil)}` : "-"}</span>
                                </div>
                                <Sparkline values={recentValues} />
                              </div>
                              <div>
                                <div className="mb-1 flex justify-between text-[10px] text-muted">
                                  <span>VRAM usage</span>
                                  <span>
                                    {memPct !== null ? `${Math.round(memPct)}%` : "-"}
                                    {maxPower ? ` · peak ${maxPower.toFixed(0)} W` : ""}
                                  </span>
                                </div>
                                <Sparkline values={recentMem} color="var(--color-warning)" />
                              </div>
                            </div>
                            <div className="mt-2">
                              <Bar value={memPct} color="var(--color-warning)" />
                            </div>
                            {gpu.processes.length > 0 ? (
                              <div className="mt-2 border-t border-border pt-2">
                                <div className="mb-1 text-[10px] uppercase tracking-wide text-muted">GPU processes</div>
                                <div className="grid gap-0.5 text-[10px]">
                                  {gpu.processes.slice(0, 6).map((proc) => (
                                    <div key={`${gpu.index}:${proc.pid}`} className="flex justify-between gap-2 font-mono">
                                      <span className="truncate text-ink-700" title={proc.name}>{proc.name}</span>
                                      <span className="shrink-0 text-muted">
                                        pid {proc.pid} · {proc.usedMb !== null ? formatMb(proc.usedMb) : "VRAM N/A"}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ) : null}
                          </section>
                        );
                      })
                    )}
                  </section>

                  <div className="grid gap-3 lg:grid-cols-2">
                    <section className="rounded-xl border border-border bg-surface-secondary p-3">
                      <h3 className="text-xs font-semibold text-ink-800">LLM runtime</h3>
                      <div className="mt-2 grid grid-cols-2 gap-1.5 text-[11px]">
                        <div className="rounded-lg border border-border p-2">
                          <div className="text-[9px] uppercase text-muted">Engine</div>
                          <div className="font-mono text-ink-800">{stats.engines.localEngine}</div>
                        </div>
                        <div className="rounded-lg border border-border p-2">
                          <div className="text-[9px] uppercase text-muted">Ollama</div>
                          <div className="font-mono text-ink-800">{stats.engines.ollamaRunning ? "running" : "off"}</div>
                        </div>
                        <div className="rounded-lg border border-border p-2">
                          <div className="text-[9px] uppercase text-muted">Strata</div>
                          <div className="truncate font-mono text-ink-800" title={strataModels.join(", ")}>
                            {stats.engines.strataRunning ? strataModels.join(", ") || "running" : "off"}
                          </div>
                        </div>
                        <div className="rounded-lg border border-border p-2">
                          <div className="text-[9px] uppercase text-muted">llama.cpp ports</div>
                          <div className="font-mono text-ink-800">
                            {stats.engines.llamaPorts.length ? stats.engines.llamaPorts.join(", ") : "-"}
                          </div>
                        </div>
                      </div>
                      <div className="mt-2">
                        <div className="mb-1 text-[10px] uppercase tracking-wide text-muted">Loaded models</div>
                        {loadedRows.length === 0 ? (
                          <p className="text-[11px] text-muted">No model loaded.</p>
                        ) : (
                          <div className="grid gap-1">
                            {loadedRows.map((model) => (
                              <div key={model.key} className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border px-2 py-1.5 text-[11px]">
                                <span className="min-w-0 truncate font-mono text-ink-800" title={model.name}>{model.name}</span>
                                <span className="shrink-0 text-[10px] text-muted">{model.detail}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      {speedRows.length > 0 ? (
                        <div className="mt-2 border-t border-border pt-2">
                          <div className="mb-1 text-[10px] uppercase tracking-wide text-muted">Token speeds</div>
                          <div className="grid gap-1 text-[11px]">
                            {speedRows.map((row) => (
                              <div key={row.name} className="flex items-baseline justify-between gap-2">
                                <span className="min-w-0 truncate font-mono text-ink-700" title={row.name}>{row.name}</span>
                                <span className="shrink-0 font-mono tabular-nums text-accent">
                                  {row.liveTps !== null
                                    ? `${row.liveTps.toFixed(1)} tok/s live`
                                    : row.avg !== null
                                      ? `${row.avg.toFixed(1)} tok/s avg`
                                      : "-"}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {activePerf?.reason ? (
                        <p className="mt-2 text-[10px] text-muted">Performance reason: {activePerf.reason}</p>
                      ) : null}
                    </section>

                    <section className="rounded-xl border border-border bg-surface-secondary p-3">
                      <h3 className="text-xs font-semibold text-ink-800">Top memory processes</h3>
                      <div className="mt-2 grid gap-0.5 text-[10px]">
                        {stats.processes.map((proc) => (
                          <div key={`${proc.pid}:${proc.name}`} className="flex items-baseline justify-between gap-2 font-mono">
                            <span className="min-w-0 truncate text-ink-700" title={proc.name}>
                              <span className={`mr-1 rounded px-1 text-[9px] uppercase ${proc.kind === "llm" ? "bg-accent/15 text-accent" : proc.kind === "game" ? "bg-warning/15 text-warning" : "bg-surface-tertiary text-muted"}`}>
                                {proc.kind}
                              </span>
                              {proc.name}
                            </span>
                            <span className="shrink-0 tabular-nums text-muted">
                              pid {proc.pid} · {formatMb(proc.memoryMb)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </section>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
