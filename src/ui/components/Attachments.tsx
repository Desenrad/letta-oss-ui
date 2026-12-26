/* Attachment UI: image/file cards for user messages and attachment preview hooks. */
import { useEffect, useState } from "react";
import { attachmentExt, formatBytes, type Attachment } from "../lib/attachments";
import { useAppStore } from "../store";
import type { FilePreviewResult } from "../types";
import { AudioMessage } from "./AudioMessage";

/**
 * Rendering for the files a message carries (phone uploads land in the
 * LettaRemote uploads folder and are named in the message text): photos show
 * inline, everything else is an openable card that feeds the in-app viewer.
 */

const previewCache = new Map<string, Promise<FilePreviewResult>>();

function loadPreview(path: string): Promise<FilePreviewResult> {
  let pending = previewCache.get(path);
  if (!pending) {
    pending = window.bridge.previewFile(path).catch((error: unknown) => ({
      ok: false,
      kind: "other" as const,
      name: path.split(/[\\/]/).pop() ?? path,
      error: error instanceof Error ? error.message : String(error),
    }));
    previewCache.set(path, pending);
  }
  return pending;
}

export function useFilePreview(path: string | null): FilePreviewResult | null {
  const [preview, setPreview] = useState<FilePreviewResult | null>(null);
  useEffect(() => {
    let live = true;
    setPreview(null);
    if (!path) return;
    void loadPreview(path).then((result) => {
      if (live) setPreview(result);
    });
    return () => {
      live = false;
    };
  }, [path]);
  return preview;
}

function PhotoAttachment({ attachment }: { attachment: Attachment }) {
  const preview = useFilePreview(attachment.path);
  const openFileViewer = useAppStore((state) => state.openFileViewer);
  if (!preview || !preview.dataUrl) {
    return (
      <span className="block max-w-full rounded-xl border border-border bg-surface-secondary px-3 py-2 text-left text-xs text-muted">
        {preview && !preview.ok ? preview.error ?? "image unavailable" : `loading ${attachment.name}…`}
      </span>
    );
  }
  return (
    <button
      type="button"
      title={attachment.name}
      onClick={() => openFileViewer({ path: attachment.path, name: attachment.name, kind: "image" })}
      className="block max-w-full overflow-hidden rounded-xl border border-border bg-surface-secondary text-left transition-colors hover:border-border-hover"
    >
      <img src={preview.dataUrl} alt={attachment.name} className="mx-auto block max-h-[300px] max-w-full object-contain" />
      <span className="block truncate px-2 py-1 text-[10px] text-muted">
        {attachment.name}
        {preview.size ? ` · ${formatBytes(preview.size)}` : ""}
      </span>
    </button>
  );
}

export function FileAttachment({ attachment }: { attachment: Attachment }) {
  const openFileViewer = useAppStore((state) => state.openFileViewer);
  const preview = useFilePreview(attachment.path);
  const canOpen = preview?.ok ?? false;
  const label = attachmentExt(attachment.name);
  return (
    <button
      type="button"
      disabled={!canOpen}
      title={canOpen ? `Open ${attachment.name}` : preview?.error ?? "checking…"}
      onClick={() => openFileViewer({ path: attachment.path, name: attachment.name, kind: attachment.kind })}
      className="flex w-full max-w-full items-center gap-2 rounded-xl border border-border bg-surface-secondary px-2 py-1.5 text-left transition-colors hover:border-border-hover disabled:opacity-70"
    >
      <span className="grid h-9 w-9 shrink-0 place-items-center border border-border font-mono text-[9px] text-accent">
        {label}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs text-ink-900">{attachment.name}</span>
        <span className="block text-[10px] text-muted">{preview?.size ? formatBytes(preview.size) : "file"}</span>
      </span>
      <span className="shrink-0 font-mono text-[10px] text-muted">{canOpen ? "OPEN" : "…"}</span>
    </button>
  );
}

export function UserAttachments({ attachments }: { attachments: Attachment[] }) {
  if (attachments.length === 0) return null;
  return (
    <div className="flex w-full max-w-[85%] flex-col items-end gap-1.5">
      {attachments.map((attachment) =>
        attachment.kind === "image" ? (
          <PhotoAttachment key={attachment.path} attachment={attachment} />
        ) : attachment.kind === "audio" ? (
          <AudioMessage key={attachment.path} path={attachment.path} name={attachment.name} />
        ) : (
          <FileAttachment key={attachment.path} attachment={attachment} />
        ),
      )}
    </div>
  );
}
