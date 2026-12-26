/* API usage ledger and monthly budget summary for the Usage settings tab. */
// Monthly API usage ledger: records per-turn provider cost (SDK result.totalCostUsd)
// and summarizes the current month against the configured budget.
import { app } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type UsageEntry = {
  ts: number;
  conversationId: string;
  model: string;
  costUsd: number;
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
  byModel: Array<{ model: string; costUsd: number; turns: number }>;
  recent: UsageEntry[];
};

function ledgerPath(): string {
  return join(app.getPath("userData"), "usage-ledger.json");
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

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function getUsageSummary(budgetUsd = 100): UsageSummary {
  const entries = readEntries();
  const now = new Date();
  const thisMonth = monthKey(now);
  const todayKey = now.toDateString();
  const monthEntries = entries.filter((entry) => monthKey(new Date(entry.ts)) === thisMonth);
  const monthUsd = monthEntries.reduce((sum, entry) => sum + entry.costUsd, 0);
  const todayUsd = monthEntries
    .filter((entry) => new Date(entry.ts).toDateString() === todayKey)
    .reduce((sum, entry) => sum + entry.costUsd, 0);
  const budget = Math.max(0, Number.isFinite(budgetUsd) ? budgetUsd : 100);
  const percent = budget > 0 ? (monthUsd / budget) * 100 : 0;
  const level: UsageSummary["level"] =
    percent >= 100 ? "over" : percent >= 95 ? "warn95" : percent >= 85 ? "warn85" : percent >= 70 ? "warn70" : "ok";
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const projectedUsd = (monthUsd / Math.max(1, now.getDate())) * daysInMonth;
  const models = new Map<string, { costUsd: number; turns: number }>();
  for (const entry of monthEntries) {
    const current = models.get(entry.model) ?? { costUsd: 0, turns: 0 };
    current.costUsd += entry.costUsd;
    current.turns += 1;
    models.set(entry.model, current);
  }
  const byModel = [...models.entries()]
    .map(([model, value]) => ({ model, ...value }))
    .sort((a, b) => b.costUsd - a.costUsd);
  return {
    month: thisMonth,
    monthUsd,
    todayUsd,
    budgetUsd: budget,
    percent,
    level,
    projectedUsd,
    turns: monthEntries.length,
    byModel,
    recent: monthEntries.slice(-20).reverse(),
  };
}