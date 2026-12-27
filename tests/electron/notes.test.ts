import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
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

  it("repairs duplicated ## headings on read and when a section is passed as ## name", async () => {
    const dir = backendConversation("local-conv-heading");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(dir, "notes.md"), "## ## Demo scratchpad\nold body\n", "utf8");
    expect(notes.getNotes("local-conv-heading")).toBe("## Demo scratchpad\nold body\n");
    const result = await notes.notesTool("local-conv-heading").execute("call-heading", {
      operation: "replace_section",
      section: "## Demo scratchpad",
      text: "new body",
    });
    expect(((result as { content: Array<{ text: string }> }).content[0]?.text ?? "")).toContain("## Demo scratchpad\nnew body");
    expect(notes.getNotes("local-conv-heading")).not.toContain("## ##");
  });

  it("remembers which chats keep their panel open", () => {
    expect(notes.setNotesPinned("conv-1", true)).toEqual({ open: { "conv-1": true } });
    expect(notes.setNotesPinned("conv-2", true)).toEqual({ open: { "conv-1": true, "conv-2": true } });
    expect(notes.setNotesPinned("conv-1", false)).toEqual({ open: { "conv-2": true } });
    expect(notes.getNotesPins()).toEqual({ open: { "conv-2": true } });
  });
});

describe("notes tool", () => {
  const textOf = (result: unknown) =>
    ((result as { content: Array<{ text: string }> }).content[0]?.text ?? "").trim();


  it("reports line change counts and notifies the live notes listener", async () => {
    backendConversation("local-conv-4");
    let pushed: string | null = null;
    const result = await notes
      .notesTool("local-conv-4", (text) => {
        pushed = text;
      })
      .execute("call-notify", {
        operation: "append_section",
        section: "Research",
        text: "one\ntwo",
      });
    expect(textOf(result)).toContain("Notes updated (+3 -0 lines).");
    expect(pushed).toContain("## Research");
    expect(pushed).toContain("two");
  });

  it("refuses a text-only overwrite and explains section operations", async () => {
    backendConversation("local-conv-1");
    notes.setNotes("local-conv-1", "## AC project\nkeep me");
    const result = await notes.notesTool("local-conv-1").execute("call-1", { text: "new stuff" });
    expect(textOf(result)).toContain("Refusing to overwrite");
    expect(notes.getNotes("local-conv-1")).toBe("## AC project\nkeep me");
  });

  it("updates one section and preserves other projects", async () => {
    backendConversation("local-conv-2");
    notes.setNotes("local-conv-2", "## AC project\nkeep me\n\n## Research\nold");
    const result = await notes.notesTool("local-conv-2").execute("call-2", {
      operation: "replace_section",
      section: "Research",
      text: "new research notes",
    });
    expect(textOf(result)).toContain("Notes updated");
    expect(notes.getNotes("local-conv-2")).toContain("## AC project\nkeep me");
    expect(notes.getNotes("local-conv-2")).toContain("## Research\nnew research notes");
  });

  it("reads notes and clears only with explicit replace_all", async () => {
    backendConversation("local-conv-3");
    notes.setNotes("local-conv-3", "open question");
    const readBack = await notes.notesTool("local-conv-3").execute("call-3", { operation: "read" });
    expect(textOf(readBack)).toBe("open question");
    const refused = await notes.notesTool("local-conv-3").execute("call-4", { operation: "replace_all", text: "" });
    expect(textOf(refused)).toContain("Refusing to replace all");
    const cleared = await notes.notesTool("local-conv-3").execute("call-5", {
      operation: "replace_all",
      text: "",
      confirm_replace_all: true,
    });
    expect(textOf(cleared)).toContain("Notes updated");
    expect(notes.getNotes("local-conv-3")).toBe("");
  });

  it("keeps a history backup before an overwrite", () => {
    const dir = backendConversation("local-conv-4");
    notes.setNotes("local-conv-4", "important old project");
    notes.setNotes("local-conv-4", "replacement");
    const historyDir = join(dir, "notes-history");
    const backup = readdirSync(historyDir).find((name) => name.endsWith("-before-restore.md") || name.startsWith("notes-"));
    expect(backup).toBeTruthy();
    expect(readFileSync(join(historyDir, backup!), "utf8")).toBe("important old project");
  });
});
