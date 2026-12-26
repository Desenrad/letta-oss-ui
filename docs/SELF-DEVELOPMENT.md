# Self-development environment — architecture (draft approved direction)

Status: environment hooks in code; full preview/promotion harness still staged.
See memory notes `letta-self-development-plan-draft.md` for the complete plan.

## Verified architecture (Dec 25 2026)
- Electron main: `src/electron/main.ts`; renderer `src/ui/**` (Vite HMR); preload `src/electron/preload.cts`.
- Local backend: `src/electron/libs/app-server.ts` spawns the bundled `@letta-ai/letta-code` CLI with
  `ELECTRON_RUN_AS_NODE=1 --backend local server --listen ws://127.0.0.1:<port>`; `runtime.ts`
  owns it and closes it on disconnect/quit.
- State: `app.getPath("userData")` = `%APPDATA%\\OSS-UI` (settings.json, pinned-chats.json, media/,
  notes/, portal-open.json); local backend data via `LETTA_LOCAL_BACKEND_DIR` (fallback
  `~/.letta/lc-local-backend`).
- Single instance: `app.requestSingleInstanceLock()` before `app.whenReady()`.
- Portal is a separate tray-supervised process (`LettaServer/letta_tray.py`), port 9880; bridge 9881.

## Environment overrides implemented
- `OSS_UI_USER_DATA_DIR` — absolute directory; applied with `app.setPath("userData", ...)` before
  the single-instance lock. Gives a preview/dev app its own lock, settings, notes, media, pins.
- `OSS_UI_APP_SERVER_URL` — attach to an externally started Letta app server (ws:// URL); OSS-UI
  does not spawn or terminate it.
- `OSS_UI_APP_SERVER_PORT` — fixed listen port for the app server when OSS-UI spawns it (default 0).
- Existing: `OSS_UI_PORTAL_URL`, `OSS_UI_PORTAL_BRIDGE_PORT`, `OSS_UI_LLAMA_PORTS`, `OSS_UI_DEBUG_PORT`,
  `LETTA_LOCAL_BACKEND_DIR`, `LETTA_REMOTE_PINS`, `LETTA_WIRE_DIR`.

## Two-clone workflow (Desenrad's direction)
- Stable/main clone: `E:\letta-oss-ui` (daily app; local agent never edits directly).
- Preview clone: second clone named `preview` (separate `.git`, node_modules, build output).
  Develop there; no continuous commits/pushes; commit/push only at promotion after verification.
- Promotion (via `C:\Users\PC\Documents\LettaLocalHarness`, to be built): backup stable + app data,
  swap verified preview into stable/main, launch it, and copy a fresh preview clone. Rollback restores
  the previous stable snapshot.
- Preview launch uses isolated `OSS_UI_USER_DATA_DIR`, bridge/CDP/portal ports, temp
  `LETTA_LOCAL_BACKEND_DIR`, and its own app-server on a separate port or external URL. Never share
  the stable app's settings, media, notes, memory, conversations, or llama-server GPU lease.

## Port plan (verify before use)
| env | Vite | CDP | bridge | portal | llama | app-server |
| --- | --- | --- | --- | --- | --- | --- |
| stable | 5173 | 9333 | 9881 | 9880 | 8099 | 9890 |
| dev/preview | 5273 | 9433 | 9981 | 9980 | 8199 | 9891 |

## Next stages
1. LettaLocalHarness scripts (isolated launcher, backend runner/lock, promote/rollback).
2. Preview clone creation + first side-by-side launch verification.
3. Integration test harness with temp userData/backend/ports + disposable test agent.
4. Path-guard permission policy + approvals (no separate Windows user).
5. Cost telemetry.

## Harness implemented (Dec 25 2026)
`C:\Users\PC\Documents\LettaLocalHarness`:
- `preview-env.psd1` ? paths/ports for stable `E:\letta-oss-ui`, preview clone `E:\letta-preview`,
  state `E:\letta-preview-state` (backend/userData/logs), ports 5273/9433/9981/9891.
- `start-backend.ps1` ? starts the preview Letta app-server on ws://127.0.0.1:9891 with isolated
  `LETTA_LOCAL_BACKEND_DIR`, writes `backend-preview.json` handshake (pid/port/version), refuses duplicates.
- `launch-preview.ps1` ? seeds safe preview settings (no secrets), transpiles preview Electron, starts
  external backend + Vite 5273, launches preview Electron with isolated userData/CDP/bridge, reuses
  stable llama 8099, waits for CDP 9433. Repairs missing Electron dist from stable after bun install.
- `stop-preview.ps1` ? stops only preview processes/backend; verified stable app/portal keep running.
- `promote-preview.ps1 -Approve` ? runs `bun run check` in preview, commits/pushes preview, stops stable,
  backs up stable source + OSS-UI app data, swaps preview into stable, creates a fresh preview clone,
  seeds next preview state, relaunches stable; records `backups/promotion-*.json`.
- `rollback-preview.ps1 -Approve [Backup]` ? stops stable, restores a `backups/stable-*` clone, relaunches.
- `README.md` ? commands and isolation table.

Verified Dec 25: fresh side-by-side launch worked (stable on 9333/5173/9880/9881/8099, preview on
9433/5273/9891 with preview userData and no agent yet because preview backend is fresh); stop-preview
left stable untouched. Promote/rollback scripts syntax-checked; actual promotion awaits user approval.

## Harness wrappers, smoke test and preview test agent
- Double-click `.bat` wrappers in `C:\Users\PC\Documents\LettaLocalHarness`:
  `menu.bat`, `launch-preview.bat`, `stop-preview.bat`, `smoke-test-preview.bat`,
  `promote-preview.bat`, `rollback-preview.bat` (they invoke PowerShell with
  `-ExecutionPolicy Bypass`, so no .ps1 double-click/execution-policy issue).
- `smoke-test-preview.ps1` + `smoke-preview.mjs`: CDP integration smoke test; verifies preview page,
  connection ready on external backend 9891, isolated userData/backend dirs, stable settings not
  pointing at preview, and a disposable `Preview Test Agent` (created if missing in preview backend).
- Preview backend now has its own isolated `Preview Test Agent` (`E:\letta-preview-state\backend`)
  so launch-preview opens with a working test agent without touching stable Dev memory/conversations.
- `stop-preview.ps1` stops preview by dedicated ports (9433/5273/9981/9891), handshake PID and
  preview-path processes excluding stable path; verified stable stays intact.
