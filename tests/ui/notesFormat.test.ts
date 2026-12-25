import { describe, expect, it } from "vitest";
import { obsidianToMarkdown } from "../../src/ui/lib/notesFormat";

describe("obsidianToMarkdown", () => {
  it("renders wiki links and callouts", () => {
    expect(obsidianToMarkdown("See [[reference/topics/x]]")).toBe("See [reference/topics/x](reference/topics/x)");
    expect(obsidianToMarkdown("See [[x|label]]")).toBe("See [label](x)");
    expect(obsidianToMarkdown("> [!warning] Careful")).toBe("> **WARNING** - Careful");
  });
});
