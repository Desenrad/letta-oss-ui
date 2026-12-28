import { describe, expect, it } from "vitest";
import { findRunningGame, hasOwnEngineProcess } from "../../src/electron/libs/performance";
import { GAME_PROCESSES, matchGameProcess } from "../../src/electron/libs/gameProcesses";

describe("game process detection", () => {
  it("recognises popular game executables and labels", () => {
    expect(matchGameProcess("CS2.EXE")).toBe("Counter-Strike 2");
    expect(matchGameProcess("ModernWarfare.exe")).toContain("Call of Duty");
    expect(matchGameProcess("Lethal Company.exe")).toBe("Lethal Company");
    expect(matchGameProcess("notepad.exe")).toBeNull();
    expect(Object.keys(GAME_PROCESSES).length).toBeGreaterThan(200);
  });

  it("finds a running game from a process list", () => {
    expect(findRunningGame(["explorer.exe", "eldenring.exe"])).toEqual({
      exe: "eldenring.exe",
      name: "Elden Ring",
    });
    expect(findRunningGame(["explorer.exe", "chrome.exe"])).toBeNull();
  });

  it("recognises our own local engines so they do not look like foreign contention", () => {
    expect(hasOwnEngineProcess(["node.exe", "strata.exe"])).toBe(true);
    expect(hasOwnEngineProcess(["llama-server.exe"])).toBe(true);
    expect(hasOwnEngineProcess(["cs2.exe", "steam.exe"])).toBe(false);
  });
});
