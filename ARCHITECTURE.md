# OSS-UI Architecture

This is the modified Letta OSS-UI fork at `E:\letta-oss-ui` plus the paired phone portal
`LettaRemote` at `C:\Users\PC\Documents\LettaRemote`. It is an Electron + React desktop client
for Letta agents that can run against a local backend, a self-hosted server, or Letta Cloud.
The local mobile portal is a separate Python process that runs the same local agent from a phone
browser and mirrors turns live into the desktop app.

Read this first when joining the project. Deeper references:

- `docs/SELF-DEVELOPMENT.md` - env isolation, preview clone, LettaLocalHarness, promotion/rollback
- `docs/TOOL-INVENTORY.md` - tools/toolsets, tool icon categories, lifecycle/events
- `AGENTS.md` - commit hygiene, secret rules, detailed change-log requirement
- `CHANGELOG.md` - user-visible changes and verification notes

## 1. Process architecture

```
+--------------------------- Windows desktop ---------------------------+
|                                                                       |
|  Vite dev server (5173, HMR for renderer)                             |
|        ^                                                              |
|        | http://localhost:5173                                        |
|  +-----------------------------+      IPC / preload.cjs              |
|  | Electron main process       |<--------------------------+          |
|  |  main.ts                    |                           |          |
|  |  ipc.ts  (ipcMain handlers) |                     +-----+-------+  |
|  |  runtime.ts (SDK client)    |                     | Renderer    |  |
|  |  portal-bridge.ts :9881     |                     | React/store |  |
|  +------+---------------+------+                     +-------------+  |
|         |               |                                             |
|         | spawns        | async loopback HTTP                         |
|         v               v                                             |
|  Letta Code app-server   LettaRemote portal :9880 (separate Python)   |
|  (letta.js server,       (ui.py + server.py + backend.py; tray        |
|   ws://127.0.0.1:PORT)    supervised; phone web app + host console)   |
|         |                         ^                                   |
|         | local backend data      | HTTP/SSE to desktop bridge        |
|         v                         |                                   |
|  ~/.letta/lc-local-backend       wire/ mailbox (THE WIRE)             |
|  (agents, conversations, memfs)                                       |
|                                                                       |
|  llama-server :8099 (local GGUF model, optional; Ollama as fallback)  |
+-----------------------------------------------------------------------+
```

- **Stable daily app:** `E:\letta-oss-ui`; **preview clone:** `E:\letta-preview` with isolated
  state under `E:\letta-preview-state` (see SELF-DEVELOPMENT.md).
  Preview sets `OSS_UI_BUILD_LABEL=PREVIEW BUILD` (exposed via optional `window.bridge.buildLabel` from preload env); App.tsx
  draws a large low-opacity diagonal watermark plus a corner badge. Live/promoted builds have no
  label env and show no watermark.
- **Portal is independent:** it is supervised by the Letta tray (`LettaServer/letta_tray.py`) and
  survives desktop app restarts. The desktop app talks to the portal through a loopback bridge
  (`src/electron/libs/portal-bridge.ts`, default port 9881); the portal streams turns through
  `/portal/send`, `/portal/events`, `/portal/stop` and mirrors status.
- **App-server is a child of the desktop runtime by default** (`app-server.ts` spawns the bundled
  `@letta-ai/letta-code` CLI with `ELECTRON_RUN_AS_NODE=1 --backend local|api server --listen ...`).
  `OSS_UI_APP_SERVER_URL` attaches to an external server instead; `OSS_UI_APP_SERVER_PORT` fixes the
  listen port for isolated previews.

## 2. Repository map

### Main process (`src/electron/`)

| File | Role |
| --- | --- |
| `main.ts` | App boot (fast frameless splash window, main window revealed on `app:renderer-ready` with 15s fallback), single-instance lock, env overrides (`OSS_UI_USER_DATA_DIR` before lock), window creation, custom `letta-media://` streaming protocol with Range + CORS, portal host popup, model restore/warmup (skips llama restore for openai-compatible handles when `localEngine=strata`), background `ensureStrataEngine()` startup, portal bridge lifecycle |
| `ipc.ts` | All `ipcMain` handlers: agents, conversations, history, send/stop/approval, models, memory, notes, media/attachments, search/research, voice, Wire settings, clipboard |
| `preload.cts` -> `dist-electron/preload.cjs` | `contextBridge` exposes `window.bridge` + `window.electronFiles`; methods listed in `types.ts::AppRequests` |
| `types.ts` | IPC contract (`AppRequests`, `AppBridge`, `AppEvent`) and shared data types (`ChatRow`, `CookbookRow`, `AppSettings`, ...) |
| `util.ts` | `DEV_PORT`/`DEV_URL` (`OSS_UI_VITE_PORT`), `isDev`, preload/UI paths, IPC frame validation |
| `libs/runtime.ts` | `initRuntime`, SDK client connect/reconnect, agent/conversation operations, turn lifecycle (`sendMessage`, stream accumulator, `stopTurn`, approvals), warmup, model/agent sync, `webTools` and `notesTool` |
| `libs/app-server.ts` | Spawns/terminates bundled Letta Code app-server and reports its `ws://` URL |
| `libs/portal-bridge.ts` | Loopback bridge for portal: send/stop/events/tail/state/progress; note user messages in turns |
| `libs/settings.ts` | `%APPDATA%\OSS-UI\settings.json` (secrets encrypted with Electron safeStorage) |
| `libs/notes.ts` | Per-conversation `notes.md` + `setNotes` tool |
| `libs/fit.ts` | GGUF/Ollama model discovery, fit/VRAM estimates, llama-server launch/restore (includes `--cache-reuse 256 --cache-disk %USERPROFILE%\.lmstudio\llama-cache --cache-disk-max-size 20480`), model capabilities |
| `libs/strata.ts` | Shared Strata engine control: port :8091, tuned preset `Qwen4-GSQ-IQ3_XXS-128K`, hidden launcher, `/v1/models` probe, ensure-running/stop |
| `libs/cookbook.ts` | Installed model catalog rows: params/quant/VRAM/context/speed/score/usage |
| `libs/filePreview.ts` | Safe preview metadata (image/pdf/text/audio/video/other) without reading binary as text |
| `libs/transcript.ts` + `libs/rows.ts` (renderer) | Backend transcript -> ChatRow normalization |
| `libs/memory.ts`, `memoryLog.ts` | Agent memory read/write/timeline/log |
| `libs/voice.ts`, `search.ts`, `research.ts`, `providers.ts`, `hub.ts`, `deps.ts`, `control.ts`, `appearance.ts`, `browserSearch.ts` | Voice Service bridge, Brave/SearXNG search and research, provider links, Hugging Face hub/cookbook download/deps, control target, theme/zoom, browser search fallback |

### Renderer (`src/ui/`)

- **`store.ts`** - Zustand store. Holds settings, agents, conversations, per-chat rows (`chats`),
  active conversation, drafts, model/cwd overrides, presets, media, notes, message stats
  (`messageStats` persisted by message id), turn speeds, progress/preload notices, sidebar and
  pane sizes. Event switch `handleEvent` applies `AppEvent`s (`turn.started`, `turn.rows`,
  `turn.activity`, `turn.finished`, progress, notices, portal sync).
- **`App.tsx`** - root layout: Sidebar (hide toggle), ChatView/MemoryView, FilePane, dialogs,
  FileViewer, AudioToast, NoticeStack; subscribes to `window.bridge.onEvent` and bootstraps.
- **`components/`**
  - `ChatView.tsx` - transcript scroll, turn grouping (`turn-spline`), terminal check/X, active
    beam refs, progress bar, composer mount, tasks panel (parses `TaskCreate`/`TaskUpdate` and
    `UpdatePlan`), chat header/copy id/notes toggle.
  - `Transcript.tsx` - `UserMessage`, `AssistantMessage` (timestamp top-left, stats footer),
    `Reasoning` (rail lightbulb + token readout), `ToolCall` (icon mapping via `lib/toolIcons`),
    `DiffLines`, markdown renderer.
  - `Composer.tsx` - input, attachments/paste/drop/picker chips, presets dropdown,
    TemplateMenu, context ring, ModelPicker mount, send/stop; `AudioMessage`/`AudioWaveform`
    for inline audio.
  - `ChatMedia.tsx` - per-chat media list with audio Play/Pause (toast) and previews.
  - `FileViewer.tsx` - 80% blurred popup for image/video/pdf/text with edge-colour glow
    (`lib/edgeGlow.ts`), media via `letta-media://` (`MediaView`); audio is inline only.
  - `AudioMessage.tsx`, `AudioToast.tsx`, `AudioWaveform.tsx`, `lib/audioGraph.ts` - inline audio
    message/toast player with real Web Audio analyser; `primeAudioPlayback` stops other audio and
    resumes the graph inside the click gesture; uses `captureStream` when allowed, falls back to
    MediaElementSource, with `crossOrigin="anonymous"` and CORS-enabled `letta-media` scheme.
  - `SettingsDialog.tsx` - tabs Connection, Presets, Permissions, Voice, Wire; Save button shows Saving... / Saved (ASCII text, no raw Unicode glyph) + status line for 2.4s; `WirePanel` edits
    cloud agent/chat ids for THE WIRE.
  - `ModelPicker.tsx` - model selector + cookbook table + Engine toggle (llama.cpp :8099 / Strata :8091, persisted `localEngine`, always-on 5s Strata status poll mounted, strip STRATA/checking/strata-down states never 'cold', STRATA-LIKELY inferred filter); rows show capability estimates, hover
    swaps VRAM/Ctx/Speed/Score to measured stats (green when better); Scan/Serve/Dependencies tabs.
  - `Sidebar.tsx`, `NotesPane.tsx`, `ModelPicker.tsx`, `MemoryView.tsx` + `MemoryMap*`,
    `MemoryTimeline.tsx`, `ApprovalPanel.tsx`, `ArtifactsPanel.tsx`, `NoticeStack.tsx`,
    `CommandPalette.tsx`, `VoiceMic.tsx`, `VoiceSettingsButton.tsx`, `SpeakButton.tsx`,
    `SplitHandle.tsx`, `AppearanceBar.tsx`, `HardwarePanel.tsx`, `ProvidersPanel.tsx`, dialogs.
- **`lib/`** - `attachments.ts` (parse `Attached files (saved on the host):` marker, kinds,
  `mediaFileUrl`), `audioGraph.ts`, `clipboard.ts`, `context.ts` (context fill estimate),
  `droppedFile.ts` (webUtils pathFor), `edgeGlow.ts`, `format.ts` (tool descriptions,
  `describeToolCallParts`, model speeds, display helpers), `presets.ts`, `reply-style.ts`,
  `rows.ts`, `toolIcons.ts` (icon categories + generic fallback), `tts.ts`, `memory.ts`, `chime.ts`.
- **`index.css`** - Tailwind + theme tokens + custom CSS for spline rail/beam/icons, Glass/sidebar,
  composer blur, audio waveform, etc.

### Mobile portal (`C:\Users\PC\Documents\LettaRemote`, not in this git repo)

- `server.py` - stdlib HTTP server (`:9880`), auth/pairing, host console, API routes:
  `/chat`, `/api/chat/send` (SSE), `/api/chat/live` (live tail), `/api/chat/progress`,
  `/api/status` (desktop/env/access badges), `/api/chat/stop`, uploads with Range, host pairing,
  voice endpoints, Wire notifier loop (`notify.json` -> cloud conversation/webhook).
- `ui.py` - server-rendered FUI pages + inline JS/CSS. Mobile chat: turn spline, inline audio
  message with real analyser, progress bar top of chat, voice mode orb/meter + TTS queue and
  code-block summary, live-tail sync, scroll follow, pair/login pages, host pairing popup.
- `backend.py` - local backend store (`LETTA_LOCAL_BACKEND_DIR`), conversation rows, model
  inventory, llama-server/Ollama probes, voice service calls, HTTP opener.
- `tools/` - `progress.py` (posts `/api/progress` + desktop `/portal/progress`), `memory_sync.py`
  (Dev Local memory tracker/bundle/copy/mark), `fix_mojibake.py`, `mojibake_guard.py`,
  `install_memory_guards.ps1`, `web.py` (Brave/SearXNG helper).
- `wire/` - THE WIRE mailbox between Dev Local and Dev Cloud: `mailbox.json`, `links.json`,
  `notify.json`, `wire.py`; mod `~/.letta/mods/the-wire.mjs`.
- `uploads/` - phone/file uploads; `assets/`; `portal_config.json` (never commit).

## 3. Key data flows

### Boot and model selection
1. `main.ts` applies `OSS_UI_USER_DATA_DIR` if set, then acquires single-instance lock.
2. `runtime.initRuntime` creates a `LettaAgentClient` (local app-server or configured server),
   then `main` restores the last model via `fit.ts` (llama-server on `OSS_UI_LLAMA_PORTS`,
   default 8099) and warms the prompt cache. `model.preloading` events drive the desktop notice and
   "Booting up model..." activity.
3. Renderer `bootstrap()` loads settings/connection/notes pins, then `refreshAgents()` loads
   agents/settings, refreshes models and aligns a stale local agent model to `settings.lastModel`.
