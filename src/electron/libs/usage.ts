/* API usage ledger, transcript token/cost scan, and provider billing summary. */
// Older SDK results only filled result.totalCostUsd for some cloud backends.
// The local app-server records per-response token usage and cost on assistant
// transcript messages (usage.input/output/cacheRead/reasoning/cost.total), so
// the Usage tab scans those transcripts directly and enriches them with the
// connected OpenRouter account/key endpoints when available.
import { app } from "electron";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type UsageEntry = {
  ts: number;
  conversationId: string;
  model: string;
  costUsd: number;
};

export type UsageTurn = {
  ts: number;
  conversationId: string;
  model: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  costUsd: number;
};

export type UsageModelRow = {
  model: string;
  provider: string;
  turns: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  totalTokens: number;
};

export type ProviderUsage = {
  id: "openrouter";
  name: string;
  connected: boolean;
  fetchedAt: number;
  keyUsageUsd: number | null;
  keyLimitUsd: number | null;
  keyRemainingUsd: number | null;
  keyUsageDailyUsd: number | null;
  keyUsageWeeklyUsd: number | null;
  keyUsageMonthlyUsd: number | null;
  accountTotalCreditsUsd: number | null;
  accountTotalUsageUsd: number | null;
  accountRemainingUsd: number | null;
  byokUsageUsd: number | null;
  isFreeTier: boolean | null;
  error?: string;
};

export type UsageSummary = {
  month: string;
  monthUsd: number;
  todayUsd: number;
  budgetUsd: number;
  percent: number;
  level: "ok" | "warn70" | "warn85" | "warn95" | "over";
  projectedUsd: number;
  turns: number;
  monthInputTokens: number;
  monthOutputTokens: number;
  monthCacheReadTokens: number;
  monthCacheWriteTokens: number;
  monthReasoningTokens: number;
  monthTotalTokens: number;
  allTimeUsd: number;
  allTimeTurns: number;
  allTimeTotalTokens: number;
  byModel: UsageModelRow[];
  recent: UsageTurn[];
  providers: ProviderUsage[];
};

const LOCAL_PROVIDERS = new Set(["openai-compatible", "ollama", "llama-cpp", "llama.cpp", "lmstudio"]);

function ledgerPath(): string {
  return join(app.getPath("userData"), "usage-ledger.json");
}

function localBackendRoot(): string {
  return process.env.LETTA_LOCAL_BACKEND_DIR || join(homedir(), ".letta", "lc-local-backend");
}

function readEntries(): UsageEntry[] {
  try {
    const raw = JSON.parse(readFileSync(ledgerPath(), "utf8")) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((entry): entry is UsageEntry =>
      Boolean(entry) && typeof (entry as UsageEntry).ts === "number" && typeof (entry as UsageEntry).costUsd === "number",
    );
  } catch {
    return [];
  }
}

function writeEntries(entries: UsageEntry[]): void {
  const path = ledgerPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(entries.slice(-5000), null, 2), "utf8");
}

export function recordUsage(entry: UsageEntry): void {
  if (!Number.isFinite(entry.costUsd) || entry.costUsd <= 0) return;
  const entries = readEntries();
  entries.push({
    ts: entry.ts,
    conversationId: String(entry.conversationId || ""),
    model: String(entry.model || "unknown"),
    costUsd: Math.round(entry.costUsd * 1e6) / 1e6,
  });
  writeEntries(entries);
}

