/* Hide Windows console windows spawned by bundled Letta Code shell/tool processes. Run after install or upgrades. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = join(process.cwd(), "node_modules", "@letta-ai", "letta-code", "letta.js");
if (!existsSync(file)) process.exit(0);
let source = readFileSync(file, "utf8");
let changed = 0;
const patch = (oldText, newText) => {
  if (source.includes(newText)) return;
  if (!source.includes(oldText)) return;
  source = source.replace(oldText, newText);
  changed += 1;
};
// spawnPipeProcess / spawnPtyBridgeProcess in src/tools/impl/bash.ts
patch("    shell: false,\n    stdio: [\"ignore\", \"pipe\", \"pipe\"],\n    detached: process.platform !== \"win32\"",
      "    shell: false,\n    windowsHide: true,\n    stdio: [\"ignore\", \"pipe\", \"pipe\"],\n    detached: process.platform !== \"win32\"");
patch("    shell: false,\n    stdio: [\"pipe\", \"pipe\", \"pipe\"],\n    detached: process.platform !== \"win32\"",
      "    shell: false,\n    windowsHide: true,\n    stdio: [\"pipe\", \"pipe\", \"pipe\"],\n    detached: process.platform !== \"win32\"");
// runRipgrep spawn
patch("const proc = cp.spawn(rg, [\"-n\", \"--no-heading\", \"-e\", pattern, \"--\", searchPath], {\n      ...signal ? { signal } : {}\n    });",
      "const proc = cp.spawn(rg, [\"-n\", \"--no-heading\", \"-e\", pattern, \"--\", searchPath], {\n      windowsHide: true,\n      ...signal ? { signal } : {}\n    });");

// Local mode: hosted "auto"/"auto-fast" aliases resolve to cloud OpenAI with a
// placeholder key. If a subagent explicitly passes one of those aliases, run
// it on the parent's local model instead of failing with a 401.
patch(
  '  if (userModel && !userRequestedInheritance)\n    return userModel;',
  '  if (userModel && !userRequestedInheritance) {\n    if (options.backendMode === "local" && /^(?:letta\\/)?auto(?:-fast|-chat)?$/.test(userModel))\n      return options.parentModelHandle ?? userModel;\n    return userModel;\n  }',
);

if (changed > 0) {
  writeFileSync(file, source, "utf8");
  console.log(`[patch-letta-code] patched ${changed} spawn site(s)`);
}