4. `setModel()` stores the override for the active chat/new chat (`NEW_CHAT` key), remembers
   `lastModel` in settings and syncs the local agent default model.

### A normal turn
1. `Composer.submit` builds text (+ `<harness-preset>` for search/presets, + attachment marker),
   calls store `send()`.
2. `send()` inserts an optimistic user row, calls `window.bridge.sendMessage` ->
   `runtime.sendMessage` -> SDK `session.send` and `session.stream()`.
3. Runtime accumulates streamed messages into `TranscriptRow`s, emits `turn.rows`,
   `turn.activity`; renderer upserts rows.
4. `turn.finished` records duration/tokens under `messageStats` (keyed by conversation + stable
   message id), clears running state and the beam; terminal check (or X when cancelled/error).
5. Desktop history is re-read through `loadHistory`; backend transcript rows are normalized by
   `libs/transcript.ts` and rendered by `Transcript.tsx`. Desktop and portal read the same local
   backend conversations.

### Tool rows, spline, stats, tasks
- Each assistant turn is rendered as `.turn-spline` with rail X from `--spline-x`; icons are
  centered on the rail using `calc()` from `--spline-x` and `--spline-pad` (never hand offsets).
- `ToolCall` uses `lib/toolIcons.ts::toolIconSrc` for the icon; `describeToolCallParts` picks
  label/target (Bash uses input.description, shell actions are parsed per statement so
  multi-statement write+cleanup is not labelled Delete).
- `UpdatePlan` / `TaskCreate` / `TaskUpdate` feed the tasks panel; `TaskUpdate status=deleted`
  removes a task.
