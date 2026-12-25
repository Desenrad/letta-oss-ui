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

## Two-clone workflow (Miro's direction)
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
