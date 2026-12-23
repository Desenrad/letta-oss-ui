import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Notes = typeof import("../../src/electron/libs/notes");

let userData: string;
let home: string;
let backendDir: string;
let notes: Notes;

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => (name === "home" ? home : userData),
  },
}));

beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), "oss-ui-notes-"));
  home = mkdtempSync(join(tmpdir(), "oss-ui-home-"));
  backendDir = join(home, ".letta", "lc-local-backend");
  vi.stubEnv("LETTA_LOCAL_BACKEND_DIR", "");
  vi.resetModules();
  notes = await import("../../src/electron/libs/notes");
});

afterEach(() => {
  rmSync(userData, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** The folder the local backend keeps a conversation in. */
const backendConversation = (id: string) => {
  const encoded = Buffer.from(`conversation:${id}`)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  const dir = join(backendDir, "conversations", encoded);
  mkdirSync(dir, { recursive: true });
  return dir;
};

describe("notes", () => {
  it("writes beside the conversation once the backend made its folder", () => {
    const dir = backendConversation("local-conv-52");
    expect(notes.setNotes("local-conv-52", "weld cap decision")).toEqual({ ok: true });
    expect(readFileSync(join(dir, "notes.md"), "utf8")).toBe("weld cap decision");
    expect(notes.getNotes("local-conv-52")).toBe("weld cap decision");
  });

  it("falls back to the app's data folder for a chat the backend has not stored", () => {
    expect(notes.setNotes("cloud-conv-1", "draft")).toEqual({ ok: true });
    const path = notes.notesPath("cloud-conv-1");
    expect(path.startsWith(userData)).toBe(true);
    expect(notes.getNotes("cloud-conv-1")).toBe("draft");
  });

  it("never shares notes between chats", () => {
    backendConversation("local-conv-1");
    backendConversation("local-conv-2");
    notes.setNotes("local-conv-1", "first");
    notes.setNotes("local-conv-2", "second");
    expect(notes.getNotes("local-conv-1")).toBe("first");
    expect(notes.getNotes("local-conv-2")).toBe("second");
  });

  it("removes the file when the notes are emptied", () => {
    const dir = backendConversation("local-conv-9");
    notes.setNotes("local-conv-9", "temporary");
    notes.setNotes("local-conv-9", "   ");
    expect(existsSync(join(dir, "notes.md"))).toBe(false);
    expect(notes.getNotes("local-conv-9")).toBe("");
  });

  it("remembers which chats keep their panel open", () => {
    expect(notes.setNotesPinned("conv-1", true)).toEqual({ open: { "conv-1": true } });
    expect(notes.setNotesPinned("conv-2", true)).toEqual({ open: { "conv-1": true, "conv-2": true } });
    expect(notes.setNotesPinned("conv-1", false)).toEqual({ open: { "conv-2": true } });
    expect(notes.getNotesPins()).toEqual({ open: { "conv-2": true } });
  });
});

describe("notes tool", () => {
  /** What a tool result's first text block says. */
  const textOf = (result: unknown) =>
    ((result as { content: Array<{ text: string }> }).content[0]?.text ?? "").trim();

  it("writes this chat's notes and stays on this chat", async () => {
    backendConversation("local-conv-1");
    backendConversation("local-conv-2");
    const tool = notes.notesTool("local-conv-1");
    const result = await tool.execute("call-1", { text: "keep the weld cap decision" });
    expect(textOf(result)).toBe("Notes saved.");
    expect(notes.getNotes("local-conv-1")).toBe("keep the weld cap decision");
    expect(notes.getNotes("local-conv-2")).toBe("");
  });

  it("reads the notes back when no text is given", async () => {
    backendConversation("local-conv-3");
    notes.setNotes("local-conv-3", "open question: which filler metal");
    const result = await notes.notesTool("local-conv-3").execute("call-2", {});
    expect(textOf(result)).toBe("open question: which filler metal");
    expect(notes.getNotes("local-conv-3")).toBe("open question: which filler metal");
  });

  it("clears the notes with an empty string", async () => {
    backendConversation("local-conv-4");
    notes.setNotes("local-conv-4", "stale");
    const result = await notes.notesTool("local-conv-4").execute("call-3", { text: "" });
    expect(textOf(result)).toBe("Notes cleared.");
    expect(notes.getNotes("local-conv-4")).toBe("");
  });
});
