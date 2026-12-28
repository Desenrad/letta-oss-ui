/*
 * Long-run supervisor: the harness, not a prompt, keeps a long research or
 * build task moving. It persists a plan/progress workspace, verifies concrete
 * completion gates, continues automatically across turns, detects stalls, and
 * stops on caps or user cancellation.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { ChatRow, ChatToolRow, SupervisorMode, SupervisorState, SupervisorVerifier } from "../types.js";

type SupervisorHooks = {
  emit: (conversationId: string, state: SupervisorState | null) => void;
  continueRun: (conversationId: string) => void;
  isTurnActive: (conversationId: string) => boolean;
};

let hooks: SupervisorHooks | null = null;

export function configureSupervisorHooks(next: SupervisorHooks): void {
  hooks = next;
}

const states = new Map<string, SupervisorState>();
const timers = new Map<string, NodeJS.Timeout>();

const CAPS: Record<SupervisorMode, { maxTurns: number; maxMinutes: number }> = {
  research: { maxTurns: 14, maxMinutes: 90 },
  long: { maxTurns: 24, maxMinutes: 480 },
};

/** Minimum evidence for a research run. These are harness gates, not prompt wishes. */
export const RESEARCH_GATES = {
  minQueries: 6,
  minPages: 4,
  minUrls: 10,
  reportMinChars: 2500,
  reportMinHeadings: 4,
  reportMinUrls: 5,
};

function sanitize(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function runDir(cwd: string, conversationId: string): string {
  return join(cwd, ".letta", "runs", sanitize(conversationId));
}

function statePath(state: Pick<SupervisorState, "workspace">): string {
  return join(state.workspace, "state.json");
}

function hashText(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 16);
}

