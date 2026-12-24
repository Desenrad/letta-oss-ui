import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { FilePreviewResult } from "../types.js";

/**
 * In-app preview data for an attached file: images come back as data URLs,
 * PDFs as a data URL for the pdf.js viewer, plain text as text, and .docx /
 * .doc files as extracted plain text. Never runs anything on the file.
 */

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  heic: "image/heic",
  heif: "image/heif",
};
const AUDIO_MIME: Record<string, string> = {
  m4a: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", opus: "audio/ogg",
  aac: "audio/aac", flac: "audio/flac", webm: "audio/webm",
};
const VIDEO_MIME: Record<string, string> = {
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", mkv: "video/x-matroska",
};
const TEXT_EXTS = new Set([
  "txt", "md", "markdown", "json", "csv", "log", "py", "js", "mjs", "ts", "tsx", "jsx", "html", "htm",
  "css", "yml", "yaml", "xml", "ps1", "bat", "cmd", "ini", "toml", "cfg", "sh", "sql", "c", "h", "cpp", "cs", "java",
]);
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const MAX_PDF_BYTES = 60 * 1024 * 1024;
const MAX_TEXT_CHARS = 600_000;

function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function docxTextFromZip(xml: string): string {
  // Keep paragraph and line breaks, then strip the WordprocessingML tags.
  const withBreaks = xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:br\s*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n");
  const text = withBreaks.replace(/<[^>]+>/g, "");
  return decodeXml(text).replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_TEXT_CHARS);
}

function readZipEntry(zip: Buffer, wanted: string): Buffer | null {
  // Find the End of Central Directory record (scan back over any comment).
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && offset + 46 <= zip.length; n += 1) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) return null;
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.toString("utf8", offset + 46, offset + 46 + nameLength);
    if (name === wanted) {
      const localNameLength = zip.readUInt16LE(localOffset + 26);
      const localExtraLength = zip.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const data = zip.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      return null;
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}

function docxText(buffer: Buffer): string {
  const entry = readZipEntry(buffer, "word/document.xml");
  if (!entry) return "";
  return docxTextFromZip(entry.toString("utf8"));
}

function docText(buffer: Buffer): string {
  // Best-effort text from a legacy Word 97-2003 .doc: printable UTF-16LE runs,
  // falling back to single-byte runs. Layout is not preserved.
  const sample = buffer.subarray(0, Math.min(buffer.length, 6_000_000));
  const runs: string[] = [];
  let current = "";
  for (let i = 0; i + 1 < sample.length; i += 2) {
    const code = sample.readUInt16LE(i);
    const ch = code === 13 || code === 10 || code === 9 ? "\n" : String.fromCharCode(code);
    const printable = code === 9 || code === 10 || code === 13 || (code >= 32 && code < 127);
    if (printable) {
      current += ch;
    } else {
      if (current.length >= 8) runs.push(current);
      current = "";
    }
  }
  if (current.length >= 8) runs.push(current);
  let text = runs.join("\n").trim();
  if (text.length < 40) {
    const ascii = sample.toString("latin1").match(/[\x20-\x7e\r\n\t]{12,}/g) ?? [];
    text = ascii.join("\n").trim();
  }
  return text.slice(0, MAX_TEXT_CHARS);
}

export function previewLocalFile(input: string): FilePreviewResult {
  const path = String(input ?? "");
  const name = basename(path);
  try {
    const info = statSync(path);
    if (!info.isFile()) return { ok: false, kind: "other", name, error: "not a file" };
    const ext = extname(name).toLowerCase().replace(/^\./, "");
    const mime = IMAGE_MIME[ext];
    if (mime) {
      if (info.size > MAX_IMAGE_BYTES) return { ok: false, kind: "image", name, size: info.size, error: "image is too large to preview" };
      const data = readFileSync(path).toString("base64");
      return { ok: true, kind: "image", name, size: info.size, mime, dataUrl: `data:${mime};base64,${data}` };
    }
    if (ext === "pdf") {
      if (info.size > MAX_PDF_BYTES) return { ok: false, kind: "pdf", name, size: info.size, error: "PDF is too large to preview" };
      const data = readFileSync(path).toString("base64");
      return { ok: true, kind: "pdf", name, size: info.size, mime: "application/pdf", dataUrl: `data:application/pdf;base64,${data}` };
    }
    if (AUDIO_MIME[ext]) {
      return { ok: true, kind: "audio", name, size: info.size, mime: AUDIO_MIME[ext] };
    }
    if (VIDEO_MIME[ext]) {
      return { ok: true, kind: "video", name, size: info.size, mime: VIDEO_MIME[ext] };
    }
    if (ext === "docx") {
      return { ok: true, kind: "docx", name, size: info.size, text: docxText(readFileSync(path)) || "(no readable text)" };
    }
    if (ext === "doc") {
      return { ok: true, kind: "doc", name, size: info.size, text: docText(readFileSync(path)) || "(no readable text)" };
    }
    if (TEXT_EXTS.has(ext)) {
      const buffer = readFileSync(path);
      return { ok: true, kind: "text", name, size: info.size, text: buffer.subarray(0, MAX_TEXT_CHARS).toString("utf8") };
    }
    return { ok: false, kind: "other", name, size: info.size, error: "no in-app preview for this file type" };
  } catch (error) {
    return { ok: false, kind: "other", name, error: error instanceof Error ? error.message : String(error) };
  }
}