- Presets are **one-shot**: the selected preset block is appended to that message only and the store clears the chip after send (prevents accidental repeated Deep Research turns). Core presets: `DEFAULT_PRESETS` in `lib/presets.ts` (versioned, v2 redesigned: Deep Research forces skill+notepad; Critic/Socratic/Devil's Advocate/Brainstorm/Code Review/Explain Simply/Concise Executor have explicit methods and hard rules); bootstrap migrates older stored presets via Preset.version.
- Stats: per-message duration/tokens/tps persisted in `messageStats` (`localStorage`), one terminal
  marker per turn (check or X on cancel/error). Live decode speed comes from the store stream
  meter (model-generated chars / active streaming time, excludes prefill/tool waits); mid-turn
  user rows carry `midTurn` so they do not reset the turn boundary or drop its stats.
  `liveModelSpeeds` folds the current turn's live sample into the footer per-model average while
  streaming (updates during thinking/tool/write), then commits to `modelSpeeds` at turn end.

### Notes, attachments, media
- Notes: `libs/notes.ts` reads/writes `notes.md` inside the backend conversation dir or fallback
  `%APPDATA%\OSS-UI\notes\`; injected into each turn (`withNotes`); `setNotes` external tool lets
  the agent rewrite them; `NotesPane` polls while open and has Preview/Edit with Markdown +
  Obsidian-style `[[wiki links]]`/callouts. Definition: chat notes are short live working
  notes for the conversation - current objective, recent work/progress, next steps and open
  questions. They are NOT a research notepad or durable memory; deep-research notepads belong
  in memory files (`reference/research/<topic>.md`) and lasting facts in memory.
- Desktop attachments: Composer paste/drop/picker imports files into `%APPDATA%\OSS-UI\media`
  (`importMedia` / `saveMediaData`), shows pending chips, appends the standard
  `Attached files (saved on the host):` block on send, and adds them to per-chat Chat Media.
- Media streaming: `letta-media://file/?path=...` serves local files with Range and CORS headers;
  required for audio/video seeking and Web Audio/captureStream. Audio is inline (`AudioMessage`) or
  the middle-right `AudioToast`; never a full-screen audio viewer.
- FileViewer is an 80% popup for images/videos/PDFs/text with `sampleEdgeGlow` averaging edge
  pixels for the ambient glow.

### Portal sync
- Portal sends voice/text turns to desktop bridge `/portal/send`; desktop runtime runs the turn and
  republishes events through `/portal/events`; portal converts them to SSE for the phone and
  republishes turn state to `/api/chat/live` for other viewers.
- Portal status (`/api/status`) reports desktop up/env synced/access; mobile polls it every 3 s.
- Progress endpoints: `/api/progress` (portal) and `/portal/progress` (desktop), fed by scripts
  (`tools/progress.py`, transcribe-local.py). Desktop shows `Waiting for ...` bar; mobile shows it
  at top of chat.

### Voice mode
- Voice pages use MediaRecorder + `/api/voice/transcribe` (local Whisper) and `/api/voice/speak`
  (TTS). `voice_task_kind`/`voice_dynamic_callout` decide task vs chat and speak a short wait
  line before tools; the mobile stall watchdog speaks periodic wait updates. TTS reads final
  assistant text and summarized prose from fenced blocks (`codeBlockSummary`), skipping code.
  Tool callouts are not spoken (avoids reading shell commands).

## 4. State, paths, environment

| What | Path / env |
| --- | --- |
| App userData | `%APPDATA%\OSS-UI` (override: `OSS_UI_USER_DATA_DIR`, set before single-instance lock) |
| Settings | `%APPDATA%\OSS-UI\settings.json` (API keys/tokens encrypted via safeStorage) |
| Pinned chats | `%APPDATA%\OSS-UI\pinned-chats.json` (portal reads same file / `LETTA_REMOTE_PINS`) |
| Chat media/attachments | `%APPDATA%\OSS-UI\media\` |
| Notes fallback | `%APPDATA%\OSS-UI\notes\`; primary inside backend conversation dir |
| Local backend | `~/.letta/lc-local-backend` (override `LETTA_LOCAL_BACKEND_DIR` for preview) |
| Portal data | `LettaRemote\uploads`, `portal_config.json`, `wire\`, `devices.json` |
| Desktop bridge | `OSS_UI_PORTAL_BRIDGE_PORT` (default 9881) |
| Portal URL | `OSS_UI_PORTAL_URL` (default `http://127.0.0.1:9880`) |
| Models | `OSS_UI_LLAMA_PORTS` (default `8099,8080`), `OSS_UI_LLAMA_SERVER`, llama.cpp/Ollama |
| Dev UI | Vite `5173` (`OSS_UI_VITE_PORT`), Electron CDP `OSS_UI_DEBUG_PORT` (9333) |
| Wire target | Settings > Wire edits `wire\links.json` + `wire\notify.json` |

## 5. Build, dev, test

```powershell
cd E:\letta-oss-ui
bun install
bun run dev          # Vite + transpile electron + electron (renderer HMR; main changes need restart)
bun run typecheck    # tsc renderer + electron + tests
bun run lint
bun run test         # vitest run (16+ files, 150+ tests)
bun run check        # typecheck + lint + test
bun run build        # renderer production build
bun run dist:win     # electron-builder Windows package
```

- Only renderer files hot-reload; after changing `src/electron/**`, restart Electron.
- Tests live in `tests/electron` (store/transcript/notes/settings/providers/resolve/query) and
  `tests/ui` (context, format, memory, memoryLayout, presets, rows, store, toolIcons, tts).
- Commit rule: `AGENTS.md` + `CHANGELOG.md`; run `python .githooks/check_staged.py` when unsure.

## 6. Harness / preview / promotion (outside repo)

`C:\Users\PC\Documents\LettaLocalHarness`:
- `launch-preview.bat` / `launch-preview.ps1` - starts isolated preview clone on CDP 9433,
  Vite 5273, external backend 9891, own userData/backend; reuses stable llama 8099.
- `stop-preview.bat` / `stop-preview.ps1` - stops preview by ports/handshake/preview path only.
- `smoke-test-preview.bat` - launches preview if needed and checks CDP/connection/isolation/test
  agent (`Preview Test Agent`) in preview backend.
- `promote-preview.bat` - tests/commits/pushes, stops stable, backs up stable + app data, swaps
  preview into `E:\letta-oss-ui`, creates fresh `E:\letta-preview`, relaunches stable.
- `rollback-preview.bat` - restores latest `backups\stable-*`, keeps app data.
- `memory-sync.bat` - local memory tracker (`memory_sync.py status/bundle/show/copy/mark`).
- `install-memory-guards.bat` - reinstalls mojibake pre-commit guards into memory repos.

## 6a. Docs upkeep and architecture guard

- `docs/HANDOFF.md` is the turnover/current-state snapshot: read it after this file to see what is in flight and what was just fixed.
- `.githooks/check_architecture.py --hook` runs on every commit after `.githooks/check_staged.py`:
  - auto-syncs the auto-generated module index below and stages ARCHITECTURE.md when new/removed source modules change it;
  - blocks commits touching `src/electron/**` or `src/ui/**` code unless `ARCHITECTURE.md` is staged, so architecture docs cannot silently drift;
  - checks required sections and presence of the module-index markers.
- Commands: `bun run arch:sync` (refresh index) and `bun run arch:check` (validate).

## 7. Known limitations / gotchas

- `LETTA_LOCAL_BACKEND_DIR` should be set for previews; fresh preview backend starts with no agent
  until `smoke-test-preview.ps1` creates `Preview Test Agent`.
- Local Qwen4 runs partially on CPU/16 GB; Main context can be ~130k tokens so prefill can take
  minutes on cache misses; keep prompt prefixes stable and avoid unnecessary background requests
  that evict the llama-server slot.
- Agent model settings (`context_window_limit`/`max_tokens`) must match the llama-server context
  (currently 262144); mismatch caused `max_tokens_exceeded` mid-answer on Dec 24.
- Portal does not own desktop state: if desktop is closed, `oss-ui-DOWN` shows in mobile status;
  turns can still fail over to CLI where supported.
- Audio needs CORS/crossOrigin for `letta-media://`; do not remove `corsEnabled` or the range
  headers without re-testing playback and waveform data.
- Memory repos have UTF-8 mojibake pre-commit guards; do not edit memory with PowerShell default
  encoding (`Get-Content`/`Add-Content`); use UTF-8 paths or `memory_save` on local.
- `skills/` in memory repos are folders (`skills/<name>/SKILL.md`), enforced by memory hook.

## 8. Source module index (auto-generated)

<!-- ARCH_MODULE_INDEX:START -->
_Auto-generated by `bun run arch:sync`; do not edit inside this block._

### `src/electron/` (4)

- `src/electron/ipc.ts`
- `src/electron/main.ts`
- `src/electron/types.ts`
- `src/electron/util.ts`

### `src/electron/libs/` (24)

- `src/electron/libs/agentImport.ts`
- `src/electron/libs/app-server.ts`
- `src/electron/libs/appearance.ts`
- `src/electron/libs/browserSearch.ts`
- `src/electron/libs/control.ts`
- `src/electron/libs/cookbook.ts`
- `src/electron/libs/deps.ts`
- `src/electron/libs/filePreview.ts`
- `src/electron/libs/fit.ts`
- `src/electron/libs/hub.ts`
- `src/electron/libs/localHistory.ts`
- `src/electron/libs/memory.ts`
- `src/electron/libs/memoryLog.ts`
- `src/electron/libs/notes.ts`
- `src/electron/libs/portal-bridge.ts`
- `src/electron/libs/providers.ts`
- `src/electron/libs/research.ts`
- `src/electron/libs/runtime.ts`
- `src/electron/libs/search.ts`
- `src/electron/libs/settings.ts`
- `src/electron/libs/strata.ts`
- `src/electron/libs/transcript.ts`
- `src/electron/libs/usage.ts`
- `src/electron/libs/voice.ts`

### `src/ui/` (5)

- `src/ui/App.tsx`
- `src/ui/index.css`
- `src/ui/main.tsx`
- `src/ui/store.ts`
- `src/ui/types.ts`

### `src/ui/components/` (37)

- `src/ui/components/AgentSettingsDialog.tsx`
- `src/ui/components/AgentStatusIcon.tsx`
- `src/ui/components/AppearanceBar.tsx`
- `src/ui/components/ApprovalPanel.tsx`
- `src/ui/components/ArtifactsPanel.tsx`
- `src/ui/components/Attachments.tsx`
- `src/ui/components/AudioMessage.tsx`
- `src/ui/components/AudioToast.tsx`
- `src/ui/components/AudioWaveform.tsx`
- `src/ui/components/ChatMedia.tsx`
- `src/ui/components/ChatView.tsx`
- `src/ui/components/CommandPalette.tsx`
- `src/ui/components/Composer.tsx`
- `src/ui/components/ConnectionBanner.tsx`
- `src/ui/components/DeveloperInspector.tsx`
- `src/ui/components/FilePane.tsx`
- `src/ui/components/FileViewer.tsx`
- `src/ui/components/HardwarePanel.tsx`
- `src/ui/components/icons.tsx`
- `src/ui/components/memoryLayout.ts`
- `src/ui/components/MemoryMap.tsx`
- `src/ui/components/MemoryMap3D.tsx`
- `src/ui/components/MemoryTimeline.tsx`
- `src/ui/components/MemoryView.tsx`
- `src/ui/components/ModelPicker.tsx`
- `src/ui/components/NewAgentDialog.tsx`
- `src/ui/components/NotesPane.tsx`
- `src/ui/components/NoticeStack.tsx`
- `src/ui/components/Onboarding.tsx`
- `src/ui/components/ProvidersPanel.tsx`
- `src/ui/components/SettingsDialog.tsx`
- `src/ui/components/Sidebar.tsx`
- `src/ui/components/SpeakButton.tsx`
- `src/ui/components/SplitHandle.tsx`
- `src/ui/components/Transcript.tsx`
- `src/ui/components/VoiceMic.tsx`
- `src/ui/components/VoiceSettingsButton.tsx`

### `src/ui/lib/` (16)

- `src/ui/lib/attachments.ts`
- `src/ui/lib/audioGraph.ts`
- `src/ui/lib/chime.ts`
- `src/ui/lib/clipboard.ts`
- `src/ui/lib/context.ts`
- `src/ui/lib/droppedFile.ts`
- `src/ui/lib/edgeGlow.ts`
- `src/ui/lib/format.ts`
- `src/ui/lib/memory.ts`
- `src/ui/lib/notesFormat.ts`
- `src/ui/lib/presets.ts`
- `src/ui/lib/reply-style.ts`
- `src/ui/lib/richCopy.ts`
- `src/ui/lib/rows.ts`
- `src/ui/lib/toolIcons.ts`
- `src/ui/lib/tts.ts`

### `src/ui/render/` (1)

- `src/ui/render/markdown.tsx`

**Total tracked source modules: 87**
<!-- ARCH_MODULE_INDEX:END -->
- AppearanceBar (hardware panel, zoom, theme) renders inside ChatView's header at the right; NotesPane is capped below the header (`mt-12`, height `calc(100%-3rem)`), defaults to formatted Markdown preview, and truncates its subtitle to fit.
- ProvidersPanel badges distinguish LOCAL (ollama, lmstudio, openai-compatible, llama.cpp - no per-token bill) vs API providers, with ALL/LOCAL/API filter; ModelPicker cookbook is labelled Local only.
- Assistant message copy uses `lib/richCopy.ts::richMessageHtml` to inline-style the rendered Markdown DOM and writes both text/html + text/plain via Electron ClipboardItem (`copyRichText` IPC), preserving headings/bold/lists/tables/code on paste.
- Onboarding.tsx is a spotlit, non-blocking tour anchored via `data-tour` attributes (settings, model-picker, composer, presets, notes, memory, voice): 4 core steps (welcome, providers/local-vs-API, model/engine, start chatting) + skippable Feature map screen; Esc/arrow keys, focus moves to tooltip, step persistence (`oss-ui.tour.step.v1`), replay via Settings > Connection Tour / `oss-ui-onboarding` event; `ALWAYS_SHOW_IN_DEV=true` until tour finalized.
- Cost telemetry: runtime captures SDK `result.totalCostUsd` per turn, records positive API costs in `%APPDATA%/OSS-UI/usage-ledger.json` (`libs/usage.ts`); Settings > Usage shows monthly spend, budget (default $100), 70/85/95/over warnings, projection, per-model and recent turns. Local models cost $0 and are not recorded.
- Settings > Connection search providers are per-provider expandable cards (Google/SearXNG/Brave/Bing/DDG/Mojeek); each provider has its own settings panel (SearXNG URL/Detect, Brave key, or no-key explanation).
- Presets carry short descriptions (v3 migration), shown in Settings > Presets and the composer preset picker.
- Voice settings: speed applies to Phonon/Piper/Pocket via ffmpeg atempo in LettaRemote server.py; Kokoro/Libra native. Voice labels use ASCII separators (no `?`).
- Disabling memory starts a fresh chat and shows a notice explaining earlier context is not carried over; Onboarding currently always shows in development (`ALWAYS_SHOW_IN_DEV`).
- Disable memory routes new chats to a hidden memory-free plain agent (`memfs:false`, no notes tool, no skills) instead of stateless sessions; toggling opens a fresh chat with a notice.
- Settings > Providers tab is wired (ProvidersPanel) with LOCAL/API badges; search providers offer optional per-provider key/token fields (`searchProviderKeys`), with SearXNG URL/Detect and Brave key in their own expandable panels. Presets/Templates show descriptions.
- Onboarding tour now opens real UI elements (Settings > Providers, Memory view, Notes pane), has 8 steps incl. presets/notes/voice with shipped `src/ui/assets/tour-voice-feature.jpg`, a phone Tailscale setup prompt/guide near the end, and an expanded feature map; spline continues to the Responding dot; composer blur starts lower (150px).
- Voice test note uses ASCII separators and only shows audio duration for sane clips; voice speed input accepts partial decimal while typing and works for Phonon/Piper/Pocket via server atempo.
- Memory tour step uses the sourced explanation from Dev Local research (core memory agent-edited + on-demand library; local; can go stale; not internet search; no claim that archival memory is agent-editable).
- Memory view groups files by top-level folder (system, reference, notes, skills) with descriptions; system shows estimated tokens and warns >15k tokens (~10% context); search in Memory highlights matches and dims the rest.
- Sidebar has Recent/Archived filter; archived chats are kept in listConversations with archived flag.
- Settings dialog is wider/responsive with fixed title/tabs and scrollable body; Presets auto-save, deletion asks confirmation, no separate Save; templates/presets descriptions under names.
- Onboarding tour includes Cookbook step (opens model picker), Settings outside-close/escape suppression while tour active, composer tooltip above box, voice photo side bubble, Memory More info expansion, phone Tailscale prompt/guide, expanded feature map (responsive 3-col).
- SettingsDialog uses Radix `modal={false}` and Onboarding layers set `pointer-events:auto` + stop pointerdown propagation, so the tour's Next/Back/Skip remain clickable above an open Settings dialog (step 2 Providers).
- Tour Cookbook step tooltip sits bottom-right; ModelPicker closes via `oss-ui-close-model-picker` event (not Escape, which closed the tour). Tour Memory More info explains system/reference/notes/skills; folder list uses `folder/ (count)` inline, system token estimate, root images grouped under attachments/ (e.g. profile.png).
- Sidebar Recent/Archived are separate glowing pill buttons; memory button matches New chat styling with X when memory off; composer shows "memory off" chip with red glow + X to re-enable. Settings overlay matches file preview blur (bg-black/45 backdrop-blur-xl), tabs wrap (no vertical scroll), provider API links added.
- Copy: clipboard helper prefers Electron bridge; user message copy fixed; NoticeStack errors selectable/copyable with copy button.
- MemoryMap3D shows mouse legend (left orbit/right pan) and still is Three.js OrbitControls; 3D restyle research requested via Wire m0061.
- Plain memory-free agent now falls back to lastModel when model missing (fixes placeholder OpenAI key in memory-off new chats).
- Cookbook/voice tour bubbles anchor from the bottom with a 72px taskbar-safe margin; voice image is a clickable second bubble with full-screen preview; Notes tour step opens the newest non-archived chat so the Notes button exists. Stream meter now only counts measured streaming intervals (gap<5s) so first-chunk after prefill does not produce 3k tok/s spikes.
- Chat content bottom padding follows measured composer dock height (ResizeObserver, dock+4) so the last row/Responding can scroll right up to the composer; running turn rail extends to group bottom and the Responding dot/line use the same mint rail color.
- MemoryMap3D (Dev Local layout + Dev Cloud polish): solar-system shells (skills inner near persona, system/attachments/notes mid, reference outer), dynamic subfolder sub-clusters; hover-only labels with mouse-radius fade (hovered white bold, neighbors max 32% opacity); reduced glow/line brightness; slow sparse particles travel outward along hierarchy edges; modal enlarged to min(92vw,900px)/min(86vh,900px); mouse legend present.
- Apple-style subtle view fade (`ui-view-fade` for chat<->memory) and sidebar list fade (`ui-list-fade` for Recent/Archived), disabled under prefers-reduced-motion.
- MemoryMap3D pivot: OrbitControls target is locked PIVOT_DISTANCE=22 units ahead of camera each frame (zoom moves camera through scene; left-drag orbits around near view); slow sparse hierarchy particles; glow reduced; hovered label white/bold vs faded neighbors.
- MemoryView layout: file tree/search/buttons at top of left half; file viewer below left half; 3D memory map always visible in right half (no modal); header Back to chat; sidebar Memory button toggles back to active chat. More subtle ui-view-fade/ui-list-fade on Settings tabs, ModelPicker, memory file content.
- Settings overlay uses inline backdrop blur + dark dim to match file preview.
- Memory view layout: memory tree/search/refresh/history controls portal into the sidebar (replacing conversation list while Memory is active); left half is file viewer, right half is always-visible 3D map; Back to chat header + sidebar Memory toggle.
- MemoryMap3D: flat XZ orbital plane, persona center, hidden dynamic bucket per folder/subfolder on concentric orbit rings with golden-angle flat disks; slow sparse outward particles; WASD fly only while holding left mouse; pivot locked 22 units ahead of camera across zoom; hover labels high contrast; map modal large square.
- MemoryMap3D control polish: WASD only while left mouse held (A left/D right); custom wheel zoom velocity (fast far, slows near nearest dot with 0.2 floor, exponential smoothing); pivot locked 22 ahead; particle dots up to 64 with vertex-color fade after 80% toward destination; lines opacity 0.16/0.10; hover-only labels lazy-created (performance); per-bucket dot colors; map style dropdown (orbital/sphere/clusters) passed to layoutMemory; onOpenRef prevents map re-init when selecting files.
- MemoryLayout buckets: small top-level folders and all skills stay one bucket; large folders (>14 files) split by subfolder when subfolder has >=3; concentric ring cursor uses disk radius to avoid blob overlap; reduced relaxation passes for large maps.
- Overlay blur standardized to ~17px (~30% less than original 24px) for Settings (custom fixed overlay), FileViewer, MemoryMap, ModelPicker; memory sidebar toolbar compacted.
- MemoryMap3D: camera-facing bucket labels above each group (colored by top-level folder, fade near mouse); dot colors map top-level folder via stable hash palette; file radius 0.24+weight*0.92; soft shader aura/orb layer (one Points draw call); subtle accretion-disk ring + starfield; orbital plane has small vertical wave (?4.5). A/D fixed as true strafe by recentering pivot before controls.update (A=-right, D=+right).
- MEMORY.md index files filtered out of the 3D map; MemoryMap toolbar redesigned (Show unreferenced with tooltip, style select, Full screen toggle, live FPS/dot counter). "Show unreferenced" toggles visibility in place without reinitializing camera (orphan meshes/lines hidden); full-screen expands the map container fixed over the app (Esc exits).
- MemoryMap3D particles raised to up to 256; black-hole accretion rim shader strengthened; onStats fps callback (1s sample); onOpenRef avoids map reinit on file select; memory sidebar tree portaled; overlays 17px blur.
- Runtime auto-reconnects the local app-server after a turn fails with `App-server socket closed`, so the next message works without an app restart.
- Black-hole backdrop: tier-1 cheap geometry (dark shadow disk + single smooth Doppler-brightened accretion shader with no stacked rings + one thin photon ring + sparse starfield, renderOrder behind nodes). Root-level files normalize to system group near persona; nested reference bucket labels omit the `REFERENCE /` prefix.
- Thinking level menu restored for all local handles (llama.cpp, llama-cpp, ollama, openai-compatible/Strata, lmstudio); selecting a level saves `reasoningLevel` then calls IPC `applyReasoningLevel` which reloads llama.cpp (unload/load) or restarts Strata with `--thinking/--effort` flags. Thought vertical rail is clickable to collapse expanded reasoning.
- Onboarding has a dedicated "Two local engines: llama.cpp vs Strata" step (with More info) and updated feature map.
- Thinking level change shows an immediate notification ("Reloading model to apply thinking level...") while the selector keeps the chosen level; done/error toast follows reload.
- MemoryMap dots now render via one InstancedMesh with a fresnel rim shader (per-instance color/phase/index/relevant, fake top light, breathing pulse, distance fog, hover rim boost), replacing one Mesh per node (600 draw calls -> 1). Map style and Look (Cosmic orbs / Iridescent orbs) persist in localStorage (`oss-ui.map.style`, `oss-ui.map.look`).
- MemoryMap edit mode: Edit button makes bucket labels draggable on the XZ plane; group files and nearest-bucket orphans follow via spring/jelly motion; offsets save to localStorage (`oss-ui.map.bucketOffsets`) and reload with camera preserved; Reset clears offsets. Unreferenced toggle persists (`oss-ui.map.orphans`). Colors panel edits bucket palette, spline line/dot color+opacity, group-label color/opacity, orb/aura/black-hole/star opacity (persisted `oss-ui.map.appearance`). System files/persona get boosted glow + shader rim boost; black hole uses shadow + single smooth Doppler disk with heavy edge fades, no photon ring/swirl. Toolbar fixed 50px single row aligned with file header.
- WASD flight uses velocity easing (time constant 0.16s, ~0.5s to settle); black hole shadow is a soft-edged shader fade and the accretion disk uses pronounced two-harmonic spiral swirl + heavy inner/outer edge fades.
- Map settings panel docks transparent on the right of the map (no card background); adds Orb size (`orbScale` auto-scales layout radii/spacing/shells and re-lays out with camera restore), Outer glow (`orbGlow` scales shader rim + glow sprites), Inner glow (aura) reworked as center-origin radial glow rendered after orbs with depthTest off so it shows at 100% orb opacity; 480 varied twinkling star shader; black hole shadow DoubleSide/depthWrite and disk renderOrder after orbs so it renders from underneath.
- Map line/label layering: lines/particles render behind orbs (depthWrite false, renderOrder 1/2 vs orbs 10, aura 20), so they never cross spheres; bucket labels all sit at one global height above the highest orb. Black hole is now a curved bowl below the lowest orb (shadow + ring share bowl profile) instead of a flat plane; "Outer ring" slider controls only the accretion ring. Stars 480 with larger point size + twinkle. Appearance panel split into Orbs / Spline lines / Spline dots (speed + amount) / Group labels / Space; dotSpeed scales particle motion, dotAmount changes count. Link inference favors same-folder links and requires 0.36 cross-folder similarity; skills files get direct persona edges.
- Bowl edge fades use 1.0 - smoothstep(...) (non-reversed) for both shadow and accretion disk so edges reliably fade to zero.
- LettaRemote portal: Logs tab renamed AGENT; Agent page has OPEN MEMORY MAP; `/agent/memory-map` canvas map reads `/api/memory` metadata and `/api/memory/file`, builds buckets client-side, supports pan/pinch/wheel/tap-to-read; backend reads MemFS markdown metadata from lc-local-backend/memfs/<agentId>/memory.
- MemoryMap mirrors appearance/style/look/offsets/orphans to `%APPDATA%/OSS-UI/map-settings.json` via `saveMapSettings` IPC; LettaRemote `/agent/memory-map` reads it plus `/api/memory` metadata and `/api/memory/file`, using bundled `static/three.module.js` for a Three.js 3D mobile map (orbs, aura, lines, dots, stars, bowl black hole, labels, orbit/pinch/tap reader).
- Connection recovery: store auto-retries `api.reconnect()` up to 3 times with 1.5s/3.5s/7s backoff on connection error, tracks `connectionRecovering`/`connectionAttempts`; global ConnectionBanner shows status, Retry now, Settings, and Copy error diagnostics. ChatView shows a persistent "No model provider is connected" banner with Open Providers; ModelPicker header has a Providers shortcut.
- Bowl shadow alpha: solid dark center to 46% radius then heavy fade (`pow(1 - smoothstep(0.46,1,d),1.55)*0.92`), depthWrite false, renderOrder 11; accretion disk renderOrder 12.
- Mobile portal bundles `static/three.module.js` + `static/three.core.js` (module imports core); fixed black screen. Desktop Map settings mirrored via saveMapSettings.
- Fresh install defaults Show unreferenced to off. Bowl radii 1.5x larger (diskInner framing*1.08 min63, diskOuter framing*1.68 min117) desktop + mobile. Portal `_model_override` now passes `openai-compatible/` Strata handles through instead of forcing `llama-cpp/` (fixes voice "Unknown model ... for provider llama-cpp"). Mobile MAP_JS calls animate() inside buildScene.
- Fullscreen map (MemoryView) fills the whole window with no padding/border. Map legend uses clean mouse icons: left button highlighted + orbit arrows, right button highlighted + pan cross arrows. Reset requires two clicks (Confirm reset) and keeps a backup so "Undo reset" restores previous bucket offsets. layoutMemory excludes all MEMORY.md indexes and picks its center dynamically (persona - human core - system core - first file); hierarchy adds direct persona?system core edges and human?non-system hub edges. Mobile map gets a dynamic center anchor orb (persona/human/system core) so hierarchy lines start visibly from it.
- Black-hole bowl is a strict background layer: shadow/disk depthTest false with renderOrder -18/-17 (after stars, before lines/orbs) so low/underneath camera angles cannot draw the bowl over the memory map.
- Black hole bowl is centered on actual map bounds and sized by map radius (including dragged bucket offsets), not world origin; stars follow the same center. Prevents the bowl from sitting beside/over a moved map.
- Bowl geometry is local-centered (mesh.position = map center) so rotation spins around the bowl; shadow/disk frustumCulled=false to avoid partial cutoffs; initial camera and double-click reset fit/center on map bounds + mapRadius (desktop + mobile).
- Model chip for Strata (openai-compatible/) shows a hover-X like llama.cpp; clicking calls `unloadStrata` IPC which runs `stopStrata()` (waits for :8091 to stop), reports a notice, refreshes Strata status/models/loaded state.
- AgentStatusIcon now receives `loaded` from ModelPicker: loaded + idle = full light-blue icon, unloaded = grey/dim, running = glow pulse. Model chip has no status dot; loaded models show only an unload X (Strata X stops Strata via verified unloadStrata - waits until :8091 stops, returns error if still serving). Folder menu no longer shows Preset one-shot copy; Template/Preset menus explain themselves in headers; SearchMode simplified to off/auto/always with a transient notice describing the selected mode.
- ChatView header is now full-width above the chat column + NotesPane row: title/chat-id/notes/tasks share one centered flex group and AppearanceBar stays pinned to the app right edge when notes open; NotesPane fills the row height. Spline agent tag is a vertical pill using `--agent-name` CSS var (full long names fit without shifting content). Composer blur stops 10px before the scrollbar. Agent icon: loaded light blue, unloaded grey, running glow; 450ms opacity/filter transitions. Model chip restores checkmark load button for unloaded/Strata-down; load() supports Strata/llama/Ollama; SearchMode off/auto/always; folder menu copy fixed; template/preset headers explain behavior.
- Spline assistant rows now use robot icon (`/agent-icon.png`) on the rail and agent name above the message, aligned at top; long names ellipsize above the bubble. ArtifactsPanel repurposed into Tool calls history (tool name, args summary, reason from preceding reasoning/assistant, status) with click-to-scroll/highlight (`data-row-key`); button lives in header as "tools". Header title/tasks/tools/notes all h-5 items-center. Strata stop waits up to 120s and retries stop at halfway.
- Developer mode (Settings > Developer) adds DeveloperInspector: Inspect button bottom-left / Alt+Shift+I highlights elements on hover; click shows tag/classes/text, React component chain, and source file:line links powered by Vite dev middleware `/__component-sources`; clicking a path opens it in FilePane via openDroppedFile. Also Tool history button moved next to Hardware (always bordered, hover glow, renamed from Artifacts); agent name above outputs larger + shifted 30px; Strata stop progress ticker; stop wait 120s + halfway retry.
- runStrataHidden uses spawn(cmd,args,{shell:true}) so Node quotes strata.cmd correctly; the old hand-built cmd /s /c line failed silently, which made Strata auto-start/stop/unload appear broken or slow.
- Developer mode Search code (Alt+Shift+F / Search code button) queries Vite dev endpoint `/__source-search?q=` scanning src/ ts/tsx/css/json (max 120 matches) and shows file:line + snippet; clicking opens the file in FilePane. Assistant output name: Transcript.tsx `AssistantMessage` `<div className="say-agent-head">{agentName}</div>`, passed from ChatView `agentName={agent?.name || "Dev"}`, styled in index.css `.turn-spline .spline-row--say .say-agent-head`.
- FilePane: header h-12 aligns with chat header; Developer mode adds in-file Find (Ctrl+F) with highlighted `<mark data-file-match>` matches, active match scroll, prev/next/Enter/Shift+Enter and Esc close. Developer Inspect/Search code buttons moved into chat header far left of title (compact pills); DeveloperInspector removed from App root. Manual code documentation pass started: module-header comments on store, main, ipc, runtime, FilePane, ModelPicker, MemoryMap3D, DeveloperInspector.
- FilePane line numbers via `.file-pane-line::before { content: attr(data-line) }`; rightPane carries optional `line`/`lineTick`, FilePane scrolls to `[data-line]` and flashes it briefly. Find is a magnifier icon at the code pane top-right (Ctrl+F always works). Inspect/Search code open results with line targets. Ctrl+Shift+J toggles Developer mode; dev mode adds red inner-glow border overlay + large faint rotated "Dev Mode" watermark. Developer harness not present on Windows; shortcut is free.
- Manual comment pass batch 2: module headers on preload.cts, types.ts, ChatView.tsx, Composer.tsx, Transcript.tsx, memoryLayout.ts, App.tsx, AppearanceBar.tsx.
- FilePane line rows start at the pane's left edge (line gutter at far left, code padded 3.5rem). Dev overlay: inner red glow only (no solid border line); rotated "Dev Mode" watermark restricted to chat column and sits below FilePane/NotesPane (z-35 vs panes z-40) and inspector panels. Inspect now also searches distinctive element class names via `/__source-search` and prepends exact JSX/CSS file:line hits (e.g. say-agent-head -> Transcript.tsx:89, index.css).
- Manual comment pass batch 3: Sidebar, SettingsDialog, HardwarePanel, ProvidersPanel, MemoryView, MemoryMap, NotesPane, Onboarding.
- Dev mode overlay is a single full-window inset-0 layer above code/notes panes (watermark not resized by FilePane; no clipping) with data-dev-ignore so Inspect skips dev chrome/watermark/border; dev toolbar buttons remain clickable/inspectable. Manual comment pass batch 4 completed module headers for all remaining src modules (49 files) plus a stylesheet section map at top of index.css.
- FilePane inspected-line highlight is persistent (pane.line) instead of a 1.8s flash; clears via clearPaneLine when clicking outside the highlighted line / outside inspector (or moves when another source target opens). Read view now syntax-highlights code files with highlight.js token spans (files <500KB); active Find falls back to plain text with marks for accurate search highlight. Deeper inline section comments added in MemoryMap3D/store/runtime; stylesheet syntax token colors added.
- Developer mode is session-only in the renderer store (`developerMode` default false, never persisted; settings getSettings always returns false and updateSettings ignores the flag). Turning it off closes rightPane only if `rightPane.source === "dev"` (Inspect/Search code passes source "dev"). Notes and tasks header buttons use the bordered rounded pill style with active accent/glow and hover glow. Hardware chip label stays "hardware" (report only inside modal).
- ChatView auto-loads the previous history page when scrolled within 120px of the top (loadHistory limit += HISTORY_STEP; scroll position preserved), alongside the Load earlier button. Memory map fresh-install defaults promoted to refined style: layoutStyle clusters, appearance palette mono, splineColor #fff/opacity .01, dots #fff/opacity 1/speed .41/amount .93, orbScale 2.2, orbGlow 2, starOpacity 1 (offsets remain empty); mobile portal defaults mirror the same. Map legend now explicitly says Hold left click + WASD: move around the map. Memory map architecture + solved bugs logged in memory reference/projects/oss-ui-memory-map.md.
- Full chat history loader: `src/electron/libs/localHistory.ts` reads `lc-local-backend/conversations/<base64>/messages.jsonl` (all user/assistant/thinking/toolCall/toolResult + compaction records) and projects rows via transcript.ts; `runtime.loadHistory` prefers it in bounded pages (HISTORY_PAGE 250, HISTORY_STEP 500), hasMore from local rows; ChatView auto-loads near top. Verified Main local-conv-59 converts 1856 rows from Dec 22 to Dec 26 (includes 23 compaction dividers). Fallback remains SDK listMessages for non-local conversations.
- Cookbook left panel split into fixed header (header/engine/search/filters/hardware) + independently scrolling results list. CookbookRow now carries gpuNeedGb/ramNeedGb/ssdNeedGb/memoryPlan (gpu/ram/ssd) computed from usable VRAM (VRAM-1.5) and usable RAM (70%); report includes usableVramGb/usableRamGb; UI PlanCell shows GPU/RAM/SSD per model + hub file plan with SSD/mmap warning. Shared helper memoryPlanFor in lib/format.
- Compaction blocks: localHistory includes compaction records + embedded alerts; runtime emits newest live compaction divider in finishTurn once (lastSentCompaction map) so collapsed Context compacted UI shows live and on history load.
- Voice latency improvements: portal simple chat voice (task_kind chat, not needs_thinking) uses lean direct OpenAI-compatible endpoint (_fast_voice_endpoint: llama.cpp :8099 or Strata :8091 /v1/models) even when desktop is running; tasks/complex still go through desktop agent. _fast_voice_send resolves backend/model from settings and disables thinking via chat_template_kwargs. Runtime sendMessage with fast drops skills index (skillSources: []) to shrink prompt; tools/tasks unaffected.
- Cookbook: Settings tab removed (Download/Serve/Dependencies only); Hugging Face search gets sort menu (Trending/likes/downloads/created/updated/params asc-desc), metrics in rows, and detail pane pulls meta (downloads/likes/created/lastModified/tags/pipeline/library/license), capability chips, HF link, and cleaned README notes (images/scripts stripped, 14k cap). hub.ts reports these fields.
- Slash commands: Composer shows a command menu when draft starts with `/` (/compact, /help); /compact calls conversation_compact via control.ts -> IPC compactConversation -> store action, reloads history and creates the collapsed compaction divider. /help shows command help.
- Voice: Settings > Voice adds "Voice mode: thinking off" toggle (voiceNoThink/voiceRestoreLevel settings) that saves reasoningLevel none/restored and calls applyReasoningLevel to reload local model once; portal simple chat voice lean path + Strata/llama endpoint; runtime fast turns drop skills index.
- Cookbook detail order: capabilities/memory block -> Model notes (max-h-60 internal scroll) - Available downloads below. Sort button uses SVG arrows; BROWSE ALL / blank Enter lists popular GGUF repos; STRATA-LIKELY renamed STRATA-COMPATIBLE. hub README strips HTML comments, scripts/images replaced by [image: alt](url) links (no massive image fetch).
- contextFill starts from compaction stats.contextTokensAfter (exact backend post-compaction count) instead of summary char estimate; fixes 0% ring after /compact. Assistant footer hides tok/s; ChatView shows "Total Turn N tok" beside terminal checkmark using chat.lastTurn.tokens. Compaction row has robot icon on spline (spline-row--compaction; automatic and manual compactions).
- Dream settings tab (Settings > Dream) uses app-server get_reflection_settings / set_reflection_settings via control.ts IPC: trigger Off / On compaction / Every N steps, Memory updates Apply automatically (auto) vs Agent reviews before applying (explicit), Review instructions; saves scope both. Terminal Total Turn label aligned to checkmark height, dimmed/muted. Cookbook notes/images fixes, Browse All, Strata-Compatible.
- Chat settings gear in composer: Show Reasoning/Token usage/Compactions, Text size small/medium/large, Dreaming -> Settings Dream, Toolset -> Settings Permissions; local prefs via oss-ui.chat.* + oss-ui-chat-display event. Voice pill/name removed; right-click VoiceMic opens Settings Voice. Mobile portal terminal label hidden (icon only). Voice prompts no longer ask internal thinking; Strata thinking off verified via config + direct request reasoning_tokens 0. HF detail Model notes max-h 55vh above downloads; README images resolve against HF repo and lazy-render (MDContent img supports https, loading=lazy); file rows show Download GB plus GPU/RAM/SSD legend; fit badges FIT: GPU/GPU+RAM/SSD; downloads/likes use SVG icons.
- Gear menu + theme selector close on outside pointerdown/Escape; gear chevrons are SVG (no mojibake glyphs); tests/ui/no-risky-glyphs.test.ts guards risky unicode icon glyphs in src/ui. Agent name sits inside assistant bubble before timestamp; bubble top aligns with spline robot icon. AgentStatusIcon click picks an image (pickFiles includes image types), resizes to 128px PNG, computes dominant colorful pixel bucket for --agent-glow; CSS keyframes/running glow use rgba(var(--agent-glow)); Transcript robot icon uses selected image. Dream panel selected cards + step input disabled unless Every N steps. Voice callout minimized (only "Checking your memory." on memory intents); mobile stall TTS only at 75s/4min; fast prompt says answer directly. Model notes README converts raw HTML anchors/bold/code/br and strips remaining tags; markdown images hug content (w-fit inline-block). Turn duration moved from output footer to terminal label before Total Turn tok.
- Last turn nerd stats persist across app reload via localStorage letta.lastTurns (conversationId -> {lastTurn, lastTurnCancelled}); restored in loadHistory so the terminal checkmark shows duration + Total Turn tok after reload. Message-stats localStorage (letta.messageStats) remains backfilled from local history timestamps.
- Model notes: image cards capped (max-height 160px) via .model-notes; clicking remote image/GIF opens FileViewer (supports remote http(s) image paths with edge glow); badge-only paragraphs render centered via Markdown p renderer detecting all-link/media children; model notes wrapper class model-notes. README HTML converted (anchors/bold/italic/code/br, remaining tags stripped), images resolved to HF raw and lazy-loaded.
- ChatView recovers approximate per-turn stats for older turns from transcript rows (chars/4 tokens, timestamp span duration) when lastTurn isn't stored; last turn uses persisted chat.lastTurn. ContextRing popover top-right shows used / total tokens. contextFill uses compaction.at timestamp to count only rows newer than compaction (fixes 190k jump after restart). runtime.loadHistory always includes newest compaction divider in the page so it survives restart. New turn status shows origin diamond before agent rows arrive (.turn-status-origin).
- Voice callouts minimal (only "Checking your memory." for memory lookups); mobile stall TTS at 75s/4min only. Mobile terminal label hidden (icon only). AgentStatusIcon clickable image picker with 128px PNG resize + dominant colorful pixel glow (--agent-glow); Transcript robot icon uses selected icon. Gear/theme menus close on outside pointerdown/Escape; SVG chevrons; tests/ui/no-risky-glyphs.test.ts guard.
- localHistory sorts projected rows chronologically using message timestamps (tool calls inherit source message time) and preserves original assistant message ids, preventing duplicated/interleaved answers across live/restored merge; contextFill now counts only rows newer than compaction.at. Runtime includes newest compaction divider in every local page. ChatView shows approximate recovered turn stats on older turns; terminal format "<duration> - Turn tok - <N>". InlineImage opens remote images/GIFs in FileViewer (supports http(s)); images prevent link navigation; model-notes CSS caps images 160px and centers badge-only paragraphs via Markdown p renderer. Turn status shows origin diamond before agent rows.
- Cookbook no longer calls web searchBrief when an installed-model search misses: the raw "from the web" dump was removed; uninstalled queries use Hugging Face hub search only. Backend conversation limits (`context_window_limit`, `model_settings.max_tokens`) are exposed via localHistory.loadLocalConversationLimits -> HistoryResult -> ChatState; ContextRing and Cookbook header now display the effective prompt budget (window minus output reserve, e.g. 128k - 32k = 96k) with used/total and reserve explanation instead of the stale pinned 262144 setting.
- Cookbook defaults to hub view (all downloadable GGUF models, trending sort) and BROWSE ALL removed; INSTALLED toggle switches to local installed table, toggling back re-queries HF. Strata launcher requests native max 256K context (`--context 256k`; 256K is model trained limit, 512K/1M require experimental rope scaling warning). Runtime updateConversationContext updates existing conversation to 262144 when localEngine strata and backend was lower (store auto-upgrades on load); context UI then derives prompt budget 262144 - max_tokens 32000 = 230144.
- Strata 256K investigation: Qwen4-35B-A3B-GSQ-RCO-IQ3_XXS is trained to 256K (262144); `strata launch --context 256k --plan` returns ok with no warnings, while 512k/1m require experimental RoPE scaling and warn of lower reliability. Launcher now always passes `--context 256k`; engine starts with `--max-context 262144 --kv int8 --kv-resident 32768` (KV rest in pinned RAM; 63 GB RAM fits). updateConversationContext updates both top-level context_window_limit and model_settings.context_window_limit (preserving max_tokens 32000) so existing Strata conversations upgrade to 262144; effective prompt budget = 230144. Cookbook defaults to hub view (all downloadable GGUF, trending), Browse All removed, INSTALLED toggles local models.
- Cookbook filters: removed individual capability chips, replaced with Capabilities dropdown (Tools, Vision, Thinking, Strata-compatible + Clear); MOST USED only when INSTALLED view active; empty installed/HF states list active filters with Clear filters. HF search rows now include tags; capability filter applies to installed + hub rows. README cleaning strips leading indentation after HTML tag removal (fixes markdown code-block artifact/raw badges) and model-notes images capped max 140px/280px. Dynamic model native context: getModelCapabilities merges Strata /v1/models context_length/max_model_len; ContextRing popover and Cookbook header show native max vs current window and warn when above native (experimental scaling) or suggest raising when below native.
- Cookbook hub search requests HF full=true so capability filters (Tools/Vision/Thinking/Strata-compatible) work on web results using tags/pipeline/library/id. Installed table header sticky top-0; hardware pills one-line horizontal scroll; removed verbose Scan/Memory-plan paragraphs; PlanCell nowrap. Model notes images capped 90px? (CSS max 140px/280px; currently set max-height 140/max-width 280 - tighten if needed), HTML indentation fixed.
- Cookbook: removed bottom Ollama pull-name row; hub lists load 25 at a time with Load more; each HF result is two rows (name/downloads/likes/fit + capability pills/params/size/license/updated); capability filter dependencies include need/strataOnly so web list filters correctly; repoCapabilities shared; model-notes images forced max 96px/240px !important and README indentation stripped. Strata capabilities/context metadata from /v1/models used by ring/Cookbook header.
- Cookbook hub auto-loads more pages automatically when filtered results <=10 (up to 300) and rows still available; manual Load more remains. First-run onboarding finalized: ALWAYS_SHOW_IN_DEV false (first-run only via localStorage oss-ui.onboarded.v1), completion/skip metrics stored at oss-ui.onboarding.metrics (outcome,lastStepId,lastStep,stepsTotal,startedAt,completedAt,durationMs), Settings > Connection has Replay feature tour button. Placeholder now has a Choose a model setup guard when provider+agent exist but selectModel returns null, with Open Cookbook (event oss-ui-open-model-picker) and Providers buttons; ModelPicker listens for open event.
- First-run onboarding step 'agent' inserted after welcome, targeted at sidebar agent menu (data-tour=agent-menu): explains Create/install agent, offers Create agent button (NewAgentDialog z-110 above tour), Next blocked until agents.length > 0 (Skip still works), shows agent-ready name. First-run model guard enhanced: SetupSteps checklist (provider/agent/model) on the provider, first-agent and choose-model cards; ChatView ready now also requires selectModel(...) non-null so composer stays disabled until a model is chosen.
- First-run/agent import: NewAgentDialog tabs Create new / Install existing agent; create form offers Use Letta's tour agent (Tutor, SDK personality tutorial); import reads Agent File (.af/.json) memory_blocks/files or local memory folder (memfs/<agent-id>/memory, older <agent-id>/memory, .letta/agents/<id>/memory) via agentImport.ts, creates local agent and imports markdown via writeMemoryFile with direct memfs+git fallback when control socket unavailable. Toolbar pickFiles includes .af; importAgent IPC/store action; onboarding agent step offers Tour agent / Create blank / Install existing with paths; Placeholder no-agent guard same buttons. MemoryView shows clear No agent memory yet + Add an agent when no agent or Invalid URL error. Onboarding memory step opens Memory tab and shows confetti Congratulations fading into 12 stat-aware phrases (files/chars/folders/system/notes/skills). AppearanceBar defaults to Fui theme, label Original for default; adaptive first-launch zoom based on CSS screen width/area (1.25 at >=2400/3M px, 1.15 >=1900, 1.05 >=1500); PREVIEW BUILD watermark 7.5vw and badge 8px. MemoryMap uses stable EMPTY_MEMORY_FILES selector; external backend control URL fixed (controlUrl = externalUrl) so preview memory/control calls work.
- Quit: before-quit shows native dialog when a model is loaded (llama/Ollama/Strata): Unload the model and Exit / Exit / Cancel; unload path stops llama/Ollama + Strata; restoreLastModel no longer auto-loads largest GGUF when lastModel is empty (fixes preview stale NemoChonk error). ProvidersPanel ranks local providers first (Ollama/LM Studio/OpenAI-compatible/llama.cpp) and hides Ollama base URL field with local/remote explanation (defaults http://127.0.0.1:11434). Celebration overlay dims screen bg-black/30 with no border/card/background, white drop-shadow text. launch-preview seeding no longer copies stable lastModel.
- Tour engines step (index 4) targets/opens Cookbook so llama.cpp vs Strata is explained while Cookbook is open. MemoryView prefers system/persona.md (case-insensitive anywhere) before MEMORY.md/first file for tour and custom agents. Cookbook fitLevel now accounts for usable RAM offload (GPU split MoE/expert weights) so Qwen4 34.7GB is MARGINAL instead of NO FIT; onGpu uses memoryPlan==='gpu'. Context labels format >=999k as 1m (formatContextTokens), all header/context cells use it. Store context sync no longer hardcodes 262144: loadHistory queries getModelCapabilities for selected model's served window (Strata /v1/models or llama/Ollama) and updates conversationContext to match dynamically. AppearanceBar root z-[120] so theme picker is clickable even above the tour overlay (z95).
- Tour box alignment: engines and cookbook steps lock tour tip bottom-right to the Cookbook dialog rect (right = viewportRight - dialogRight + 8, bottom = viewportBottom - dialogBottom + 8). Search defaults OFF in store; SendMessageInput.searchMode passed from renderer; runtime omits external webTools when off and appends harness preset forbidding web/docs/browser lookups and telling the user web search is off for current-info questions (always adds search instruction; auto allows tools). Quit unified: BrowserWindow close event and before-quit both call promptQuitAndExit while window still exists; Cancel re-shows/focuses app instead of closing; Unload calls unloadLoadedModels (llama/Ollama + Strata), Exit skips unload.
- Tour final polish: engines step targets [data-tour=cookbook-engines] inside Cookbook; dedicated cookbookStep effect keeps Cookbook mounted across engines->cookbook (no fade), dispatches oss-ui-cookbook-view installed true for step 5 and false for step 6 (ModelPicker listens + switches view). Step 6 copy explains web-searchable HF download catalog. Step 7 targets [data-tour=composer-box] full composer incl mic; notes step moved after voice step; highlight rect measured in useLayoutEffect and transition removed so it jumps directly; celebration overlay no extra bg dim. Verified step 5 installed active/engines highlight, step 6 installed off/dialog stays, tip right/bottom 8px inside Cookbook dialog, step 7 full composer highlight.
- Model selection default guard: selectModel rejects cloud/API handles whose provider has no connection (harness default such as openai/gpt-5.5) while allowing local providers; ModelPicker chip shows 'Click here to select model' when selectModel is null instead of an installed-looking name. Verified fresh preview chip before/after creating Tutor agent.
- Tour welcome renamed Welcome to Letta's OSS-UI, describes Letta core + Desenrad's customized fork/UI/local-model extensions. Existing-agent install help: listImportableAgents IPC scans named non-hidden local-backend agents with memory and populated ~/.letta/agents caches; NewAgentDialog shows detected named agents (name/id/file count) one-click selection and explains ~/.letta/agents is an internal id-keyed cache (prefer Agent File .af from Letta web/Cloud); tour agent step copy updated.
- Privacy/branding: public UI/docs use Desenrad, no personal name. Import dialog lists detected agents sorted most memory files first; explains Letta web export API command (curl https://api.letta.com/v1/agents/<id>/export with Bearer key) and Python SDK export_file; progress UI listens to agent.importProgress events. Runtime importAgent writes imported files asynchronously straight to memfs, yields to event loop, and commits once with --no-verify (avoids per-file commits/slow hooks; 622-file Dev import now ~5.4s with 48 progress events vs 30s+ freeze). Harness: clean-preview-test-data.bat wipes preview-only state/archives; end-new-user-test deletes throwaway test state by default (-KeepTestState archives); start-new-user-test has -DiscardPrevious.
- Tour final flow: Step 4 Choose your model copy no longer duplicates provider/engine details; memory step moved after Cookbook (welcome, agent, settings, model, engines, cookbook, memory, composer, presets, voice, notes); celebration text larger (4xl/5xl, 3xl) with glow CSS; Replay feature tour removed from Connection and moved into new Settings > Features tab at end of tabs (feature map + Show features (start tour)); MemoryMap edit tooltip/banner jelly text removed (Edit layout only).
- Tour fixes: Step 3 opens Settings>Providers via dedicated effect retrying 120/300/600/900ms (fixes first-use closed dialog); new 'folder' step after Cookbook highlights [data-tour=folder-menu] with Choose folder button; celebration congrats 4.5s then phrase (crossfade both 700ms, clear 14s); working folder default is Documents (app.getPath documents; homedir filtered from recentCwds); SFX: notify.mp3 (All other non error notification), error.mp3, model-unload.mp3 (Model Unloaded), model-load.mp3 = reversed Model Unloaded copy; App notice chime picks progress-skip/error/unload/load/notify; ModelPicker duplicate chimes removed. MemoryMap edit banner: Drag groups... Positions saved automatically; Reset restores default; offsetsVersion no longer bumped on drag (prevents scene rebuild white flash) and map background uses surface color.
- Open Cookbook event listener moved out of open-only effect in ModelPicker so oss-ui-open-model-picker works while closed (verified CDP). Celebration fades out smoothly via fade phase (phrase fades 12.8-13.7s); notes step hides tip until target rect found (500ms grace, measure 80ms) avoiding center flash; Features The Wire card replaces harness preview copy. Unloaded model checkmark shows pulsing 'Click here to load' glow hint (both Strata and llama/Ollama load buttons).
- Hub model stats fixed: hubParamsB parses total params from repo/file name (35B, 30B-A3B excluded A3B, 8x7B product) and falls back to size/0.6; the old formula divided by 10 twice (35B displayed as 0.4B). Applied to searchHub and hubRepoDetail; verified Qwen4 rows now paramsB 35.
- Tour overlay z-[120] (above Settings z85/other app portals; celebration stays z130). Next/Back handlers explicitly close Settings when leaving the settings step before go(), so clicking Next during Step 3 always advances to Step 4 even if Settings was focused. Verified real mouse Input.dispatch clicks: step3 providers open -> step4 Choose your model, settings closed.
- SettingsDialog also guards onInteractOutside + onFocusOutside during tourActive so focus moving to the tour Next button cannot dismiss Settings before click; combined with z120 tour and explicit close/advance, real fresh-user flow (create Tutor -> Step3 Next) verified Step4 Choose your model.
- Celebration leave-fade effect: when tour step leaves memory (Next/Back/Skip/close), celebration phase becomes fade immediately and clears in 760ms (previously cleanup cleared timers but left state frozen). LoadHint now includes SVG spline line from pill to checkmark with SMIL animated dots falling downward, ending 2px above checkmark (no overlap); pill raised 21px. LOAD_HINT_KEY oss-ui.model.loadHintDone set on confirmed successful Strata/llama/Ollama load from checkmark; hint hidden permanently once set and hidden while loading.
- llama.cpp provider auto-connect: providers.ts connectLlamaCppProvider(port) attaches llama-cpp provider to http://127.0.0.1:<port>/v1; IPC loadModel/switchLocalEngine/restart-thinking connect + broadcast models.changed; main restore/startup ensureLlamaCppServerConnected; runtime send resolves bare served aliases and ensures provider + waits for discovery (up to 3s, cached per port:model); store setModel normalizes handle via serverModelHandle+catalogHandle before saving lastModel/override/agent (fixes Unknown model llama-cpp on every message).
- Local runtime onboarding/guidance: ChatView shows a warning banner when a llama.cpp model is selected and llama-cpp provider has no connection, with button Click here to open Providers and connect llama.cpp; store refreshes providers on models.changed and appends actionable guidance to Unknown model llama-cpp errors. Cookbook fetches Dependencies on open and shows No local model runtime found banner if neither Ollama nor llama-server detected (Ollama/llama.cpp install links, Installation steps -> Dependencies, Open Providers). Dependencies detects llama-server via findLlamaServer (env/path/candidate), marks missing runtimes warning with installUrl/installHint; Ollama detail explains not running/not installed and how to start. ProvidersPanel includes Ollama/llama.cpp install links and default llama.cpp URL.
- ProvidersPanel: llama-cpp/lc-llama-cpp recognized as LOCAL (provider ids use hyphen, not llama.cpp), sorted with local providers; all-optional forms show explicit 'No fields required - just click Connect' note; llama-cpp baseUrl defaults to http://127.0.0.1:8099/v1. Folder/permission copy clarified: working folder is root for file tools (confined regardless of permission mode; Full access only auto-approves); shell commands start there but can access other OS-permitted paths; Ask first asks before commands/edits.
- Tour final (13 steps): welcome, agent, settings, model, engines, cookbook, memory, folder, permissions, presets, voice, notes, composer(last). Settings step note says connect now or later; overlay pointer-events-none during settings so Providers panel is clickable while tour tip remains interactive. Permissions step explains Ask first/Accept edits/Full access + file-tool confinement vs shell + safety caveat; PermissionMenu has data-tour=permissions. Tip height measured via ResizeObserver; near-bottom targets (folder) placed above target within viewport; composer tip last. ProvidersPanel note uses ASCII hyphen (fixed mojibake question mark). Map footer points Settings > Features.
- Strata switching UX: engine toggle (llama<->Strata) and Cookbook Strata row now create progress notice + finish result; success messages 'Strata ready - Qwen4 loaded'/'... loaded' trigger load chime via notice chime routing, failures trigger error chime. strata.ts checkStrataPresetFiles preflights saved Qwen4 preset JSON (pack/native/ple-gguf/expert-profile/tokenizer) before launch; missing Strata install or missing preset/model files returns immediate actionable error instead of 3-minute timeout (Strata launch serves existing files and does not install models).
- Permissions tour step visual: shorter intro + three color-coded mode cards (green Ask first DEFAULT/SAFEST power1, yellow Accept edits CAREFUL power2, red Full access MOST POWERFUL/USE WITH CARE power3) with colored dot/glow, badge, detail, power bars, and green/yellow/red footer; tip width 430 for permissions; ResizeObserver keeps taller card on screen.
- Quit-during-load safeguard: strata.ts tracks strataStarting (set on launch, cleared on serve/stop); stopStrata now sends launch --stop even when probe is empty (cancels loading startup) instead of early-returning. fit.ts tracks pendingLlamaLoads (port->pid) from spawn until serve/exit; hasPendingLlamaLoad/stopPendingLlamaLoads kill not-yet-listening processes and stopAllLlamaServers calls it. main promptQuitAndExit treats pending llama/Strata startup as modelLoading -> shows 'Model still loading' dialog (Unload/Exit/Cancel); unloadLoadedModels stops listening + pending llama servers and Strata regardless of probe. Ensures closing before load completes cannot leave hidden GPU-holding engine.
- First-response warmup hint: ChatView computes turnHasOutput since last non-midTurn user row; when running with no assistant/tool output and elapsed>=10s, shows accent callout 'First response is warming up. A large local model can take 1-2 minutes to load before its first reply. Nothing is stuck - the timer above keeps running.' Hides as soon as any output row arrives.
- Sub-agent chat access: runtime.listSubagents(parentAgentId) scans local backend agents tagged role:subagent + parent:<id> and their latest conversation, returns AgentSummary with subagent fields (type/status running if conversation updated <90s else idle, updatedAt); listConversations special-cases local subagent agents, reading local backend conversations (default -> synthetic id default:<agentId>); localHistory conversationDir resolves default:agent-* keys directly. Store has subagents/refreshSubagents; refreshAgents/selectAgent load subagents; selecting a subagent persists:false, auto-opens latest transcript. AgentSwitcher shows main agents then Sub-Agents heading with status dot (green pulse running, red error, gray idle), type subtitle; clicking selects subagent chat like an agent. ChatView finds selected agent in subagents, disables composer with 'Sub-agent transcript (view only)' and shows shared-model/queue note. Verified live with seeded subagent: menu shows Test Sub-Agent, selecting shows transcript, banner, disabled input; cleaned temporary files.
- Subagent live transcript + wake sync: store.syncHistory(conversationId) re-reads idle local history via api.loadHistory and compares row signatures (assistant/user text length, tool status/result length) before updating rows; ChatView polls syncHistory every 2.5s while visible and idle so background Task notifications/harness wake-up assistant replies appear without a new user message (verified task_1 follow-up appears in main Tutor UI). ChatView terminal stats now recoverGroupStats for last group too when chat.lastTurn is missing, so ended subagent transcripts show duration/tokens (verified SecUnit: '2m - Turn tok - 32,791'). Background task notifications remain hidden rows as before; subagent transcript view is view-only.
- Subagent reply cards + deletion: ChatView parses hidden task-notification rows and Task tool results (fixed standalone agent_id regex to avoid subagent_id) into clickable cards in the parent chat above composer ('Sub-agent replied: <summary>' + Open sub-agent chat -> refreshSubagents + selectAgent persist:false); deleteSubagent bridge removes hidden local subagent agent JSON + its conversation dirs and store switches to parent; ChatView subagent view-only banner has Delete sub-agent / Confirm delete disabled while status running. Verified live: Tutor shows two reply cards including final combined answer; clicking opens SecUnit with banner, Delete button, and 2m/32,791 tok stats; task_2 notification arrived 14:50:44 and Tutor final response 14:50:45, UI updated via sync poll.
- Memory migration onboarding: Onboarding agent step has Migrate memory from ChatGPT / another AI -> MemoryMigrationDialog (agent name, source, paste/loadFromFile text). Store migrateMemory -> runtime.createMemoryMigrationAgent: creates local agent, splits pasted text into <=12k reference/imported-memory[-NN].md chunks with frontmatter, writes reference/MEMORY.md and appends root MEMORY.md link, one --no-verify git commit, returns prepared organization prompt draft saved into composer (not auto-sent; user sends once model selected). Subagent reply cards moved from composer dock to top bar below chat header and filter out replies whose subagent was deleted (verified deleted subagents -> cards 0); migration backend verified files/index/root link + cleanup.
- Tour dialog stacking: NewAgentDialog overlay/content raised to z140/145 above tour z120 so Add another / Create blank / Import are clickable during agent step.
- Cookbook memory plan question marks fixed: PLAN_LABEL unknown -> -, plan line uses ASCII '|' separators with GB units; model table missing values use '-' instead of '?'.
- Memory migration organization architecture: runtime creates skills/memory-migration/SKILL.md in new agent memory (strict core vs deferred rules, no web needed, load bundled initializing-memory skill) and prompt explicitly says do not copy bulk import into root/core/system files; organize topic files under reference/notes with per-dir MEMORY.md indexes + name/description frontmatter, link from reference/MEMORY.md + root MEMORY.md, archive raw, verify, commit. Dialog notes no web search needed and deferred-memory rule. Verified test import produced skill/raw/index; cleaned test agent. Existing pre-fix Jeb memory remains to be repaired/re-imported.
- Strata startup loading UX: strata.ts detectStrataLoading() checks Windows tasklist for strata.exe (cached 1.5s); ensureStrata skips duplicate launch if loader already running and sets strataStarting; getStrataStatus returns loading flag (true when not running but isStrataStarting/detect); main ensureStrataEngine broadcasts model.preloading + progress notice (id 1, ticks elapsed each second) and done 'Strata ready - <model> loaded' (load chime) or error toast; ModelPicker polls status every 3s, computes strataLoading from status.loading||preloading.active, hides Click here to load, disables check button and shows chip loading bar/title during background load.
- Memory migration pending flag + harness injection: createMemoryMigrationAgent writes migrations/<agentId>.json marker {pending:true,injected:false,source,files,prompt}; getMemoryMigrationStatus bridge reports pending/prompt/source; sendMessage on first pending turn appends hidden <memory-migration-pending> harness instruction (loads skills/memory-migration/SKILL.md + initializing-memory, forbids bulk root/core dump) and marks injected; transcript strips that block from visible bubbles; finishTurn success clears pending marker. ChatView polls status every 3s for selected main agent and shows 'Imported memory is ready to organize' banner with 'Organize imported memory' button that sends short visible text + full prompt outbound (disabled while running); Tutor/ready agents have no marker so no banner/injection.
- Onboarding agent step emphasizes Tutor for new users: body says start with Tutor, can rework into own agent later or migrate memory; visible 'Recommended for new users' badge, primary button 'Start with the tour agent (Tutor)', helper text; migration button labeled 'Bring memory from ChatGPT / another AI'. Migration skill adds Windows no-BOM/file-writing note to avoid PowerShell heredoc/BOM frontmatter failures.
- Reviewed Alex migrated agent (agent-local-0cdd868a..., local-conv-1): it loaded initializing-memory skill + skills/memory-migration/SKILL.md, read raw import, created persona.md (root core), 7 topic files + archive raw under reference/ with reference/MEMORY.md index and root MEMORY.md map, verified frontmatter/stem conflicts, fixed PowerShell BOM issue, committed 1da6aa8. Validation: root only MEMORY.md (no fm) + persona.md; root 1474 chars; all reference files exactly name/description; reference index links valid; skills dir separate; working tree clean.
- Header agent ID affordance: ChatView header shows a copyable short agent ID chip next to the chat ID chip (copies full agent.id; title 'Copy agent id: ...'); chat ID ellipsis mojibake fixed. Migration skill strengthened: trim root human.md/persona.md after organizing (no duplicate topic detail in core), validate all files decode UTF-8, PowerShell 5.1 default ANSI Set-Content corrupts em dashes - use Write/Edit or [IO.File]::WriteAllText UTF8Encoding(false).
- Diff readouts + shell writes + Copy ID: format.ts extractToolFileChange recognizes Write/Edit inputs and Bash/PowerShell file writes (here-string + Set-Content/Out-File/Add-Content/WriteAllText, bash heredocs, echo/printf redirects), returning label Write/Edit, target, added/removed text; describeToolCallParts uses it for counts; Transcript shows -removed red before +added green and expands DiffLines instead of raw command JSON; ChatView groupChangeTotals sums line changes per turn and shows '-N +M' on terminal check line next to duration/tokens. Agent ID chip removed from chat header; Sidebar AgentSwitcher trigger now has overlaid 'Copy ID' button (copies full agent ID, Copied state) next to name. Migration skill rule 7 explicitly says use Write/Edit tools not shell writes (diff viewer + encoding safety). Live verified Tutor local-conv-1: Write rows financials.md +41, Copy ID title correct, turn totals +437 - 1m - 4,743, expanded shows green diff lines and no raw Set-Content.
- Agent selector chevron restored as pointer-events-none absolute right-2.5 sibling; Copy ID absolute right-8 with trigger pr-[4.5rem] so both show. Turn totals order: duration left, Turn tok, then -removed/+added changes last. format.ts parses ApplyPatch input (*** Update/Add File, -/+ lines -> Edit removed/added) and PowerShell echo|Out-File pipe writes + -FilePath targets; migration skill rule 7 covers ApplyPatch exact syntax (Begin Patch, bare @@, End Patch), read exact file, avoid shell/echo UTF-16/ANSI pitfalls.
- Agent toolset settings: runtime get/setAgentToolset via SDK session getDeviceStatus(raw current_toolset_preference/current_toolset/available_toolsets) + updateToolset cast; createAgent now calls preferLettaToolset('letta') for new agents (fallback auto). SettingsTab adds 'toolset'; gear Chat settings Toolset button now opens toolset tab (was permissions). ToolsetPanel lists Auto/Letta/None/Claude/Codex with current preference/active, recommendations for local Qwen (Letta best with Write/Edit+ViewImage; Claude alternative; avoid Codex/ApplyPatch), saves and notes next session. Live verified bridge returned options and set Tutor to Letta; panel renders recommendation/options. ApplyPatch Add File labeled Write.
- Message action feedback + Compact button: Transcript UserMessage copy/resend buttons and AssistantMessage copy turn into CheckIcon (success color) for ~1.4s after success; UserMessage resend sets draft. ContextRing popup adds Compact context button (disabled while running/compacting) wired to compactConversation(activeId) with compacting state; /compact uses same runCompact helper. Backend compact verified on local-conv-3 (ok, ~23s) then history reloaded.
- syncHistory detects a new compaction row arriving while idle and raises a done notice 'Context compacted - Earlier messages were summarized to free context.' (covers harness auto-compaction as well as missed manual compact updates).
- Compaction visual/status: Transcript Compaction row now full width (max-w-none, rounded-lg border-accent/25, soft accent glow + hover glow) with no message-box agent icon. Store compacting map tracks in-flight conversation compactions; Composer runCompact awaits store action; ContextRing shows spinning accent ring around circle (animate-spin border-t-accent, glow), aria-busy, title 'Compacting context - summarizing earlier messages', and popup status row + disabled Compacting... button. Live verified row width == parent 1322px; compact on local-conv-2 spinner busy true, title, spin count 1, status visible.
- Strata thinking budget mapping (corrected): thinking effort is a prompt hint only, so launchStrataPreset now writes server setting reasoning_budget_tokens into the Strata launch config before launch (carry_settings preserves it): minimal 1024, low 2048, medium 8192, none/high/xhigh delete/no cap. Do NOT pass --set reasoning-budget-tokens to strata launch (it becomes an invalid engine arg). Requires Strata restart (applyReasoningLevel / Thinking toggle) to take effect; verify engine log prints 'thinking budget: N tokens'.
- Dream status + manual run: runtime.getDreamStatus(agentId, conversationId) reads ~/.letta/transcripts/<agent>/<conv>/state.json (total/reflected/steps/last started/succeeded, running if started>succeeded and <10m); control.runDream sends execute_command command_id=reflect (args '') for current conversation; bridge getDreamStatus/runDream. DreamPanel polls status every 2.5s, shows Dream status card (Dreaming now spinner/Idle, steps since last Dream / threshold, completed/reflected steps, last Dream, started), and Run Dream now button disabled while running, showing output/error. Live verified: reflection auto-launched hidden agent Starbuck for local-conv-3; panel shows 30/20, Dreaming now, button disabled, runDream returns already-running output. Reflection works in local OSS-UI backend.
- Dream visibility + /dream command: DreamPanel polls reflection state + refreshSubagents(agentId), shows Idle/Dreaming now (activeReflection name) driven by transcript started/succeeded timestamps, steps/threshold, completed/reflected steps, last Dream, started, Run Dream now, and Dream transcripts list (up to 4 reflection agents, status dot, Open transcript -> closes settings + selectAgent reflection subagent). Composer slash commands add /dream (optional args to reflect command) beside /compact; notices + refreshSubagents; /help lists both. Live verified reflection agent Starbuck completed local-conv-3 (completed 30, reflected 30, Last Dream 10:01:38), panel Idle correctly; stale Dreaming fixed.
- /dream preference + /remember + Long Haul: Composer /dream maps plain text preference to `-- <instruction>` for reflect command (explicit flags pass through). /remember <text> sends a visible 'Remember this: ...' bubble with hidden instruction to store in proper memory files (core only for stable prefs/rules, deferred reference/notes with frontmatter/indexes, commit) and confirm. New built-in Long Haul preset (version 4; seeded once for existing installs via localStorage key) instructs plan/UpdatePlan/phases/persist progress file/iterate/verify/no early stop/complete deliverables; Long Haul verified seeded. app-server sets LETTA_CODE_LOCAL_PROVIDER_TIMEOUT_MS default '1h' for local provider per-request timeout (was 5min); no total-turn hard cap beyond model choosing to finalize.
- Context limit stability + Long Haul v4: loadHistory no longer syncs conversation context limit from getModelCapabilities while an openai-compatible/Strata model is not running (avoids overwriting 262144 with a loading fallback window like 128k/93k); only running engine window is authoritative. Long Haul prompt version 4 rewritten around quality-first abundant time (time is not a constraint; no early finish, no token padding; research mid-work, compare alternatives, persist progress, verify, stop only when complete/polished); preset loop preserves explicit versions; verified preview stored Long Haul version 4 new wording and ctx 262144.
- Preset pills + Inspect: ChatTextRow.presets parsed from <harness-preset> ## Name sections in transcript.toChatRow; optimisticUserRow carries selected preset names; UserMessage bubble shows timestamp + preset pills; ChatView inspectText prefixes user inspect with presets: names then raw stored text (verified Inspect shows Long Haul, Deep Research + harness-preset block).
- Context sync retry: when Chat opens while Strata is not running, loadHistory retries every 4s (max 30) instead of leaving model_settings context_window_limit at 128K creation default; verified local-conv-5 model_settings synced to 262144 and ring shows 230.1k prompt budget 21%.
- Deep Research v4 + Long Haul v5 + skill gate: Deep Research no longer says at most 3 passes/budget limited; requires 4-6 questions, primary-source full reads, 2 independent sources/question, coverage audit before 'enough info'/final, Write tool report verified. Global ~/.letta/skills/deep-research/SKILL.md gets mandatory Completion Gate. Long Haul v5 adds coverage/acceptance audit before final and file-write verify/fallback rules. local-conv-5 review: 3 passes in ~90s with snippet searches, then two ApplyPatch failures left report file absent.
- Context size change restarts model: Composer setContextWindow saves settings then calls bridge applyContextWindow; IPC restarts Strata (using launchStrataPreset --context derived from settings.contextWindowLimit via strataContextArg) or reloads llama.cpp with new window, connects provider/models.changed; composer reloads active conversation history to pick up new prompt budget. New conversations created with settings.contextWindowLimit directly; store loadHistory retries Strata readiness up to 30x4s and uses pinned setting for openai-compatible instead of capability fallback; live verified applyContextWindow returned 'Strata restarted with 256k context', config --max-context 262144, budget preserved.
- Harness long-run/research supervisor (`src/electron/libs/supervisor.ts`, wired into runtime): triggered by Deep Research preset -> research mode, Long Haul preset -> long mode, or `/research <task>` / `/longrun <task>` (SendMessageInput.supervisor). Creates durable per-chat workspace `<cwd>/.letta/runs/<conversationId>/{PLAN.md,PROGRESS.md,state.json}`; injects `<supervisor-start>` into first outbound text and `<supervisor-continuation mode turn>` + visible marker into automatic next turns (transcript strips wrapper and renders compact continuation card). After every turn (`finishTurn` -> handleSupervisorTurnFinished) evaluates gates: all PLAN checkboxes, deliverable file if path extracted from goal, research evidence (>=6 distinct web_search queries, >=4 full read_webpage URLs, >=10 unique source URLs, report >=2500 bytes/4 headings/5 URLs), agent SUPERVISOR_STATUS cannot override failing gates. Auto-continues after 1.8s with gate feedback; caps research 14 turns/90m, long 10 turns/60m; stalls on 4x identical tool action or 2 no-progress turns; persists turn log in PROGRESS.md. Bridge getSupervisorState/stopSupervisor/resumeSupervisor/dismissSupervisor + AppEvent supervisor.updated; store supervisors map; SupervisorBar under ChatView header shows status/turn/elapsed/evidence counts/plan/gates/Stop/Resume/Dismiss/Details; restarts reload paused state. `/research` and `/longrun` added to composer slash commands; app-server provider timeout 1h; read_webpage depth raised to 12k chars. Live verified: long smoke auto-continued after false complete (turn1 gate fail -> turn2 verified 6/6), research smoke completed 2 turns with 14 queries/5 full reads/43 URLs/15KB report and all gates passing.
- Continued-run time merge + live change totals: runtime emits turn.started.autoContinuation for supervisor turns; store preserves chat.startedAt across auto turns and supervisor.updated keeps running=true through the 1.8s continuation gap (terminal statuses set running=false), so elapsed time/pulse never seams. ChatView turnGroups treats supervisorAuto user rows as part of the current group (compact continuation card inside same rail/origin); merged groups derive cumulative terminalStats from recoverGroupStats (elapsed span + tokens) and cumulative groupChangeTotals. Running status row now shows live accumulating -removed/+added counts from group tool rows while model/tools respond; inline/final totals update incrementally. Supervisor no-progress signal now fingerprints tool calls only and hashes PLAN+deliverable (not harness-appended PROGRESS.md), with baseline artifact hash at start; text-only/repeated loops stall after 2 turns, verified by unit test. Live verified: local-conv-9 design run 2 turns merged to single 9m footer (-9 +2368), auto-card inside group; live edit counts streamed -4+22 -> -6+24 -> -6+33 -> -10+37 -> -10+48 with final 1m Turn tok 11,148 footer; continuation elapsed 1s->27s->34s->... no reset; negative loop stopped at 10-turn cap before progress fix, now covered by stall test.
- Bundled deep-research skill: canonical files at src/electron/bundled-skills/deep-research/SKILL.md + scripts/research_session.py (adapted for OSS-UI: Completion Gate, harness PLAN/PROGRESS notes, optional script, read_webpage full reads, query-only web_search date guidance). main.ts whenReady calls ensureBundledSkills() (src/electron/libs/bundledSkills.ts) which seeds ~/.letta/skills/deep-research plus .harness-version marker so every agent/session using the harness discovers it via global skill source without manual install. Existing edits preserved when marker matches; unknown pre-existing copy backed up as SKILL.md.user-backup before canonical write. electron-builder files includes src/electron/bundled-skills for packaged builds. Live verified marker 2026-12-27 and 7093-byte SKILL.md seeded on preview restart; tests cover clean seed, edit preservation, backup.
- Strata memory visualizer (research phase 1) + sticky turn-end stats: MemoryMap has a persisted Mode select (Orbital 3D map vs Strata time column) via oss-ui.map.mode; loads git history with listMemoryLog. New src/ui/components/memoryStrataLayout.ts builds pure model from MemoryFile+MemoryCommit (folder veins/colors, height=recency, edit counts, staleness, wiki-link edges, as-of/query/folder filters, perspective projection) with 5 tests. New MemoryStrata.tsx Canvas 2D scene (procedural quarry background, strata rings/date labels, folder veins, link filaments, crystal glyphs for core/index/note/skill/image, edit bands, fresh glow/stale desaturation, search/folder/time-scrub controls, hover/selection detail card with Open file, double-click/Enter open, drag orbit/wheel zoom/keyboard/reset, reduced-motion, pause hidden). memoryLog.memoryDirs now honors LETTA_LOCAL_BACKEND_DIR first so preview local memory git history loads (was returning []). ChatView adds docked sticky pill above composer when scrolled up (!following) showing the latest completed turn checkmark + duration/tokens/-removed/+added and jump-to-latest; hides the floating jump circle when pill is shown. Live verified Strata mode rendered 18/18 crystals, search 'welding' -> 7/18, memory log 10 commits; sticky pill showed 'check 4m - Turn tok - 21,201 - -53 +1026' when scrolled to top. Phase 2 Meridian and Phase 3 Sandtable remain prototypes/concepts.
- Orbital 3D map fixes: camera outer wall extended 3x (framing*9) and clamped along the movement path with quaternion preserved (no angle change on wall hit), controls.maxDistance raised to framing*12; added camera-wrapped fly-through space field (5200 dust + 180 smaller planet/ringed sprites, GPU periodic wrap + random drift, nearest-image far-radius culling, speed-driven density: ~6% of pool while still rising to 100% as camera moves faster, planet size capped 26px with near fade, dust capped 4px) so fast flight gives a space-simulator rush with flat draw cost. human.md is now a fixed central anchor beside persona.md (x=2.8*radiusScale) with direct persona-human edge and folder edges; skipped from buckets/orphans/relaxation. Map toolbar no longer scrolls; moved Unreferenced/Colors/Edit/Undo reset/Reset into a floating top-of-map overlay, kept Mode/Style/Look and always-visible Full screen in fixed h-[50px] toolbar; file viewer header fixed h-[50px] so map top line matches file viewer top line (live verified 49.9px both, scrollWidth==clientWidth, fullscreen visible, overlay present).
- CPU Die memory visualizer (cyberpunk silicon theme) in MemoryMap Mode: memoryCpuLayout.ts pure model (central SOC package anchors persona/human; folder banks balanced left/right; memory files as chips with kind/size/weight/history/freshness; 45-degree PCB routing core/persona-human, bank hierarchy, explicit reference traces; projection helper) + 7 tests. MemoryCpu.tsx Canvas 2D iterative scene: PCB substrate with grid/copper texture/scan sweep/neon rim/silkscreen, central processor socket with gold pins, bank modules, routed traces with glow/vias/moving signal packets, extruded chip packages with die windows/gold pins/LED freshness/edit ticks/labels/kind tags, search/bank filter, Loop auto-orbit toggle (default on, loop-presentable), reset, drag orbit/wheel zoom/keyboard, hover/selection detail card + Open file, reduced-motion, pause hidden. MemoryMap Mode options now orbital/cpu/strata with cpu new default; history loads for cpu/strata. Live verified: CPU mode 18 chiral chips / 28 traces, search welding -> 7/18, no console/WebGL errors, 1.3MB rendered screenshot.
- CPU Die visualizer P1/P2 upgrade from local-conv-14 research: quarter-res bloom pass (ctx.filter feature test, Glow toggle, auto-off on sustained slow frames), CAMERA_DISTANCE 240 + pitch clamp 0.55-1.25, per-face directional shading + contact shadows + under-chip fresh/thermal glow, LOD tiers (plain/standard/hero labels), hardware decor layer (SMD passives with metal caps, 34 gold via rings, fiducials, ground-pour hatch, teardrop trace feet, U{n}/DIMM{n} designators, pin-1 dots), DIMM bank modules with gold edge fingers/notch, layered SOC package stack (substrate/interposer/dies with fingers), reference links as magenta differential pairs, verdigris patina/tarnished pins, R{n} edit overflow, THRM thermal warnings, deterministic 22s-per-stop camera tour beats with focus pan/zoom + board-space sweep, drag takes manual control; stable folder color hashing. Remaining P3/P4 not ported (focus-to-bank/click banking, commit packet bursts, stacked dies). Live verified 19 chips/31 traces, Glow toggle, no console errors, 1.6MB screenshot.
- Preview share prep: Orbital map DEFAULT_MAP_APPEARANCE.splineOpacity raised 0.01 -> 0.22 and old stored exact 0.01 value migrates to new default (explicit user values preserved), so fresh installs show splines. Context auto-compaction: context.ts AUTO_COMPACT_THRESHOLD=0.85/shouldAutoCompact + CONTEXT_WATCHDOG_THRESHOLD=0.9/isContextWatchdogTripped; Composer effect ignores while running/compacting, starts compactConversation + notice when >=85% and idle (waits for active turn; watchdog retries after 15s if still >=90% with no compaction); ring tooltip notes Auto-compacts at 85%; watchdog at 90%+. README rewritten shorter and user-facing: Previews at top, default Orbital map clarified, internals moved under Development, no Unicode corruption, Desenrad clone URL, media slots under docs/images/fork/. MemoryView file column given min-h-0 so the file content pane is height-constrained and scrollable (live 997px viewport / 4610px content). Fork merged upstream 6c64563 + 7dbec61 (store conflict resolved: new-chat model cleared + remembered model reset on agent switch; provider handle dedupe). Tests: UI 120+ pass; electron unload-on-quit Ollama test depends on local qwen3:8b availability.
- CPU Die large-memory scaling: adaptive near-square bank grids (cols = ceil(sqrt(count*0.8)), max 40; 500+ file folder becomes compact bank instead of 3-column tower), pixel-footprint LOD (plain/standard/hero), plain chips batched per color/alpha into one fill, labels/tags/designators hidden until zoomed/selected/searched/anchors, dense trace mode batches hierarchy per color and all reference traces into single paths with ~42 sampled animated pulses, bank edge fingers capped, decor reduced when dense, bloom skipped during active drag and auto-off after 24 slow frames. Camera adds right-drag/Shift-drag pan, zoom range 0.25-6, pitch 0.45-1.35; camera pan persists separately from tour focus. Layout test for 600-file bank. Large 612-file/1483-trace memory now fits one compact board and orbits/pans as a whole.
- CPU Die buckets/border/orbit: large folders split by immediate subfolder into labeled banks (>=10 files, max 8 per top folder; reference -> lessons/projects/research/topics etc), distinct bucket colors, bucket-based filter and bank labels; 612-file board now 8 compact banks (656x670) instead of one giant reference block. All CPU content (package/banks/traces/chips/glows) clipped to board polygon so nothing breaks outside CPU border at narrow angles; rim redrawn on top. Full vertical orbit unlocked: pitch -1.45..1.45 (plus 360 yaw, pan, zoom 0.25-6).
- CPU Die semantic zoom redesign: orthographic axonometric projection (uniform chip sizes, parallel board edges, no trapezoid distortion), overview renders banks as labeled modules with plain batched chips and only core/trunk + aggregated bucket-to-bucket reference buses (thickness/count, packet dots), no per-chip fanout or individual reference spaghetti; click bank/chip bucket or filter bucket to focus: camera smoothly centers/zooms module (Back to CPU/Esc/empty click exits), focused module renders individual chips by LOD, bank-chip fanout + internal reference links batched, other banks dimmed. Bank hit polygons; Loop tour/pan/zoom preserved; fit uses board diagonal radius; clipping retained. 612-file/1491-trace board now overviews cleanly with 8 modules and aggregated buses, focus drills into one bucket.
- Notes live push + change totals + Letta toolset default: AppEvent notes.updated emitted by notesTool onChange callback (runtime passes emit) and handled in store so NotesPane updates immediately; poll fallback 700ms; updateNotes computes added/removed line diff (LCS) and tool result includes (+N -M lines); format.describeToolCallParts supports setNotes and callers pass result content so tool row + turn change totals show Notes +N/-M. Runtime ensureDefaultLettaToolset migrates only agents with no explicit toolset setting (Tutor had none) to persisting Letta preference before session creation / getAgentToolset, because Letta Code auto maps local Qwen's provider_type=openai to Codex; explicit auto/Claude/Codex choices stay respected; migrated set avoids repeats.
- Duplicate reasoning rows at turn end fixed: localHistory now keeps the original assistant message id for the first thinking block (instead of `${id}:thinking:index`), so history reasoning keys (`reasoning:uuid:<messageId>`) match live SDK accumulator rows during syncHistory/mergeHistory; previously live reasoning rows were appended after the final answer, making turns look reorganized/long. Copy chat ID + message ID menu now uses window.bridge.copyText with navigator.clipboard fallback and a success/error notice (direct navigator.clipboard failed silently in Electron).
- Notes markdown heading repair: normalizeNoteMarkdown turns old `## ## Heading` into `## Heading` on read/write; updateNotes strips leading hashes from section args so `setNotes(section="## Demo scratchpad")` no longer duplicates; splitNoteSections titles strip hashes. NotesPane flashes notes preview green/red on text updates with transient +N/-N header counts (no line numbers in preview). FilePane animated diff: textDiff.ts LCS line highlights; disk updates flash added lines green / removed ghost lines red then fade; persistent + or - gutter markers remain beside line numbers (CSS .file-pane-line[data-diff]); removed ghosts collapse after ~1.15s; manual edit/clear clears marks; FileViewer non-code files untouched (no +/- markers).
- Duplicate post-final UI fix + notes block highlighting: idle syncHistory now replaces rows with authoritative persisted history (instead of merging synthetic live keys like reasoning:uuid:reasoning:live/assistant:uuid:assistant:live that duplicated whole turns after final output), plus immediate post-turn syncHistory call after 180ms; localHistory first reasoning block uses assistant message id. Notes preview uses remarkMarkdownDiff plugin to attach data-diff to only changed markdown blocks (paragraph/heading/code/table) with green/red flash fade + persistent +/- pseudo markers, not full-window flash; header +N/-N counts fade after 1.8s. NotesPane normalizes duplicate headings.
- Notes/file glow simplification: removed persistent +/- markers and notes/non-code change counts (setNotes tool rows, .md/.txt writes, notes header all zero/no signs; isCodePath gates counts to code extensions). Notes changed markdown blocks and FilePane added/removed lines glow for 5s then transition-fade 0.8s; timer starts on first change and is not restarted by further writes while active; notes preview uses notes-flash-on selector, no full-window flash; FilePane header shows neutral changed-line count only for code files; ghosts fade then collapse. syncHistory replaces idle rows with history and runs post-turn to prevent duplicate UI.
- Glow debug tooling: glowDebug.ts records show/update/fade/clear events (20-entry ring, console.debug [glow:file|notes]) and exposes window.__ossUiGlowDebug; Developer tab adds Glow debug overlay checkbox (localStorage oss-ui.debug.glow) showing GlowDebugHud floating readout; FilePane lines/ghosts have data-glow/data-glow-active, aside data-glow-source; NotesPane preview has data-glow-active. Manual headless Edge harness test confirmed FilePane added lines bg color(srgb .42 .81 .42/.26), removed ghost red, Notes changed blocks green (.22), both events show -> fade at 5s -> clear at ~5.85s, active attributes true then false, no markers.
