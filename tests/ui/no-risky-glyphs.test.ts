import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Non-ASCII icon glyphs previously turned into "?" in the Windows build and
// shipped into the UI. Use inline SVG, HTML entities, or ASCII labels instead.
const RISKY = new Map<number, string>([
  [0x21c5, "U+21C5 sort arrows"],
  [0x2193, "U+2193 down arrow"],
  [0x2665, "U+2665 heart"],
  [0x203a, "U+203A chevron"],
  [0x2197, "U+2197 north-east arrow"],
  [0xfffd, "U+FFFD replacement char"],
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("UI glyph guard", () => {
  it("has no risky icon glyphs or replacement characters in src/ui", () => {
    const hits: string[] = [];
    for (const file of walk(join(process.cwd(), "src", "ui"))) {
      const text = readFileSync(file, "utf8");
      for (const [code, label] of RISKY) {
        if (text.includes(String.fromCodePoint(code))) hits.push(`${file}: ${label}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
