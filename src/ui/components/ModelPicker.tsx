/*
 * Model chip + Cookbook modal.
 *
 * The chip opens the Cookbook and shows model loaded state: loaded models get
 * an X to unload (Strata's X stops the engine through the verified
 * unloadStrata IPC); unloaded ones get a checkmark to load. It also hosts the
 * AgentStatusIcon (light blue when loaded, grey unloaded, glow while running).
 * The modal handles local llama.cpp/Ollama/Strata models, dependencies,
 * providers handoff and model scanning/loading. Engine switches stop the other
 * engine first because both need the same GPU.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ApiModelInfo,
  ApiModelPricing,
  CookbookReport,
  CookbookRow,
  DepReport,
  HubModelRepo,
  HubSearchReport,
  LoadedModel,
  ModelOption,
} from "../types";
import { judgeHubSize, memoryPlanFor, readModelSpeeds } from "../lib/format";
import { useAppStore } from "../store";
import { AgentStatusIcon } from "./AgentStatusIcon";
import MDContent from "../render/markdown";

/**
 * The model window, modelled on Odysseus's cookbook: hardware chips from a scan,
 * then one table of fit / params / quant / vram / context / speed / score / mode.
 * Fit and speed are estimates and labelled as such in the column titles.
 */
function formatContextTokens(tokens: number): string {
  if (tokens >= 999_000) {
    const millions = tokens / 1_048_576;
    const rounded = millions >= 10 ? Math.round(millions).toString() : millions.toFixed(1).replace(/\.0$/, "");
    return `${rounded}m`;
  }
  return `${Math.round(tokens / 1024)}k`;
}

const FIT_LABEL: Record<CookbookRow["fit"], string> = {
  perfect: "PERFECT",
  good: "GOOD",
  marginal: "MARGINAL",
  too_tight: "TIGHT",
  no_fit: "NO FIT",
  unknown: "-",
};

const FIT_RANK: Record<CookbookRow["fit"], number> = {
  perfect: 5,
  good: 4,
  marginal: 3,
  too_tight: 2,
  no_fit: 1,
  unknown: 0,
};

const HUB_LABEL: Record<HubModelRepo["verdict"], string> = {
  comfortable: "FIT: GPU",
  fits: "FIT: GPU",
  offload: "FIT: GPU+RAM",
  too_big: "FIT: SSD",
  unknown: "checking fit",
};
const PLAN_LABEL: Record<string, string> = { gpu: "GPU only", ram: "GPU + RAM", ssd: "SSD/mmap (slow)", unknown: "-" };
const PLAN_CLASS: Record<string, string> = {
  gpu: "text-success",
  ram: "text-accent",
  ssd: "text-warning",
  unknown: "text-muted",
};
function PlanCell({ sizeGb, vramGb, ramGb }: { sizeGb: number; vramGb: number; ramGb: number }) {
  const plan = memoryPlanFor(sizeGb, vramGb, ramGb);
  return (
    <span className="inline-flex flex-col whitespace-nowrap leading-tight" title={`Usable GPU ${plan.usableVramGb.toFixed(1)} GB (VRAM minus 1.5 GB desktop reserve), usable RAM ${plan.usableRamGb.toFixed(0)} GB (70% of system RAM). SSD/mmap streams weights from disk and will be very slow.`}>
      <span className={PLAN_CLASS[plan.plan]}>{PLAN_LABEL[plan.plan]}</span>
      <span className="font-mono text-[9px] text-muted">
        {plan.plan === "gpu"
          ? `GPU ${plan.gpuNeedGb.toFixed(1)} GB | RAM 0 GB | SSD 0 GB`
          : plan.plan === "ram"
            ? `GPU ${plan.gpuNeedGb.toFixed(1)} GB | RAM ${plan.ramNeedGb.toFixed(1)} GB | SSD 0 GB`
            : `GPU ${plan.gpuNeedGb.toFixed(1)} GB | RAM ${plan.ramNeedGb.toFixed(1)} GB | SSD ${plan.ssdNeedGb.toFixed(1)} GB`}
      </span>
    </span>
  );
}

const HUB_CLASS: Record<HubModelRepo["verdict"], string> = {
  comfortable: "border-success/60 text-success",
  fits: "border-success/40 text-success",
  offload: "border-accent/60 text-accent",
  too_big: "border-error/60 text-error",
  unknown: "border-border text-muted",
};

const LOAD_HINT_KEY = "oss-ui.model.loadHintDone";
const LOCAL_HANDLE_PREFIXES = new Set(["llama.cpp", "llama-cpp", "ollama", "lmstudio", "openai-compatible"]);
const API_CAPABILITY_OPTIONS = [
  ["tools", "Tools"],
  ["vision", "Vision"],
  ["thinking", "Thinking / reasoning"],
  ["structuredOutputs", "Structured outputs"],
  ["parallelToolCalls", "Parallel tool calls"],
  ["openWeight", "Open weights"],
] as const;
function isApiModelHandle(handle: string | null | undefined): boolean {
  if (!handle || !handle.includes("/")) return false;
  return !LOCAL_HANDLE_PREFIXES.has(handle.slice(0, handle.indexOf("/")));
}

function LoadHint() {
  return (
    <>
      <span className="load-hint-glow pointer-events-none absolute bottom-[calc(100%+21px)] left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-accent/40 bg-surface px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-accent">
        Click here to load
      </span>
      <svg
        className="pointer-events-none absolute bottom-[calc(100%+2px)] left-1/2 h-4 w-2 -translate-x-1/2 overflow-visible text-accent"
        viewBox="0 0 8 16"
        aria-hidden="true"
      >
        <path d="M4 0 C4 5 4 10 4 15" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1" strokeLinecap="round" />
        <circle r="1.4" fill="currentColor" opacity="0">
          <animateMotion dur="1.5s" begin="0s" repeatCount="indefinite" path="M4 0 C4 5 4 10 4 15" />
          <animate
            attributeName="opacity"
            dur="1.5s"
            begin="0s"
            repeatCount="indefinite"
            values="0;1;1;0"
            keyTimes="0;0.16;0.78;1"
            calcMode="spline"
            keySplines="0.3 0 0.7 1;0.3 0 0.7 1;0.3 0 0.7 1"
          />
        </circle>
        <circle r="1.1" fill="currentColor" opacity="0">
          <animateMotion dur="1.5s" begin="-0.75s" repeatCount="indefinite" path="M4 0 C4 5 4 10 4 15" />
          <animate
            attributeName="opacity"
            dur="1.5s"
            begin="-0.75s"
            repeatCount="indefinite"
            values="0;1;1;0"
            keyTimes="0;0.16;0.78;1"
            calcMode="spline"
            keySplines="0.3 0 0.7 1;0.3 0 0.7 1;0.3 0 0.7 1"
          />
        </circle>
      </svg>
    </>
  );
}

function HubBadge({ repo }: { repo: HubModelRepo }) {
  return (
    <span
      className={`rounded-full border px-2 py-0.5 text-[10px] ${HUB_CLASS[repo.verdict]}`}
      title={`${repo.bestSizeGb.toFixed(1)} GB of weights. ${memoryPlanFor(repo.bestSizeGb, repo.vramGb, repo.ramGb).plan === "ssd" ? "Exceeds VRAM+RAM; streams from SSD (slow)." : memoryPlanFor(repo.bestSizeGb, repo.vramGb, repo.ramGb).plan === "ram" ? "Spills part of the weights to system RAM." : "Fits in GPU memory."} Budget: ${Math.max(0, repo.vramGb - 1.5).toFixed(1)} GB usable VRAM, ${(repo.ramGb * 0.7).toFixed(0)} GB usable RAM.`}
    >
      {repo.bestSizeGb ? `~${repo.bestSizeGb.toFixed(1)} GB ` : ""}
      {HUB_LABEL[repo.verdict]}
    </span>
  );
}

type SortKey = "fit" | "name" | "paramsB" | "requiredGb" | "context" | "tps" | "score" | "mode";

