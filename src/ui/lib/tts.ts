/**
 * Streaming filter that turns assistant Markdown into speech-safe plain text.
 * Fenced code blocks and tables are skipped (with one spoken pointer sentence),
 * and markdown formatting characters are stripped so TTS never reads asterisks,
 * hashes, backticks, bullets or links.
 */
export class VoiceSpeechFilter {
  private buffer = "";
  private raw = "";
  private inFence = false;
  private codeNoted = false;
  private tableNoted = false;
  private skippingSources = false;

  feed(delta: string): string[] {
    this.raw += String(delta || "");
    return this.process();
  }

  finish(): string[] {
    const out = this.process();
    if (this.inFence) {
      const note = this.note("code");
      if (note) out.push(note);
      this.inFence = false;
      this.raw = "";
    } else if (this.raw) {
      this.buffer += this.raw;
      this.raw = "";
    }
    for (const chunk of this.flushBuffer(true)) out.push(chunk);
    this.buffer = "";
    return out;
  }

  private note(kind: "code" | "table"): string {
    if (kind === "code") {
      if (this.codeNoted) return "";
      this.codeNoted = true;
      return "See the code block in chat.";
    }
    if (this.tableNoted) return "";
    this.tableNoted = true;
    return "See the table in chat.";
  }

  private sanitize(text: string): string[] {
    const out: string[] = [];
    if (this.skippingSources) return out;
    const kept: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      if (
        /^\s{0,3}(?:#{1,6}\s*)?(?:sources?|references?|citations?|links?)\s*:?\s*$/i.test(line) ||
        /^\s{0,3}(?:#{1,6}\s*)?(?:sources?|references?|citations?)\s*:/i.test(line)
      ) {
        this.skippingSources = true;
        break;
      }
      const pipes = (line.match(/\|/g) ?? []).length;
      if (pipes >= 2) {
        const note = this.note("table");
        if (note) out.push(note);
        continue;
      }
      const clean = line
        .replace(/^\s{0,3}#{1,6}\s+/, "")
        .replace(/^\s{0,3}>\s?/, "")
        .replace(/^\s{0,4}[-*+]\s+/, "")
        .replace(/^\s{0,4}\d+[.)]\s+/, "")
        .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/\[[^\]]*\]\([^)]*\)/g, "")
        .replace(/https?:\/\/[^\s)\]]+/gi, "")
        .replace(/\[\d+(?:\s*,\s*\d+)*\]/g, "")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/~~([^~]+)~~/g, "$1")
        .replace(/\*([^*\n]+)\*/g, "$1")
        .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, "$1$2")
        .replace(/<[^>]+>/g, " ")
        .replace(/[*_`#]+/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (/^(?:sources?|references?|citations?|links?)\b/i.test(clean)) continue;
      if (clean) kept.push(clean);
    }
    const joined = kept.join(" ").replace(/\s+/g, " ").trim();
    if (joined && joined.length > 1) out.push(joined);
    return out;
  }

  private flushBuffer(force: boolean): string[] {
    const out: string[] = [];
    let match = this.buffer.match(/^([\s\S]{8,}?[.!?\u2026](?:\s+|$))/);
    while (match) {
      this.buffer = this.buffer.slice(match[1].length);
      out.push(...this.sanitize(match[1]));
      match = this.buffer.match(/^([\s\S]{8,}?[.!?\u2026](?:\s+|$))/);
    }
    if (force && this.buffer.trim()) {
      out.push(...this.sanitize(this.buffer));
      this.buffer = "";
    } else if (this.buffer.length > 180) {
      const cut = this.buffer.lastIndexOf(" ", 180);
      if (cut > 40) {
        out.push(...this.sanitize(this.buffer.slice(0, cut)));
        this.buffer = this.buffer.slice(cut + 1);
      }
    }
    return out;
  }

  private process(): string[] {
    const out: string[] = [];
    for (;;) {
      if (!this.inFence) {
        const fence = this.raw.indexOf("```");
        if (fence === -1) {
          let hold = 0;
          if (this.raw.endsWith("``")) hold = 2;
          else if (this.raw.endsWith("`")) hold = 1;
          const take = this.raw.length - hold;
          this.buffer += this.raw.slice(0, take);
          this.raw = this.raw.slice(take);
          break;
        }
        this.buffer += this.raw.slice(0, fence);
        this.raw = this.raw.slice(fence + 3);
        this.inFence = true;
        out.push(...this.flushBuffer(true));
        const note = this.note("code");
        if (note) out.push(note);
        continue;
      }
      const close = this.raw.indexOf("```");
      if (close === -1) {
        if (this.raw.length > 2) this.raw = this.raw.slice(-2);
        break;
      }
      this.raw = this.raw.slice(close + 3);
      this.inFence = false;
    }
    out.push(...this.flushBuffer(false));
    return out;
  }
}
