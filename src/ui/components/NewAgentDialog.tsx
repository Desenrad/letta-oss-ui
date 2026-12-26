/* Create-agent / install-existing-agent dialog: blank agent, Letta tour agent, or import an Agent File/memory folder. */
import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useAppStore } from "../store";
import { ModelPicker } from "./ModelPicker";
import type { ImportableAgent } from "../../electron/types";
import { Spinner } from "./icons";

function NewAgentForm({ onClose }: { onClose: () => void }) {
  const models = useAppStore((state) => state.models);
  const createAgent = useAppStore((state) => state.createAgent);
  const importAgent = useAppStore((state) => state.importAgent);
  const mode = useAppStore((state) => state.newAgentMode);
  const [name, setName] = useState("");
  const [model, setModel] = useState<string | null>(null);
  const [path, setPath] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detected, setDetected] = useState<ImportableAgent[] | null>(null);
  const [progress, setProgress] = useState<{ stage: string; completed: number; total: number; percent: number } | null>(null);

  useEffect(() => {
    if (mode !== "import") return;
    let cancelled = false;
    void window.bridge
      .listImportableAgents()
      .then((list) => {
        if (!cancelled) setDetected(list);
      })
      .catch(() => {
        if (!cancelled) setDetected([]);
      });
    return () => {
      cancelled = true;
    };
  }, [mode]);

  useEffect(() => {
    const off = window.bridge.onEvent((event) => {
      if (event.type !== "agent.importProgress") return;
      setProgress({
        stage: event.stage,
        completed: event.completed,
        total: event.total,
        percent: event.percent,
      });
    });
    return () => off();
  }, []);

  const run = async (task: () => Promise<void>) => {
    setCreating(true);
    setError(null);
    try {
      await task();
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setCreating(false);
    }
  };

  const pickFile = async () => {
    const paths = await window.bridge.pickFiles();
    if (paths[0]) setPath(paths[0]);
  };
  const pickFolder = async () => {
    const dir = await window.bridge.selectDirectory();
    if (dir) setPath(dir);
  };

  const doImport = () =>
    run(async () => {
      const result = await importAgent({ path: path.trim(), ...(name.trim() ? { name: name.trim() } : {}) });
      if (result.warnings.length > 0) {
        useAppStore
          .getState()
          .setNotice(
            `Imported ${result.importedFiles}/${result.totalFiles} memory files (${result.warnings.length} skipped)`,
            "info",
            result.warnings[0],
          );
      } else {
        useAppStore
          .getState()
          .setNotice(`Installed ${result.agent.name} with ${result.importedFiles} memory files`, "done");
      }
    });

  const tab = (id: "create" | "import", label: string) => (
    <button
      type="button"
      className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
        mode === id ? "bg-accent text-brand-content" : "text-muted hover:bg-surface-tertiary hover:text-ink-800"
      }`}
      onClick={() => useAppStore.getState().setNewAgentOpen(true, id)}
    >
      {label}
    </button>
  );

  return (
    <div className="mt-3">
      <div className="flex gap-1 rounded-xl border border-border bg-surface-secondary p-1">
        {tab("create", "Create new")}
        {tab("import", "Install existing agent")}
      </div>

      {mode === "create" ? (
        <form
          className="mt-4 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() && !creating) {
              void run(async () => {
                await createAgent({ name: name.trim(), ...(model ? { model } : {}) });
              });
            }
          }}
        >
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-ink-700">Name</span>
            <input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="My agent" className="field" />
          </label>
          <div className="grid gap-1.5">
            <span className="text-xs font-medium text-ink-700">Model</span>
            <ModelPicker value={model} models={models} onChange={setModel} placement="bottom" />
            <span className="text-xs text-muted">You can switch models per chat later.</span>
          </div>
          {error && <p className="break-words text-xs text-error">{error}</p>}
          <button
            type="button"
            disabled={creating}
            className="flex items-start gap-2 rounded-xl border border-border bg-surface-secondary px-3 py-2 text-left hover:border-accent/50 disabled:opacity-50"
            onClick={() =>
              void run(async () => {
                await createAgent({ name: "Tutor", personality: "tutorial" });
              })
            }
          >
            <span className="mt-0.5 text-accent">*</span>
            <span className="min-w-0">
              <span className="block text-xs font-medium text-ink-900">Use Letta&apos;s tour agent (Tutor)</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-muted">
                Creates Letta&apos;s built-in tutorial agent with a guided persona and starter memory, so you can start
                learning the workspace immediately.
              </span>
            </span>
          </button>
          <div className="flex justify-end gap-2">
            <button type="button" className="button-secondary" onClick={onClose} disabled={creating}>
              Cancel
            </button>
            <button type="submit" className="button-primary" disabled={!name.trim() || creating}>
              {creating && <Spinner className="h-3.5 w-3.5" />}
              {creating ? "Creating" : "Create agent"}
            </button>
          </div>
        </form>
      ) : (
        <div className="mt-4 grid gap-3">
          <div className="rounded-xl border border-border bg-surface-secondary p-3 text-[11px] leading-relaxed text-ink-700">
            <p className="font-medium text-ink-900">Install an existing Letta agent</p>
            <p className="mt-1">
              <strong>From Letta web / Cloud:</strong> the web UI does not always show an Export button. Export the
              Agent File (.af) with the Letta API:
            </p>
            <pre className="mt-1 overflow-x-auto rounded bg-surface px-2 py-1.5 font-mono text-[10px] text-ink-700">{`curl -H "Authorization: Bearer $LETTA_API_KEY" \\
  "https://api.letta.com/v1/agents/<agent-id>/export" -o agent.af`}</pre>
            <p className="mt-1">
              Find &lt;agent-id&gt; in the agent URL or settings; create an API key in Letta settings. In Python:
              <span className="font-mono"> Letta().agents.export_file(agent_id=...)</span>. Then choose the downloaded{" "}
              <strong>.af</strong> file here. The file carries the agent config and memory blocks/files.
            </p>
            <p className="mt-1.5">
              <strong>From this computer:</strong> pick one of the detected named agents below. Do not open{" "}
              <span className="font-mono">%USERPROFILE%/.letta/agents</span> manually - that folder is an internal
              cache keyed by agent id, not a list of agent names.
            </p>
            <p className="mt-1.5">
              OSS-UI creates a local agent and imports the memory markdown files (system, reference, notes, skills)
              so it starts with the same working memory.
            </p>
          </div>
          <div className="grid gap-1.5">
            <span className="text-xs font-medium text-ink-700">Agents found on this computer (most memory files first)</span>
            <div className="max-h-36 overflow-y-auto rounded-lg border border-border bg-surface-secondary">
              {detected === null ? (
                <div className="flex items-center gap-2 px-3 py-2 text-[11px] text-muted">
                  <Spinner className="h-3 w-3" /> Scanning local agents...
                </div>
              ) : detected.length === 0 ? (
                <div className="px-3 py-2 text-[11px] text-muted">
                  No named local agents with memory found. Use an Agent File (.af) above.
                </div>
              ) : (
                [...detected]
                  .sort((a, b) => b.fileCount - a.fileCount || b.updatedAt - a.updatedAt)
                  .map((agent) => (
                  <button
                    key={`${agent.source}:${agent.id}`}
                    type="button"
                    className={`flex w-full items-start justify-between gap-2 border-b border-border/50 px-3 py-2 text-left last:border-b-0 hover:bg-surface-tertiary ${
                      path === agent.path ? "bg-accent/10" : ""
                    }`}
                    onClick={() => {
                      setPath(agent.path);
                      if (!name.trim()) setName(agent.name);
                    }}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-medium text-ink-900">{agent.name}</span>
                      <span className="block truncate font-mono text-[10px] text-muted">{agent.id}</span>
                    </span>
                    <span className="shrink-0 text-[10px] text-muted">{agent.fileCount} files</span>
                  </button>
                  ))
              )}
            </div>
          </div>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-ink-700">Agent file or memory folder</span>
            <div className="flex gap-2">
              <input
                value={path}
                onChange={(event) => setPath(event.target.value)}
                placeholder="Agent .af file or memory folder path"
                className="field min-w-0 flex-1 font-mono text-[11px]"
              />
              <button type="button" className="button-secondary shrink-0 px-2.5 text-xs" onClick={() => void pickFile()}>
                .af / file
              </button>
              <button type="button" className="button-secondary shrink-0 px-2.5 text-xs" onClick={() => void pickFolder()}>
                folder
              </button>
            </div>
          </label>
          <label className="grid gap-1.5">
            <span className="text-xs font-medium text-ink-700">Agent name (optional)</span>
            <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Use name from the file/folder" className="field" />
          </label>
          {creating && progress ? (
            <div className="rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-ink-800">{progress.stage}</span>
                <span className="shrink-0 tabular-nums text-muted">{progress.percent}%</span>
              </div>
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border">
                <div
                  className="h-full rounded-full bg-accent transition-all duration-200"
                  style={{ width: `${Math.max(2, Math.min(100, progress.percent))}%` }}
                />
              </div>
              {progress.total > 0 ? (
                <div className="mt-1 text-[10px] text-muted">
                  {progress.completed}/{progress.total} memory files
                </div>
              ) : null}
            </div>
          ) : null}
          {error && <p className="break-words text-xs text-error">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="button-secondary" onClick={onClose} disabled={creating}>
              Cancel
            </button>
            <button type="button" className="button-primary" disabled={!path.trim() || creating} onClick={() => void doImport()}>
              {creating && <Spinner className="h-3.5 w-3.5" />}
              {creating ? (progress ? `Installing ${progress.percent}%` : "Installing...") : "Install agent"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function NewAgentDialog() {
  const open = useAppStore((state) => state.newAgentOpen);
  const setNewAgentOpen = useAppStore((state) => state.setNewAgentOpen);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => setNewAgentOpen(next)}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[110] bg-black/40 backdrop-blur-[2px]" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-[110] max-h-[88vh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border bg-surface p-5 shadow-elevated focus:outline-none">
          <Dialog.Title className="text-base font-semibold text-ink-900">Agent setup</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted">
            Create a new agent, start with Letta&apos;s tour agent, or install an existing agent with its memory.
          </Dialog.Description>
          {open && <NewAgentForm onClose={() => setNewAgentOpen(false)} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
