import { describe, expect, it } from "vitest";
import { VoiceSpeechFilter } from "../../src/ui/lib/tts";

function speech(text: string): string {
  const filter = new VoiceSpeechFilter();
  return [...filter.feed(text), ...filter.finish()].join(" | ");
}

describe("VoiceSpeechFilter", () => {
  it("strips bold, headings, bullets, links and inline code", () => {
    const out = speech("**Bold** and *italic* and _underline_.\n- item one\n# Heading\nSee [docs](https://example.com/x).\nUse `code`.");
    expect(out).not.toMatch(/[*#`_]/);
    expect(out).not.toContain("https://");
    expect(out).not.toContain("docs]");
    expect(out).toContain("Bold and italic and underline.");
    expect(out).toContain("item one");
  });

  it("handles bold split across streaming chunks", () => {
    const filter = new VoiceSpeechFilter();
    const chunks = [...filter.feed("This is **impor"), ...filter.feed("tant bold text** here."), ...filter.finish()];
    const out = chunks.join(" ");
    expect(out).not.toContain("*");
    expect(out).toContain("important bold text here.");
  });

  it("skips fenced code blocks and tables with one pointer each", () => {
    const out = speech("Before.\n\n```js\nconst x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter.");
    expect(out).not.toContain("const x");
    expect(out).not.toContain("|---|---");
    expect(out).toContain("See the code block in chat.");
    expect(out).toContain("See the table in chat.");
    expect(out).not.toContain("const x = 1");
    expect(out).toContain("Before.");
  });

  it("does not read sources, citations or URLs", () => {
    const out = speech("The answer is 42 [1](https://example.com/a).\n\nSources:\n- [BBC](https://bbc.co.uk/x)\n- https://reuters.com/story");
    expect(out).toContain("The answer is 42");
    expect(out).not.toContain("Sources");
    expect(out).not.toContain("BBC");
    expect(out).not.toMatch(/https?:/);
    expect(out).not.toContain("[1]");
  });
});
