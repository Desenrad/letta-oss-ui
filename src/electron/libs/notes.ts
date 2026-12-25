// Per-chat notes: a scratchpad both the user and the agent write to during a
// long turn. One markdown file per conversation, never shared between chats.
//
// They live in the local backend's conversation folder when that folder exists
// (`~/.letta/lc-local-backend/conversations/<encoded id>/notes.md`), so notes sit
// beside the conversation's own messages and travel with it. A conversation the
// backend has not materialized yet has no folder, and a cloud backend has none
// at all, so the app's data folder is the fallback - per conversation either way.
import { app } from "electron";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

export function getNotes(conversationId: string): string {
  try {
    return readFileSync(notesPath(conversationId), "utf8");
  } catch {
    return "";
  }
}

export function setNotes(conversationId: string, text: string): { ok: boolean; error?: string } {
  try {
    const path = notesPath(conversationId);
    mkdirSync(join(path, ".."), { recursive: true });
    // An emptied notepad leaves no file behind: a blank notes.md would ride
    // along into every turn as context for nothing.
    if (text.trim().length === 0) {
      rmSync(path, { force: true });
      return { ok: true };
    }
    writeFileSync(path, text);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export type { NotesPins };

/**
 * The agent's half of the notepad: a tool that reads and writes this chat's
 * notes. The notes are already sent with every turn, so the agent can see them;
 * without this it has no way to update them (the header text used to promise a
 * setNotes tool that did not exist). Registered per conversation, because the
 * notes are per conversation.
 */
export function notesTool(conversationId: string) {
  return {
    label: "Chat notes",
    name: "setNotes",
    description:
      "Read or rewrite the chat notes kept for this conversation. These are the live working notes shown in the notes pane: current objective, recent work/progress, next steps, and open questions for what is happening in this chat right now. Keep them short (roughly under 2 KB) and structured Markdown (headings, bullets, checklists). Do NOT use chat notes as a research notepad or durable memory: deep-research notepads belong in memory files (e.g. reference/research/<topic>.md) and lasting facts in memory. An empty string clears them.",
    parameters: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description:
            "The full new notes text (markdown), replacing what is there. Omit to only read them. Empty string clears them.",
        },
      },
      required: [],
    },
    execute: async (_toolCallId: string, args: unknown) => {
      const text = (args as { text?: unknown } | null)?.text;
      if (typeof text !== "string") {
        const current = getNotes(conversationId);
        return {
          content: [
            {
              type: "text" as const,
              text: current.trim() ? current : "The notes are empty.",
            },
          ],
        };
      }
      const result = setNotes(conversationId, text);
      if (!result.ok) {
        return {
          content: [{ type: "text" as const, text: result.error ?? "Could not save the notes." }],
          isError: true,
        };
      }
      return {
        content: [
          {
            type: "text" as const,
            text: text.trim() ? "Notes saved." : "Notes cleared.",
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