function num(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function pickProvider(message: Record<string, unknown>): string {
  const metadata = message.metadata as Record<string, unknown> | undefined;
  const providerInfo = metadata?.provider as Record<string, unknown> | undefined;
  return String(
    message.provider ??
      providerInfo?.provider_id ??
      providerInfo?.provider ??
      providerInfo?.model_id ??
      "",
  );
}

function pickModel(message: Record<string, unknown>, provider: string): string {
  const metadata = message.metadata as Record<string, unknown> | undefined;
  const providerInfo = metadata?.provider as Record<string, unknown> | undefined;
  const model = String(message.model ?? providerInfo?.model_id ?? "unknown");
  return provider ? `${provider}/${model}`.replace(new RegExp(`^${provider}/${provider}/`), `${provider}/`) : model;
}

const transcriptCache = new Map<string, { mtimeMs: number; size: number; turns: UsageTurn[] }>();

function scanTranscriptFile(path: string, conversationId: string): UsageTurn[] {
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return [];
  }
  const cached = transcriptCache.get(path);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.turns;

  const turns: UsageTurn[] = [];
  let raw = "";
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed: { timestamp?: number; message?: Record<string, unknown> };
    try {
      parsed = JSON.parse(line) as { timestamp?: number; message?: Record<string, unknown> };
    } catch {
      continue;
    }
    const message = parsed.message;
    if (!message || message.role !== "assistant") continue;
    const usage = message.usage as Record<string, unknown> | undefined;
    if (!usage || typeof usage !== "object") continue;
    const provider = pickProvider(message) || "unknown";
    const costBlock = usage.cost as Record<string, unknown> | undefined;
    const costUsd = num(costBlock?.total ?? usage.costUsd ?? usage.totalCostUsd);
    if (LOCAL_PROVIDERS.has(provider.toLowerCase()) && costUsd === 0) continue;
    const inputTokens = num(usage.input ?? usage.inputTokens ?? usage.promptTokens);
    const outputTokens = num(usage.output ?? usage.outputTokens ?? usage.completionTokens);
    const cacheReadTokens = num(usage.cacheRead ?? usage.cache_read_input_tokens ?? usage.cacheReadTokens);
    const cacheWriteTokens = num(usage.cacheWrite ?? usage.cache_creation_input_tokens ?? usage.cacheWriteTokens);
    const reasoningTokens = num(usage.reasoning ?? usage.reasoningTokens);
    const totalTokens =
      num(usage.totalTokens ?? usage.total_tokens) ||
      inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
    if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + totalTokens === 0 && costUsd === 0) continue;
    const metadata = message.metadata as Record<string, unknown> | undefined;
    const ts =
      (typeof message.timestamp === "number" && message.timestamp) ||
      (typeof parsed.timestamp === "number" && parsed.timestamp) ||
      Date.parse(String(metadata?.created_at ?? "")) ||
      Date.now();
    turns.push({
      ts,
      conversationId,
      model: pickModel(message, provider),
      provider,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
      totalTokens,
      costUsd,
    });
  }
  transcriptCache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, turns });
  return turns;
}

function scanLocalApiTurns(): UsageTurn[] {
  const root = join(localBackendRoot(), "conversations");
  const turns: UsageTurn[] = [];
  let dirs: string[] = [];
  try {
    dirs = readdirSync(root);
  } catch {
    return turns;
  }
  for (const dir of dirs) {
    const file = join(root, dir, "messages.jsonl");
    if (!existsSync(file)) continue;
    let conversationId = dir;
    try {
      const meta = JSON.parse(readFileSync(join(root, dir, "conversation.json"), "utf8")) as { id?: string; agent_id?: string };
      if (meta.id) conversationId = meta.id === "default" && meta.agent_id ? `default:${meta.agent_id}` : meta.id;
    } catch {
      // keep directory name
    }
    turns.push(...scanTranscriptFile(file, conversationId));
  }
  return turns;
}

async function fetchJson(url: string, key: string): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return null;
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function readOpenRouterKey(): string | null {
  try {
    const file = join(localBackendRoot(), "providers", "auth.json");
    const parsed = JSON.parse(readFileSync(file, "utf8")) as {
      providers?: Record<string, { auth?: { type?: string; key?: string } }>;
    };
    const provider = parsed.providers?.openrouter;
    const key = provider?.auth?.key;
    if (!key || key.startsWith("aes:") || key === "not-needed") return null;
    return key;
  } catch {
    return null;
  }
}