function readTextIfExists(path: string | undefined): string | null {
  if (!path || !existsSync(path)) return null;
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function notify(state: SupervisorState | null, conversationId?: string): void {
  const id = conversationId ?? (state ? state.conversationId : "");
  hooks?.emit(id, state);
}

function publicState(state: SupervisorState): SupervisorState {
  return { ...state };
}

export function parsePlanMarkdown(text: string): Array<{ text: string; done: boolean }> {
  const items: Array<{ text: string; done: boolean }> = [];
  for (const match of text.matchAll(/^\s*[-*]\s*\[( |x|X)\]\s+(.+?)\s*$/gm)) {
    items.push({ text: match[2] ?? "", done: match[1]?.toLowerCase() === "x" });
  }
  return items;
}

function readPlanSummary(state: SupervisorState): { items: Array<{ text: string; done: boolean }>; done: number; total: number } {
  const text = readTextIfExists(state.planPath) ?? "";
  const items = parsePlanMarkdown(text);
  const done = items.filter((item) => item.done).length;
  return { items, done, total: items.length };
}

function planTemplate(mode: SupervisorMode, goal: string, deliverablePath?: string): string {
  const lines = [
    "# Long-Run Plan",
    "",
    `**Mode:** ${mode}`,
    `**Goal:** ${goal.replace(/\s+/g, " ").trim()}`,
    "",
    "Update this checklist as work is verified. Check a box only when its evidence exists.",
    "",
    "## Checklist",
  ];
  if (mode === "research") {
    lines.push(
      "- [ ] Define 4-6 concrete research questions and initial hypotheses in PROGRESS.md",
      "- [ ] Sweep primary sources for every question (at least 2 independent sources each)",
      "- [ ] Read full primary sources/code for every major claim and record claims + URLs",
      "- [ ] Follow up contradictions and important holes with additional sweeps",
      deliverablePath
        ? `- [ ] Write the complete deliverable to ${deliverablePath} and verify it on disk`
        : "- [ ] Write the complete deliverable and verify it on disk",
      "- [ ] Run a final coverage audit against every research question and list remaining gaps",
    );
  } else {
    lines.push(
      "- [ ] Restate the deliverable, constraints and acceptance criteria",
      "- [ ] Explore options and record a concrete execution plan",
      "- [ ] Build a complete first pass of the deliverable",
      "- [ ] Verify with real checks (tests/build/inspect outputs)",
      "- [ ] Critique weak spots and refine them",
      deliverablePath
        ? `- [ ] Final verification and confirm ${deliverablePath} is complete`
        : "- [ ] Final verification and deliverable check",
    );
  }
  lines.push("", "## Notes", "- Keep decisions, evidence and dead ends in PROGRESS.md.", "");
  return lines.join("\n");
}

/** Find a likely deliverable path mentioned in the user's request. */
export function extractDeliverablePath(goal: string, cwd: string): string | undefined {
  const ext = "md|markdown|txt|rst|html|json|csv|pdf|docx|svg|png|py|ts|tsx|js|jsx|css|yaml|yml|toml";
  const candidates: Array<{ raw: string; score: number }> = [];
  const push = (raw: string, index: number) => {
    const value = raw.trim().replace(/^["'`]+|["'`,;:.)]+$/g, "");
    if (!value || /^https?:\/\//i.test(value)) return;
    if (!new RegExp(`\\.(${ext})$`, "i").test(value)) return;
    if (value.includes("..") || value.includes("node_modules") || value.startsWith(".git")) return;
    let score = 0;
    const before = goal.slice(Math.max(0, index - 48), index).toLowerCase();
    if (/(write|save|deliver|output|report|create|dump|put).{0,24}(to|in|at)?\s*$/.test(before)) score += 4;
    if (/(notes|docs|reports?|research|output|deliverables?|reference)[\\/]/i.test(value)) score += 3;
    if (/^[a-zA-Z]:[\\/]/.test(value)) score += 1;
    candidates.push({ raw: value, score });
  };

  for (const match of goal.matchAll(/`([^`\n]+)`/g)) {
    push(match[1] ?? "", match.index ?? 0);
  }
  const plain = goal.matchAll(
    new RegExp(
      `(?:[A-Za-z]:[\\\\/]|\\.{0,2}[\\\\/])?[A-Za-z0-9_.-]+(?:[\\\\/][A-Za-z0-9_.-]+)+\\.(?:${ext})\\b`,
      "gi",
    ),
  );
  for (const match of plain) push(match[0], match.index ?? 0);

  if (candidates.length === 0) return undefined;
  candidates.sort((a, b) => b.score - a.score);
  const chosen = candidates[0]!.raw.replace(/\\/g, "/");
  return isAbsolute(chosen) ? resolve(chosen) : resolve(cwd, chosen);
}

function countHeadings(text: string): number {
  return (text.match(/^#{1,3}\s+\S/gm) ?? []).length;
}

function uniqueUrls(text: string): string[] {
  const urls = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s)\]>'"`]+/gi)) {
    const url = (match[0] ?? "").replace(/[.,;:]+$/, "");
    if (url.length > 12) urls.add(url);
  }
  return [...urls];
}

function stableValue(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableValue(record[key])}`)
    .join(",")}}`;
}

function collectTurnEvidence(
  state: SupervisorState,
  rows: ChatRow[],
): { addedQueries: number; addedPages: number; addedUrls: number; repeatedAction: number; toolCalls: number } {
  const research = state.research ?? { queries: [], pages: [], urls: [] };
  const queries = new Set(research.queries);
  const pages = new Set(research.pages);
  const urls = new Set(research.urls);
  const before = { queries: queries.size, pages: pages.size, urls: urls.size };
  const actionCounts = new Map<string, number>();
  let toolCalls = 0;
  for (const row of rows) {
    if (row.kind !== "tool_call") continue;
    const tool = row as ChatToolRow;
    toolCalls += 1;
    const name = tool.toolName.toLowerCase();
    const actionKey = `${name}:${stableValue(tool.toolInput).slice(0, 500)}`;
    actionCounts.set(actionKey, (actionCounts.get(actionKey) ?? 0) + 1);
    const isSearch = name.includes("web_search") || name === "search" || name.includes("search_web");
    const isPageRead =
      name.includes("read_webpage") || name.includes("fetch_webpage") || name.includes("read_url") || name.includes("webpage");
    if (isSearch) {
      const query = typeof tool.toolInput.query === "string" ? tool.toolInput.query.trim() : "";
      if (query) queries.add(query);
    }
    if (isPageRead) {
      const url = typeof tool.toolInput.url === "string" ? tool.toolInput.url.trim() : "";
      if (url) {
        pages.add(url);
        urls.add(url);
      }
    }
    if (isSearch || isPageRead) {
      for (const url of uniqueUrls(tool.result?.content ?? "")) urls.add(url);
    }
  }
  const repeatedAction = Math.max(0, ...actionCounts.values());
  state.research = {
    queries: [...queries].slice(0, 200),
    pages: [...pages].slice(0, 200),
    urls: [...urls].slice(0, 400),
  };
  return {
    addedQueries: queries.size - before.queries,
    addedPages: pages.size - before.pages,
    addedUrls: urls.size - before.urls,
    repeatedAction,
    toolCalls,
  };
}

