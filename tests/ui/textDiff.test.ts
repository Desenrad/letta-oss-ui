import { describe, expect, it } from "vitest";
import { diffLineHighlights } from "../../src/ui/lib/textDiff";

describe("diffLineHighlights", () => {
  it("identifies added, removed and replaced lines", () => {
    const changed = diffLineHighlights("alpha\nbeta\ngamma", "alpha\nBETA\ngamma\ndelta");
    expect(changed.added).toEqual([1, 3]);
    expect(changed.removed).toEqual([1]);
    expect(changed.ghosts).toEqual([{ at: 1, text: "beta" }]);
  });

  it("marks pure deletions at the following line", () => {
    const deleted = diffLineHighlights("one\ntwo\nthree", "one\nthree");
    expect(deleted.added).toEqual([]);
    expect(deleted.removed).toEqual([1]);
    expect(deleted.ghosts).toEqual([{ at: 1, text: "two" }]);
  });

  it("returns no marks for identical text", () => {
    expect(diffLineHighlights("same\nlines", "same\nlines")).toEqual({ added: [], removed: [], ghosts: [] });
  });
});
