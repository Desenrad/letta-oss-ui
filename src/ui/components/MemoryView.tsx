/*
 * Memory tab layout: left memory file tree, center markdown file viewer/editor
 * (with History/Delete), and right Memory Map (MemoryMap3D) in a resizable
 * pane or fullscreen view. Loads memory files from the store and owns the
 * map/file split widths.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Dialog from "@radix-ui/react-dialog";
import { relativeTime } from "../lib/format";
import { directoryOf, fileName, isIndexFile, withHeader } from "../lib/memory";
import MDContent from "../render/markdown";
import { useAppStore } from "../store";
import type { MemoryCommit, MemoryFile } from "../types";
import { ChevronRightIcon, HistoryIcon, RefreshIcon, Spinner } from "./icons";
import { DeveloperInspector } from "./DeveloperInspector";
import { MemoryTimeline } from "./MemoryTimeline";
import { MemoryMap } from "./MemoryMap";

const api = window.bridge;

/** What the right-hand pane is doing with the selected file. */
type Mode =
  | { kind: "view" }
  // `original` is the whole file as loaded, header included. null while loading.
  | { kind: "edit"; original: string | null; draft: string }
  | { kind: "new"; path: string; description: string; draft: string }
  | {
      kind: "history";
      commits: MemoryCommit[] | null;
      /** The whole current file, to tell which version is the live one. */
      current: string;
      sha: string | null;
      content: string | null;
    };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function FileList({
  files,
  selected,
  onSelect,
  searching = false,
}: {
  files: MemoryFile[];
  selected: string | null;
  onSelect: (path: string) => void;
  searching?: boolean;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const { rootIndex, groups } = useMemo(() => {
    const indexFiles: MemoryFile[] = [];
    const byDirectory = new Map<string, MemoryFile[]>();
    for (const file of files) {
      const directory = directoryOf(file.path);
      if (directory === "" && file.path === "MEMORY.md") {
        indexFiles.push(file);
        continue;
      }
      // memfs-v2 keeps core memory at the memory root; present those files in a
      // collapsible system/ group. Nested folders under reference/, notes/, skills/
      // stay in their top-level group so each is one clear folder.
      const group =
        directory === ""
          ? file.kind === "image"
            ? "attachments"
            : "system"
          : directory.split("/")[0] || "system";
      byDirectory.set(group, [...(byDirectory.get(group) ?? []), file]);
    }
    return {
      rootIndex: indexFiles,
      groups: [...byDirectory.entries()].sort(([a], [b]) => {
        const order = ["system", "reference", "notes", "skills", "attachments"];
        const ai = order.indexOf(a);
        const bi = order.indexOf(b);
        if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
        return a.localeCompare(b);
      }),
    };
  }, [files]);

  const fileButton = (file: MemoryFile) => (
    <button
      key={file.path}
      type="button"
      onClick={() => onSelect(file.path)}
      title={file.description ?? file.path}
      className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors ${selected === file.path ? "bg-ink-900/8 text-ink-900" : "text-ink-800 hover:bg-ink-900/4"}`}
    >
      <span className="min-w-0 flex-1 truncate">
        {file.path.includes("/") ? file.path.slice(file.path.indexOf("/") + 1) : fileName(file.path)}
      </span>
      {file.system && (
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
          title="Always in the agent's context"
        />
      )}
    </button>
  );

  const hiddenFiles = (group: MemoryFile[]) =>
    group.filter((file) => fileName(file.path) === "MEMORY.md");

  return (
    <div className="grid gap-2">
      {rootIndex.map(fileButton)}
      {groups.map(([directory, group]) => {
        const hidden = hiddenFiles(group);
        const visible = group.filter((file) => fileName(file.path) !== "MEMORY.md");
        const isCollapsed = collapsed[directory] ?? (searching ? false : directory !== "system");
        return (
          <div key={directory}>
            <button
              type="button"
              onClick={() => setCollapsed((state) => ({ ...state, [directory]: !isCollapsed }))}
              className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-left font-mono text-[11px] text-muted hover:text-ink-700"
              aria-expanded={!isCollapsed}
            >
              <ChevronRightIcon
                className={`h-3 w-3 shrink-0 transition-transform ${isCollapsed ? "" : "rotate-90"}`}
              />
              <span className="min-w-0 flex-1 truncate font-semibold text-ink-700">
                {directory}/ ({group.length})
              </span>
              {directory === "system" ? (
                <span
                  className={`shrink-0 text-[10px] tabular-nums ${
                    Math.ceil(group.filter((item) => item.kind !== "image").reduce((sum, item) => sum + item.content.length, 0) / 4) > 15000
                      ? "text-error"
                      : "text-muted-light"
                  }`}
                  title="Estimated core memory tokens (about 4 characters per token; keep under ~15k tokens ~10% context)"
                >
                  ~{Math.round((group.filter((item) => item.kind !== "image").reduce((sum, item) => sum + item.content.length, 0) / 4) / 100) / 10}k tok
                </span>
              ) : null}
            </button>
            {!isCollapsed && (
              <div className="ml-2 flex flex-col gap-0.5 border-l border-border pl-1.5">
                {visible.map(fileButton)}
                {hidden.length > 0 ? (
                  <details className="mt-0.5">
                    <summary className="cursor-pointer list-none px-2.5 py-1 font-mono text-[10px] text-muted hover:text-ink-700">
                      Hidden ({hidden.length})
                    </summary>
                    <div className="flex flex-col gap-0.5">
                      {hidden.map(fileButton)}
                    </div>
                  </details>
                ) : null}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function History({
  mode,
  onPick,
  onRestore,
  busy,
}: {
  mode: Extract<Mode, { kind: "history" }>;
  onPick: (sha: string) => void;
  onRestore: (content: string) => void;
  busy: boolean;
}) {
  if (!mode.commits) {
    return (
      <div className="flex justify-center py-10">
        <Spinner className="h-5 w-5 text-muted" />
      </div>
    );
  }
  if (mode.commits.length === 0) {
    return <p className="py-6 text-sm text-muted">This file has no saved history yet.</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      <div className="flex w-56 shrink-0 flex-col gap-0.5 overflow-y-auto">
        {mode.commits.map((commit) => (
          <button
            key={commit.sha}
            type="button"
            onClick={() => onPick(commit.sha)}
            className={`rounded-lg px-2.5 py-1.5 text-left transition-colors ${mode.sha === commit.sha ? "bg-ink-900/8" : "hover:bg-ink-900/5"}`}
          >
            <span className="block truncate text-sm text-ink-900">{commit.message}</span>
            <span className="block truncate text-xs text-muted">
              {relativeTime(commit.timestamp)}
              {commit.author ? ` by ${commit.author}` : ""}
            </span>
          </button>
        ))}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {mode.sha === null ? (
          <p className="py-6 text-sm text-muted">Choose a version to see the file at that point.</p>
        ) : mode.content === null ? (
          <div className="flex justify-center py-10">
            <Spinner className="h-5 w-5 text-muted" />
          </div>
        ) : (
          <>
            <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-surface-tertiary p-3 font-mono text-xs text-ink-800">
              {mode.content || "(empty)"}
            </pre>
            <div>
              <button
                type="button"
                className="button-secondary"
                disabled={busy || mode.content === mode.current}
                onClick={() => onRestore(mode.content ?? "")}
              >
                {mode.content === mode.current ? "This is the current version" : "Restore this version"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export function MemoryView() {
  const agent = useAppStore((state) => state.agents.find((item) => item.id === state.agentId));
  const activeId = useAppStore((state) => state.activeId);
  const openChat = useAppStore((state) => state.openChat);
  const memorySidebarSlot = useAppStore((state) => state.memorySidebarSlot);
  const memory = useAppStore((state) => state.memory);
  const loadMemory = useAppStore((state) => state.loadMemory);
  const setNewAgentOpen = useAppStore((state) => state.setNewAgentOpen);
  const saveMemoryFile = useAppStore((state) => state.saveMemoryFile);
  const deleteMemoryFile = useAppStore((state) => state.deleteMemoryFile);

  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "view" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [timelineRefresh, setTimelineRefresh] = useState(0);
  const [showTimeline, setShowTimeline] = useState(false);
  const [mapExpanded, setMapExpanded] = useState(false);
  const [search, setSearch] = useState("");
  const contentRef = useRef<HTMLDivElement>(null);
  // The navigation waiting on the user's answer to "discard your changes?".
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);

  const files = useMemo(() => memory?.files ?? [], [memory?.files]);
  const file =
    files.find((item) => item.path === selectedPath) ??
    // Prefer the agent's persona file (including imported/custom agents), then
    // fall back to the root index, then the first file.
    files.find((item) => /(^|\/)persona\.md$/i.test(item.path)) ??
    files.find((item) => item.path === "MEMORY.md") ??
    files[0];
  const agentId = agent?.id;
  const query = search.trim().toLowerCase();
  const searchedFiles = useMemo(() => {
    if (!query) return files;
    return files.filter((item) =>
      [item.path, item.description ?? "", item.content]
        .join("\n")
        .toLowerCase()
        .includes(query),
    );
  }, [files, query]);

  const currentFileMatchesQuery = !query || [file?.path ?? "", file?.description ?? "", file?.content ?? ""].join("\n").toLowerCase().includes(query);
  useEffect(() => {
    if (!query || currentFileMatchesQuery || searchedFiles.length === 0) return;
    const first = searchedFiles[0]?.path;
    if (!first) return;
    const timer = window.setTimeout(() => {
      setSelectedPath(first);
      setMode({ kind: "view" });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [query, currentFileMatchesQuery, searchedFiles]);

  useEffect(() => {
    if (!mapExpanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMapExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mapExpanded]);

  const hasUnsavedEdit =
    (mode.kind === "edit" && mode.original !== null && mode.draft !== mode.original) ||
    (mode.kind === "new" &&
      (mode.draft.length > 0 || mode.path.length > 0 || mode.description.length > 0));

  const leaveNow = (next: () => void) => {
    setPendingLeave(null);
    setError(null);
    setConfirmingDelete(false);
    next();
  };

  /** Run a navigation, asking first if it would throw away an edit. */
  const leave = (next: () => void) => {
    if (hasUnsavedEdit) setPendingLeave(() => next);
    else leaveNow(next);
  };

  // The file list carries each file's body only. Editing and history work on
  // the whole file, so it is loaded when either one opens.
  const loading =
    (mode.kind === "edit" && mode.original === null) ||
    (mode.kind === "history" && mode.commits === null);
  const loadingKind = loading ? mode.kind : null;
  const loadingPath = loading ? file?.path : undefined;
  useEffect(() => {
    if (!agentId || !loadingPath || !loadingKind) return;
    let cancelled = false;
    const load =
      loadingKind === "edit"
        ? api.readMemoryFile(agentId, loadingPath).then((original): Mode => ({
            kind: "edit",
            original,
            draft: original,
          }))
        : Promise.all([
            api.listMemoryHistory(agentId, loadingPath),
            api.readMemoryFile(agentId, loadingPath),
          ]).then(([commits, current]): Mode => ({
            kind: "history",
            commits,
            current,
            sha: null,
            content: null,
          }));
    load
      .then((next) => {
        if (!cancelled) setMode(next);
      })
      .catch((failure: unknown) => {
        if (cancelled) return;
        setError(errorMessage(failure));
        setMode({ kind: "view" });
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, loadingKind, loadingPath]);

  const pickVersion = (sha: string) => {
    if (!agentId || !file || mode.kind !== "history") return;
    setMode({ ...mode, sha, content: null });
    api
      .readMemoryFileAt(agentId, file.path, sha)
      .then((content) =>
        setMode((current) =>
          current.kind === "history" && current.sha === sha ? { ...current, content } : current,
        ),
      )
      .catch((failure: unknown) => setError(errorMessage(failure)));
  };

  const run = async (action: () => Promise<void>, after: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      after();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (mode.kind === "edit" && file) {
      void run(
        () => saveMemoryFile(file.path, mode.draft),
        () => setMode({ kind: "view" }),
      );
    } else if (mode.kind === "new") {
      const path = mode.path.trim().replace(/^\/+/, "");
      if (files.some((item) => item.path === path)) {
        setError(`${path} already exists.`);
        return;
      }
      void run(
        () => saveMemoryFile(path, withHeader(path, mode.description, mode.draft)),
        () => {
          setSelectedPath(path);
          setMode({ kind: "view" });
        },
      );
    }
  };

  // Wrap search matches in the rendered memory file and dim the rest a little.
  useEffect(() => {
    const root = contentRef.current;
    if (!root) return;
    root.querySelectorAll("mark[data-memory-hit]").forEach((mark) => {
      const parent = mark.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
      parent.normalize();
    });
    root.classList.remove("memory-search-dim");
    if (!query || mode.kind !== "view") return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (node.nodeValue && node.nodeValue.toLowerCase().includes(query)) nodes.push(node);
    }
    for (const node of nodes) {
      const text = node.nodeValue ?? "";
      const lower = text.toLowerCase();
      let cursor = 0;
      let index = lower.indexOf(query, cursor);
      if (index < 0) continue;
      const fragment = document.createDocumentFragment();
      while (index >= 0) {
        if (index > cursor) fragment.appendChild(document.createTextNode(text.slice(cursor, index)));
        const mark = document.createElement("mark");
        mark.dataset.memoryHit = "1";
        mark.className = "rounded-sm bg-warning/50 px-0.5 text-ink-900";
        mark.textContent = text.slice(index, index + query.length);
        fragment.appendChild(mark);
        cursor = index + query.length;
        index = lower.indexOf(query, cursor);
      }
      if (cursor < text.length) fragment.appendChild(document.createTextNode(text.slice(cursor)));
      node.parentNode?.replaceChild(fragment, node);
    }
    root.classList.add("memory-search-dim");
    root.querySelector("mark[data-memory-hit]")?.scrollIntoView({ block: "center", behavior: "smooth" });
    return () => {
      root.querySelectorAll("mark[data-memory-hit]").forEach((mark) => {
        const parent = mark.parentNode;
        if (!parent) return;
        parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
        parent.normalize();
      });
      root.classList.remove("memory-search-dim");
    };
  }, [query, mode.kind, file?.path, file?.content]);

  const editing = mode.kind === "edit" || mode.kind === "new";

  const sidebarControls = (
    <div className="flex h-full min-h-0 flex-col gap-1 px-1 pb-2">
          <div className="flex items-center gap-1 px-2 py-1">

            <button
              type="button"
              aria-label="Refresh"
              title="Refresh"
              onClick={() => {
                setTimelineRefresh((value) => value + 1);
                void loadMemory();
              }}
              className="rounded-lg p-2 text-muted hover:bg-ink-900/8 hover:text-ink-800 transition-colors"
            >
              {memory?.loading ? <Spinner className="h-4 w-4" /> : <RefreshIcon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              aria-label="Recent memory changes"
              title="Recent memory changes (timeline)"
              aria-pressed={showTimeline}
              onClick={() => setShowTimeline((value) => !value)}
              className={`ml-auto rounded-lg p-2 transition-colors ${
                showTimeline
                  ? "bg-accent text-brand-content"
                  : "text-muted hover:bg-ink-900/8 hover:text-ink-800"
              }`}
            >
              <HistoryIcon className="h-4 w-4" />
            </button>
          </div>
          <div className="px-2 pb-1.5">
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search memory..."
              spellCheck={false}
              className="field w-full py-1.5 text-xs"
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2">
            {searchedFiles.length === 0 && query ? (
              <p className="px-2 py-4 text-xs text-muted">No memory files match "{search.trim()}".</p>
            ) : (
              <FileList
                files={searchedFiles}
                searching={Boolean(query)}
                selected={mode.kind === "new" ? null : (file?.path ?? null)}
                onSelect={(path) =>
                  leave(() => {
                    setSelectedPath(path);
                    setMode({ kind: "view" });
                  })
                }
              />
            )}
          </div>
          {files.some((item) => item.system) && (
            <p className="flex items-center gap-2 border-t border-border px-3.5 py-2.5 text-xs text-muted">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
              Always in the agent's context
            </p>
          )}

    </div>
  );

  return (
    <main className="flex min-w-0 flex-1 flex-col bg-surface">
      <header className="app-drag relative flex h-12 shrink-0 items-center justify-center border-b border-border px-6">
        <div className="absolute left-3 top-0 flex h-12 items-center gap-2">
          <DeveloperInspector />
        </div>
        <span className="truncate text-sm font-medium text-ink-700">
          {agent ? `${agent.name}'s memory` : "Memory"}
        </span>
        <button
          type="button"
          onClick={() => openChat(activeId)}
          className="absolute right-4 rounded-lg border border-border bg-surface-secondary px-2 py-1 text-[11px] text-muted hover:text-ink-900"
          title="Back to chat history"
        >
          Back to chat
        </button>
      </header>

      {memorySidebarSlot ? createPortal(sidebarControls, memorySidebarSlot) : null}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 w-1/2 min-w-0 shrink-0 flex-col border-r border-border">
        {showTimeline && agentId ? (
          <MemoryTimeline agentId={agentId} refreshKey={timelineRefresh} />
        ) : (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {!agentId || /invalid url/i.test(memory?.error ?? "") ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <h2 className="text-lg font-semibold text-ink-900">No agent memory yet</h2>
              <p className="mt-2 max-w-md text-sm text-muted">
                There is no agent installed on this computer, so there are no memory files to show. Add an agent
                from the agent menu: use Letta&apos;s tour agent, create a blank agent, or install an existing agent
                from a Letta Agent File (.af) or its memory folder.
              </p>
              <p className="mt-2 max-w-md text-[11px] text-muted-light">
                Typical local memory folders:{" "}
                <span className="font-mono">%USERPROFILE%/.letta/lc-local-backend/memfs/&lt;agent-id&gt;/memory</span>{" "}
                or <span className="font-mono">%USERPROFILE%/.letta/agents/&lt;agent-id&gt;/memory</span>.
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button type="button" className="button-primary" onClick={() => setNewAgentOpen(true)}>
                  Add an agent
                </button>
                <button type="button" className="button-secondary" onClick={() => openChat(activeId)}>
                  Back to chat
                </button>
              </div>
            </div>
          ) : memory?.error ? (
            <div className="p-6 text-sm text-error" role="alert">
              {memory.error}
            </div>
          ) : !memory || (memory.loading && files.length === 0) ? (
            <div className="flex flex-1 items-center justify-center">
              <Spinner className="h-5 w-5 text-muted" />
            </div>
          ) : !memory.enabled ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <h2 className="text-lg font-semibold text-ink-900">No memory files</h2>
              <p className="mt-2 max-w-sm text-sm text-muted">
                This agent does not use file-based memory, so there is nothing to show here.
              </p>
            </div>
          ) : mode.kind === "new" ? (
            <div className="flex min-h-0 flex-1 flex-col gap-3 p-5">
              <label className="grid gap-1.5">
                <span className="text-xs font-medium text-ink-700">File path</span>
                <input
                  autoFocus
                  value={mode.path}
                  onChange={(event) => setMode({ ...mode, path: event.target.value })}
                  placeholder="project-notes.md"
                  spellCheck={false}
                  className="field font-mono"
                />
                <span className="text-xs text-muted">
                  A file in a new folder needs that folder to have its own MEMORY.md index.
                </span>
              </label>
              {!isIndexFile(mode.path.trim()) && (
                <label className="grid gap-1.5">
                  <span className="text-xs font-medium text-ink-700">Description</span>
                  <input
                    value={mode.description}
                    onChange={(event) => setMode({ ...mode, description: event.target.value })}
                    placeholder="One line that tells the agent when to read this file"
                    className="field"
                  />
                </label>
              )}
              <textarea
                value={mode.draft}
                onChange={(event) => setMode({ ...mode, draft: event.target.value })}
                placeholder="What should the agent remember?"
                spellCheck={false}
                className="field min-h-0 flex-1 resize-none font-mono text-[13px] leading-relaxed"
              />
            </div>
          ) : !file ? (
            <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
              <h2 className="text-lg font-semibold text-ink-900">Nothing remembered yet</h2>
              <p className="mt-2 max-w-sm text-sm text-muted">
                The agent writes memory files as it works. You can also add one yourself.
              </p>
            </div>
          ) : (
            <>
              <div className="flex h-[50px] shrink-0 items-center gap-2 border-b border-border px-5">
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="truncate font-mono text-sm text-ink-900">{file.path}</div>
                  {file.description && (
                    <div className="truncate text-[11px] leading-tight text-muted">{file.description}</div>
                  )}
                </div>
                {editing ? (
                  <>
                    <button
                      type="button"
                      className="button-secondary"
                      disabled={busy}
                      onClick={() => leave(() => setMode({ kind: "view" }))}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="button-primary"
                      disabled={busy || mode.draft === mode.original}
                      onClick={save}
                    >
                      {busy && <Spinner className="h-3.5 w-3.5" />}
                      Save
                    </button>
                  </>
                ) : (
                  <>
                    {mode.kind === "view" && file.kind === "markdown" && (
                      <button
                        type="button"
                        className="button-secondary"
                        onClick={() => setMode({ kind: "edit", original: null, draft: "" })}
                      >
                        Edit
                      </button>
                    )}
                    {(
                      <button
                        type="button"
                        className="button-secondary"
                        aria-pressed={mode.kind === "history"}
                        onClick={() =>
                          setMode(
                            mode.kind === "history"
                              ? { kind: "view" }
                              : { kind: "history", commits: null, current: "", sha: null, content: null },
                          )
                        }
                      >
                        <HistoryIcon className="h-3.5 w-3.5" />
                        {mode.kind === "history" ? "Close history" : "History"}
                      </button>
                    )}
                    {mode.kind === "view" && (
                      <button
                        type="button"
                        className="button-secondary"
                        onClick={() => setConfirmingDelete(true)}
                      >
                        Delete
                      </button>
                    )}
                  </>
                )}
              </div>

              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-5">
                {mode.kind === "edit" && mode.original === null ? (
                  <div className="flex justify-center py-10">
                    <Spinner className="h-5 w-5 text-muted" />
                  </div>
                ) : mode.kind === "edit" ? (
                  <textarea
                    autoFocus
                    value={mode.draft}
                    onChange={(event) => setMode({ ...mode, draft: event.target.value })}
                    spellCheck={false}
                    className="field min-h-0 flex-1 resize-none font-mono text-[13px] leading-relaxed"
                  />
                ) : mode.kind === "history" ? (
                  <History
                    mode={mode}
                    busy={busy}
                    onPick={pickVersion}
                    onRestore={(content) =>
                      void run(
                        () => saveMemoryFile(file.path, content),
                        () => setMode({ kind: "view" }),
                      )
                    }
                  />
                ) : file.kind === "image" ? (
                  <p className="text-sm text-muted">This is an image file. It cannot be shown here.</p>
                ) : (
                  <div key={file.path} ref={contentRef} className={`ui-list-fade mx-auto w-full max-w-3xl transition-opacity ${query ? "memory-search-dim" : ""}`}>
                    {file.content.trim() ? (
                      <MDContent text={file.content} />
                    ) : (
                      <p className="text-sm text-muted">This file is empty.</p>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {(mode.kind === "new" || error) && (
            <div className="flex items-center gap-3 border-t border-border px-5 py-3">
              <p className="min-w-0 flex-1 break-words text-xs text-error" role="alert">
                {error}
              </p>
              {mode.kind === "new" && (
                <>
                  <button
                    type="button"
                    className="button-secondary"
                    disabled={busy}
                    onClick={() => leave(() => setMode({ kind: "view" }))}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="button-primary"
                    disabled={
                      busy ||
                      !mode.path.trim() ||
                      (!isIndexFile(mode.path.trim()) && !mode.description.trim())
                    }
                    onClick={save}
                  >
                    {busy && <Spinner className="h-3.5 w-3.5" />}
                    Save
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        )}
        </div>
        <div
          className={
            mapExpanded
              ? "fixed inset-0 z-[80] flex min-h-0 flex-col bg-surface"
              : "flex min-h-0 w-1/2 min-w-0 flex-col border-l border-border"
          }
        >
          <MemoryMap
            expanded={mapExpanded}
            onToggleExpand={() => setMapExpanded((value) => !value)}
            onOpen={(path) =>
              leave(() => {
                setSelectedPath(path);
                setMode({ kind: "view" });
              })
            }
          />
        </div>

      </div>

      <Dialog.Root open={confirmingDelete} onOpenChange={(open) => setConfirmingDelete(open)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border bg-surface p-5 shadow-elevated"
          >
            <Dialog.Title className="text-base font-semibold text-ink-900">
              Delete memory file?
            </Dialog.Title>
            <p className="mt-2 text-sm text-muted">
              Are you sure you want to permanently delete{" "}
              <code className="break-all rounded bg-surface-tertiary px-1 py-0.5 font-mono text-[11px] text-ink-800">
                {file?.path}
              </code>
              ? This cannot be undone.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                className="button-secondary"
                onClick={() => setConfirmingDelete(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="button-secondary text-error"
                disabled={busy || !file}
                onClick={() => {
                  if (!file) return;
                  void run(
                    () => deleteMemoryFile(file.path),
                    () => {
                      setSelectedPath(null);
                      setConfirmingDelete(false);
                    },
                  );
                }}
              >
                Delete permanently
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialog.Root open={pendingLeave !== null} onOpenChange={(open) => !open && setPendingLeave(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
          <Dialog.Content
            aria-describedby={undefined}
            className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border bg-surface p-5 shadow-elevated focus:outline-none"
          >
            <Dialog.Title className="text-base font-semibold text-ink-900">
              Discard your changes?
            </Dialog.Title>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="button-secondary" onClick={() => setPendingLeave(null)}>
                Keep editing
              </button>
              <button
                type="button"
                className="button-primary"
                onClick={() => pendingLeave && leaveNow(pendingLeave)}
              >
                Discard
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}