function artifactHash(state: SupervisorState): string {
  // PROGRESS.md is appended by the harness after every turn, so it cannot be
  // part of the progress signal; PLAN.md and the deliverable reflect agent work.
  const plan = readTextIfExists(state.planPath) ?? "";
  const deliverable = readTextIfExists(state.deliverablePath) ?? "";
  return hashText(`${plan}\n---\n${deliverable}`);
}

function turnFingerprint(rows: ChatRow[]): string {
  const calls = rows
    .filter((row): row is ChatToolRow => row.kind === "tool_call")
    .map((row) => `${row.toolName}:${stableValue(row.toolInput).slice(0, 300)}:${(row.result?.content ?? "").slice(0, 160)}`);
  return hashText(calls.join("|"));
}

function parseAgentStatus(text: string): "continue" | "complete" | "blocked" | null {
  const matches = [...text.matchAll(/SUPERVISOR_STATUS\s*:\s*(continue|complete|blocked)\b/gi)];
  const last = matches.at(-1)?.[1]?.toLowerCase();
  return last === "continue" || last === "complete" || last === "blocked" ? last : null;
}

export function verifyRun(state: SupervisorState): SupervisorVerifier {
  const checks: SupervisorVerifier["checks"] = [];
  const reasons: string[] = [];
  const add = (name: string, ok: boolean, detail: string) => {
    checks.push({ name, ok, detail });
    if (!ok) reasons.push(`${name}: ${detail}`);
  };

  const plan = readPlanSummary(state);
  add(
    "plan",
    plan.total > 0 && plan.done === plan.total,
    plan.total === 0 ? "PLAN.md has no checklist items" : `${plan.done}/${plan.total} checked in PLAN.md`,
  );

  if (state.mode === "research") {
    const queries = state.research?.queries.length ?? 0;
    const pages = state.research?.pages.length ?? 0;
    const urls = state.research?.urls.length ?? 0;
    add(
      "search coverage",
      queries >= RESEARCH_GATES.minQueries,
      `${queries}/${RESEARCH_GATES.minQueries} distinct search queries`,
    );
    add(
      "source reading",
      pages >= RESEARCH_GATES.minPages,
      `${pages}/${RESEARCH_GATES.minPages} full pages read via read_webpage`,
    );
    add(
      "source breadth",
      urls >= RESEARCH_GATES.minUrls,
      `${urls}/${RESEARCH_GATES.minUrls} distinct source URLs collected`,
    );
  }

  if (state.deliverablePath) {
    if (!existsSync(state.deliverablePath)) {
      add("deliverable", false, `missing file ${state.deliverablePath}`);
    } else {
      let size: number;
      try {
        size = statSync(state.deliverablePath).size;
      } catch {
        size = 0;
      }
      if (state.mode === "research") {
        const text = readTextIfExists(state.deliverablePath) ?? "";
        const headings = countHeadings(text);
        const urls = uniqueUrls(text).length;
        add("deliverable", size > 0, `report exists (${size} bytes)`);
        add(
          "report depth",
          size >= RESEARCH_GATES.reportMinChars,
          `${size}/${RESEARCH_GATES.reportMinChars} bytes`,
        );
        add(
          "report structure",
          headings >= RESEARCH_GATES.reportMinHeadings,
          `${headings}/${RESEARCH_GATES.reportMinHeadings} headings`,
        );
        add(
          "report citations",
          urls >= RESEARCH_GATES.reportMinUrls,
          `${urls}/${RESEARCH_GATES.reportMinUrls} distinct URLs in report`,
        );
      } else {
        add("deliverable", size > 0, size > 0 ? `deliverable exists (${size} bytes)` : "deliverable is empty");
      }
    }
  }

  return { ok: reasons.length === 0, reasons, checks };
}

