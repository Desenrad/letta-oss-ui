/* Formatting helpers shared by chat/memory/models: paths, durations, model labels/speeds, tool-call summaries, fit labels. */
import type { ModelOption } from "../types";

const isWindows = window.bridge.platform === "win32";

/** Last two segments of a path, enough to recognize a project folder. */
export function shortPath(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 2) return path;
  return `${isWindows ? "" : ".../"}${parts.slice(-2).join("/")}`;
}

export function folderName(path: string): string {
  return path.split(/[\\/]+/).filter(Boolean).pop() ?? path;
}

/**
 * Elapsed time for counters: seconds under a minute, then minutes, then hours
 * with the leftover minutes ("2h 05m"). Rounds down, so a counter never shows
 * time that has not happened yet.
 */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${String(rest).padStart(2, "0")}m`;
}

export function relativeTime(timestamp: number, now = Date.now()): string {
  if (!timestamp) return "";
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function modelLabel(handle: string | null, models: ModelOption[]): string {
  if (!handle) return "Default model";
  const match = models.find((model) => model.handle === handle || model.id === handle);
  return match?.label ?? handle.split("/").pop() ?? handle;
}

/** Input fields that best describe a tool call, in priority order. */
const SUMMARY_KEYS = [
  "command",
  "cmd",
  "file_path",
  "path",
  "pattern",
  "query",
  "url",
  "description",
  "prompt",
];

/** One line describing what a tool call is doing, whatever toolset the model uses. */
export function toolSummary(input: Record<string, unknown>): string {
  for (const key of SUMMARY_KEYS) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      return value.join(" ");
    }
  }
  return "";
}

/**
 * Show paths inside the chat's working folder relative to it. Tools report
 * absolute paths, which push the part that matters out of view.
 */
export function relativeToFolder(text: string, folder: string): string {
  const root = folder.replace(/[\\/]+$/, "");
  if (!root) return text;
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    text
      .replace(new RegExp(`${escaped}[\\\\/]`, "g"), "")
      // The folder itself, but not a sibling whose name starts the same way.
      .replace(new RegExp(`${escaped}(?=$|[\\s"'])`, "g"), ".")
  );
}

/** Line counts for a write or edit, so a row can say how big the change is. */
export function changeSize(input: Record<string, unknown>): { added: number; removed: number } | null {
  const lines = (value: unknown) =>
    typeof value === "string" && value.length > 0 ? value.split("\n").length : 0;
  let added = 0;
  let removed = 0;
  let seen = false;
  if (typeof input.content === "string") {
    added += lines(input.content);
    seen = true;
  }
  if (typeof input.new_string === "string") {
    added += lines(input.new_string);
    seen = true;
  }
  if (typeof input.old_string === "string") {
    removed += lines(input.old_string);
    seen = true;
  }
  if (Array.isArray(input.edits)) {
    for (const edit of input.edits as Array<Record<string, unknown>>) {
      added += lines(edit.new_string);
      removed += lines(edit.old_string);
      seen = true;
    }
  }
  return seen ? { added, removed } : null;
}

function textLineCount(text: string): number {
  return text.length > 0 ? text.split("\n").length : 0;
}

