/**
 * Attachments a message carries: the phone portal appends a block like
 *
 *   Attached files (saved on the host):
 *   - C:\Users\example\Documents\LettaRemote\uploads\1797944876233-IMG_3992.jpeg
 *
 * User messages are split back into the typed words and the files, so the
 * transcript can draw photos inline and documents as openable cards.
 */

export type AttachmentKind = "image" | "pdf" | "docx" | "doc" | "text" | "video" | "audio" | "file";

export type Attachment = { name: string; path: string; kind: AttachmentKind };

const MARKER = "Attached files (saved on the host):";
const LINE = /^\s*-\s+(.+?)\s*$/;

const EXT_KINDS: Record<string, AttachmentKind> = {};
for (const ext of ["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif", "avif"]) EXT_KINDS[ext] = "image";
for (const ext of ["mp4", "webm", "mov", "m4v"]) EXT_KINDS[ext] = "video";
for (const ext of ["mp3", "wav", "m4a", "ogg", "opus", "aac"]) EXT_KINDS[ext] = "audio";
for (const ext of [
  "txt", "md", "markdown", "json", "csv", "log", "py", "js", "mjs", "ts", "tsx", "jsx", "html", "htm", "css",
  "yml", "yaml", "xml", "ps1", "bat", "cmd", "ini", "toml", "cfg", "sh", "sql", "c", "h", "cpp", "cs", "java",
]) {
  EXT_KINDS[ext] = "text";
}
EXT_KINDS.pdf = "pdf";
EXT_KINDS.docx = "docx";
EXT_KINDS.doc = "doc";

export function attachmentKind(name: string): AttachmentKind {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  return EXT_KINDS[ext] ?? "file";
}

export function parseAttachments(text: string): { text: string; attachments: Attachment[] } {
  const raw = String(text ?? "");
  const index = raw.indexOf(MARKER);
  if (index < 0) return { text: raw, attachments: [] };
  const visible = raw.slice(0, index).replace(/\s+$/, "");
  const attachments: Attachment[] = [];
  for (const line of raw.slice(index + MARKER.length).split(/\r?\n/)) {
    const match = LINE.exec(line);
    if (!match) continue;
    const path = match[1].trim().replace(/^"|"$/g, "");
    if (!path) continue;
    const name = path.replace(/\\/g, "/").split("/").pop() ?? path;
    attachments.push({ name, path, kind: attachmentKind(name) });
  }
  return { text: visible, attachments };
}

export function formatBytes(size?: number): string {
  if (size === undefined || size === null || Number.isNaN(size)) return "";
  if (size >= 1024 ** 3) return `${(size / 1024 ** 3).toFixed(1)} GB`;
  if (size >= 1024 ** 2) return `${(size / 1024 ** 2).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

export function attachmentExt(name: string): string {
  const parts = name.split(".");
  return parts.length > 1 ? (parts.pop() ?? "").slice(0, 4).toUpperCase() : "FILE";
}

/** Local streaming URL for audio/video attachments handled by the main process. */
export function mediaFileUrl(path: string): string {
  return `letta-media://file/?path=${encodeURIComponent(path)}`;
}