async function getOpenRouterUsage(): Promise<ProviderUsage | null> {
  const key = readOpenRouterKey();
  if (!key) return null;
  const [keyReply, creditsReply] = await Promise.all([
    fetchJson("https://openrouter.ai/api/v1/key", key),
    fetchJson("https://openrouter.ai/api/v1/credits", key),
  ]);
  const keyData = (keyReply?.data ?? null) as Record<string, unknown> | null;
  const creditsData = (creditsReply?.data ?? null) as Record<string, unknown> | null;
  if (!keyData && !creditsData) {
    return {
      id: "openrouter",
      name: "OpenRouter",
      connected: true,
      fetchedAt: Date.now(),
      keyUsageUsd: null,
      keyLimitUsd: null,
      keyRemainingUsd: null,
      keyUsageDailyUsd: null,
      keyUsageWeeklyUsd: null,
      keyUsageMonthlyUsd: null,
      accountTotalCreditsUsd: null,
      accountTotalUsageUsd: null,
      accountRemainingUsd: null,
      byokUsageUsd: null,
      isFreeTier: null,
      error: "OpenRouter usage endpoints did not answer.",
    };
  }
  const optional = (value: unknown): number | null => {
    if (value === null || value === undefined) return null;
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const totalCredits = optional(creditsData?.total_credits);
  const totalUsage = optional(creditsData?.total_usage);
  return {
    id: "openrouter",
    name: "OpenRouter",
    connected: true,
    fetchedAt: Date.now(),
    keyUsageUsd: optional(keyData?.usage),
    keyLimitUsd: optional(keyData?.limit),
    keyRemainingUsd: optional(keyData?.limit_remaining),
    keyUsageDailyUsd: optional(keyData?.usage_daily),
    keyUsageWeeklyUsd: optional(keyData?.usage_weekly),
    keyUsageMonthlyUsd: optional(keyData?.usage_monthly),
    accountTotalCreditsUsd: totalCredits,
    accountTotalUsageUsd: totalUsage,
    accountRemainingUsd: totalCredits !== null && totalUsage !== null ? totalCredits - totalUsage : null,
    byokUsageUsd: optional(keyData?.byok_usage),
    isFreeTier: typeof keyData?.is_free_tier === "boolean" ? keyData.is_free_tier : null,
  };
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function sumBy(entries: UsageTurn[], field: keyof Pick<UsageTurn, "costUsd" | "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "reasoningTokens" | "totalTokens">): number {
  return entries.reduce((sum, entry) => sum + entry[field], 0);
}

export async function getUsageSummary(budgetUsd = 100): Promise<UsageSummary> {
  const transcriptTurns = scanLocalApiTurns();
  // Merge legacy ledger entries, skipping ones already covered by transcript
  // entries (the same conversation turn within two minutes) to avoid double counting.
  const ledgerEntries = readEntries()
    .filter(
      (entry) =>
        !transcriptTurns.some(
          (turn) =>
            turn.conversationId === entry.conversationId &&
            Math.abs(turn.ts - entry.ts) < 120_000 &&
            turn.costUsd > 0,
        ),
    )
    .map<UsageTurn>((entry) => ({
      ts: entry.ts,
      conversationId: entry.conversationId,
      model: entry.model,
      provider: "ledger",
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      costUsd: entry.costUsd,
    }));
  const entries = [...transcriptTurns, ...ledgerEntries].sort((a, b) => a.ts - b.ts);
  const now = new Date();
  const thisMonth = monthKey(now);
  const todayKey = now.toDateString();
  const monthEntries = entries.filter((entry) => monthKey(new Date(entry.ts)) === thisMonth);
  const monthUsd = sumBy(monthEntries, "costUsd");
  const todayUsd = sumBy(
    monthEntries.filter((entry) => new Date(entry.ts).toDateString() === todayKey),
    "costUsd",
  );
  const budget = Math.max(0, Number.isFinite(budgetUsd) ? budgetUsd : 100);
  const percent = budget > 0 ? (monthUsd / budget) * 100 : 0;
  const level: UsageSummary["level"] =
    percent >= 100 ? "over" : percent >= 95 ? "warn95" : percent >= 85 ? "warn85" : percent >= 70 ? "warn70" : "ok";
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const projectedUsd = (monthUsd / Math.max(1, now.getDate())) * daysInMonth;

  const models = new Map<string, UsageModelRow>();
  for (const entry of monthEntries) {
    const key = `${entry.provider}|${entry.model}`;
    const current = models.get(key) ?? {
      model: entry.model,
      provider: entry.provider,
      turns: 0,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
    };
    current.turns += 1;
    current.costUsd += entry.costUsd;
    current.inputTokens += entry.inputTokens;
    current.outputTokens += entry.outputTokens;
    current.cacheReadTokens += entry.cacheReadTokens;
    current.cacheWriteTokens += entry.cacheWriteTokens;
    current.reasoningTokens += entry.reasoningTokens;
    current.totalTokens += entry.totalTokens;
    models.set(key, current);
  }
  const byModel = [...models.values()].sort((a, b) => b.costUsd - a.costUsd);
  const providers: ProviderUsage[] = [];
  try {
    const openRouter = await getOpenRouterUsage();
    if (openRouter) providers.push(openRouter);
  } catch {
    // provider lookup is best effort
  }

  return {
    month: thisMonth,
    monthUsd,
    todayUsd,
    budgetUsd: budget,
    percent,
    level,
    projectedUsd,
    turns: monthEntries.length,
    monthInputTokens: sumBy(monthEntries, "inputTokens"),
    monthOutputTokens: sumBy(monthEntries, "outputTokens"),
    monthCacheReadTokens: sumBy(monthEntries, "cacheReadTokens"),
    monthCacheWriteTokens: sumBy(monthEntries, "cacheWriteTokens"),
    monthReasoningTokens: sumBy(monthEntries, "reasoningTokens"),
    monthTotalTokens: sumBy(monthEntries, "totalTokens"),
    allTimeUsd: sumBy(entries, "costUsd"),
    allTimeTurns: entries.length,
    allTimeTotalTokens: sumBy(entries, "totalTokens"),
    byModel,
    recent: [...monthEntries].slice(-30).reverse(),
    providers,
  };
}
