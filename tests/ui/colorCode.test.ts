import { describe, expect, it } from "vitest";
import { findHexColors, replaceHexColor } from "../../src/ui/lib/colorCode";

describe("hex color picker helpers", () => {
  it("finds 3/4/6/8 digit hex colors", () => {
    const tokens = findHexColors("  --color-accent: #0606ac; border: 1px solid #abc; shadow #11223344;");
    expect(tokens.map((token) => token.raw)).toEqual(["#0606ac", "#abc", "#11223344"]);
    expect(tokens.map((token) => token.hex6)).toEqual(["#0606ac", "#aabbcc", "#112233"]);
  });

  it("replaces a color and preserves alpha", () => {
    const line = "const accent = '#0606ac'; const glow = '#11223344';";
    const tokens = findHexColors(line);
    expect(replaceHexColor(line, tokens[0]!, "#ff5500")).toBe("const accent = '#ff5500'; const glow = '#11223344';");
    expect(replaceHexColor(line, tokens[1]!, "#aabbcc")).toBe("const accent = '#0606ac'; const glow = '#aabbcc44';");
  });
});
