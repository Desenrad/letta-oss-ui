/* Per-conversation notes storage on disk plus the agent-facing `setNotes` tool (read/append/replace). */
// Per-chat notes: a scratchpad both the user and the agent write to during a
// long turn. One markdown file per conversation, never shared between chats.
//
// They live in the local backend's conversation folder when that folder exists
// (`~/.letta/lc-local-backend/conversations/<encoded id>/notes.md`), so notes sit
// beside the conversation's own messages and travel with it. A conversation the
// backend has not materialized yet has no folder, and a cloud backend has none
// at all, so the app's data folder is the fallback - per conversation either way.
import { app } from "electron";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NotesPins } from "../types.js";

/** Same default as the CLI's local backend; see LETTA_LOCAL_BACKEND_DIR in the docs. */
function localBackendDir(): string {
  return (
    process.env.LETTA_LOCAL_BACKEND_DIR || join(app.getPath("home"), ".letta", "lc-local-backend")
  );
}

/**
 * The folder the local backend keeps a conversation in. It base64url-encodes
 * the id with a `conversation:` prefix (`conversation:local-conv-52` ->
 * `Y29udmVyc2F0aW9uOmxvY2FsLWNvbnYtNTI`).
 */
function backendConversationDir(conversationId: string): string {
  const encoded = Buffer.from(`conversation:${conversationId}`)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return join(localBackendDir(), "conversations", encoded);
}

function fallbackDir(): string {
  return join(app.getPath("userData"), "notes");
}

/** Where this conversation's notes are read from and written to. */
export function notesPath(conversationId: string): string {
  const inBackend = backendConversationDir(conversationId);
  if (existsSync(inBackend)) return join(inBackend, "notes.md");
  return join(fallbackDir(), `${conversationId.replace(/[^A-Za-z0-9._-]/g, "_")}.md`);
}

/** Repair `## ## Heading` duplicates some older setNotes calls wrote. */
export function normalizeNoteMarkdown(text: string): string {
  return text.replace(/^(##)[ \t]+#+[ \t]+/gm, "$1 ");
}

export function getNotes(conversationId: string): string {
  try {
    return normalizeNoteMarkdown(readFileSync(notesPath(conversationId), "utf8"));
  } catch {
    return "";
  }
}

/** Archive the previous notes before every write so an overwrite is recoverable. */
function backupNotes(conversationId: string, current: string): void {
  if (!current.trim()) return;
  try {
    const path = notesPath(conversationId);
    const dir = join(path, "..", "notes-history");
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    writeFileSync(join(dir, `notes-${stamp}.md`), current, "utf8");
    const old = readdirSync(dir)
      .filter((name) => name.startsWith("notes-") && name.endsWith(".md"))
      .map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const entry of old.slice(80)) rmSync(join(dir, entry.name), { force: true });
  } catch {
    // backups are best effort; never block the write itself
  }
}

export function setNotes(conversationId: string, rawText: string): { ok: boolean; error?: string } {
  const text = normalizeNoteMarkdown(rawText);
  try {
    const path = notesPath(conversationId);
    mkdirSync(join(path, ".."), { recursive: true });
    const current = getNotes(conversationId);
    if (current && current !== text) backupNotes(conversationId, current);
    // An emptied notepad leaves no file behind: a blank notes.md would ride
    // along into every turn as context for nothing.
    if (text.trim().length === 0) {
      rmSync(path, { force: true });
      return { ok: true };
    }
    writeFileSync(path, text, "utf8");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

type NoteSection = { title: string; body: string };
function splitNoteSections(text: string): { preamble: string; sections: NoteSection[] } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const preamble: string[] = [];
  const sections: NoteSection[] = [];
  let current: NoteSection | null = null;
  for (const line of lines) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) {
      if (current) sections.push(current);
      current = { title: match[1].replace(/^#+\s*/, "").trim(), body: "" };
    } else if (current) {
      current.body += (current.body ? "\n" : "") + line;
    } else {
      preamble.push(line);
    }
  }
  if (current) sections.push(current);
  return { preamble: preamble.join("\n").replace(/\n+$/, ""), sections };
}

function joinNoteSections(preamble: string, sections: NoteSection[]): string {
  const parts: string[] = [];
  if (preamble.trim()) parts.push(preamble.trim());
  for (const section of sections) {
    parts.push(`## ${section.title}\n${section.body.trim()}`.trimEnd());
  }
  return parts.join("\n\n").trimEnd() + "\n";
}

/** Counts added/removed lines between two note revisions (LCS, capped for huge notes). */
function lineChangeCounts(before: string, after: string): { added: number; removed: number } {
  const toLines = (text: string) => {
    const normalized = text.replace(/\r\n/g, "\n").replace(/\n+$/, "");
    return normalized ? normalized.split("\n") : [];
  };
  const a = toLines(before);
  const b = toLines(after);
  if (a.length * b.length > 120_000) {
    return { added: b.length, removed: a.length };
  }
  const dp = new Array<number>((a.length + 1) * (b.length + 1)).fill(0);
  const width = b.length + 1;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      dp[i * width + j] =
        a[i - 1] === b[j - 1]
          ? (dp[(i - 1) * width + (j - 1)] ?? 0) + 1
          : Math.max(dp[(i - 1) * width + j] ?? 0, dp[i * width + (j - 1)] ?? 0);
    }
  }
  const lcs = dp[a.length * width + b.length] ?? 0;
  return { added: b.length - lcs, removed: a.length - lcs };
}