function planLines(state: SupervisorState, limit = 8): string {
  const plan = readPlanSummary(state);
  if (plan.items.length === 0) return "- (PLAN.md has no checklist items)";
  return plan.items
    .slice(0, limit)
    .map((item) => `- [${item.done ? "x" : " "}] ${item.text}`)
    .join("\n");
}

function evidenceSummary(state: SupervisorState): string {
  const r = state.research;
  return `queries=${r?.queries.length ?? 0} fullPageReads=${r?.pages.length ?? 0} urls=${r?.urls.length ?? 0}`;
}

export function buildStartBlock(state: SupervisorState): string {
  const modeLabel = state.mode === "research" ? "research" : "long-task";
  return [
    `<supervisor-start mode="${state.mode}">`,
    `The harness has started a ${modeLabel} supervisor for this request. It will verify completion and continue automatically for up to ${state.maxTurns} turns / ${state.maxMinutes} minutes; do not wait for the user to say continue.`,
    `Workspace: ${state.workspace}`,
    `Plan checklist: ${state.planPath}`,
    `Progress log: ${state.progressPath}`,
    state.deliverablePath ? `Deliverable path: ${state.deliverablePath}` : "Deliverable path: (not specified; state it in PLAN.md)",
    "On the first turn: refine PLAN.md if needed, record your initial plan/questions in PROGRESS.md, then work normally. The harness checks concrete gates, not self-reported completion.",
    "End every turn with one line: SUPERVISOR_STATUS: continue | complete | blocked",
    "</supervisor-start>",
  ].join("\n");
}

export function buildContinuationBlock(state: SupervisorState): string {
  const nextTurn = state.turnsCompleted + 1;
  const modeLabel = state.mode === "research" ? "research" : "long-task";
  const gate = state.verifier?.reasons.length
    ? state.verifier.reasons.map((reason) => `- ${reason}`).join("\n")
    : "- (none yet)";
  return [
    `<supervisor-continuation mode="${state.mode}" turn="${nextTurn}">`,
    `Automatic ${modeLabel} supervisor continuation (turn ${nextTurn}/${state.maxTurns}). The user is not asking again; keep working from durable state instead of starting over.`,
    `Goal: ${state.goal}`,
    `Workspace: ${state.workspace}`,
    `Plan checklist: ${state.planPath}`,
    `Progress log: ${state.progressPath}`,
    state.deliverablePath ? `Deliverable: ${state.deliverablePath}` : "Deliverable: see PLAN.md",
    state.mode === "research" ? `Evidence so far: ${evidenceSummary(state)}` : "",
    "",
    "Plan status:",
    planLines(state),
    "",
    "Harness gate feedback from the previous turn:",
    gate,
    state.message ? `Supervisor note: ${state.message}` : "",
    "",
    "This turn:",
    "1. Read PLAN.md and PROGRESS.md first.",
    "2. Continue from the first unchecked task or unresolved gate reason above; do not repeat completed work.",
    state.mode === "research"
      ? "3. Make concrete research progress: search and READ primary sources (use read_webpage, not snippets alone), record URLs/claims, chase contradictions/holes, and update the deliverable file."
      : "3. Make concrete implementation/design progress and verify it with real checks.",
    "4. Update PLAN.md checkboxes only for work actually verified, append decisions/evidence/dead ends to PROGRESS.md, and keep the deliverable complete.",
    "5. Run real verification, then end with exactly one line: SUPERVISOR_STATUS: continue | complete | blocked",
    "6. If blocked, name exactly what only the user can provide. Do not say 'I have enough' unless the harness gates above are satisfied.",
    "</supervisor-continuation>",
    `[Supervisor continuation - turn ${nextTurn}]`,
  ]
    .filter((line, index, arr) => !(line === "" && arr[index - 1] === ""))
    .join("\n");
}

function appendProgress(state: SupervisorState, lines: string[]): void {
  try {
    appendFileSync(state.progressPath, `\n### Turn ${state.turnsCompleted} - ${new Date().toISOString()}\n${lines.join("\n")}\n`, "utf8");
  } catch {
    // progress logging is best effort
  }
}

function saveState(state: SupervisorState): void {
  state.updatedAt = Date.now();
  try {
    writeFileSync(statePath(state), JSON.stringify(state, null, 2), "utf8");
  } catch {
    // state remains in memory if disk write fails
  }
}