/** File content written by a Bash/PowerShell command (here-string, heredoc, redirect). */
function shellFileWrite(command: string): { path: string; addedText: string; removedText: string } | null {
  const here = /@(['"])\s*\r?\n([\s\S]*?)\r?\n\1@/.exec(command);
  if (here) {
    let path = targetPath(command) ?? "";
    if (!path) {
      const setContent =
        /(?:Set-Content|Out-File|Add-Content)\s+(?:-(?:LiteralPath|FilePath|Path)\s+)?(?:"([^"]+)"|'([^']+)'|([^\s\r\n|;]+))/i.exec(
          command,
        );
      path = (setContent?.[1] || setContent?.[2] || setContent?.[3] || "").trim();
    }
    if (!path || path.startsWith("-")) {
      const writeAll = /\[(?:System\.)?IO\.File\]::WriteAll(?:Text|Bytes)\(\s*(?:"([^"]+)"|'([^']+)')/i.exec(command);
      path = (writeAll?.[1] || writeAll?.[2] || "").trim();
    }
    if (!path) {
      const py = /(?:write_text|writeFileSync|writeFile)\(\s*(?:"([^"]+)"|'([^']+)')/i.exec(command);
      path = (py?.[1] || py?.[2] || "").trim();
    }
    if (path) return { path, addedText: here[2] ?? "", removedText: "" };
  }
  const heredoc =
    /(?:cat|tee)\s+(?:>\s*)?(?:"([^"]+)"|'([^']+)'|([^\s<]+))?\s*<<-?\s*['"]?([A-Za-z0-9_]+)['"]?\s*\r?\n([\s\S]*?)\r?\n\4\b/.exec(
      command,
    );
  if (heredoc) {
    const path = (heredoc[1] || heredoc[2] || heredoc[3] || "").trim();
    if (path) return { path, addedText: heredoc[5] ?? "", removedText: "" };
  }
  const pipeWrite =
    /(?:echo|Write-Output)\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*\|\s*(?:Out-File|Set-Content|Add-Content)\s+(?:-(?:LiteralPath|FilePath|Path)\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;|]+))/i.exec(
      command,
    );
  if (pipeWrite) {
    const path = (pipeWrite[3] || pipeWrite[4] || pipeWrite[5] || "").trim();
    if (path && !path.startsWith(">")) {
      return { path, addedText: pipeWrite[1] ?? pipeWrite[2] ?? "", removedText: "" };
    }
  }
  const echo = /(?:printf|echo)\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*>\s*(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/i.exec(
    command,
  );
  if (echo) {
    const path = (echo[3] || echo[4] || echo[5] || "").trim();
    if (path && !path.startsWith(">")) return { path, addedText: echo[1] ?? echo[2] ?? "", removedText: "" };
  }
  return null;
}

/** Text shown in the diff viewer and counted in the tool row for file-writing calls. */
export function extractToolFileChange(
  name: string,
  input: Record<string, unknown>,
): { label: "Write" | "Edit"; target: string; addedText: string; removedText: string } | null {
  const short = name.toLowerCase();
  const path = inputPath(input);
  if (short.includes("applypatch") || (short.includes("apply") && typeof input.input === "string")) {
    const patch = typeof input.input === "string" ? input.input : "";
    const fileMatch = /^\*\*\* (Update|Add) File: (.+)$/m.exec(patch);
    if (fileMatch?.[2]) {
      const removedLines: string[] = [];
      const addedLines: string[] = [];
      for (const line of patch.split(/\r?\n/)) {
        if (line.startsWith("---") || line.startsWith("+++")) continue;
        if (line.startsWith("-")) removedLines.push(line.slice(1));
        else if (line.startsWith("+")) addedLines.push(line.slice(1));
      }
      if (removedLines.length > 0 || addedLines.length > 0) {
        return {
          label: fileMatch[1] === "Add" ? "Write" : "Edit",
          target: baseName(fileMatch[2].trim()),
          addedText: addedLines.join("\n"),
          removedText: removedLines.join("\n"),
        };
      }
    }
  }
  if (
    path &&
    (short.includes("write") || short.includes("edit") || short.includes("patch") || short.includes("apply"))
  ) {
    const removedParts: string[] = [];
    const addedParts: string[] = [];
    if (typeof input.old_string === "string") removedParts.push(input.old_string);
    if (typeof input.new_string === "string") addedParts.push(input.new_string);
    if (typeof input.content === "string") addedParts.push(input.content);
    if (Array.isArray(input.edits)) {
      for (const edit of input.edits as Array<Record<string, unknown>>) {
        if (typeof edit.old_string === "string") removedParts.push(edit.old_string);
        if (typeof edit.new_string === "string") addedParts.push(edit.new_string);
      }
    }
    if (removedParts.length === 0 && addedParts.length === 0) return null;
    return {
      label: short.includes("edit") || removedParts.length > 0 ? "Edit" : "Write",
      target: baseName(path),
      addedText: addedParts.join("\n"),
      removedText: removedParts.join("\n"),
    };
  }
  if (short.includes("exec") || short.includes("bash") || short.includes("shell") || short.includes("command")) {
    const raw =
      (typeof input.command === "string" && input.command) ||
      (typeof input.cmd === "string" && input.cmd) ||
      (typeof input.script === "string" && input.script) ||
      "";
    if (!raw) return null;
    const write = shellFileWrite(unwrapShell(raw));
    if (write) {
      return {
        label: "Write",
        target: baseName(write.path),
        addedText: write.addedText,
        removedText: write.removedText,
      };
    }
  }
  return null;
}