export type NotesUpdate = {
  operation?: string;
  section?: string;
  text?: string;
  confirm_replace_all?: boolean;
};
export function updateNotes(
  conversationId: string,
  args: NotesUpdate,
): { ok: boolean; content?: string; headings?: string[]; error?: string; added?: number; removed?: number } {
  const operation = String(args.operation || "").trim().toLowerCase();
  const current = getNotes(conversationId);
  const parsed = splitNoteSections(current);
  const headings = parsed.sections.map((s) => s.title);
  if (operation === "read") return { ok: true, content: current, headings };
  if (!operation) {
    return { ok: false, error: `Refusing to overwrite notes without an operation. Existing sections: ${headings.join(", ") || "(none)"}. Use operation replace_section / append_section / append, or replace_all with confirm_replace_all=true.`, headings };
  }
  const text = String(args.text ?? "").trim();
  const sectionName = String(args.section ?? "")
    .trim()
    .replace(/^#+\s*/, "");
  if (operation !== "replace_all" && operation !== "append" && !sectionName) {
    return { ok: false, error: "section is required for replace_section / append_section", headings };
  }
  if (operation !== "read" && operation !== "replace_all" && !text) {
    return { ok: false, error: "text is required", headings };
  }
  let next = current;
  if (operation === "replace_all") {
    if (current.trim() && args.confirm_replace_all !== true) {
      return { ok: false, error: `Refusing to replace all ${current.length} chars of notes. Preserve other projects: use replace_section for one section or append_section/append. Only pass confirm_replace_all=true for an intentional full rewrite.`, headings };
    }
    next = text + "\n";
  } else if (operation === "append") {
    next = `${current.trimEnd()}\n\n${text}\n`;
  } else if (operation === "replace_section" || operation === "append_section") {
    const index = parsed.sections.findIndex((s) => s.title.toLowerCase() === sectionName.toLowerCase() || s.title.toLowerCase().includes(sectionName.toLowerCase()));
    if (operation === "replace_section") {
      if (index >= 0) {
        parsed.sections[index] = { title: parsed.sections[index].title, body: text };
      } else {
        parsed.sections.push({ title: sectionName, body: text });
      }
    } else if (index >= 0) {
      const existing = parsed.sections[index];
      parsed.sections[index] = { title: existing.title, body: `${existing.body.trimEnd()}\n${text}`.trim() };
    } else {
      parsed.sections.push({ title: sectionName, body: text });
    }
    next = joinNoteSections(parsed.preamble, parsed.sections);
  } else {
    return { ok: false, error: `Unknown operation: ${operation}. Use read, replace_section, append_section, append, replace_all.`, headings };
  }
  const change = lineChangeCounts(current, next);
  const saved = setNotes(conversationId, next);
  if (!saved.ok) return { ok: false, error: saved.error, headings };
  return {
    ok: true,
    content: next,
    headings: splitNoteSections(next).sections.map((s) => s.title),
    added: change.added,
    removed: change.removed,
  };
}

export type { NotesPins };

/**
 * The agent's half of the notepad: a tool that reads and writes this chat's
 * notes. The notes are already sent with every turn, so the agent can see them;
 * without this it has no way to update them (the header text used to promise a
 * setNotes tool that did not exist). Registered per conversation, because the
 * notes are per conversation.
 */
export function notesTool(conversationId: string, onChange?: (text: string) => void) {
  return {
    label: "Chat notes",
    name: "setNotes",
    description:
      "Read or update the chat notes: this conversation's long-lived working notes for projects and unfinished tasks, shown in the notes pane. Notes are organized as `##` sections (one per project/thread). NEVER overwrite the whole notepad to add or update one project. Use operation=read first, then replace_section or append_section for the relevant section (preserves all other sections), append for a quick log line, or replace_all only with confirm_replace_all=true when you truly intend to wipe it (a backup is still saved). Before ending a turn, update the sections for your current project: objective, what changed/progress, next steps/open questions. Keep it concise Markdown. Research notepads/durable facts belong in memory files, not here.",
    parameters: {
      type: "object",
      properties: {
        operation: {
          type: "string",
          enum: ["read", "replace_section", "append_section", "append", "replace_all"],
          description: "read | replace_section | append_section | append | replace_all (requires confirm_replace_all=true)",
        },
        section: {
          type: "string",
          description: "## heading of the project/thread section to update (required for replace_section / append_section)",
        },
        text: {
          type: "string",
          description: "Content for the operation. replace_section replaces only that section body; append_section appends to it; append adds to the end; empty replace_all clears.",
        },
        confirm_replace_all: {
          type: "boolean",
          description: "Must be true to allow replace_all to wipe existing notes.",
        },
      },
      required: ["operation"],
    },
    execute: async (_toolCallId: string, args: unknown) => {
      const change = (args as NotesUpdate | null) ?? {};
      const result = updateNotes(conversationId, change);
      if (!result.ok) {
        return {
          content: [{ type: "text" as const, text: result.error ?? "Could not update the notes." }],
          isError: true,
        };
      }
      const operation = String(change.operation ?? "").trim().toLowerCase();
      if (operation !== "read" && result.content !== undefined) {
        try {
          onChange?.(result.content);
        } catch {
          // A UI notification must never fail the tool call.
        }
      }
      const headings = result.headings?.length ? `\nSections: ${result.headings.join(", ")}` : "\nSections: (none)";
      const diff =
        operation === "read" ? "" : ` (+${result.added ?? 0} -${result.removed ?? 0} lines)`;
      return {
        content: [
          {
            type: "text" as const,
            text: result.content !== undefined && operation === "read"
              ? result.content || "The notes are empty."
              : `Notes updated${diff}.${headings}\n${result.content ?? ""}`.trim(),
          },
        ],
      };
    },
  };
}

function notesPinsPath(): string {
  return join(fallbackDir(), "pins.json");
}

export function getNotesPins(): NotesPins {
  try {
    const parsed = JSON.parse(readFileSync(notesPinsPath(), "utf8")) as Partial<NotesPins>;
    return { open: parsed.open ?? {} };
  } catch {
    return { open: {} };
  }
}

export function setNotesPinned(conversationId: string, open: boolean): NotesPins {
  const pins = getNotesPins();
  const next: NotesPins = { open: { ...pins.open } };
  if (open) next.open[conversationId] = true;
  else delete next.open[conversationId];
  try {
    mkdirSync(fallbackDir(), { recursive: true });
    writeFileSync(notesPinsPath(), JSON.stringify(next));
  } catch {
    // A lost pin only means the panel starts closed next time.
  }
  return next;
}