function clearTimer(conversationId: string): void {
  const timer = timers.get(conversationId);
  if (timer) clearTimeout(timer);
  timers.delete(conversationId);
}

function scheduleContinue(state: SupervisorState): void {
  clearTimer(state.conversationId);
  state.status = "continuing";
  state.nextTurnAt = Date.now() + 1800;
  saveState(state);
  notify(publicState(state));
  const timer = setTimeout(() => {
    timers.delete(state.conversationId);
    const current = states.get(state.conversationId);
    if (!current || (current.status !== "continuing" && current.status !== "running")) return;
    if (hooks?.isTurnActive(state.conversationId)) {
      scheduleContinue(current);
      return;
    }
    current.nextTurnAt = undefined;
    saveState(current);
    hooks?.continueRun(state.conversationId);
  }, 1800);
  timers.set(state.conversationId, timer);
}

export function startSupervisor(input: {
  conversationId: string;
  mode: SupervisorMode;
  goal: string;
  cwd: string;
  searchMode?: "auto" | "always" | "off";
}): SupervisorState {
  clearTimer(input.conversationId);
  const workspace = runDir(input.cwd, input.conversationId);
  mkdirSync(workspace, { recursive: true });
  const caps = CAPS[input.mode];
  const deliverablePath = extractDeliverablePath(input.goal, input.cwd);
  const now = Date.now();
  const state: SupervisorState = {
    conversationId: input.conversationId,
    mode: input.mode,
    status: "running",
    goal: input.goal,
    cwd: input.cwd,
    ...(input.searchMode ? { searchMode: input.searchMode } : {}),
    workspace,
    planPath: join(workspace, "PLAN.md"),
    progressPath: join(workspace, "PROGRESS.md"),
    ...(deliverablePath ? { deliverablePath } : {}),
    startedAt: now,
    updatedAt: now,
    turnsCompleted: 0,
    maxTurns: caps.maxTurns,
    maxMinutes: caps.maxMinutes,
    message:
      input.mode === "research"
        ? "Research supervisor active; will auto-continue until evidence and deliverable gates pass."
        : "Long-task supervisor active; will auto-continue until the plan and deliverable are verified.",
    planDone: 0,
    planTotal: 0,
    planItems: [],
    research: { queries: [], pages: [], urls: [] },
    noProgress: 0,
  };
  writeFileSync(state.planPath, planTemplate(input.mode, input.goal, deliverablePath), "utf8");
  writeFileSync(
    state.progressPath,
    [
      "# Long-Run Progress",
      "",
      `- Mode: ${input.mode}`,
      `- Started: ${new Date(now).toISOString()}`,
      `- Goal: ${input.goal.replace(/\s+/g, " ").trim()}`,
      `- Workspace: ${workspace}`,
      deliverablePath ? `- Deliverable: ${deliverablePath}` : "- Deliverable: see PLAN.md",
      "",
      "Keep decisions, sources, verification output, and dead ends here. The harness appends a turn log after each turn.",
      "",
    ].join("\n"),
    "utf8",
  );
  states.set(input.conversationId, state);
  state.lastArtifactHash = artifactHash(state);
  saveState(state);
  notify(publicState(state));
  return state;
}

export function getActiveSupervisor(conversationId: string): SupervisorState | undefined {
  return states.get(conversationId);
}

export function loadSupervisorState(conversationId: string, cwd: string): SupervisorState | null {
  const cached = states.get(conversationId);
  if (cached) return cached;
  const path = join(runDir(cwd, conversationId), "state.json");
  if (!existsSync(path)) return null;
  try {
    const state = JSON.parse(readFileSync(path, "utf8")) as SupervisorState;
    state.workspace = runDir(cwd, conversationId);
    state.planPath = join(state.workspace, "PLAN.md");
    state.progressPath = join(state.workspace, "PROGRESS.md");
    state.cwd = cwd;
    // Raise legacy caps so long overnight runs are not cut off at an hour.
    const caps = CAPS[state.mode] ?? CAPS.long;
    if ((state.maxTurns ?? 0) < caps.maxTurns) state.maxTurns = caps.maxTurns;
    if ((state.maxMinutes ?? 0) < caps.maxMinutes) state.maxMinutes = caps.maxMinutes;
    const plan = readPlanSummary(state);
    state.planItems = plan.items;
    state.planDone = plan.done;
    state.planTotal = plan.total;
    // An app/server restart loses the auto-continue timer. Make that visible
    // instead of leaving a supposedly running supervisor permanently idle.
    if ((state.status === "running" || state.status === "continuing") && !hooks?.isTurnActive(conversationId)) {
      state.status = "paused";
      state.message = "Paused after app restart; resume to continue the run.";
      saveState(state);
    }
    states.set(conversationId, state);
    return state;
  } catch {
    return null;
  }
}