/**
 * The first sentence of a reasoning block, which reads as a plan. Later sentences
 * are deliberation, and showing them makes the turn look like it is thinking out
 * loud rather than doing something.
 */
export function firstSentence(text: string, max = 90): string {
  const clean = text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(okay|alright|hmm|well|so|now)[,.]?\s+/i, "");
  const stop = clean.search(/[.!?]\s/);
  const sentence = stop > 12 ? clean.slice(0, stop + 1) : clean;
  return shortenPreview(sentence, max);
}

/** Cut at a word boundary: a preview that ends mid-word reads like a bug. */
export function shortenPreview(text: string, max = 110): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.55 ? cut.slice(0, space) : cut).trim()}…`;
}

/** `powershell -Command "…"` hides the real command; unwrap it. */
function unwrapShell(command: string): string {
  const match = /-(?:command|c)\s+["']([\s\S]*)["']\s*$/i.exec(command);
  return match?.[1]?.trim() || command;
}

/** The first -Path or -LiteralPath argument, which names what the command touches. */
type ShellAction = "write" | "read" | "delete";

function shellStatements(command: string): string[] {
  return command
    .split(/\r?\n|;/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

function firstStatement(statements: string[]): string {
  return statements[0] ?? "";
}

function shellAction(statement: string): ShellAction | null {
  const text = statement.toLowerCase();
  if (/remove-item|\brm\b|\bunlink\b|os\.remove|rmtree|\bdel\s|\berase\s/.test(text)) return "delete";
  if (/set-content|out-file|add-content|writealltext|writeallbytes|write_text\(|write_bytes\(|writefile\(|\.write\(/.test(text)) return "write";
  if (/get-content|\bcat\b|\btype\s+|read_text|read_bytes|readfile/.test(text)) return "read";
  return null;
}

function resolveVariable(command: string, variable: string): string | null {
  const name = /^\$([A-Za-z_][A-Za-z0-9_]*)/.exec(variable)?.[1];
  if (!name) return null;
  const assign = new RegExp(`\\$${name}\\s*=\\s*([^\\r\\n;]+)`, "i").exec(command);
  if (!assign?.[1]) return null;
  const quoted = /['"]([^'"]+)['"]/.exec(assign[1]);
  if (quoted?.[1]) return quoted[1].trim();
  return null;
}

function targetPath(command: string): string | null {
  const join = /-(?:Literal)?Path\s+\(\s*Join-Path\s+[^)]*?['"]([^'"]+)['"]\s*\)/i.exec(command);
  if (join?.[1]) return join[1].trim();
  const match = /-(?:LiteralPath|FilePath|Path)\s+(?:"([^"]+)"|'([^']+)'|([^\s|;]+))/i.exec(command);
  if (match) {
    let target = (match[1] || match[2] || match[3] || "").trim();
    target = target.replace(/[),;]+$/, "");
    if (target.startsWith("$")) {
      const resolved = resolveVariable(command, target);
      if (!resolved) return target.includes("\\") || target.includes("/") ? target : null;
      target = resolved;
    }
    return target || null;
  }
  const positional = /\bRemove-Item\s+(?:-(?:Force|Recurse|Confirm:\$false)\s+)*(?:"([^"]+)"|'([^']+)'|([^\s|;]+))/i.exec(command);
  const raw = (positional?.[1] || positional?.[2] || positional?.[3] || "").trim();
  if (!raw) return null;
  if (raw.startsWith("$")) return resolveVariable(command, raw);
  return raw;
}

function shellWriteTarget(command: string): string | null {
  const match = /WriteAll(?:Text|Bytes)\(\s*(?:"([^"]+)"|'([^']+)'|(\$[A-Za-z_][A-Za-z0-9_]*))/.exec(command);
  if (!match) return null;
  const raw = (match[1] || match[2] || match[3] || "").trim();
  return raw.startsWith("$") ? resolveVariable(command, raw) : raw || null;
}

/**
 * A human phrase for a tool call, in the shape the Letta CLI uses: the verb says
 * what happened, then the detail that matters. `Edited x +5 -1`, `Read x, limit
 * 30`, `Ran npm test`. The tool name alone tells the reader nothing.
 */
export function describeToolCall(name: string, input: Record<string, unknown>): string {
  const path =
    (typeof input.path === "string" && input.path) ||
    (typeof input.file_path === "string" && input.file_path) ||
    (typeof input.filePath === "string" && input.filePath) ||
    "";
  const size = changeSize(input);
  const delta = size ? ` +${size.added} -${size.removed}` : "";
  const short = name.toLowerCase();

  if (short.includes("read") && path) {
    const limit = input.limit ?? input.count;
    return `Read ${path}${typeof limit === "number" ? `, limit ${limit}` : ""}`;
  }
  if ((short.includes("write") || short.includes("edit") || short.includes("patch") || short.includes("apply")) && path) {
    return `Edited ${path}${delta}`;
  }
  if (short.includes("glob") || short.includes("search") || short.includes("grep")) {
    const pattern = input.pattern ?? input.query;
    return `Searched ${typeof pattern === "string" ? pattern : "files"}`;
  }
  if (short.includes("exec") || short.includes("bash") || short.includes("shell") || short.includes("command")) {
    const raw =
      (typeof input.command === "string" && input.command) ||
      (typeof input.cmd === "string" && input.cmd) ||
      (typeof input.script === "string" && input.script) ||
      (Array.isArray(input.command) ? input.command.join(" ") : "") ||
      toolSummary(input);
    const command = unwrapShell(String(command_or_empty(raw)));
    const target = targetPath(command);
    const lower = command.toLowerCase();
    if (target) {
      if (/set-content|out-file|add-content/.test(lower)) return `Wrote ${target}`;
      if (/get-content|^type\s/.test(lower)) return `Read ${target}`;
      if (/remove-item/.test(lower)) return `Deleted ${target}`;
      if (/new-item/.test(lower)) return `Created ${target}`;
    }
    const firstLine = command.split("\n")[0] ?? "";
    return firstLine.trim() ? `Ran ${shortenPreview(firstLine, 70)}` : "Ran a command";
  }
  const summary = toolSummary(input);
  const label = toolLabel(name);
  return summary ? `${label} ${summary}` : label;
}

/** The one-line shape a tool row draws: label, target, and how much changed. */
export type ToolCallParts = {
  label: string;
  target: string;
  added: number;
  removed: number;
};

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** The row a tool call draws: verb, the thing it touched, and the size of a change. */
function inputPath(input: Record<string, unknown>): string {
  for (const key of ["path", "file_path", "filePath", "file", "filename", "target", "source", "oldPath", "newPath"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  for (const key of ["paths", "files", "targets"]) {
    const value = input[key];
    if (Array.isArray(value)) {
      const first = value.find((item) => typeof item === "string" && item.trim());
      if (typeof first === "string") return first.trim();
    }
  }
  return "";
}

const CODE_FILE_EXTENSIONS = new Set([
  "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "css", "scss", "less",
  "html", "htm", "xml", "vue", "svelte", "json", "jsonc", "yml", "yaml",
  "py", "pyi", "rb", "php", "go", "rs", "java", "kt", "kts", "swift", "dart",
  "c", "h", "cc", "cpp", "cxx", "hpp", "cs", "fs", "vb", "lua", "pl", "r",
  "sh", "bash", "zsh", "fish", "ps1", "psm1", "bat", "cmd", "sql", "graphql",
  "proto", "tf", "dockerfile", "makefile", "cmake", "gradle",
]);

/** True for source/config files where -/+ change counts are meaningful. */
export function isCodePath(path: string): boolean {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (name === "dockerfile" || name === "makefile" || name === "cmakelists.txt") return true;
  const ext = name.includes(".") ? name.split(".").pop() ?? "" : "";
  return CODE_FILE_EXTENSIONS.has(ext);
}

export function describeToolCallParts(
  name: string,
  input: Record<string, unknown>,
  _resultContent?: string,
): ToolCallParts {
  const short = name.toLowerCase();
  const plain = { added: 0, removed: 0 };
  if (short === "setnotes" || short === "set_notes" || short === "notes") {
    const operation = typeof input.operation === "string" ? input.operation.trim().toLowerCase() : "";
    const section =
      typeof input.section === "string" ? input.section.replace(/^#+\s*/, "").trim() : "";
    const target = shortenPreview(section || operation || "notes", 60);
    // Notepad files are prose, not code: never show -/+ change counts here.
    return { label: "Notes", target, ...plain };
  }
  const path = inputPath(input);
  const fileChange = extractToolFileChange(name, input);
  if (fileChange) {
    const showCounts = !path || isCodePath(path);
    return {
      label: fileChange.label,
      target: fileChange.target,
      added: showCounts ? textLineCount(fileChange.addedText) : 0,
      removed: showCounts ? textLineCount(fileChange.removedText) : 0,
    };
  }
  const size = changeSize(input);
  const changed = { added: size?.added ?? 0, removed: size?.removed ?? 0 };
  const counts = path && !isCodePath(path) ? plain : changed;

  if ((short.includes("delete") || short.includes("remove") || short.includes("unlink")) && path) {
    return { label: "Delete", target: baseName(path), ...plain };
  }

  if (
    (short.includes("write") || short.includes("edit") || short.includes("patch") || short.includes("apply")) &&
    path
  ) {
    return { label: short.includes("write") ? "Write" : "Edit", target: baseName(path), ...counts };
  }
  if (short.includes("read")) {
    const description = typeof input.description === "string" ? input.description.trim() : "";
    const clean = path && !path.startsWith("$") ? baseName(path) : "";
    if (clean || description) {
      return { label: "Read", target: shortenPreview(clean || description, 60), ...plain };
    }
  }
  if (short.includes("web") || short.includes("fetch")) {
    const query = input.query ?? input.url ?? input.prompt;
    return { label: "Web", target: shortenPreview(String(query ?? ""), 70), ...plain };
  }
  if (short.includes("memory") || short.includes("memfs")) {
    const query = input.query ?? input.pattern;
    return { label: "Memory", target: shortenPreview(String(query ?? ""), 70), ...plain };
  }
  if (short.includes("glob")) {
    const pattern = input.pattern ?? input.query;
    return { label: "Glob", target: String(pattern ?? "files"), ...plain };
  }
  if (short.includes("grep")) {
    const pattern = input.pattern ?? input.query;
    return { label: "Grep", target: String(pattern ?? "files"), ...plain };
  }
  if (
    short.includes("exec") ||
    short.includes("bash") ||
    short.includes("shell") ||
    short.includes("command")
  ) {
    const raw =
      (typeof input.command === "string" && input.command) ||
      (typeof input.cmd === "string" && input.cmd) ||
      (typeof input.script === "string" && input.script) ||
      toolSummary(input);
    const command = unwrapShell(String(raw));
    const description = typeof input.description === "string" ? input.description.trim() : "";
    const statements = shellStatements(command);
    const actions = statements
      .map((statement) => ({ statement, action: shellAction(statement) }))
      .filter((item): item is { statement: string; action: ShellAction } => item.action !== null);
    const distinct = new Set(actions.map((item) => item.action));
    if (statements.length > 1 && distinct.has("write")) {
      return { label: "Bash", target: shortenPreview(description || firstStatement(statements), 70), ...plain };
    }
    if (distinct.size === 1) {
      const action = actions[0]?.action;
      const target = targetPath(command) ?? shellWriteTarget(command);
      const cleanTarget = target?.startsWith("$") ? null : target;
      if (action === "write") {
        return { label: "Write", target: shortenPreview(cleanTarget ? baseName(cleanTarget) : description || command, 60), ...plain };
      }
      if (action === "read") {
        return { label: "Read", target: shortenPreview(cleanTarget ? baseName(cleanTarget) : description || command, 60), ...plain };
      }
      if (action === "delete") {
        return { label: "Delete", target: shortenPreview(cleanTarget ? baseName(cleanTarget) : description || command, 60), ...plain };
      }
    }
    return {
      label: "Bash",
      target: shortenPreview(description || firstStatement(statements), 70),
      ...plain,
    };
  }
  return { label: toolLabel(name), target: shortenPreview(toolSummary(input), 60), ...plain };
}

function command_or_empty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** "exec_command" and "WebFetch" both become readable labels. */
export function toolLabel(name: string): string {
  const spaced = name
    .replace(/^mcp__/, "")
    .replace(/__/g, ": ")
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Measured tokens per second per model, so the cookbook shows real numbers. */
const MODEL_SPEED_KEY = "oss-ui.modelSpeed";

/** Measured speed per model handle, from turns that actually ran. */
export function readModelSpeeds(): Record<string, { tokens: number; seconds: number; turns?: number }> {
  try {
    const raw = globalThis.localStorage?.getItem(MODEL_SPEED_KEY) ?? "{}";
    return JSON.parse(raw) as Record<string, { tokens: number; seconds: number; turns?: number }>;
  } catch {
    return {};
  }
}

/** Add one turn's token and second counts to a model's running total. */
export function addModelSpeed(model: string, tokens: number, seconds: number): void {
  const measured = readModelSpeeds();
  const previous = measured[model] ?? { tokens: 0, seconds: 0, turns: 0 };
  measured[model] = {
    tokens: previous.tokens + tokens,
    seconds: previous.seconds + seconds,
    turns: (previous.turns ?? 0) + 1,
  };
  try {
    globalThis.localStorage?.setItem(MODEL_SPEED_KEY, JSON.stringify(measured));
  } catch {
    // Storage is best effort; the live number still shows.
  }
}

/**
 * The active parameters a mixture-of-experts name declares, e.g. "35B-A3B"
 * (35B total, 3B active) or "8x7B" (8 experts of 7B), or null for a dense one.
 * The name is all a hub listing has before the file is downloaded.
 */
export function activeParamsB(name: string, paramsB: number | null): number | null {
  const sparse = /-A([\d.]+)B/i.exec(name);
  if (sparse?.[1]) return Number(sparse[1]);
  const product = /(\d+)x(\d+(?:\.\d+)?)B/i.exec(name);
  if (product?.[1] && product[2]) return Number(product[2]) * 2;
  return paramsB;
}

/**
 * Hardware verdict for a hub file, mirroring judgeFit in the main process.
 * For a mixture of experts the sparse part is judged against VRAM and only the
 * cold experts' share spills to RAM: a 34.7 GB MoE with 3B active runs on a
 * 16 GB card, which a whole-size verdict would call too big.
 */
export function judgeHubSize(
  sizeGb: number,
  vramGb: number,
  ramGb: number,
  paramsB: number | null = null,
  name = "",
): "comfortable" | "fits" | "offload" | "too_big" | "unknown" {
  if (vramGb <= 0 || sizeGb <= 0) return "unknown";
  // Resident weights: the shared part plus the experts a token routes to.
  // Without a parameter count the whole file is assumed resident.
  const active = activeParamsB(name, paramsB);
  const sparse = active !== null && paramsB !== null && active < paramsB;
  const residentGb = sparse ? sizeGb * (0.2 + (0.8 * active) / (paramsB ?? active)) : sizeGb;
  const usableVram = Math.max(0, vramGb - 1.5);
  if (residentGb <= usableVram * 0.75) return "comfortable";
  if (residentGb <= usableVram) return "fits";
  // The experts not routed to still have to live somewhere, and they are the
  // difference between the file and what stays resident.
  const spilledGb = Math.max(0, sizeGb - residentGb);
  if (spilledGb <= ramGb * 0.7) return "offload";
  return "too_big";
}

/** Memory plan for a model size against usable VRAM and RAM (estimates). */
export function memoryPlanFor(sizeGb: number, vramGb: number, ramGb: number) {
  const usableVramGb = Math.max(0, vramGb - 1.5);
  const usableRamGb = Math.max(0, ramGb * 0.7);
  const gpuNeedGb = Math.min(sizeGb, usableVramGb);
  const beyondVram = Math.max(0, sizeGb - usableVramGb);
  const ramNeedGb = Math.min(beyondVram, usableRamGb);
  const ssdNeedGb = Math.max(0, beyondVram - usableRamGb);
  const plan: "gpu" | "ram" | "ssd" | "unknown" =
    sizeGb <= 0 ? "unknown" : ssdNeedGb > 0.05 ? "ssd" : ramNeedGb > 0.05 ? "ram" : "gpu";
  return { usableVramGb, usableRamGb, gpuNeedGb, ramNeedGb, ssdNeedGb, plan };
}
