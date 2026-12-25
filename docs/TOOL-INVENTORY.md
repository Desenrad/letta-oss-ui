# Tool & event inventory — OSS-UI + LettaRemote

Verified Dec 25 2026 from the bundled Letta Code harness (`node_modules/@letta-ai/letta-code/letta.js`),
`~/.letta/mods/*`, `src/electron/libs/runtime.ts`, `src/ui/components/Transcript.tsx`, `src/ui/lib/toolIcons.ts`,
and `LettaRemote/ui.py`.

## Tool sets in the harness
- **default (Claude toolset)**: Bash, Monitor, WatchPR, Wake, EnterWorktree, ExitWorktree,
  SetWorkingDirectory, Edit, TaskStop, Read, Skill, Workflow, Task, SendAgentMessage,
  TaskCreate, TaskGet, TaskList, TaskUpdate, Write.
- **codex / letta toolset (local models)**: EnterWorktree, ExitWorktree, SetWorkingDirectory,
  Task, SendAgentMessage, Monitor, WatchPR, Wake, TaskStop, Skill, Workflow, exec_command,
  write_stdin, Read, Edit, Write, ViewImage, ApplyPatch, UpdatePlan.
- **OSS-UI supplied session tools**: web_search, fetch_webpage, setNotes, plus mod tools below.
- **Mods (`~/.letta/mods`)**: free_web_search, memfs_search, review_complete, retrieve_output,
  discord voice (`voice_start`, `voice_status`, `voice_stop`), THE WIRE (`wire_send`, `wire_reply`,
  `wire_inbox`, `wire_read`, `agent_bug_report`).
- **MCP tools** (when connected): `mcp__<server>__<tool>` — use suffix/category keywords.

## Desktop/mobile icon mapping
| Category / icon | Tools/examples | Mobile extra categories |
| --- | --- | --- |
| `bash` | Bash, exec_command, exec, shell, terminal, command, write_stdin | memory, clock, shield, wave, image, say, generic inline SVGs |
| `edit` | Edit, ApplyPatch, patch, replace | |
| `write` | Write, setNotes, notes, create/append | |
| `multiedit` | MultiEdit, multi_edit | |
| `read` | Read, read_file, view_file, retrieve_output, ViewImage | |
| `glob` | Glob, list_dir, list_files | |
| `grep` | Grep, memfs_search, search_files | |
| `skill` | Skill | |
| `web` | WebFetch, web_fetch, read_webpage, fetch_webpage | |
| `websearch` | WebSearch, web_search, free_web_search | |
| `agent` | Agent, Task, SendAgentMessage, TaskCreate/Get/List/Update, TaskStop, UpdatePlan, Monitor, WatchPR, Wake, Enter/ExitWorktree, SetWorkingDirectory, Workflow, review_complete, wire_*, agent_bug_report | |
| `generic` | any unknown/MCP tool | generic SVG (`public/tool-icons/generic.svg`) |

Desktop mapping lives in `src/ui/lib/toolIcons.ts` with tests in `tests/ui/toolIcons.test.ts`;
mobile mapping lives in `ui.py::_tool_icon_key` / `_tool_icon` with SVG fallbacks.

## Lifecycle states and events
- Transcript tool row status: `streaming` → `ready` → `complete`; `result.isError` marks failure;
  running spinner only on the active last row (fixed Dec 24).
- Desktop AppEvents: connection, turn.started, turn.rows, turn.rows.removed, turn.activity,
  turn.progress, turn.finished (cancelled/error), approval.requested/resolved,
  conversation.updated, models.changed, model.preloading, notice, portal.open, portal.sent, menu.
- Portal SSE: init, user, status, think, text, tool, tool_result, done; live tail + progress polling.
- Tool row details: args/result expandable; `UpdatePlan` feeds tasks panel; `TaskCreate/TaskUpdate`
  supported; `TaskUpdate deleted` removes task; failed/cancelled turns show X terminal marker.

## Known gaps / follow-up
- Mobile `_tool_icon_key` could be updated to match new desktop mappings for new mod/MCP categories;
  generic SVG fallback exists on both.
- Tool inventory should be re-run when harness CLI or mods change.
