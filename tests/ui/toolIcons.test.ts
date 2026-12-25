import { describe, expect, it } from "vitest";
import { toolIconCategory, toolIconSrc } from "../../src/ui/lib/toolIcons";

describe("tool icons", () => {
  it("maps built-in, mod, and MCP tools to sensible categories", () => {
    expect(toolIconCategory("exec_command")).toBe("bash");
    expect(toolIconCategory("write_stdin")).toBe("bash");
    expect(toolIconCategory("ApplyPatch")).toBe("edit");
    expect(toolIconCategory("MultiEdit")).toBe("multiedit");
    expect(toolIconCategory("Glob")).toBe("glob");
    expect(toolIconCategory("memfs_search")).toBe("grep");
    expect(toolIconCategory("mcp__github__list_issues")).toBe("glob");
    expect(toolIconCategory("read_webpage")).toBe("web");
    expect(toolIconCategory("free_web_search")).toBe("websearch");
    expect(toolIconCategory("UpdatePlan")).toBe("agent");
    expect(toolIconCategory("wire_send")).toBe("agent");
    expect(toolIconCategory("setNotes")).toBe("write");
  });

  it("falls back to the generic icon for unknown tools", () => {
    expect(toolIconCategory("some_brand_new_tool")).toBe("generic");
    expect(toolIconSrc("some_brand_new_tool")).toBe("/tool-icons/generic.svg");
    expect(toolIconSrc("Bash")).toBe("/tool-icons/bash.png");
  });
});
