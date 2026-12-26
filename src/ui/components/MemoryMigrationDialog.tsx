/*
 * First-run memory migration dialog: creates a new local Letta agent seeded
 * with pasted memory from ChatGPT or another provider and leaves an
 * organization prompt ready in the composer once a model is selected.
 */
import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useAppStore } from "../store";
import { CloseIcon, Spinner } from "./icons";

const SOURCES = ["ChatGPT", "Claude", "Gemini", "Copilot", "Other AI"];

export function MemoryMigrationDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const migrateMemory = useAppStore((state) => state.migrateMemory);
  const [name, setName] = useState("");
  const [source, setSource] = useState("ChatGPT");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setError("");
  }, [open]);

  const loadFile = async () => {
    try {
      const [path] = await window.bridge.pickFiles();
      if (!path) return;
      const result = await window.bridge.readTextFile(path);
      if (result.ok) {
        setText(result.text);
        setError("");
      } else {
        setError(result.error ?? "Could not read that file.");
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const submit = async () => {
    if (!name.trim() || !text.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await migrateMemory({ name: name.trim(), source, text: text.trim() });
      setName("");
      setText("");
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[140] bg-black/55 backdrop-blur-[10px]" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-[145] flex max-h-[86vh] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-2xl"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-border px-5 py-3.5">
            <Dialog.Title className="text-base font-semibold text-ink-900">
              Bring your memory from ChatGPT or another AI
            </Dialog.Title>
            <Dialog.Close
              aria-label="Close"
              disabled={busy}
              className="rounded-lg p-1.5 text-muted hover:bg-surface-tertiary hover:text-ink-800 disabled:opacity-40"
            >
              <CloseIcon className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <p className="text-xs leading-relaxed text-muted">
              Create a new local Letta agent and seed it with the memory you already have. Paste everything from
              ChatGPT&apos;s memory or any other AI profile/notes. The raw export is saved under <span className="font-mono">reference/</span>{" "}
              and a prepared message will ask your agent to organize it into proper Letta memory files once you pick a
              model.
            </p>
            <div className="mt-4 grid gap-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1.5">
                  <span className="text-xs font-medium text-ink-700">Agent name</span>
                  <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="e.g. Alex"
                    className="field"
                    autoFocus
                  />
                </label>
                <label className="grid gap-1.5">
                  <span className="text-xs font-medium text-ink-700">Where is the memory from?</span>
                  <select value={source} onChange={(event) => setSource(event.target.value)} className="field">
                    {SOURCES.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="grid gap-1.5">
                <span className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-ink-700">Memory text</span>
                  <button type="button" className="chip h-6" onClick={() => void loadFile()}>
                    Load from file...
                  </button>
                </span>
                <textarea
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                  rows={8}
                  placeholder="Paste everything your other AI remembers about you, your preferences, projects and notes..."
                  className="field resize-y font-mono text-xs"
                />
              </label>
              <p className="rounded-lg border border-border bg-surface-secondary px-3 py-2 text-[11px] leading-relaxed text-muted">
                ChatGPT: Settings &gt; Personalization &gt; Memory &gt; Manage memories - copy everything there, or
                paste any profile/notes you want your new agent to start with. Large exports are split into indexed
                chunks automatically. No web search is required: the prepared message tells your agent to follow Letta&apos;s memory-organization skill and keep bulk imported facts in deferred memory, not core system files.
              </p>
              {error ? (
                <p className="whitespace-pre-wrap break-words text-xs text-error" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 justify-end gap-2 border-t border-border px-5 py-3">
            <button type="button" className="button-secondary" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="button-primary"
              disabled={!name.trim() || !text.trim() || busy}
              onClick={() => void submit()}
            >
              {busy ? <Spinner className="h-3.5 w-3.5" /> : null}
              {busy ? "Creating agent..." : "Create agent and import memory"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