export function getSupervisorStateFor(conversationId: string, cwd: string): SupervisorState | null {
  const state = loadSupervisorState(conversationId, cwd);
  if (!state) return null;
  const plan = readPlanSummary(state);
  state.planItems = plan.items;
  state.planDone = plan.done;
  state.planTotal = plan.total;
  return publicState(state);
}

export function stopSupervisor(conversationId: string, cwd?: string): boolean {
  clearTimer(conversationId);
  const state = (cwd ? loadSupervisorState(conversationId, cwd) : null) ?? states.get(conversationId);
  if (!state) return false;
  state.status = "stopped";
  state.nextTurnAt = undefined;
  state.message = "Stopped by the user. Plan and progress files remain in the run workspace.";
  saveState(state);
  notify(publicState(state));
  return true;
}

export function resumeSupervisor(conversationId: string, cwd: string): SupervisorState | null {
  const state = loadSupervisorState(conversationId, cwd);
  if (!state) return null;
  if (state.status === "completed") return publicState(state);
  if (state.status === "running" && hooks?.isTurnActive(conversationId)) return publicState(state);
  // An explicit resume is also a fresh budget: extend caps that were already
  // reached instead of immediately stopping again after one turn.
  const caps = CAPS[state.mode] ?? CAPS.long;
  const elapsedMinutes = Math.max(0, (Date.now() - state.startedAt) / 60_000);
  if (state.turnsCompleted >= state.maxTurns) {
    state.maxTurns = state.turnsCompleted + caps.maxTurns;
  }
  if (elapsedMinutes >= state.maxMinutes) {
    state.maxMinutes = Math.ceil(elapsedMinutes) + caps.maxMinutes;
  }
  state.noProgress = 0;
  state.lastError = undefined;
  state.message = "Resumed by the user.";
  // scheduleContinue itself waits while a turn is active, so Resume works even
  // when clicked during a manual turn instead of silently doing nothing.
  scheduleContinue(state);
  return publicState(state);
}

export function markSupervisorFailed(conversationId: string, message: string): void {
  clearTimer(conversationId);
  const state = states.get(conversationId);
  if (!state) return;
  state.status = "failed";
  state.message = message;
  state.lastError = message;
  state.nextTurnAt = undefined;
  appendProgress(state, [`- Result: failed - ${message}`]);
  saveState(state);
  notify(publicState(state));
}

export function dismissSupervisor(conversationId: string): void {
  clearTimer(conversationId);
  const state = states.get(conversationId);
  if (state) {
    try {
      rmSync(statePath(state), { force: true });
    } catch {
      // best effort
    }
  }
  states.delete(conversationId);
  notify(null, conversationId);
}

/** Called by the runtime when a supervisor continuation turn needs its prompt. */
export function continuationPrompt(conversationId: string): string | null {
  const state = states.get(conversationId);
  if (!state) return null;
  return buildContinuationBlock(state);
}

