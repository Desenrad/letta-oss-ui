/**
 * Tool -> rail icon mapping. The 11 custom PNGs cover the core tools; every
 * other built-in, mod, or MCP tool falls back through category keywords to a
 * sensible existing icon and finally to the generic wrench.
 */
export const TOOL_ICON_FILES: Record<string, string> = {
  bash: "bash",
  exec_command: "bash",
  exec: "bash",
  shell: "bash",
  terminal: "bash",
  command: "bash",
  write_stdin: "bash",
  edit: "edit",
  applypatch: "edit",
  apply_patch: "edit",
  patch: "edit",
  replace: "edit",
  multiedit: "multiedit",
  multi_edit: "multiedit",
  "multi edit": "multiedit",
  glob: "glob",
  list_dir: "glob",
  list_files: "glob",
  grep: "grep",
  memfs_search: "grep",
  search_files: "grep",
  read: "read",
  read_file: "read",
  view_file: "read",
  read_text: "read",
  retrieve_output: "read",
  viewimage: "read",
  view_image: "read",
  skill: "skill",
  setnotes: "write",
  notes: "write",
  write: "write",
  write_file: "write",
  append: "write",
  create_file: "write",
  web: "web",
  webfetch: "web",
  web_fetch: "web",
  read_webpage: "web",
  fetch_webpage: "web",
  websearch: "websearch",
  web_search: "websearch",
  free_web_search: "websearch",
  agent: "agent",
  task: "agent",
  subagent: "agent",
  sendagentmessage: "agent",
  taskcreate: "agent",
  taskget: "agent",
  tasklist: "agent",
  taskupdate: "agent",
  taskstop: "agent",
  updateplan: "agent",
  monitor: "agent",
  watchpr: "agent",
  wake: "agent",
  enterworktree: "agent",
  exitworktree: "agent",
  setworkingdirectory: "agent",
  workflow: "agent",
  review_complete: "agent",
  wire_send: "agent",
  wire_reply: "agent",
  wire_inbox: "agent",
  wire_read: "agent",
  agent_bug_report: "agent",
};

const CATEGORY_RULES: Array<[RegExp, string]> = [
  [/multiedit|multi_edit/, "multiedit"],
  [/glob|list_/, "glob"],
  [/grep|memfs|memory|search_files/, "grep"],
  [/websearch|web_search|free_web_search/, "websearch"],
  [/webfetch|web_fetch|read_webpage|fetch|\bweb\b/, "web"],
  [/skill/, "skill"],
  [/setnotes|notes|write|create_file|append|patch|replace/, "write"],
  [/edit/, "edit"],
  [/bash|shell|exec|terminal|command|write_stdin/, "bash"],
  [/read|view|cat|outline|list_dir|retrieve_output/, "read"],
  [/agent|task|subagent|wire|bug_report|plan|monitor|watch|wake|worktree|workflow/, "agent"],
];

export type ToolIconCategory = keyof typeof TOOL_ICON_FILES | "generic";

export function toolIconCategory(name: string): string {
  const lowered = String(name || "").trim().toLowerCase();
  if (!lowered) return "generic";
  const direct = TOOL_ICON_FILES[lowered];
  if (direct) return direct;
  const tail = lowered.split(/__|\/|\./).pop() ?? lowered;
  const matched = TOOL_ICON_FILES[tail];
  if (matched) return matched;
  for (const [pattern, category] of CATEGORY_RULES) {
    if (pattern.test(lowered)) return category;
  }
  return "generic";
}

export function toolIconSrc(name: string): string {
  const category = toolIconCategory(name);
  return category === "generic" ? "/tool-icons/generic.svg" : `/tool-icons/${category}.png`;
}