function normalizeSpeedKey(value: string): string {
  return value
    .replace(/^(?:llama\.cpp|llama-cpp|ollama)\//i, "")
    .replace(/\.gguf$/i, "")
    .trim();
}

function measuredSpeedFor(
  rowName: string,
  speeds: Record<string, { tokens: number; seconds: number; turns?: number }>,
) {
  const key = normalizeSpeedKey(rowName);
  for (const [name, run] of Object.entries(speeds)) {
    if (normalizeSpeedKey(name) === key && run.seconds > 0) return run;
  }
  return null;
}

export function ModelPicker({
  value,
  models,
  onChange,
  className,
  running = false,
}: {
  value: string | null;
  models: ModelOption[];
  onChange: (handle: string) => void;
  className?: string;
  placement?: string;
  running?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<CookbookReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [query, setQuery] = useState("");
  const [device, setDevice] = useState<"all" | "gpu" | "ram">("all");
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: "fit", asc: false });
  const [need, setNeed] = useState<{ tools: boolean; vision: boolean; thinking: boolean }>({
    tools: false,
    vision: false,
    thinking: false,
  });
  const [pulling, setPulling] = useState(false);
  // Load and unload outcomes go through the app-wide toast stack, so they are
  // still visible after the picker closes (a load takes minutes).
  const startNotice = useAppStore((state) => state.startNotice);
  const localEngine = useAppStore((state) => state.settings?.localEngine ?? "llama");
  // One model list: installed models, or hub results once a search finds none.
  // The left search box drives both; the right pane only ever shows details.
  const [showInstalled, setShowInstalled] = useState(false);
  const [mostUsed, setMostUsed] = useState(true);
  const [modelSpeeds, setModelSpeeds] = useState(readModelSpeeds);
  const [hoveredRow, setHoveredRow] = useState<string | null>(null);
  const [strataOnly, setStrataOnly] = useState(false);
  const [strataStatus, setStrataStatus] = useState<{ running: boolean; loading?: boolean; models: string[] } | null>(null);
  const [strataUnloading, setStrataUnloading] = useState(false);
  const [strataMessage, setStrataMessage] = useState("");
  const [strataBusy, setStrataBusy] = useState(false);
  const [sourceMode, setSourceMode] = useState<"local" | "api">(() => (isApiModelHandle(value) ? "api" : "local"));
  const [apiProvider, setApiProvider] = useState("all");
  const [apiQuery, setApiQuery] = useState("");
  const [apiPriceMin, setApiPriceMin] = useState("");
  const [apiPriceMax, setApiPriceMax] = useState("");
  const [apiDetailPricing, setApiDetailPricing] = useState<ApiModelPricing | null>(null);
  const [selectedApiPricing, setSelectedApiPricing] = useState<ApiModelPricing | null>(null);
  const [pricingPopover, setPricingPopover] = useState<{ left: number; top: number } | null>(null);
  const pricingPopoverRef = useRef<HTMLDivElement>(null);
  const pricingCloseTimer = useRef<number | null>(null);
  const [apiCaps, setApiCaps] = useState({
    tools: false,
    vision: false,
    thinking: false,
    structuredOutputs: false,
    parallelToolCalls: false,
    openWeight: false,
  });
  const [apiCapOpen, setApiCapOpen] = useState(false);
  const [apiMostUsed, setApiMostUsed] = useState(() => {
    try {
      const stored = localStorage.getItem("oss-ui.api.mostUsed");
      return stored === null ? true : stored === "1";
    } catch {
      return true;
    }
  });
  const toggleApiMostUsed = () => {
    setApiMostUsed((current) => {
      const next = !current;
      try {
        localStorage.setItem("oss-ui.api.mostUsed", next ? "1" : "0");
      } catch {
        // storage is best effort
      }
      return next;
    });
  };
  const [apiCatalog, setApiCatalog] = useState<ApiModelInfo[]>([]);
  const [apiCatalogLoading, setApiCatalogLoading] = useState(false);
  const [apiDetailHandle, setApiDetailHandle] = useState<string | null>(null);
  const providerSummaries = useAppStore((state) => state.providers);

  useEffect(() => {
    if (!open || sourceMode !== "api") return;
    let live = true;
    if (apiCatalog.length === 0) setApiCatalogLoading(true);
    window.bridge
      .getApiModelCatalog()
      .then((list) => {
        if (live) setApiCatalog(Array.isArray(list) ? list : []);
      })
      .catch(() => undefined)
      .finally(() => {
        if (live) setApiCatalogLoading(false);
      });
    return () => {
      live = false;
    };
  }, [open, sourceMode]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const onCloseRequest = () => setOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("oss-ui-close-model-picker", onCloseRequest);
    const onViewRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ installed?: boolean; source?: "local" | "api" }>).detail;
      if (detail?.source) setSourceMode(detail.source);
      const installed = Boolean(detail?.installed);
      setShowInstalled(installed);
      if (!installed) {
        setHubLimit(25);
        void searchHub("");
      }
    };
    window.addEventListener("oss-ui-cookbook-view", onViewRequest);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("oss-ui-close-model-picker", onCloseRequest);
      window.removeEventListener("oss-ui-cookbook-view", onViewRequest);
    };
  }, [open]);
  useEffect(() => {
    let live = true;
    // Poll while open: the startup path can bring Strata up in the background
    // (ensureStrataEngine), and the chip should flip to running without a click.
    const poll = () => {
      window.bridge
        .getStrataStatus()
        .then((status) => {
          if (live) setStrataStatus({ running: Boolean(status.running), loading: Boolean(status.loading), models: status.models ?? [] });
        })
        .catch(() => undefined);
    };
    poll();
    const timer = setInterval(poll, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  const [hub, setHub] = useState<HubSearchReport | null>(null);
  const [hubSort, setHubSort] = useState<"trending" | "likes" | "downloads" | "created" | "updated" | "params" | "params-asc">("trending");
  const [hubSortOpen, setHubSortOpen] = useState(false);
  const [capOpen, setCapOpen] = useState(false);
  const [modelNativeCap, setModelNativeCap] = useState<number | null>(null);
  const [hubBusy, setHubBusy] = useState(false);
  const [hubLimit, setHubLimit] = useState(25);
  const [hubError, setHubError] = useState("");
  // Which hub request is the newest, so a stale response cannot overwrite it.
  const hubRequest = useRef(0);
  const [detail, setDetail] = useState<HubModelRepo | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  // What the runtime is holding right now, so the chip itself says loaded or not.
  const [loaded, setLoaded] = useState<LoadedModel[]>([]);
  // Download, Serve and Dependencies are the Cookbook tabs; Settings lives in the app dialog.
  const [tab, setTab] = useState<"download" | "serve" | "dependencies">("download");
  const [serverProbe, setServerProbe] = useState<Array<{ port: number; models: string[] }>>([]);
  const [depReport, setDepReport] = useState<DepReport | null>(null);
  const [depBusy, setDepBusy] = useState(false);
  useEffect(() => {
    if (!open || depReport) return;
    void window.bridge
      .getDependencies()
      .then((report) => setDepReport(report))
      .catch(() => undefined);
  }, [open, depReport]);

  const openSettings = useAppStore((state) => state.openSettings);
  const preloading = useAppStore((state) => state.preloading);
  const windowLimit = useAppStore((state) => state.settings?.contextWindowLimit ?? null);
  const activeChatLimits = useAppStore((state) => (state.activeId ? state.chats[state.activeId] : undefined));
  const backendWindow = activeChatLimits?.contextWindowLimit ?? null;
  const backendReserve = activeChatLimits?.maxTokens ?? 0;
  const effectiveContextLimit =
    backendWindow && backendReserve > 0 ? Math.max(1024, backendWindow - backendReserve) : (backendWindow ?? windowLimit);
  const saveSettings = useAppStore((state) => state.saveSettings);
  // The served window is the biggest lever on how often a local conversation
  // compacts. Blank means auto: the hardware-aware computation in fit.ts.
  // What the hardware fit would serve for the selected GGUF, so the field is a
  // choice between a shown number and an edit, not a blind guess.
  const [autoWindow, setAutoWindow] = useState<number | null>(null);
  useEffect(() => {
    if (!open || !value || value.startsWith("ollama/")) return;
    let live = true;
    window.bridge
      .plannedContextWindow(value)
      .then((planned) => {
        if (live) setAutoWindow(planned);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [open, value]);

  const refreshLoaded = useCallback(async () => {
    try {
      const report = await window.bridge.getLoadedModels();
      setLoaded(report.models);
    } catch {
      setLoaded([]);
    }
  }, []);

  // Poll while mounted: a model can load or expire without any click here.
  // The first refresh is deferred like the rest so the effect body never calls
  // setState synchronously.
  useEffect(() => {
    const first = setTimeout(() => void refreshLoaded(), 0);
    const timer = setInterval(() => void refreshLoaded(), 5000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refreshLoaded]);

  const searchHub = useCallback(async (term: string, limit = 25) => {
    // Only the newest search may write state: a slow earlier request must not
    // overwrite the results for what is now in the box.
    const request = ++hubRequest.current;
    setHubBusy(true);
    setHubError("");
    try {
      const result = await window.bridge.searchHub(term, limit);
      if (request === hubRequest.current) setHub(result);
    } catch (error) {
      if (request === hubRequest.current) {
        setHubError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (request === hubRequest.current) setHubBusy(false);
    }
  }, []);

  // Typing searches the hub after a pause; clearing the box shows installed
  // models again. The state writes are inside the timer so the effect body
  // itself stays free of setState.
  useEffect(() => {
    const term = query.trim();
    const timer = setTimeout(() => {
      if (showInstalled) return;
      setHubLimit(25);
      void searchHub(term, 25);
    }, 350);
    return () => clearTimeout(timer);
  }, [query, showInstalled, searchHub]);

  useEffect(() => {
    if (!open || !value) {
      setModelNativeCap(null);
      return;
    }
    let live = true;
    window.bridge
      .getModelCapabilities()
      .then((caps) => {
        if (!live) return;
        const key = value.replace(/^[^/]+\//, "");
        const info = caps[key];
        setModelNativeCap(info?.nativeWindow ?? info?.window ?? null);
      })
      .catch(() => {
        if (live) setModelNativeCap(null);
      });
    return () => {
      live = false;
    };
  }, [open, value]);

  const activeFilters: string[] = [
    ...(need.tools ? ["Tools"] : []),
    ...(need.vision ? ["Vision"] : []),
    ...(need.thinking ? ["Thinking"] : []),
    ...(strataOnly ? ["Strata-compatible"] : []),
    ...(device === "gpu" ? ["GPU mode"] : device === "ram" ? ["CPU only"] : []),
  ];
  const clearFilters = () => {
    setNeed({ tools: false, vision: false, thinking: false });
    setStrataOnly(false);
    setDevice("all");
    setCapOpen(false);
  };
  const selectedNativeContext =
    report?.rows.find((row) => {
      const wanted = (value ?? "").replace(/^ollama\//, "").split(/[\\/]/).pop()?.replace(/\.gguf$/i, "") ?? "";
      return row.name === wanted && row.nativeContext;
    })?.nativeContext ??
    report?.rows.find((row) => row.loaded && row.nativeContext)?.nativeContext ??
    modelNativeCap;
  const repoCapabilities = (repo: HubModelRepo): string[] => {
    const haystack = `${repo.id} ${repo.pipelineTag ?? ""} ${repo.library ?? ""} ${(repo.tags ?? []).join(" ")}`.toLowerCase();
    const caps: string[] = [];
    if (/tool|function.?call|agent/.test(haystack)) caps.push("Tools");
    if (/vision|image-text|multimodal|\bvl\b|image|video/.test(haystack)) caps.push("Vision");
    if (/thinking|reasoning|\bthink\b|qwq|\br1\b|reason/.test(haystack)) caps.push("Thinking");
    if (!caps.length) caps.push(repo.pipelineTag ? repo.pipelineTag.replace(/-/g, " ") : "Text");
    return caps;
  };
  const repoMatchesFilters = (repo: HubModelRepo) => {
    const haystack = `${repo.id} ${repo.pipelineTag ?? ""} ${repo.library ?? ""} ${(repo.tags ?? []).join(" ")}`.toLowerCase();
    if (need.tools && !/tool|function.?call|agent/.test(haystack)) return false;
    if (need.vision && !/vision|image-text|multimodal|\bvl\b|image|video/.test(haystack)) return false;
    if (need.thinking && !/thinking|reasoning|\bthink\b|qwq|\br1\b|reason/.test(haystack)) return false;
    if (strataOnly && !/qwen4|qwen-4/.test(repo.id.toLowerCase())) return false;
    return true;
  };

  const HUB_SORT_LABELS: Record<typeof hubSort, string> = {
    trending: "Trending",
    likes: "Most likes",
    downloads: "Most downloads",
    created: "Recently created",
    updated: "Recently updated",
    params: "Most parameters",
    "params-asc": "Least parameters",
  };
  const sortedHubRows = useMemo(() => {
    const list = [...(hub?.rows ?? [])].filter(repoMatchesFilters);
    const stamp = (value: string | undefined) => (value ? Date.parse(value) || 0 : 0);
    switch (hubSort) {
      case "likes": list.sort((a, b) => b.likes - a.likes); break;
      case "downloads": list.sort((a, b) => b.downloads - a.downloads); break;
      case "created": list.sort((a, b) => stamp(b.createdAt) - stamp(a.createdAt)); break;
      case "updated": list.sort((a, b) => stamp(b.lastModified) - stamp(a.lastModified)); break;
      case "params": list.sort((a, b) => (b.paramsB ?? 0) - (a.paramsB ?? 0)); break;
      case "params-asc": list.sort((a, b) => (a.paramsB ?? 0) - (b.paramsB ?? 0)); break;
      default: list.sort((a, b) => b.downloads + b.likes * 8 - (a.downloads + a.likes * 8)); break;
    }
    return list;
  }, [hub, hubSort, need, strataOnly]);

  // Keep enough filtered results visible: if <=10 match, fetch the next page
  // automatically (up to 300) instead of making the user click Load more.
  useEffect(() => {
    if (!hub || hubBusy || hubLimit >= 300 || hub.rows.length < hubLimit) return;
    if (sortedHubRows.length > 10) return;
    const timer = window.setTimeout(() => {
      const next = Math.min(300, hubLimit + 25);
      setHubLimit(next);
      void searchHub(query.trim(), next);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [hub, hubBusy, hubLimit, sortedHubRows.length, query, searchHub]);

  const openDetail = (repo: string) => {
    setDetailBusy(true);
    setDetail(null);
    void window.bridge
      .hubRepoDetail(repo)
      .then(setDetail)
      .catch((error: unknown) => setHubError(error instanceof Error ? error.message : String(error)))
      .finally(() => setDetailBusy(false));
  };

  const scan = useCallback(
    async (term = query) => {
      setScanning(true);
      try {
        const scanned = await window.bridge.getCookbook(term);
        setReport(scanned);
        setModelSpeeds(readModelSpeeds());
      } finally {
        setScanning(false);
      }
    },
    [query],
  );

  // Scanning is triggered by the click that opens the window, not by an effect,
  // so there is no state write during render.
  const openWindow = () => {
    setOpen(true);
    if (!hub) void searchHub("", 25);
    if (!report) void scan();
  };

  // Chat guard's Open Cookbook / any external request must work while the
  // modal is closed too.
  useEffect(() => {
    const onOpenRequest = () => openWindow();
    window.addEventListener("oss-ui-open-model-picker", onOpenRequest);
    return () => window.removeEventListener("oss-ui-open-model-picker", onOpenRequest);
  }, [openWindow]);

  // Probe the usual llama-server ports so the Serve tab can say what is up.
  const probeServers = useCallback(async () => {
    const ports = [8099, 8080];
    const found = await Promise.all(
      ports.map(async (port) => {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/v1/models`, {
            signal: AbortSignal.timeout(1500),
          });
          if (!response.ok) return { port, models: [] };
          const body = (await response.json()) as { data?: Array<{ id?: string }> };
          return { port, models: (body.data ?? []).map((entry) => entry.id ?? "").filter(Boolean) };
        } catch {
          return { port, models: [] };
        }
      }),
    );
    setServerProbe(found);
  }, []);

  const checkDependencies = useCallback(async () => {
    setDepBusy(true);
    try {
      setDepReport(await window.bridge.getDependencies());
    } finally {
      setDepBusy(false);
    }
  }, []);

  const rows = useMemo(() => {
    if (!report) return [];
    let filtered = report.rows
      .filter((row) => row.name.toLowerCase().includes(query.trim().toLowerCase()))
      .filter((row) => (device === "all" ? true : device === "gpu" ? row.mode === "gpu" : row.mode !== "gpu"))
      .filter(
        (row) =>
          (!need.tools || row.capabilities.includes("tools")) &&
          (!need.vision || row.capabilities.includes("vision")) &&
          (!need.thinking || row.capabilities.includes("thinking")),
      )
      .filter((row) => !strataOnly || /qwen4|qwen-4/i.test(row.name));
    if (mostUsed) {
      const used = filtered.filter((row) => (row.usage ?? 0) > 0);
      if (used.length > 0) filtered = used;
    }
    const pick = (row: CookbookRow): number | string => {
      switch (sort.key) {
        case "fit":
          return FIT_RANK[row.fit];
        case "name":
          return row.name.toLowerCase();
        case "mode":
          return row.mode;
        case "paramsB":
          return row.paramsB ?? 0;
        case "requiredGb":
          return row.requiredGb;
        case "context":
          return row.context ?? 0;
        case "tps":
          return row.tps ?? 0;
        case "score":
          return row.score ?? 0;
      }
    };
    if (mostUsed) {
      return [...filtered].sort((a, b) => {
        const usageOrder = (b.usage ?? 0) - (a.usage ?? 0);
        if (usageOrder !== 0) return usageOrder;
        const fitOrder = FIT_RANK[b.fit] - FIT_RANK[a.fit];
        if (fitOrder !== 0) return fitOrder;
        return (b.paramsB ?? 0) - (a.paramsB ?? 0);
      });
    }
    return [...filtered].sort((a, b) => {
      const av = pick(a);
      const bv = pick(b);
      const order = av < bv ? -1 : av > bv ? 1 : (b.paramsB ?? 0) - (a.paramsB ?? 0);
      return sort.asc ? order : -order;
    });
  }, [report, query, device, sort, need, mostUsed, strataOnly]);

  const head = (key: SortKey, label: string, title?: string) => (
    <button
      type="button"
      title={title}
      onClick={() => setSort((s) => ({ key, asc: s.key === key ? !s.asc : false }))}
      className="flex items-center gap-1 text-left text-[10px] font-semibold uppercase tracking-wide text-muted hover:text-ink-800"
    >
      {label}
      {sort.key === key ? <span className="text-accent">{sort.asc ? "▲" : "▼"}</span> : null}
    </button>
  );

  const selectedName = (value ?? "").replace(/^ollama\//, "");
  // Server models are matched by file name: a served GGUF's id is its full path,
  // while a pick may be the file name alone (or the other way round). Only the
  // file name is checked for an Ollama tag colon: a Windows path ("C:\models\...")
  // has a drive colon too, and a sharded file ends in "-00001-of-00002.gguf", not
  // a single extension.
  const fileName = (name: string) => name.split(/[\\/]/).pop() ?? name;
  const isServerModel = (name: string) => !fileName(name).includes(":");
  // Sharded GGUFs carry a long "-IQ3_XXS-00001-of-00002" tail. The chip keeps the
  // readable head and the exact name stays in the tooltip.
  const shortName = (name: string) => fileName(name).replace(/-\d{5}-of-\d{5}\.gguf$/i, ".gguf");
  // The handle may be a path to a GGUF while the probe reports only "x.gguf",
  // so compare on the file name.
  const selectedFile = fileName(selectedName);
  const selectedLoaded = loaded.find(
    (model) =>
      model.name === selectedName ||
      model.name === `${selectedName}:latest` ||
      (isServerModel(selectedName) && fileName(model.name) === selectedFile),
  );
  const strataSelected = Boolean(value?.startsWith("openai-compatible/"));
  const strataChecked = strataStatus !== null;
  const strataLoaded = strataSelected && strataStatus?.running === true;
  const apiSelected = isApiModelHandle(value);
  useEffect(() => {
    if (!apiSelected || !value) {
      setSelectedApiPricing(null);
      return;
    }
    let live = true;
    const load = () => {
      void window.bridge
        .getApiModelPricing(value)
        .then((pricing) => {
          if (live) setSelectedApiPricing(pricing);
        })
        .catch(() => undefined);
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [apiSelected, value]);
  useEffect(() => {
    if (!pricingPopover) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && pricingPopoverRef.current?.contains(event.target)) return;
      setPricingPopover(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPricingPopover(null);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [pricingPopover]);
  useEffect(
    () => () => {
      if (pricingCloseTimer.current !== null) window.clearTimeout(pricingCloseTimer.current);
    },
    [],
  );
  const cancelPricingClose = () => {
    if (pricingCloseTimer.current !== null) {
      window.clearTimeout(pricingCloseTimer.current);
      pricingCloseTimer.current = null;
    }
  };
  const schedulePricingClose = () => {
    cancelPricingClose();
    pricingCloseTimer.current = window.setTimeout(() => {
      pricingCloseTimer.current = null;
      setPricingPopover(null);
    }, 180);
  };
  const openPricingPopoverAt = (element: HTMLElement) => {
    cancelPricingClose();
    const rect = element.getBoundingClientRect();
    const width = 380;
    setPricingPopover({
      left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
      top: Math.min(rect.bottom + 8, Math.max(12, window.innerHeight - 270)),
    });
  };
  const loadedNow = apiSelected
    ? true
    : strataSelected
      ? Boolean(strataStatus?.running)
      : Boolean(selectedLoaded);
  // A model being pulled into memory: loading is not instant (11s warm on this
  // machine), and without this the chip just sat on "cold" while nothing happened.
  const [loadingModel, setLoadingModel] = useState<string | null>(null);
  const [loadHintDone, setLoadHintDone] = useState(() => {
    try {
      return window.localStorage.getItem(LOAD_HINT_KEY) === "1";
    } catch {
      return false;
    }
  });
  const markLoadHintDone = useCallback(() => {
    setLoadHintDone(true);
    try {
      window.localStorage.setItem(LOAD_HINT_KEY, "1");
    } catch {
      // storage unavailable; session flag still hides it
    }
  }, []);

  /** Pick a model and pull it into memory, so the chip turns from cold to loaded. */
  const choose = (handle: string) => {
    onChange(handle);
    // A llama-server model is already resident; only Ollama loads on demand.
    if (!handle.startsWith("ollama/")) return;
    setLoadingModel(handle);
    const name = handle.replace(/^ollama\//, "");
    const notice = startNotice(`Loading ${name}...`, "Warming it in Ollama");
    void window.bridge
      .warmModel(handle)
      .then((result) => {
        notice.finish(
          result.ok ? `${result.model} loaded` : `Could not load ${result.model}`,
          result.ok ? "done" : "error",
        );
        return refreshLoaded();
      })
      // A rejected warm would otherwise leave the toast saying "Loading" forever.
      .catch((error: unknown) => {
        notice.finish(
          "Could not load model",
          "error",
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => setLoadingModel(null));
  };

  const selectCookbookRow = async (row: CookbookRow) => {
    if (localEngine === "strata") {
      if (!/qwen4|qwen-4/i.test(row.name)) {
        setStrataMessage("Strata only lists Qwen4-family models here; switch Engine to llama.cpp or use STRATA-COMPATIBLE filter.");
        return;
      }
      setStrataBusy(true);
      const notice = startNotice("Starting Strata...", "Loading the Qwen4 preset on :8091");
      try {
        const result = await window.bridge.connectStrata();
        if (result.ok && result.handle) {
          notice.finish("Strata ready - Qwen4 loaded", "done", result.model ?? result.handle);
          choose(result.handle);
          setOpen(false);
        } else {
          const message = result.error ?? "Strata is not available.";
          setStrataMessage(message);
          notice.finish("Could not start Strata", "error", message);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setStrataMessage(message);
        notice.finish("Could not start Strata", "error", message);
      } finally {
        setStrataBusy(false);
      }
      return;
    }
    choose(row.source === "server" ? row.name.replace(/\.gguf$/i, "") : `ollama/${row.name}`);
    setOpen(false);
  };

  const apiModels = useMemo(
    () => models.filter((model) => isApiModelHandle(model.handle)),
    [models],
  );
  const apiProviders = useMemo(
    () =>
      [...new Set(apiModels.map((model) => model.handle.slice(0, model.handle.indexOf("/"))))]
        .filter(Boolean)
        .sort(),
    [apiModels],
  );
  const apiInfoByHandle = useMemo(() => {
    const map = new Map<string, ApiModelInfo>();
    for (const info of apiCatalog) map.set(`openrouter/${info.id}`, info);
    return map;
  }, [apiCatalog]);
  const filteredApiModels = useMemo(() => {
    const needle = apiQuery.trim().toLowerCase();
    const parsedMin = apiPriceMin.trim() === "" ? null : Number(apiPriceMin);
    const parsedMax = apiPriceMax.trim() === "" ? null : Number(apiPriceMax);
    const minPrice = parsedMin !== null && Number.isFinite(parsedMin) ? Math.max(0, parsedMin) : null;
    const maxPrice = parsedMax !== null && Number.isFinite(parsedMax) ? Math.max(0, parsedMax) : null;
    const result = apiModels.filter((model) => {
      const provider = model.handle.slice(0, model.handle.indexOf("/"));
      if (apiProvider !== "all" && provider !== apiProvider) return false;
      const info = apiInfoByHandle.get(model.handle);
      if (minPrice !== null || maxPrice !== null) {
        if (!info) return false;
        const price = Math.max(info.inputPricePerMillion ?? 0, info.outputPricePerMillion ?? 0);
        if (minPrice !== null && price < minPrice) return false;
        if (maxPrice !== null && price > maxPrice) return false;
      }
      if (apiCaps.tools && !info?.supportsTools) return false;
      if (apiCaps.vision && !info?.supportsVision) return false;
      if (apiCaps.thinking && !info?.supportsReasoning) return false;
      if (apiCaps.structuredOutputs && !info?.supportsStructuredOutputs) return false;
      if (apiCaps.parallelToolCalls && !info?.supportsParallelToolCalls) return false;
      if (apiCaps.openWeight && !info?.isOpenWeight) return false;
      if (!needle) return true;
      return `${model.label} ${model.handle} ${info?.description ?? ""}`.toLowerCase().includes(needle);
    });
    if (apiMostUsed) {
      result.sort((a, b) => {
        const usageDiff = (apiInfoByHandle.get(b.handle)?.usage ?? 0) - (apiInfoByHandle.get(a.handle)?.usage ?? 0);
        if (usageDiff !== 0) return usageDiff;
        return (a.label || a.handle).localeCompare(b.label || b.handle);
      });
    }
    return result;
  }, [apiModels, apiProvider, apiQuery, apiCaps, apiInfoByHandle, apiMostUsed, apiPriceMin, apiPriceMax]);
  useEffect(() => {
    if (!open || sourceMode !== "api") return;
    if (apiDetailHandle && apiModels.some((model) => model.handle === apiDetailHandle)) return;
    const current = apiModels.find((model) => model.handle === value);
    const match = filteredApiModels.some((model) => model.handle === current?.handle) ? current : null;
    setApiDetailHandle(match?.handle ?? filteredApiModels[0]?.handle ?? null);
  }, [open, sourceMode, filteredApiModels, apiDetailHandle, value, apiModels]);
  const apiCapabilityCount = Object.values(apiCaps).filter(Boolean).length;
  const clearApiFilters = () => {
    setApiCaps({
      tools: false,
      vision: false,
      thinking: false,
      structuredOutputs: false,
      parallelToolCalls: false,
      openWeight: false,
    });
    setApiProvider("all");
    setApiQuery("");
    setApiPriceMin("");
    setApiPriceMax("");
    setApiCapOpen(false);
  };
  const apiDetailModel = apiDetailHandle
    ? apiModels.find((model) => model.handle === apiDetailHandle) ?? null
    : null;
  const apiDetailInfo = apiDetailModel ? apiInfoByHandle.get(apiDetailModel.handle) : undefined;
  const detailHandle = apiDetailModel?.handle ?? null;
  useEffect(() => {
    if (!open || sourceMode !== "api" || !detailHandle) {
      setApiDetailPricing(null);
      return;
    }
    let live = true;
    const load = () => {
      void window.bridge
        .getApiModelPricing(detailHandle)
        .then((pricing) => {
          if (live) setApiDetailPricing(pricing);
        })
        .catch(() => undefined);
    };
    setApiDetailPricing(null);
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [open, sourceMode, detailHandle]);
  const chooseApiModel = (handle: string) => {
    onChange(handle);
    setOpen(false);
  };
  const pricePerMillion = (value: number | null | undefined): string => {
    if (value === null || value === undefined) return "-";
    return `$${value < 1 ? value.toFixed(4) : value.toFixed(2)}/M`;
  };
  const apiCostTier = (info?: ApiModelInfo) => {
    const input = info?.inputPricePerMillion ?? null;
    const output = info?.outputPricePerMillion ?? null;
    if (input === null && output === null) {
      return { label: "Price N/A", className: "border-border bg-surface-secondary text-muted" };
    }
    const total = (input ?? 0) + (output ?? 0);
    if (total === 0) return { label: "Free", className: "border-success/40 bg-success/10 text-success" };
    if (total <= 1) return { label: "Low cost", className: "border-success/40 bg-success/10 text-success" };
    if (total <= 5) return { label: "Moderate", className: "border-warning/40 bg-warning/10 text-warning" };
    if (total <= 20) return { label: "High", className: "border-error/40 bg-error/10 text-error" };
    return { label: "Very high", className: "border-error/60 bg-error/15 text-error" };
  };
  const providerLabel = (id: string) =>
    providerSummaries?.find((provider) => provider.id === id)?.name ??
    id
      .split("-")
      .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : part))
      .join(" ");
  const loading = loadingModel !== null;
  const strataLoading = Boolean(strataSelected && (strataStatus?.loading || preloading?.active));
  const chipLoading = loading || strataLoading;
  const ollamaDep = depReport?.items.find((item) => item.name === "Ollama");
  const llamaDep = depReport?.items.find((item) => item.name === "llama-server");
  const noLocalRuntime = Boolean(depReport && ollamaDep && !ollamaDep.ok && llamaDep && !llamaDep.ok);

  /** Load the selected model/engine into memory from the chip check button. */
  const load = useCallback(
    async (handle: string) => {
      if (loadingModel !== null) return;
      setLoadingModel(handle);
      try {
        if (handle.startsWith("openai-compatible/")) {
          const notice = startNotice("Starting Strata...", "Stopping llama.cpp and loading the Qwen4 preset on :8091");
          const result = await window.bridge.switchLocalEngine({ engine: "strata" });
          if (result.ok && result.handle) {
            void useAppStore.getState().refreshModels(true);
            onChange(result.handle);
            markLoadHintDone();
            const status = await window.bridge.getStrataStatus();
            setStrataStatus({ running: Boolean(status.running), models: status.models ?? [] });
            notice.finish("Strata ready", "done", result.model ?? result.handle);
          } else {
            notice.finish("Could not start Strata", "error", result.error);
          }
          return;
        }
        const name = handle.replace(/^ollama\//, "").split(/[\\/]/).pop() ?? handle;
        const notice = startNotice(`Loading ${name}...`, "Pulling the weights into memory");
        const result = handle.startsWith("ollama/")
          ? await window.bridge.warmModel(handle).then((entry) => ({ ok: entry.ok, model: entry.model, detail: entry.detail, cancelled: entry.cancelled }))
          : await window.bridge.loadModel(handle, windowLimit);
        if (result.ok) {
          notice.finish(`${result.model} loaded`, "done");
          markLoadHintDone();
          onChange(result.model);
        } else if (result.cancelled) {
          notice.finish("Load paused", "warning", result.detail);
        } else {
          notice.finish(`Could not load ${result.model}`, "error", result.detail);
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        startNotice("Could not load model", detail).finish("Could not load model", "error", detail);
      } finally {
        await refreshLoaded();
        void useAppStore.getState().refreshModels(true);
        setLoadingModel(null);
      }
    },
    [loadingModel, markLoadHintDone, onChange, refreshLoaded, startNotice, windowLimit],
  );

  return (
    <>
      <AgentStatusIcon running={Boolean(running)} loaded={loadedNow} />
      <span
        data-tour="model-picker"
        className={`chip group min-w-0 max-w-[22rem] ${className ?? ""}`}
        aria-label={
          loading
            ? "Loading into memory. Ollama reports no percentage, so the bar cannot show one."
            : strataLoading
              ? preloading?.message ?? "Loading Strata model on :8091..."
              : apiSelected
              ? "API model - runs in the cloud; no local model needs the GPU."
              : strataSelected
                ? !strataChecked
                  ? "Checking the Strata engine on :8091..."
                  : strataLoaded
                    ? `Loaded by Strata on :8091 (${strataStatus?.models[0] ?? "model"}).`
                    : "Strata engine is not answering on :8091. Open Cookbook to start it."
                : selectedLoaded
                  ? `Loaded: ${selectedLoaded.sizeGb.toFixed(1)} GB, ${selectedLoaded.vramGb.toFixed(1)} GB on GPU.`
                  : value
                    ? "Not loaded in memory right now."
                    : "Click here to select model in the Cookbook."
        }
      >
        <button
          type="button"
          onClick={openWindow}
          className="group relative flex min-w-0 items-center gap-1.5"
        >
          {/* While loading, a bar crosses the width of the chip under the text. */}
          {chipLoading ? (
            <span className="absolute inset-x-0 bottom-0 h-[2px] overflow-hidden rounded bg-surface-tertiary">
              <span className="block h-full w-1/3 animate-[loadingbar_1.1s_ease-in-out_infinite] rounded bg-accent" />
            </span>
          ) : null}
          {/* No status dot: an unloaded model shows nothing; a loaded model
              shows a clean unload X (Strata stops the engine first). */}
          {strataSelected && strataLoaded ? (
            <button
              type="button"
              aria-label="Unload Strata model"
              title="Stop Strata and unload the model on :8091"
              disabled={loading || strataUnloading}
              className="relative inline-flex h-3 w-3 shrink-0 items-center justify-center text-[10px] font-bold leading-none text-muted hover:text-error disabled:opacity-40"
              onClick={(event) => {
                event.stopPropagation();
                setStrataUnloading(true);
                const started = Date.now();
                const notice = startNotice("Stopping Strata and unloading the model...", "Saving conversation cache and closing :8091");
                const tick = window.setInterval(() => {
                  notice.update(0, `Stopping Strata... ${Math.round((Date.now() - started) / 1000)}s`);
                }, 1000);
                void window.bridge
                  .unloadStrata()
                  .then(async (result) => {
                    window.clearInterval(tick);
                    notice.finish(
                      result.ok ? "Strata stopped - model unloaded" : "Could not stop Strata",
                      result.ok ? "done" : "error",
                      result.error,
                    );
                    const status = await window.bridge.getStrataStatus().catch(() => null);
                    if (status) setStrataStatus({ running: Boolean(status.running), models: status.models ?? [] });
                    void useAppStore.getState().refreshModels(true);
                    await refreshLoaded();
                  })
                  .catch((error: unknown) => {
                    window.clearInterval(tick);
                    notice.finish(
                      "Could not stop Strata",
                      "error",
                      error instanceof Error ? error.message : String(error),
                    );
                  })
                  .finally(() => setStrataUnloading(false));
              }}
            >
              {strataUnloading ? <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted" /> : "\u2715"}
            </button>
          ) : strataSelected && value ? (
            <button
              type="button"
              aria-label="Load Strata model"
              title={
                strataLoading
                  ? preloading?.message ?? "Loading Strata model on :8091..."
                  : "Start Strata and load the selected model on :8091"
              }
              disabled={loading || strataUnloading || strataLoading}
              className="relative inline-flex h-3 w-3 shrink-0 items-center justify-center text-[10px] font-bold leading-none text-muted hover:text-ink-900 disabled:opacity-40"
              onClick={(event) => {
                event.stopPropagation();
                void load(value);
              }}
            >
              {!loading && !strataLoading && !loadHintDone ? <LoadHint /> : null}
              {"\u2713"}
            </button>
          ) : !strataSelected && selectedLoaded ? (
            <button
              type="button"
              aria-label="Unload model"
              title="Unload from memory now instead of waiting out the keep-alive"
              className="relative inline-flex h-3 w-3 shrink-0 items-center justify-center text-[10px] font-bold leading-none text-muted hover:text-error"
              onClick={(event) => {
                event.stopPropagation();
                const name = value ?? "";
                const notice = startNotice(`Unloading ${name.split(/[\\/]/).pop() ?? name}...`);
                void window.bridge
                  .unloadModel(name)
                  .then((result) => {
                    notice.finish(
                      result.ok ? `${result.model} unloaded` : `Could not unload ${result.model}`,
                      result.ok ? "done" : "error",
                    );
                    void useAppStore.getState().refreshModels(true);
                    return refreshLoaded();
                  })
                  .catch((error: unknown) => {
                    notice.finish(
                      "Could not unload model",
                      "error",
                      error instanceof Error ? error.message : String(error),
                    );
                  });
              }}
            >
              {"\u2715"}
            </button>
          ) : value && !apiSelected ? (
            <button
              type="button"
              aria-label="Load model"
              title="Load into memory"
              disabled={loading}
              className="relative inline-flex h-3 w-3 shrink-0 items-center justify-center text-[10px] font-bold leading-none text-muted hover:text-ink-900 disabled:opacity-40"
              onClick={(event) => {
                event.stopPropagation();
                void load(value);
              }}
            >
              {!loading && !loadHintDone ? <LoadHint /> : null}
              {"\u2713"}
            </button>
          ) : null}
          {/* The loaded name is exact (tag included); the cold one is just the handle. */}
          <span className="truncate">
            {selectedLoaded?.name || value
              ? shortName((selectedLoaded?.name ?? value ?? "").replace(/^ollama\//, ""))
              : "Click here to select model"}
          </span>
          <span className="shrink-0 text-[9px] uppercase text-muted">
            {loading
              ? "loading…"
              : strataSelected
                ? !strataChecked
                  ? "checking"
                  : strataLoaded
                    ? "strata"
                    : "strata down"
                : apiSelected
                  ? "api"
                  : selectedLoaded
                    ? isServerModel(selectedLoaded.name)
                      ? "served"
                      : `loaded ${selectedLoaded.vramGb.toFixed(1)}/${selectedLoaded.sizeGb.toFixed(1)} GB gpu`
                    : value
                      ? "cold"
                      : ""}
          </span>
          {apiSelected && selectedApiPricing ? (
            <span
              role="button"
              tabIndex={0}
              aria-haspopup="dialog"
              aria-expanded={Boolean(pricingPopover)}
              aria-label="Open time-of-day pricing details"
              onMouseEnter={(event) => openPricingPopoverAt(event.currentTarget)}
              onMouseLeave={schedulePricingClose}
              onFocus={(event) => openPricingPopoverAt(event.currentTarget)}
              onBlur={schedulePricingClose}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                openPricingPopoverAt(event.currentTarget);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.click();
                }
              }}
              className={`shrink-0 cursor-pointer rounded-full border px-1.5 py-[1px] text-[8px] font-semibold uppercase tracking-wide ${
                selectedApiPricing.demand === "peak"
                  ? "border-error/40 bg-error/10 text-error"
                  : selectedApiPricing.demand === "low"
                    ? "border-success/40 bg-success/10 text-success"
                    : "border-border bg-surface-secondary text-muted"
              }`}
            >
              {selectedApiPricing.demand === "peak"
                ? "Peak demand"
                : selectedApiPricing.demand === "low"
                  ? "Low demand"
                  : "Standard price"}
            </span>
          ) : null}
        </button>
      </span>
      {apiSelected && selectedApiPricing && pricingPopover ? (
        <div
          ref={pricingPopoverRef}
          role="dialog"
          aria-label="Time-of-day API pricing"
          className="fixed z-[170] w-[min(92vw,380px)] rounded-2xl border border-border bg-surface p-4 text-left shadow-2xl outline-none"
          style={{ left: pricingPopover.left, top: pricingPopover.top }}
          onMouseEnter={cancelPricingClose}
          onMouseLeave={schedulePricingClose}
        >
          <div className="flex items-start justify-between gap-2">
            <span
              className={`text-[10px] font-semibold uppercase tracking-[0.18em] ${
                selectedApiPricing.demand === "peak"
                  ? "text-error"
                  : selectedApiPricing.demand === "low"
                    ? "text-success"
                    : "text-accent"
              }`}
            >
              {selectedApiPricing.demand === "peak"
                ? "Peak demand pricing"
                : selectedApiPricing.demand === "low"
                  ? "Low demand pricing"
                  : "Standard pricing"}
            </span>
            <button
              type="button"
              className="text-xs text-muted hover:text-ink-800"
              onClick={() => setPricingPopover(null)}
            >
              Close
            </button>
          </div>
          <h2 className="mt-2 text-base font-semibold text-ink-900">Time-of-day API pricing</h2>
          <div className="mt-2 grid gap-1.5 rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-1.5 text-[11px] text-ink-800">
            <div className="flex items-baseline justify-between gap-3">
              <span>Current lowest endpoint</span>
              <span className="font-mono font-semibold">
                {pricePerMillion(selectedApiPricing.currentInputPerMillion)} in /{" "}
                {pricePerMillion(selectedApiPricing.currentOutputPerMillion)} out
              </span>
            </div>
            {selectedApiPricing.hasTimeOverrides ? (
              <div className="flex items-baseline justify-between gap-3">
                <span>Lowest available</span>
                <span className="font-mono font-semibold">
                  {pricePerMillion(selectedApiPricing.lowestInputPerMillion)} in /{" "}
                  {pricePerMillion(selectedApiPricing.lowestOutputPerMillion)} out
                </span>
              </div>
            ) : null}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            {selectedApiPricing.demand === "peak"
              ? "You are currently in a higher-priced window. Waiting for the next off-peak window can lower the cost of this model."
              : selectedApiPricing.demand === "low"
                ? "You are currently paying the lowest available endpoint rate for this model."
                : "OpenRouter lists no UTC time-of-day price overrides for this model's endpoints."}
          </p>
          <p className="mt-1.5 text-[10px] leading-relaxed text-muted">
            Demand windows come from OpenRouter endpoint UTC override schedules. Peaks and discounts vary by provider;
            this reflects the lowest currently available endpoint price.
          </p>
        </div>
      ) : null}

      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6 backdrop-blur-[17px]"
          onMouseDown={(event) => {
            // Only a press that starts and ends on the backdrop closes; a drag
            // that began inside the dialog (selecting text) must not.
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-label="Model cookbook"
            className="ui-view-fade flex h-full max-h-[85vh] w-full max-w-[112rem] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-2xl"
          >
            <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
              <span className="text-sm font-semibold text-accent">Cookbook</span>
              <div className="flex items-center gap-0.5 rounded-full border border-border bg-surface-secondary p-0.5 text-[10px]">
                <button
                  type="button"
                  data-tour="cookbook-local-toggle"
                  onClick={() => setSourceMode("local")}
                  className={`rounded-full px-2 py-0.5 ${sourceMode === "local" ? "bg-accent text-brand-content" : "text-muted hover:text-ink-800"}`}
                >
                  Local
                </button>
                <button
                  type="button"
                  data-tour="cookbook-api-toggle"
                  onClick={() => setSourceMode("api")}
                  className={`rounded-full px-2 py-0.5 ${sourceMode === "api" ? "bg-accent text-brand-content" : "text-muted hover:text-ink-800"}`}
                  title="Models from connected API providers (OpenRouter, OpenAI, etc.)"
                >
                  API {apiModels.length > 0 ? `(${apiModels.length})` : ""}
                </button>
              </div>
              {sourceMode === "local" ? (
              <label
                className="ml-4 flex items-center gap-1.5 text-[11px] text-muted"
                title="Context window llama-server is asked to serve. Caps by available VRAM, so a value too big for the card is lowered, not refused. Blank uses the automatic fit."
              >
                <span>Context</span>
                <input
                  key={windowLimit ?? "auto"}
                  type="number"
                  inputMode="numeric"
                  min={2048}
                  step={1024}
                  placeholder={autoWindow ? String(autoWindow) : "auto"}
                  defaultValue={effectiveContextLimit ? String(effectiveContextLimit) : ""}
                  onBlur={(event) => {
                    const parsed = Number.parseInt(event.target.value, 10);
                    const next = Number.isFinite(parsed) && parsed > 0 ? parsed : null;
                    if (next !== windowLimit) void saveSettings({ contextWindowLimit: next });
                  }}
                  className="w-20 rounded border border-border bg-surface-secondary px-1.5 py-0.5 text-right font-mono text-[11px] text-ink-800 outline-none focus:border-accent"
                />
                <span
                  className="text-[10px] text-muted-light"
                  title={
                    backendWindow
                      ? `Backend conversation window ${backendWindow.toLocaleString()} tokens${backendReserve ? ` minus ${backendReserve.toLocaleString()} reserved for output` : ""}.`
                      : "Applies the next time the model is loaded."
                  }
                >
                  tok prompt budget{backendWindow ? ` (${formatContextTokens(backendWindow)} window${backendReserve ? ` - ${formatContextTokens(backendReserve)} output` : ""})` : ", applies on next load"}
                </span>
                {selectedNativeContext ? (
                  <span
                    className={`text-[10px] ${backendWindow && backendWindow > selectedNativeContext ? "text-warning" : "text-muted-light"}`}
                    title="Dynamic from this model's architecture metadata. Going above it uses experimental scaling and may reduce answer reliability."
                  >
                    {backendWindow && backendWindow > selectedNativeContext
                      ? `above native ${formatContextTokens(selectedNativeContext)} - experimental, less reliable`
                      : `native max ${formatContextTokens(selectedNativeContext)}`}
                  </span>
                ) : null}
              </label>
              ) : null}
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  openSettings("providers");
                }}
                className="chip h-7"
                title="Connect an API provider or local model server (Settings > Providers)"
              >
                Providers
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close"
                className="ml-auto rounded px-2 py-0.5 text-muted hover:bg-surface-tertiary hover:text-ink-800"
              >
                ✓
              </button>
            </header>
            {sourceMode === "api" ? (
              <div className="flex min-h-0 flex-1 overflow-hidden">
                <div className="flex min-h-0 w-1/2 flex-col border-r border-border">
                  <div className="shrink-0 border-b border-border p-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-ink-900">API models</h2>
                      <span className="text-[10px] tabular-nums text-muted">
                        {filteredApiModels.length} of {apiModels.length}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <select
                        aria-label="Filter API provider"
                        value={apiProvider}
                        onChange={(event) => setApiProvider(event.target.value)}
                        className="field h-7 py-0 text-xs"
                      >
                        <option value="all">All providers ({apiModels.length})</option>
                        {apiProviders.map((provider) => (
                          <option key={provider} value={provider}>
                            {providerLabel(provider)} ({apiModels.filter((model) => model.handle.startsWith(`${provider}/`)).length})
                          </option>
                        ))}
                      </select>
                      <input
                        value={apiQuery}
                        onChange={(event) => setApiQuery(event.target.value)}
                        placeholder="Search API models..."
                        spellCheck={false}
                        className="field h-7 min-w-[130px] flex-1 py-0 text-xs"
                      />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <div className="relative">
                        <button
                          type="button"
                          aria-haspopup="menu"
                          aria-expanded={apiCapOpen}
                          onClick={() => setApiCapOpen((current) => !current)}
                          className={`chip h-6 px-2 text-[10px] ${apiCapabilityCount > 0 ? "bg-accent text-brand-content" : ""}`}
                        >
                          Capabilities{apiCapabilityCount > 0 ? ` (${apiCapabilityCount})` : ""} &#9662;
                        </button>
                        {apiCapOpen ? (
                          <>
                            <button
                              type="button"
                              aria-label="Close capabilities menu"
                              className="fixed inset-0 z-20 cursor-default"
                              onClick={() => setApiCapOpen(false)}
                            />
                            <div
                              role="menu"
                              className="absolute left-0 top-full z-30 mt-1 w-56 rounded-lg border border-border bg-surface p-1.5 text-[11px] shadow-elevated"
                            >
                              {API_CAPABILITY_OPTIONS.map(([key, label]) => (
                                <label
                                  key={key}
                                  className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-surface-tertiary"
                                >
                                  <input
                                    type="checkbox"
                                    checked={apiCaps[key]}
                                    onChange={() =>
                                      setApiCaps((current) => ({ ...current, [key]: !current[key] }))
                                    }
                                    className="accent-[var(--color-accent)]"
                                  />
                                  <span className="text-ink-800">{label}</span>
                                </label>
                              ))}
                            </div>
                          </>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        aria-pressed={apiMostUsed}
                        onClick={toggleApiMostUsed}
                        title="Show most-used models first (remembered across restarts)"
                        className={`chip h-6 px-2 text-[10px] uppercase ${apiMostUsed ? "bg-accent text-brand-content" : ""}`}
                      >
                        Most used
                      </button>
                      <label
                        className="ml-auto flex items-center gap-1 text-[10px] text-muted"
                        title="Filter by the higher of input/output price per million tokens (USD)."
                      >
                        <span>Price $/M</span>
                        <input
                          type="number"
                          min={0}
                          step="0.1"
                          value={apiPriceMin}
                          onChange={(event) => setApiPriceMin(event.target.value)}
                          placeholder="min"
                          aria-label="Minimum price per million tokens"
                          className="field h-6 w-14 px-1.5 py-0 text-right font-mono text-[10px]"
                        />
                        <span>-</span>
                        <input
                          type="number"
                          min={0}
                          step="0.1"
                          value={apiPriceMax}
                          onChange={(event) => setApiPriceMax(event.target.value)}
                          placeholder="max"
                          aria-label="Maximum price per million tokens"
                          className="field h-6 w-14 px-1.5 py-0 text-right font-mono text-[10px]"
                        />
                      </label>
                      {apiCapabilityCount > 0 ||
                      apiProvider !== "all" ||
                      apiQuery.trim() ||
                      apiPriceMin.trim() ||
                      apiPriceMax.trim() ? (
                        <button type="button" className="chip h-6 px-2 text-[10px]" onClick={clearApiFilters}>
                          Clear filters
                        </button>
                      ) : null}
                    </div>
                    {apiCatalogLoading ? (
                      <p className="mt-2 text-[10px] text-muted">Loading OpenRouter model metadata...</p>
                    ) : null}
                  </div>
                  <div className="min-h-0 flex-1 overflow-y-auto p-2">
                    {apiModels.length === 0 ? (
                      <div className="rounded-lg border border-border bg-surface-secondary p-3 text-xs text-muted">
                        <p>No API models found. Connect a provider API key first.</p>
                        <button
                          type="button"
                          className="chip mt-2"
                          onClick={() => {
                            setOpen(false);
                            openSettings("providers");
                          }}
                        >
                          Open Providers
                        </button>
                      </div>
                    ) : filteredApiModels.length === 0 ? (
                      <p className="p-3 text-xs text-muted">No API models match these filters.</p>
                    ) : (
                      <div className="grid gap-0.5">
                        {filteredApiModels.map((model) => {
                          const info = apiInfoByHandle.get(model.handle);
                          const selected = model.handle === apiDetailHandle;
                          const current = model.handle === value;
                          const cost = apiCostTier(info);
                          const priceLine =
                            info && (info.inputPricePerMillion !== null || info.outputPricePerMillion !== null)
                              ? `In ${pricePerMillion(info.inputPricePerMillion)} - Out ${pricePerMillion(info.outputPricePerMillion)}`
                              : "Price N/A";
                          return (
                            <button
                              key={model.handle}
                              type="button"
                              onClick={() => setApiDetailHandle(model.handle)}
                              onDoubleClick={() => chooseApiModel(model.handle)}
                              className={`flex items-center justify-between gap-3 rounded-lg border px-2.5 py-1.5 text-left transition-colors ${
                                selected
                                  ? "border-accent/50 bg-accent/10"
                                  : "border-transparent hover:border-border hover:bg-surface-secondary"
                              }`}
                            >
                              <span className="min-w-0 flex-1">
                                <span className="flex min-w-0 items-baseline gap-1.5">
                                  <span className="truncate text-[13px] font-semibold text-ink-800">
                                    {model.label || model.handle}
                                  </span>
                                  {current ? (
                                    <span className="shrink-0 rounded bg-accent/15 px-1 py-[1px] text-[9px] uppercase text-accent">current</span>
                                  ) : null}
                                  {info && (info.usage ?? 0) > 0 ? (
                                    <span
                                      className="shrink-0 rounded-full border border-warning/50 bg-warning/15 px-1.5 py-[1px] text-[9px] font-semibold tabular-nums text-warning"
                                      title="Times this model appears in local conversation history"
                                    >
                                      {info.usage}x used
                                    </span>
                                  ) : null}
                                  <span className="truncate font-mono text-[10px] text-muted" title={model.handle}>{model.handle}</span>
                                </span>
                                <span className="mt-0.5 flex flex-wrap items-center gap-1">
                                  {info?.supportsTools ? <span className="rounded bg-accent/15 px-1 py-[1px] text-[9px] uppercase text-accent">tools</span> : info ? <span className="rounded bg-surface-tertiary px-1 py-[1px] text-[9px] uppercase text-error">no tools</span> : null}
                                  {info?.supportsVision ? <span className="rounded bg-surface-tertiary px-1 py-[1px] text-[9px] uppercase text-muted">vision</span> : null}
                                  {info?.supportsReasoning ? <span className="rounded bg-surface-tertiary px-1 py-[1px] text-[9px] uppercase text-muted">thinking</span> : null}
                                  {info?.supportsStructuredOutputs ? <span className="rounded bg-surface-tertiary px-1 py-[1px] text-[9px] uppercase text-muted">structured</span> : null}
                                  {info?.supportsParallelToolCalls ? <span className="rounded bg-surface-tertiary px-1 py-[1px] text-[9px] uppercase text-muted">parallel</span> : null}
                                  {info?.isOpenWeight ? <span className="rounded bg-surface-tertiary px-1 py-[1px] text-[9px] uppercase text-muted">open weights</span> : null}
                                </span>
                              </span>
                              <span className="flex shrink-0 flex-col items-end gap-0.5">
                                <span
                                  className={`flex items-center gap-1 rounded border px-1.5 py-0.5 ${cost.className}`}
                                  title="OpenRouter list price per million tokens. Lower is cheaper; high tiers can cost dollars per request."
                                >
                                  <span className="whitespace-nowrap font-mono text-[11px] font-semibold">{priceLine}</span>
                                  <span className="text-[9px] font-bold uppercase">{cost.label}</span>
                                </span>
                                <span className="rounded-full border border-border bg-surface-secondary px-2 py-[1px] text-[10px] font-medium text-ink-700">
                                  Context {info?.contextLength ? formatContextTokens(info.contextLength) : "unknown"}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <p className="shrink-0 border-t border-border px-3 py-2 text-[10px] leading-relaxed text-muted">
                    Click a model to inspect it; double-click or use the button to switch. Switching unloads local models
                    and stops Strata/llama.cpp to free the GPU.
                  </p>
                </div>
                <div className="min-h-0 w-1/2 overflow-y-auto p-4">
                  {apiDetailModel ? (
                    <div className="grid gap-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h2 className="break-words text-base font-semibold text-ink-900">
                            {apiDetailModel.label || apiDetailModel.handle}
                          </h2>
                          <p className="mt-0.5 break-all font-mono text-[11px] text-muted">{apiDetailModel.handle}</p>
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            <span className="rounded-full border border-border bg-surface-secondary px-2 py-0.5 text-[9px] uppercase tracking-wide text-muted">
                              {providerLabel(apiDetailModel.handle.slice(0, apiDetailModel.handle.indexOf("/")))}
                            </span>
                            {value === apiDetailModel.handle ? (
                              <span className="rounded-full bg-accent/15 px-2 py-0.5 text-[9px] uppercase text-accent">current model</span>
                            ) : null}
                            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${apiCostTier(apiDetailInfo).className}`}>
                              {apiCostTier(apiDetailInfo).label}
                            </span>
                            {apiDetailInfo && (apiDetailInfo.usage ?? 0) > 0 ? (
                              <span className="rounded-full border border-warning/50 bg-warning/15 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-warning">
                                {apiDetailInfo.usage}x used
                              </span>
                            ) : null}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="chip h-8 shrink-0 bg-accent px-3 text-brand-content"
                          onClick={() => chooseApiModel(apiDetailModel.handle)}
                        >
                          {value === apiDetailModel.handle ? "Use model" : "Use this model"}
                        </button>
                      </div>
                      {apiDetailInfo?.description ? (
                        <p className="text-xs leading-relaxed text-ink-700">{apiDetailInfo.description}</p>
                      ) : (
                        <p className="rounded-lg border border-border bg-surface-secondary p-3 text-xs leading-relaxed text-muted">
                          Detailed model metadata is available for OpenRouter models. This provider exposes only the
                          model handle; switching will unload local models and call this API model directly.
                        </p>
                      )}
                      {apiDetailInfo ? (
                        <>
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                            <div className="rounded-lg border border-border bg-surface-secondary p-2">
                              <div className="text-[9px] uppercase tracking-wide text-muted">Context</div>
                              <div className="mt-0.5 font-mono text-sm text-ink-900">
                                {apiDetailInfo.contextLength ? formatContextTokens(apiDetailInfo.contextLength) : "-"}
                              </div>
                            </div>
                            <div className="rounded-lg border border-border bg-surface-secondary p-2">
                              <div className="text-[9px] uppercase tracking-wide text-muted">Max output</div>
                              <div className="mt-0.5 font-mono text-sm text-ink-900">
                                {apiDetailInfo.maxCompletionTokens ? formatContextTokens(apiDetailInfo.maxCompletionTokens) : "-"}
                              </div>
                            </div>
                            <div className="rounded-lg border border-border bg-surface-secondary p-2">
                              <div className="text-[9px] uppercase tracking-wide text-muted">Input price</div>
                              <div className="mt-0.5 font-mono text-sm text-ink-900">{pricePerMillion(apiDetailInfo.inputPricePerMillion)}</div>
                            </div>
                            <div className="rounded-lg border border-border bg-surface-secondary p-2">
                              <div className="text-[9px] uppercase tracking-wide text-muted">Output price</div>
                              <div className="mt-0.5 font-mono text-sm text-ink-900">{pricePerMillion(apiDetailInfo.outputPricePerMillion)}</div>
                            </div>
                          </div>
                          <div className="rounded-xl border border-border bg-surface-secondary p-3">
                            <div className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted">Capabilities</div>
                            <div className="flex flex-wrap gap-1.5">
                              {[
                                ["Tools", apiDetailInfo.supportsTools],
                                ["Vision", apiDetailInfo.supportsVision],
                                ["Thinking / reasoning", apiDetailInfo.supportsReasoning],
                                ["Structured outputs", apiDetailInfo.supportsStructuredOutputs],
                                ["Parallel tool calls", apiDetailInfo.supportsParallelToolCalls],
                                ["Open weights", apiDetailInfo.isOpenWeight],
                              ].map(([label, enabled]) => (
                                <span
                                  key={String(label)}
                                  className={`rounded-full border px-2 py-0.5 text-[10px] ${
                                    enabled
                                      ? "border-accent/40 bg-accent/10 text-accent"
                                      : "border-border bg-surface text-muted opacity-55"
                                  }`}
                                >
                                  {enabled ? "\u2713 " : "\u2014 "}
                                  {String(label)}
                                </span>
                              ))}
                            </div>
                            <div className="mt-3 grid gap-1 text-[11px] text-ink-600">
                              <div>Modalities: <span className="font-mono">{(apiDetailInfo.inputModalities ?? ["text"]).join(" + ")}{" \u2192 "}{(apiDetailInfo.outputModalities ?? ["text"]).join(" + ")}</span></div>
                              {apiDetailInfo.cacheReadPricePerMillion !== null && apiDetailInfo.cacheReadPricePerMillion !== undefined ? (
                                <div>Cache read: <span className="font-mono">{pricePerMillion(apiDetailInfo.cacheReadPricePerMillion)}</span></div>
                              ) : null}
                              {apiDetailInfo.knowledgeCutoff ? (
                                <div>Knowledge cutoff: <span className="font-mono">{apiDetailInfo.knowledgeCutoff}</span></div>
                              ) : null}
                              {apiDetailInfo.huggingFaceId ? (
                                <div>Hugging Face: <span className="font-mono">{apiDetailInfo.huggingFaceId}</span></div>
                              ) : null}
                              {apiDetailInfo.isModerated !== undefined ? (
                                <div>Moderation: <span className="font-mono">{apiDetailInfo.isModerated ? "moderated" : "not moderated"}</span></div>
                              ) : null}
                              {apiDetailInfo.created ? (
                                <div>Added: <span className="font-mono">{new Date(apiDetailInfo.created * 1000).toLocaleDateString()}</span></div>
                              ) : null}
                            </div>
                          </div>
                        </>
                      ) : null}
                      {apiDetailPricing ? (
                        <div className="rounded-xl border border-border bg-surface-secondary p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">
                              Time-of-day pricing
                            </div>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                                apiDetailPricing.demand === "peak"
                                  ? "border-error/40 bg-error/10 text-error"
                                  : apiDetailPricing.demand === "low"
                                    ? "border-success/40 bg-success/10 text-success"
                                    : "border-border bg-surface text-muted"
                              }`}
                            >
                              {apiDetailPricing.demand === "peak"
                                ? "Peak demand"
                                : apiDetailPricing.demand === "low"
                                  ? "Low demand"
                                  : "Standard pricing"}
                            </span>
                          </div>
                          {apiDetailPricing.hasTimeOverrides ? (
                            <p className="mt-1.5 text-[11px] leading-relaxed text-ink-700">
                              Lowest endpoint now:{" "}
                              <span className="font-mono">
                                {pricePerMillion(apiDetailPricing.currentInputPerMillion)} in -{" "}
                                {pricePerMillion(apiDetailPricing.currentOutputPerMillion)} out
                              </span>
                              . Lowest available:{" "}
                              <span className="font-mono">
                                {pricePerMillion(apiDetailPricing.lowestInputPerMillion)} in -{" "}
                                {pricePerMillion(apiDetailPricing.lowestOutputPerMillion)} out
                              </span>
                              .{" "}
                              {apiDetailPricing.demand === "peak"
                                ? "You are in a higher-priced window right now."
                                : "You are currently at the lowest endpoint pricing."}
                            </p>
                          ) : (
                            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
                              OpenRouter lists no UTC time-of-day price overrides for this model's endpoints.
                            </p>
                          )}
                          <p className="mt-1 text-[10px] text-muted">
                            Demand windows come from OpenRouter endpoint override schedules (UTC).
                          </p>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-muted">
                      Select an API model to view details.
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <>

            <div className="flex shrink-0 gap-4 border-b border-border px-4 pt-2 text-xs">
              {(["download", "serve", "dependencies"] as const).map((item) => {
                const label = item === "download" ? "Download" : item === "serve" ? "Serve" : "Dependencies";
                const active = tab === item;
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => {
                      setTab(item);
                      if (item === "serve") void probeServers();
                      if (item === "dependencies" && !depReport) void checkDependencies();
                    }}
                    className={`pb-1.5 ${
                      active ? "border-b-2 border-accent text-ink-900" : "text-muted hover:text-ink-800"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {noLocalRuntime ? (
              <div className="mx-4 mt-3 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] text-ink-800">
                <div className="font-semibold">No local model runtime found</div>
                <p className="mt-1 text-muted">
                  To run models on this PC, install{" "}
                  <a className="text-accent underline" href="https://ollama.com/download" target="_blank" rel="noreferrer">
                    Ollama
                  </a>{" "}
                  (easiest) or{" "}
                  <a
                    className="text-accent underline"
                    href="https://github.com/ggml-org/llama.cpp/releases"
                    target="_blank"
                    rel="noreferrer"
                  >
                    llama.cpp
                  </a>
                  . Installation steps are in the Dependencies tab. You can still browse models, or connect an API
                  provider instead.
                </p>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  <button type="button" className="chip h-6" onClick={() => setTab("dependencies")}>
                    Installation steps
                  </button>
                  <button
                    type="button"
                    className="chip h-6"
                    onClick={() => {
                      setOpen(false);
                      openSettings("providers");
                    }}
                  >
                    Open Providers
                  </button>
                </div>
              </div>
            ) : null}

            <div className="flex min-h-0 flex-1">
              {tab !== "download" ? (
                <div className="min-h-0 w-full overflow-y-auto p-4 text-[11px]">
                  {tab === "serve" ? (
                    <div className="space-y-3">
                      <h2 className="text-sm font-semibold text-ink-900">Serve</h2>
                      <p className="text-muted">
                        A llama-server process serves GGUF files Ollama refuses (sharded files,
                        custom tokenizers). Point the app at one with the{" "}
                        <span className="font-mono">openai-compatible</span> provider.
                      </p>
                      {serverProbe.map((server) => (
                        <div
                          key={server.port}
                          className="rounded border border-border bg-surface-secondary px-3 py-2"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-2 w-2 rounded-full ${
                                server.models.length > 0 ? "bg-success" : "bg-muted"
                              }`}
                            />
                            <span className="font-mono text-ink-800">127.0.0.1:{server.port}</span>
                            <span className="text-muted">
                              {server.models.length > 0 ? "serving" : "nothing listening"}
                            </span>
                          </div>
                          {server.models.length > 0 ? (
                            <ul className="mt-1 space-y-0.5">
                              {server.models.map((model) => (
                                <li key={model} className="break-all font-mono text-muted">
                                  {model}
                                </li>
                              ))}
                              <li className="pt-1 text-muted">
                                In the provider panel use base URL{" "}
                                <span className="font-mono">
                                  http://127.0.0.1:{server.port}/v1
                                </span>{" "}
                                with any API key.
                              </li>
                            </ul>
                          ) : null}
                        </div>
                      ))}
                      <button type="button" className="chip" onClick={() => void probeServers()}>
                        RE-PROBE
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <h2 className="text-sm font-semibold text-ink-900">Dependencies</h2>
                      <p className="text-muted">
                        What the local-model features need on this machine. Missing items are
                        optional: the app still runs, the feature just does not.
                      </p>
                      <button
                        type="button"
                        className="chip"
                        disabled={depBusy}
                        onClick={() => void checkDependencies()}
                      >
                        {depBusy ? "checking..." : "CHECK AGAIN"}
                      </button>
                      {depReport ? (
                        <ul className="space-y-1.5">
                          {depReport.items.map((item) => (
                            <li
                              key={item.name}
                              className="flex items-start gap-2 rounded border border-border bg-surface-secondary px-3 py-2"
                            >
                              <span
                                className={`mt-0.5 h-2 w-2 shrink-0 rounded-full ${
                                  item.ok
                                    ? "bg-success"
                                    : item.required
                                      ? "bg-error"
                                      : item.installUrl
                                        ? "bg-warning"
                                        : "bg-muted"
                                }`}
                              />
                              <div className="min-w-0">
                                <div className="text-ink-800">
                                  {item.name}
                                  {item.required ? "" : " (optional)"}
                                </div>
                                <div className="break-words text-muted">{item.detail}</div>
                                {!item.ok && item.installUrl ? (
                                  <div className="mt-1 text-muted">
                                    <a
                                      className="text-accent underline"
                                      href={item.installUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                    >
                                      {item.installUrl}
                                    </a>
                                    {item.installHint ? <div className="mt-0.5">{item.installHint}</div> : null}
                                  </div>
                                ) : null}
                              </div>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-muted">Checking...</p>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <>
              <div className="flex min-h-0 w-1/2 flex-col border-r border-border">
              <div className="shrink-0 p-4 pb-2">
              <h2 className="text-sm font-semibold text-ink-900">Scan / Download</h2>
              <div data-tour="cookbook-engines" className="mt-3 rounded-lg border border-border bg-surface-secondary px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">Engine</span>
                  <button
                    type="button"
                    disabled={strataBusy}
                    onClick={async () => {
                      if (localEngine === "llama") return;
                      setStrataBusy(true);
                      setStrataMessage("Stopping Strata and loading llama.cpp...");
                      const notice = startNotice("Switching to llama.cpp...", "Stopping Strata and loading the model on :8099");
                      try {
                        const result = await window.bridge.switchLocalEngine({ engine: "llama" });
                        if (result.ok && result.handle) {
                          await saveSettings({ localEngine: "llama" });
                          onChange(result.handle);
                          await useAppStore.getState().refreshModels(true);
                          setStrataStatus({ running: false, models: [] });
                          setStrataMessage(`Active engine: llama.cpp - ${result.model ?? result.handle}`);
                          notice.finish(`${result.model ?? result.handle} loaded`, "done", "llama.cpp is ready on :8099");
                        } else {
                          const message = result.error ?? "Could not switch to llama.cpp.";
                          setStrataMessage(message);
                          notice.finish("Could not switch to llama.cpp", "error", message);
                        }
                      } catch (error) {
                        const message = error instanceof Error ? error.message : String(error);
                        setStrataMessage(message);
                        notice.finish("Could not switch to llama.cpp", "error", message);
                      } finally {
                        setStrataBusy(false);
                      }
                    }}
                    className={`chip ${localEngine === "llama" ? "bg-accent text-brand-content" : ""}`}
                    title="Switch to llama.cpp on :8099 (stops Strata so the GPU is free)"
                  >
                    llama.cpp
                  </button>
                  <button
                    type="button"
                    disabled={strataBusy}
                    onClick={async () => {
                      if (localEngine === "strata" && strataStatus?.running) return;
                      setStrataBusy(true);
                      setStrataMessage(localEngine === "strata" ? "Starting Strata on :8091... this can take up to a minute." : "Stopping llama.cpp and starting Strata on :8091... this can take up to a minute.");
                      const notice = startNotice(
                        "Starting Strata...",
                        localEngine === "strata"
                          ? "Loading the Qwen4 preset on :8091"
                          : "Stopping llama.cpp and loading the Qwen4 preset on :8091",
                      );
                      try {
                        const result = await window.bridge.switchLocalEngine({ engine: "strata" });
                        if (result.ok && result.handle) {
                          await saveSettings({ localEngine: "strata" });
                          onChange(result.handle);
                          await useAppStore.getState().refreshModels(true);
                          setStrataStatus({ running: true, models: result.model ? [result.model] : [] });
                          setStrataMessage(`Active engine: Strata - ${result.model ?? result.handle}`);
                          notice.finish(`Strata ready - ${result.model ?? "Qwen4"} loaded`, "done", "Strata is serving on :8091");
                        } else {
                          const message = result.error ?? "Could not switch to Strata.";
                          setStrataMessage(message);
                          notice.finish("Could not start Strata", "error", message);
                        }
                      } catch (error) {
                        const message = error instanceof Error ? error.message : String(error);
                        setStrataMessage(message);
                        notice.finish("Could not start Strata", "error", message);
                      } finally {
                        setStrataBusy(false);
                      }
                    }}
                    className={`chip ${localEngine === "strata" ? "bg-accent text-brand-content" : ""}`}
                    title="Switch to Strata on :8091 (stops llama.cpp so the GPU is free)"
                  >
                    {strataBusy ? (localEngine === "strata" ? "starting..." : "switching...") : localEngine === "strata" && strataStatus?.running ? "Strata :8091" : "Start Strata"}
                  </button>
                  <span className="text-[10px] text-muted">
                    {strataStatus?.running
                      ? `Strata running - ${strataStatus.models[0] ?? "model"}`
                      : "Strata stopped"}
                  </span>
                </div>
                <p className="mt-1 text-[10px] text-muted-light">
                  Active: <strong>{localEngine}</strong>. Switching stops the other engine first because both need the same 16 GB GPU.
                </p>
                {strataMessage ? <p className={`mt-1 text-[10px] ${localEngine !== "strata" && /error|could|failed|not/i.test(strataMessage) ? "text-error" : "text-muted"}`}>{strataMessage}</p> : null}
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    if (showInstalled) void scan();
                    else {
                      setHubLimit(25);
                      void searchHub(query.trim(), 25);
                    }
                  }}
                  placeholder="Search Hugging Face GGUF models..."
                  className="field min-w-[220px] flex-1"
                />
                <button
                  type="button"
                  title={showInstalled ? "Show all downloadable Hugging Face models" : "Show only models installed on this machine"}
                  onClick={() => {
                    if (showInstalled) {
                      setShowInstalled(false);
                      setHubLimit(25);
                      void searchHub(query.trim(), 25);
                    } else {
                      setShowInstalled(true);
                    }
                  }}
                  className={`chip uppercase ${showInstalled ? "bg-accent text-brand-content" : ""}`}
                >
                  INSTALLED
                </button>
                {showInstalled ? (
                  <button
                    type="button"
                    title="Show the models you use most, most-used first"
                    onClick={() => setMostUsed((current) => !current)}
                    className={`chip uppercase ${mostUsed ? "bg-accent text-brand-content" : ""}`}
                  >
                    MOST USED
                  </button>
                ) : null}
                <div className="flex overflow-hidden rounded-lg border border-border">
                  {(["all", "gpu", "ram"] as const).map((option) => (
                    <button
                      key={option}
                      type="button"
                      onClick={() => setDevice(option)}
                      className={`px-3 py-1 text-[11px] uppercase ${
                        device === option ? "bg-accent text-brand-content" : "text-muted"
                      }`}
                    >
                      {option === "all" ? "ALL" : option === "gpu" ? "GPU" : "RAM"}
                    </button>
                  ))}
                </div>
                <button type="button" className="chip" onClick={() => void scan()} disabled={scanning}>
                  {scanning ? "scanning..." : "RESCAN"}
                </button>
                <div className="relative">
                  <button
                    type="button"
                    title="Filter models by capability"
                    onClick={() => setCapOpen((value) => !value)}
                    className={`chip uppercase ${activeFilters.length > 0 ? "bg-accent text-brand-content" : ""}`}
                  >
                    Capabilities{activeFilters.length > 0 ? ` (${activeFilters.length})` : ""}
                  </button>
                  {capOpen ? (
                    <>
                      <button
                        type="button"
                        aria-label="Close capability filters"
                        className="fixed inset-0 z-20 cursor-default"
                        onClick={() => setCapOpen(false)}
                      />
                      <div className="absolute left-0 top-full z-30 mt-1 w-60 rounded-lg border border-border bg-surface p-2 text-[11px] shadow-elevated">
                        <div className="mb-1 px-1 text-[10px] uppercase tracking-wide text-muted">Tool / model types</div>
                        {([
                          ["tools", "Tools (function calling)"],
                          ["vision", "Vision / multimodal"],
                          ["thinking", "Thinking / reasoning"],
                        ] as const).map(([key, label]) => (
                          <label key={key} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-surface-tertiary">
                            <input
                              type="checkbox"
                              className="accent-[var(--color-accent)]"
                              checked={need[key]}
                              onChange={() => setNeed((current) => ({ ...current, [key]: !current[key] }))}
                            />
                            <span className="text-ink-800">{label}</span>
                          </label>
                        ))}
                        <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-surface-tertiary">
                          <input
                            type="checkbox"
                            className="accent-[var(--color-accent)]"
                            checked={strataOnly}
                            onChange={() => setStrataOnly((current) => !current)}
                          />
                          <span className="text-ink-800">Strata-compatible (Qwen4)</span>
                        </label>
                        <div className="mt-1 flex items-center justify-between border-t border-border px-1 pt-2">
                          <span className="text-[10px] text-muted-light">Applies to installed + Hugging Face results</span>
                          <button
                            type="button"
                            className="text-[10px] text-accent hover:underline"
                            onClick={clearFilters}
                          >
                            Clear
                          </button>
                        </div>
                      </div>
                    </>
                  ) : null}
                </div>
              </div>



              {report ? (
                <div className="mt-2 flex min-w-0 items-center gap-1.5 overflow-x-auto whitespace-nowrap text-[10px] [scrollbar-width:none]">
                  {[
                    report.gpu ?? "no GPU",
                    `${report.vramUsedGb.toFixed(1)}/${report.vramGb.toFixed(1)} GB VRAM ? ${report.usableVramGb.toFixed(1)} usable`,
                    `${report.cores} cores`,
                    `${report.ramGb} GB RAM ? ${report.usableRamGb} usable`,
                  ].map((chip) => (
                    <span
                      key={chip}
                      className="shrink-0 whitespace-nowrap rounded-full border border-border bg-surface-tertiary px-2 py-0.5 text-muted"
                    >
                      {chip}
                    </span>
                  ))}
                </div>
              ) : null}



              </div>
              <div className="min-h-0 flex-1 overflow-auto px-4 pb-4 pt-2">
                {showInstalled ? (
                <table className="w-full border-collapse text-[11px]">
                  <thead className="sticky top-0 z-10 bg-surface">
                    <tr className="border-b border-border">
                      <th className="py-1.5 pr-3 text-left">{head("fit", "Fit", "Estimated from VRAM vs requirement")}</th>
                      <th className="py-1.5 pr-3 text-left">{head("name", "Model")}</th>
                      <th className="py-1.5 pr-3 text-right" title="How many times this model has been used">Used</th>
                      <th className="py-1.5 pr-3 text-right">{head("paramsB", "Param")}</th>
                      <th className="py-1.5 pr-3 text-left">Quant</th>
                      <th className="py-1.5 pr-3 text-right">{head("requiredGb", "GPU", "Estimated GPU memory need; hover shows measured GPU use")}</th>
                      <th className="py-1.5 pr-3 text-right">{head("context", "Ctx")}</th>
                      <th className="py-1.5 pr-3 text-right">{head("tps", "Speed", "Estimate, not a measurement")}</th>
                      <th className="py-1.5 pr-3 text-right">{head("score", "Score", "Heuristic from parameter count, as in Odysseus")}</th>
                      <th className="py-1.5 text-left">{head("mode", "Memory plan", "GPU only = fits VRAM; GPU + RAM = spills into system RAM; SSD/mmap = streams weights from disk (very slow)")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => {
                      const selected = (value ?? "").replace(/^ollama\//, "") === row.name;
                      const hovered = hoveredRow === row.name;
                      const run = measuredSpeedFor(row.name, modelSpeeds);
                      const actualTps =
                        run && run.seconds > 0 ? Math.round((run.tokens / run.seconds) * 10) / 10 : null;
                      const actualVram =
                        row.servedVramGb && row.servedVramGb > 0 ? row.servedVramGb : null;
                      const baseContext = row.nativeContext ?? row.context ?? null;
                      const actualContext = row.quantisedContext ? row.context : row.context;
                      const actualScore =
                        actualTps !== null && row.tps && row.score !== null
                          ? Math.round(
                              row.score *
                                Math.min(1.25, Math.max(0.75, actualTps / Math.max(1, row.tps))) *
                                10,
                            ) / 10
                          : null;
                      const showVram = hovered && actualVram !== null ? actualVram : row.requiredGb;
                      const showContext = hovered && actualContext !== null ? actualContext : baseContext;
                      const showTps = hovered && actualTps !== null ? actualTps : row.tps;
                      const showScore = hovered && actualScore !== null ? actualScore : row.score;
                      const betterVram = hovered && actualVram !== null && actualVram < row.requiredGb;
                      const betterContext = hovered && actualContext !== null && baseContext !== null && actualContext > baseContext;
                      const betterTps = hovered && actualTps !== null && row.tps !== null && actualTps > row.tps;
                      const betterScore = hovered && actualScore !== null && row.score !== null && actualScore > row.score;
                      const statClass = (better: boolean) =>
                        `py-1.5 pr-3 text-right tabular-nums ${better ? "font-semibold text-success" : "text-muted"}`;
                      return (
                        <tr
                          key={row.name}
                          title="Hover to compare the model's capability estimates with stats measured on this system"
                          onMouseEnter={() => setHoveredRow(row.name)}
                          onMouseLeave={() => setHoveredRow((name) => (name === row.name ? null : name))}
                          onClick={() => void selectCookbookRow(row)}
                          className={`cursor-pointer border-b border-border/50 hover:bg-surface-tertiary ${
                            selected ? "bg-accent/10" : ""
                          }`}
                        >
                          <td className="py-1.5 pr-3">
                            <span
                              className={
                                row.fit === "perfect" || row.fit === "good"
                                  ? "text-success"
                                  : row.fit === "marginal"
                                    ? "text-accent"
                                    : "text-error"
                              }
                            >
                              {FIT_LABEL[row.fit]}
                            </span>
                          </td>
                          <td className="py-1.5 pr-3">
                            <span className="inline-flex items-center gap-2">
                              <span className="font-mono text-ink-800">{row.name}</span>
                            </span>
                            {/* What the model can actually do, before you pick it. */}
                            {row.capabilities
                              .filter((c) => ["tools", "vision", "thinking"].includes(c))
                              .map((capability) => (
                                <span
                                  key={capability}
                                  className={`ml-1.5 rounded px-1 py-[1px] text-[9px] uppercase ${
                                    capability === "tools"
                                      ? "bg-accent/20 text-accent"
                                      : "bg-surface-tertiary text-muted"
                                  }`}
                                >
                                  {capability}
                                </span>
                              ))}
                            {row.tools ? null : (
                              <span className="ml-1.5 text-[9px] uppercase text-error">no tools</span>
                            )}
                            {row.loaded && row.source !== "server" ? (
                              <span className="ml-1.5 inline-flex items-center gap-1 text-[9px] uppercase text-accent">
                                loaded
                                <button
                                  type="button"
                                  title={`Unload ${row.name} from memory`}
                                  aria-label={`Unload ${row.name}`}
                                  onClick={(event) => {
                                    // The row itself selects the model; this only evicts it.
                                    event.stopPropagation();
                                    const notice = startNotice(`Unloading ${row.name}...`);
                                    void window.bridge
                                      .unloadModel(`ollama/${row.name}`)
                                      .then((result) => {
                                        notice.finish(
                                          result.ok
                                            ? `${row.name} unloaded`
                                            : `Could not unload ${row.name}`,
                                          result.ok ? "done" : "error",
                                        );
                                        void useAppStore.getState().refreshModels(true);
                                        return result.ok ? scan() : undefined;
                                      })
                                      .catch((error: unknown) => {
                                        notice.finish(
                                          "Could not unload model",
                                          "error",
                                          error instanceof Error ? error.message : String(error),
                                        );
                                      });
                                  }}
                                  className="rounded px-1 font-bold text-error hover:bg-error/15"
                                >
                                  ✓
                                </button>
                              </span>
                            ) : null}
                          </td>
                          <td className="py-1.5 pr-3 text-right tabular-nums text-muted">
                            {(row.usage ?? 0) > 0 ? `${row.usage}x` : "-"}
                          </td>
                          <td className="py-1.5 pr-3 text-right tabular-nums text-muted">
                            {row.paramsB ? `${row.paramsB}B` : "-"}
                          </td>
                          <td className="py-1.5 pr-3 font-mono text-[10px] text-muted">{row.quant ?? "-"}</td>
                          <td className={statClass(betterVram)} title={hovered && actualVram === null ? "No measured VRAM yet" : undefined}>
                            {showVram !== null && showVram !== undefined ? Number(showVram).toFixed(1) : "-"}
                          </td>
                          <td className={statClass(betterContext)}>
                            {showContext ? formatContextTokens(showContext) : "-"}
                          </td>
                          <td className={statClass(betterTps)} title={hovered && actualTps === null ? "No measured speed yet" : undefined}>
                            {showTps ? `${showTps} t/s` : "-"}
                          </td>
                          <td className={statClass(betterScore)}>
                            {showScore ?? "-"}
                          </td>
                          <td className="py-1.5 text-muted">
                            <PlanCell sizeGb={row.requiredGb} vramGb={report?.vramGb ?? 0} ramGb={report?.ramGb ?? 0} />
                          </td>
                        </tr>
                      );
                    })}
                    {rows.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="py-6 text-center text-muted">
                          {report ? (
                            activeFilters.length > 0 ? (
                              <span>
                                No installed models match the active filters:{" "}
                                <span className="text-ink-700">{activeFilters.join(", ")}</span>.{" "}
                                <button type="button" className="text-accent underline" onClick={clearFilters}>
                                  Clear filters
                                </button>
                              </span>
                            ) : (
                              "No installed model matches this search."
                            )
                          ) : (
                            "Scanning..."
                          )}
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
                ) : (
                  <div className="space-y-1">
                    <div className="relative mb-2 inline-block">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-secondary px-2.5 py-1.5 text-[11px] text-ink-800 hover:border-accent/50"
                        onClick={() => setHubSortOpen((value) => !value)}
                        title="Sort Hugging Face results"
                      >
                        <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 text-muted" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                          <path d="M5 3v10M5 3 2.5 5.5M5 3l2.5 2.5M11 13V3M11 13l-2.5-2.5M11 13l2.5-2.5" strokeLinecap="round" />
                        </svg>
                        Sort: {HUB_SORT_LABELS[hubSort]}
                      </button>
                      {hubSortOpen ? (
                        <div className="absolute left-0 top-full z-30 mt-1 min-w-[180px] rounded-lg border border-border bg-surface p-1 shadow-elevated">
                          {(Object.keys(HUB_SORT_LABELS) as Array<typeof hubSort>).map((key) => (
                            <button
                              key={key}
                              type="button"
                              onClick={() => {
                                setHubSort(key);
                                setHubSortOpen(false);
                              }}
                              className={`block w-full rounded px-2.5 py-1.5 text-left text-[11px] hover:bg-surface-tertiary ${
                                key === hubSort ? "text-accent" : "text-ink-800"
                              }`}
                            >
                              {HUB_SORT_LABELS[key]}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    {hubBusy ? <p className="py-4 text-[11px] text-muted">Searching Hugging Face...</p> : null}
                    {hubError ? <p className="py-2 text-[11px] text-error">{hubError}</p> : null}
                    {sortedHubRows.map((repo) => (
                      <button
                        key={repo.id}
                        type="button"
                        onClick={() => openDetail(repo.id)}
                        className={`flex w-full flex-col gap-1 rounded border border-border/50 px-3 py-2 text-left hover:bg-surface-tertiary ${
                          detail?.id === repo.id ? "bg-accent/10" : ""
                        }`}
                      >
                        <span className="flex w-full items-center gap-2">
                          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-800">
                            {repo.id}
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-1 text-[9px] tabular-nums text-muted" title="Downloads">
                            <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
                              <path d="M8 2v7m0 0 2.5-2.5M8 9 5.5 6.5M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                            {repo.downloads.toLocaleString()}
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-1 text-[9px] tabular-nums text-muted" title="Likes">
                            <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
                              <path d="M8 13.2S2.5 9.8 2.5 6.2A2.9 2.9 0 0 1 8 4.8a2.9 2.9 0 0 1 5.5 1.4C13.5 9.8 8 13.2 8 13.2Z" strokeLinejoin="round" />
                            </svg>
                            {repo.likes.toLocaleString()}
                          </span>
                          {repo.installed ? (
                            <span className="rounded px-1 py-[1px] text-[9px] uppercase text-success">installed</span>
                          ) : null}
                          <HubBadge repo={repo} />
                        </span>
                        <span className="flex w-full flex-wrap items-center gap-1.5 pl-1 text-[9px] text-muted">
                          {repoCapabilities(repo).map((cap) => (
                            <span key={cap} className="rounded-full border border-border bg-surface-secondary px-1.5 py-0.5 uppercase tracking-wide text-ink-700">
                              {cap}
                            </span>
                          ))}
                          {repo.paramsB ? <span>{repo.paramsB}B params</span> : null}
                          {repo.bestSizeGb ? <span>{repo.bestSizeGb.toFixed(2)} GB</span> : null}
                          {repo.license ? <span>{repo.license}</span> : null}
                          {repo.lastModified ? <span>updated {repo.lastModified.slice(0, 10)}</span> : null}
                        </span>
                      </button>
                    ))}
                    {hub && sortedHubRows.length === 0 && !hubBusy ? (
                      <p className="py-4 text-[11px] text-muted">
                        {hub.rows.length > 0 && activeFilters.length > 0 ? (
                          <span>
                            No Hugging Face models match the active filters:{" "}
                            <span className="text-ink-700">{activeFilters.join(", ")}</span>.{" "}
                            <button type="button" className="text-accent underline" onClick={clearFilters}>
                              Clear filters
                            </button>
                          </span>
                        ) : (
                          "Nothing matched that search."
                        )}
                      </p>
                    ) : null}
                    {!hub && !hubBusy ? (
                      <p className="py-4 text-[11px] text-muted">
                        Type in the search box to search Hugging Face GGUF models, or use INSTALLED
                        to switch to models already on this machine.
                      </p>
                    ) : null}
                    {hub && hub.rows.length > 0 && hub.rows.length >= hubLimit ? (
                      <div className="flex justify-center py-2">
                        <button
                          type="button"
                          className="chip uppercase"
                          disabled={hubBusy}
                          onClick={() => {
                            const next = hubLimit + 25;
                            setHubLimit(next);
                            void searchHub(query.trim(), next);
                          }}
                        >
                          {hubBusy ? "loading..." : `Load more (${hubLimit + 25})`}
                        </button>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>
              </div>

              <div className="min-h-0 w-1/2 overflow-y-auto p-3">
                {detailBusy ? <p className="text-[11px] text-muted">Loading...</p> : null}
                {!detail && !detailBusy ? (
                  <p className="text-[11px] text-muted">
                    Pick a Hugging Face result to see its files, size, and whether it can run
                    here.
                  </p>
                ) : null}
                {detail ? (
                  <div className="space-y-2">
                    <h3 className="break-all font-mono text-[12px] font-semibold text-ink-900">
                      {detail.id}
                    </h3>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted">
                      <span>{detail.downloads.toLocaleString()} downloads</span>
                      <span>{detail.likes.toLocaleString()} likes</span>
                      {detail.createdAt ? <span>created {detail.createdAt.slice(0, 10)}</span> : null}
                      {detail.lastModified ? <span>updated {detail.lastModified.slice(0, 10)}</span> : null}
                      {detail.license ? <span>{detail.license}</span> : null}
                      <HubBadge repo={detail} />
                      <a
                        href={`https://huggingface.co/${detail.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="text-accent underline underline-offset-2"
                      >
                        Open on Hugging Face
                      </a>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {[
                        detail.pipelineTag,
                        detail.library,
                        detail.license,
                        ...(detail.tags ?? []).filter(
                          (tag) =>
                            !tag.startsWith("region:") &&
                            !tag.startsWith("dataset:") &&
                            !tag.startsWith("base_model:") &&
                            !tag.startsWith("license:"),
                        ).slice(0, 10),
                      ]
                        .filter((tag): tag is string => Boolean(tag))
                        .filter((tag, index, list) => list.indexOf(tag) === index)
                        .map((tag) => (
                          <span
                            key={tag}
                            className="rounded-md border border-border bg-surface-secondary px-2 py-1 text-[10px] text-ink-700"
                          >
                            {tag}
                          </span>
                        ))}
                    </div>
                    <div className="rounded border border-border bg-surface-secondary px-2 py-1 text-[11px] text-ink-800">
                      {detail.vramGb.toFixed(0)} GB VRAM + {detail.ramGb.toFixed(0)} GB RAM detected
                      (usable {(Math.max(0, detail.vramGb - 1.5)).toFixed(1)} GB GPU +{" "}
                      {(detail.ramGb * 0.7).toFixed(0)} GB RAM). {detail.paramsB ? `About ${detail.paramsB}B parameters.` : ""}
                    </div>
                    {detail.readme ? (
                      <div className="rounded-lg border border-border bg-surface-secondary p-3">
                        <div className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-muted">
                          Model notes
                        </div>
                        <div className="model-notes max-h-[55vh] overflow-y-auto pr-1 text-[11px] leading-relaxed text-ink-800">
                          <MDContent text={detail.readme} />
                        </div>
                      </div>
                    ) : null}
                    <div className="rounded-md border border-border bg-surface-secondary px-2 py-1 text-[10px] leading-snug text-muted">
                      <strong className="text-ink-700">File size GB</strong> is the download on disk.
                      <strong className="ml-1 text-ink-700">GPU/RAM/SSD</strong> estimates runtime placement; SSD/mmap streams weights from disk (slow).
                    </div>
                    {(detail.files ?? []).map((file) => {
                      const fileVerdict: HubModelRepo = {
                        ...detail,
                        bestSizeGb: file.sizeGb,
                        verdict: judgeHubSize(file.sizeGb, detail.vramGb, detail.ramGb, detail.paramsB, file.name),
                      };
                      return (
                        <div key={file.name} className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-ink-800">
                            {file.name}
                          </span>
                          <span className="text-[10px] tabular-nums text-muted" title="Download size on disk">
                            Download {file.sizeGb.toFixed(2)} GB
                          </span>
                          <span className="hidden text-[9px] text-muted sm:inline">
                            {memoryPlanFor(file.sizeGb, detail.vramGb, detail.ramGb).plan === "ssd"
                              ? `SSD ${memoryPlanFor(file.sizeGb, detail.vramGb, detail.ramGb).ssdNeedGb.toFixed(1)} GB`
                              : memoryPlanFor(file.sizeGb, detail.vramGb, detail.ramGb).plan === "ram"
                                ? `RAM ${memoryPlanFor(file.sizeGb, detail.vramGb, detail.ramGb).ramNeedGb.toFixed(1)} GB`
                                : "GPU fit"}
                          </span>
                          <HubBadge repo={{ ...fileVerdict, bestSizeGb: 0 }} />
                          <button
                            type="button"
                            className="chip"
                            disabled={pulling}
                            onClick={() => {
                              setPulling(true);
                              const notice = startNotice(`Downloading ${file.name}...`);
                              void window.bridge
                                .pullHubFile(detail.id, file.name)
                                .then((result) => {
                                  notice.finish(
                                    result.ok
                                      ? `${file.name} downloaded`
                                      : `Could not download ${file.name}`,
                                    result.ok ? "done" : "error",
                                    result.error,
                                  );
                                  return result.ok ? scan() : undefined;
                                })
                                .catch((error: unknown) => {
                                  notice.finish(
                                    `Could not download ${file.name}`,
                                    "error",
                                    error instanceof Error ? error.message : String(error),
                                  );
                                })
                                .finally(() => setPulling(false));
                            }}
                          >
                            Download
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
                </>
              )}
            </div>

              </>
            )}
            {sourceMode === "local" ? (
            <footer className="shrink-0 border-t border-border px-4 py-2 text-[10px] text-muted">
              Click a row to use that model in this chat. Params/quant/file size/context come from the model
              metadata; GPU/RAM/SSD needs and speed are estimates, not benchmarks.
            </footer>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