/** Called by the runtime after every finished turn; returns true if the turn belonged to a run. */
export function handleSupervisorTurnFinished(
  conversationId: string,
  rows: ChatRow[],
  outcome: { cancelled?: boolean; error?: string },
): boolean {
  const state = states.get(conversationId);
  if (!state) return false;
  if (!["running", "continuing", "paused"].includes(state.status)) return false;
  clearTimer(conversationId);
  state.nextTurnAt = undefined;
  state.turnsCompleted += 1;
  const now = Date.now();
  const elapsedMs = now - state.startedAt;

  if (outcome.cancelled) {
    state.status = "stopped";
    state.message = "Stopped by the user during a turn.";
    saveState(state);
    notify(publicState(state));
    return true;
  }
  if (outcome.error) {
    state.status = "failed";
    state.message = `Turn failed: ${outcome.error}`;
    state.lastError = outcome.error;
    appendProgress(state, [`- Result: failed - ${outcome.error}`]);
    saveState(state);
    notify(publicState(state));
    return true;
  }

  const previousFingerprint = state.lastFingerprint;
  const previousArtifact = state.lastArtifactHash;
  const evidence = collectTurnEvidence(state, rows);
  const fingerprint = turnFingerprint(rows);
  const currentArtifact = artifactHash(state);
  const assistantText = rows
    .filter((row) => row.kind === "assistant")
    .map((row) => ("text" in row ? row.text : ""))
    .join("\n");
  const agentStatus = parseAgentStatus(assistantText);
  const verdict = verifyRun(state);
  state.verifier = verdict;
  const plan = readPlanSummary(state);
  state.planItems = plan.items;
  state.planDone = plan.done;
  state.planTotal = plan.total;

  const toolProgress =
    evidence.toolCalls > 0 && (!previousFingerprint || fingerprint !== previousFingerprint);
  const madeProgress =
    currentArtifact !== previousArtifact ||
    evidence.addedQueries > 0 ||
    evidence.addedPages > 0 ||
    evidence.addedUrls > 0 ||
    toolProgress;
  state.noProgress = madeProgress ? 0 : (state.noProgress ?? 0) + 1;
  state.lastFingerprint = fingerprint;
  state.lastArtifactHash = currentArtifact;

  appendProgress(state, [
    `- Completed turns: ${state.turnsCompleted}/${state.maxTurns}`,
    `- Agent status: ${agentStatus ?? "not stated"}`,
    `- Verifier: ${verdict.ok ? "PASS" : verdict.reasons.join("; ")}`,
    `- Plan: ${plan.done}/${plan.total}`,
    state.mode === "research" ? `- Evidence: ${evidenceSummary(state)}` : "",
    `- Tool calls this turn: ${evidence.toolCalls}; new queries/pages/urls: ${evidence.addedQueries}/${evidence.addedPages}/${evidence.addedUrls}`,
    evidence.repeatedAction >= 4 ? `- Warning: repeated identical tool action ${evidence.repeatedAction}x` : "",
  ]);

  if (agentStatus === "blocked") {
    state.status = "blocked";
    state.message = "Agent reported it is blocked on something only the user can provide.";
    saveState(state);
    notify(publicState(state));
    return true;
  }

  if (verdict.ok) {
    state.status = "completed";
    state.message = `Verified complete after ${state.turnsCompleted} turn${state.turnsCompleted === 1 ? "" : "s"}.`;
    saveState(state);
    notify(publicState(state));
    return true;
  }

  if (state.turnsCompleted >= state.maxTurns) {
    state.status = "stopped";
    state.message = `Stopped at the ${state.maxTurns}-turn cap; gates still unmet: ${verdict.reasons.join("; ")}`;
    saveState(state);
    notify(publicState(state));
    return true;
  }
  if (elapsedMs >= state.maxMinutes * 60_000) {
    state.status = "stopped";
    state.message = `Stopped at the ${state.maxMinutes}-minute cap; gates still unmet: ${verdict.reasons.join("; ")}`;
    saveState(state);
    notify(publicState(state));
    return true;
  }
  if (evidence.repeatedAction >= 4) {
    state.status = "stalled";
    state.message = `Stopped: the same tool action repeated ${evidence.repeatedAction} times without progress.`;
    saveState(state);
    notify(publicState(state));
    return true;
  }
  if (state.noProgress >= 2) {
    state.status = "stalled";
    state.message = "Stopped: no new evidence or artifact changes for two consecutive turns.";
    saveState(state);
    notify(publicState(state));
    return true;
  }

  state.status = "continuing";
  state.message =
    agentStatus === "complete"
      ? "Agent reported complete, but harness gates are not met yet; continuing with gate feedback."
      : `Continuing to turn ${state.turnsCompleted + 1}/${state.maxTurns} (${verdict.reasons[0] ?? "keep going"}).`;
  saveState(state);
  scheduleContinue(state);
  return true;
}

export function formatSupervisorClock(state: SupervisorState): string {
  const seconds = Math.max(0, Math.round((Date.now() - state.startedAt) / 1000));
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}
