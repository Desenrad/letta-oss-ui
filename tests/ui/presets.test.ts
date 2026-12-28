import { describe, expect, it } from "vitest";
import { DEFAULT_PRESETS, presetBlock, stripPresetBlocks, upgradePresets } from "../../src/ui/lib/presets";

describe("preset block", () => {
  it("wraps each preset's prompt in one marked harness block", () => {
    const block = presetBlock([
      { name: "Critic", systemPrompt: "Argue against it." },
      { name: "Tutor", systemPrompt: "Ask, do not tell." },
    ]);
    expect(block.startsWith("<harness-preset>")).toBe(true);
    expect(block.endsWith("</harness-preset>")).toBe(true);
    expect(block).toContain("## Critic\nArgue against it.");
    expect(block).toContain("## Tutor\nAsk, do not tell.");
  });

  it("is empty when nothing picked has instructions", () => {
    expect(presetBlock([])).toBe("");
    expect(presetBlock([{ name: "Empty", systemPrompt: "  " }])).toBe("");
  });

  it("strips back to the user's own words, for the transcript on reload", () => {
    // The same shape withStyle produces: user text, style guidance, block.
    const outbound = `rate this\n\nReply style:\n- be short\n\n${presetBlock([
      { name: "Critic", systemPrompt: "Argue against it." },
    ])}`;
    expect(stripPresetBlocks(outbound)).toBe("rate this\n\nReply style:\n- be short");
    // The stripped view is what the bubble shows: the instructions are not in it.
    expect(stripPresetBlocks(outbound)).not.toContain("Argue against it.");
  });

  it("ships a distinct, non-empty preset for every default", () => {
    const names = DEFAULT_PRESETS.map((preset) => preset.name);
    expect(new Set(names).size).toBe(names.length);
    for (const preset of DEFAULT_PRESETS) {
      expect(preset.systemPrompt?.trim().length ?? 0).toBeGreaterThan(100);
    }
    expect(names).toContain("Deep Research");
    expect(names).toContain("Long Haul");
  });

  it("migrates older stored presets to the v2 prompts", () => {
    const old = [
      { name: "Deep Research", systemPrompt: "old lab notebook prompt", version: 1 },
      { name: "Custom", systemPrompt: "mine" },
    ];
    const upgraded = upgradePresets(old);
    expect(upgraded.changed).toBe(true);
    expect(upgraded.presets[0]?.systemPrompt).toContain("deep-research");
    expect(upgraded.presets[1]).toEqual(old[1]);
    expect(upgradePresets(upgraded.presets).changed).toBe(false);
  });
});
