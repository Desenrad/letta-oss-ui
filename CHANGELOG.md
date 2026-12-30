# Changelog

All notable changes to the OSS-UI fork are recorded here. Newest first.
Every change commit updates this file (date, what changed, why, how verified).

## 2026-12-27

### API model support, provider usage, context limits, and API-first boot
- Added OpenRouter/API model browser in ModelPicker: Local/API toggle, provider filter, search, capability filters (Tools, Vision, Thinking, Open weights), enriched OpenRouter metadata (`getApiModelCatalog`), detail pane with description/context/max-output/pricing/capabilities/modalities/cache/knowledge cutoff/HF id/moderation/created, and compact two-line API rows with readable color-coded cost (In/Out per million + Free/Low cost/Moderate/High/Very high) and a Context pill underneath. Hidden local context/download UI in API mode; hide the local load-into-memory check on the model chip for API selections.
- API model reasoning: propagated OpenRouter reasoning metadata through `getApiModelLimits`; added API Thinking dropdown with provider defaults/efforts and `apiReasoningLevel` setting passed as `reasoningEffort` to API sessions.
- API selection unloads local Ollama/llama/Strata through new `unloadLocalModels` IPC; startup `apiModelReady()` detects selected API model + connected provider key and skips/stops all local engines. Verified preview boot with OpenRouter selected started no `strata.exe` or `llama-server.exe`.
- API context ring/limits: `getApiModelLimits` maps provider context length and caps output reserve at 32k, runtime syncs conversation window/max_tokens, store syncs history context and Composer shows provider-managed API ring without local GPU slider. Verified `local-conv-9`: 1,048,576 context, 32,768 output reserve, 74.7k/1.0M ring.
- API Usage tab (moved directly after Providers): scans local conversation transcript assistant `usage` metadata for accurate API token counts/costs, merges legacy usage ledger without double counting, shows monthly/all-time spend, token breakdown, cost by model, recent responses, and live OpenRouter account/key billing from `/api/v1/credits` and `/api/v1/key` (numbers only; key never returned/logged). Added usage unload test coverage.
- Settings: stray `?` glyphs fixed in usage/API labels; Developer mode adds bottom-left Clean restart button via `cleanRestart` IPC (`app.relaunch`).

### Dream gating and live transcript
- Reflection (Dream) status now authoritative and surfaced live: ChatView treats running reflection as active, hides completed checkmark, shows live activity status, polls subagent/history faster while active.
- Dream only after turns: manual Run Dream/`/dream` queues behind active turns and auto-starts after last turn finishes; backend blocks `runDream` during active turns; supervisor auto-continuation waits while reflection is running.
- Hardware notice + send gate: Dream pill says using model/GPU (~1 min), View Dream/Pause buttons, toast; sending during Dream opens modal with Let Dream finish (draft kept) or Pause Dream & send now (pauseDream abort IPC + pause until turn end). Paused state clears on next turn finish.

### Hardware monitor, performance, and desktop fixes
- HardwarePanel rebuilt live: 1s polling, 72px graphs, adaptive multi-GPU layout, Strata/loaded model display, removed model-fit tab. Hardware probes cached (one nvidia-smi metrics call/sec; GPU apps/tasklist/runtime probes cached 5s).
- Game-aware Performance Mode (auto/off/always): game process detection, startup hold, unload/resume local engines, GPU hysteresis, banner/settings. Fixed cancellation while model loading.
- FilePane: path-safe autosave, Ctrl+S, 1-minute periodic autosave dropdown, silent autosaves, path header/copy full path, scroll preservation, highlighted editing/minimap, persistent color pickers; fixed cross-file autosave corruption. NotesPane/FilePane glow and diff markers simplified.
- Theme/icon fixes: per-theme `--icon-recolor` hue-rotate filters, restored spline `<img>` alignment, neutralized text tints in terminal/amber/cyberpunk, robot icon `tool-icons/agent.png` sized 24px; agent message ring restored.
- Notices: dedupe main-process notices by sourceId and replace progress toasts in place; Dev diagnostics notice button.
- Tool call +/- change counts restored for all file writes/edits (not just code extensions); setNotes remains plain.
- Local backend: preview hooks copied/seeded; vendor `letta.js` patched for local subagent auto-fast alias inheritance; conversation context sync improvements.
- Verification: typecheck clean; UI/electron targeted suites 143 tests passed (live Ollama unload-on-quit test still depends on local qwen3:8b availability).


### Voice model readiness guard + failed-turn history cleanup
- VoiceMic now verifies the selected model is actually usable before starting or sending: API models work when listed/connected (no local model needed); local/Strata/llama/ollama models must be loaded/running or voice mode refuses with a clear notice instead of creating a failed chat turn.
- loadHistory ignores rows from finished turns so transient failed-turn tool rows can no longer flicker against the persisted transcript during syncHistory polling.
### Memory map: black-hole bowl/ring restored behind map via backdrop pass; README focuses Orbital 3D
- Restored the curved black-hole shadow/accretion ring bowl. The background layers (starfield, bowl, accretion ring, flight field) now live on a dedicated render layer and are drawn in a separate background pass before the map, so the bowl/ring can never draw over orbs/lines regardless of camera angle or blending.
- Camera restore now validates saved framing against the new map radius (0.7?1.5 ratio).
- Map framing, bowl size/center and label height now use only visible relevant nodes (falling back to all nodes if none). Hidden unreferenced files sit on outer shells and follow saved bucket offsets; counting them on large maps (Dev) inflated mapRadius from ~496 to ~768, zooming way out and making the black-hole bowl huge relative to the visible map.
- README preview gallery no longer shows CPU Die; Orbital 3D map is featured full-width above Long-run supervisor and Research/Dream.
### Memory map: visible spherical starfield shell, flight range and inspect wireframe
- Starfield is now one exact sphere shell (constant radius framing*3.2) instead of a thick 3.0?3.77x shell; star point sizes clamp to 7px and fade near the camera so flying through the shell never fills the view.
- Extended orb fog (12?26x framing) and camera far plane (24x framing) past the flight wall (9x framing), so flying high up no longer fades/clips the memory map out of view.
- Developer Inspect: clicking empty space/backdrop selects the starfield and shows a real wireframe sphere shell (plus a Show/Hide sphere shell button). Hovering backdrop highlights the starfield points.
### Memory map: wheel adjusts fly speed
- Mouse wheel no longer flies/zooms the camera; it changes the fly-speed multiplier (0.10??25?, wheel up faster / down slower) used by left-click + WASD flight. Speed eases toward the target and is shown in the bottom-right legend (`Wheel: fly speed 1.0?`; shows two decimals below 1?).
### CI green: lint clean + portable unload test
- Fixed all ESLint errors (no-useless-assignment, unused vars, empty catches, hook order in markdown, config types, preserve-caught-error) and scoped the React Compiler advisory rules as non-blocking in eslint.config.js.
- Made unload-on-quit integration tests skip automatically when the local llama binary/GGUF or Ollama model is unavailable (they previously failed in CI/other environments).
- Verified `bun run check` (typecheck + lint + 202 tests) and production build both pass.
### Portal mobile polish and voice auto-recovery
- Moved LOCAL/API status into the top bar as compact glowing text beside the dynamic agent name (no extra status strip/boxes); agent name updates from live status and preserves its configured casing.
- API model search results are now compact mobile rows: search/provider side-by-side, no full-width select button, one-line ellipsis metadata/description, reduced padding.
- Host status labels use plain ASCII separators (no stray glyphs).
- Voice engine failures now auto-retry with backoff on the server, reset partial engine/STT state, expose RETRYING status, and the portal auto-calls `/api/voice/restart` when load errors persist or a voice request reports Load failed.
### Portal: engine start status, API model browser, status bar, context and resend
- Portal backend Strata now targets desktop port 8091 with the Qwen4 preset; model load/unload runs as a background job with live stage messages, elapsed feedback and a progress panel on Models.
- Desktop portal bridge exposes `/portal/state`, `/portal/api-models` and `/portal/select-model`; portal status bar shows LOCAL up/down and API selected/usable state, polled every 5s.
- Web portal API Models section supports search, provider filtering, context/price/capability metadata and selecting an API model (persisted to desktop settings/agent; used for portal sends).
- Chat context ring now uses the desktop prompt budget and full window from conversation history instead of only settings.json.
- Added a Resend button on portal user messages.
- Portal mobile memory map starfield matches the single-sphere shell.
### Portal composer menu: presets, templates, search toggle, attachments
- Reworked the phone portal plus button into a composer menu with attach files/photos, per-message search toggle (off/auto/always), desktop presets, and prompt templates.
- Portal turns now carry selected preset names and search mode through the bridge; desktop resolves preset prompts and maps Deep Research/Long Haul to supervisor modes.
### Temporary wake-word bypass in portal and desktop voice
- Added `WAKE_WORD_ENABLED = false` bypass while preserving all wake-word code and "Hey <name>" stripping logic. Every utterance passes through verbatim; UI labels no longer wait for/Say the wake word until re-enabled.
### Sub-agent replies spacing + context ring model switch sync
- Removed the redundant "Sub-agent replies" heading and tightened the reply pill area.
- Fixed context ring showing a stale API window after switching to local Strata: local window is clamped to the actual model limit, and model switches immediately refresh the conversation context limits for both local and API models.
### Sub-agent view: regular view-only chat + live running state
- Sub-agent transcript now uses the regular chat view: removed the blue view-only banner and disabled composer/model footer, replaced with a slim bottom status pill (name - working/complete - view only) and the delete control.
- Sub-agent running state is inferred from its own transcript (pending tool call / tool result / user task = running, final assistant text = complete) instead of a 90s write-age heuristic, so slow API subagent turns no longer show as ended.
- While a subagent is running, ChatView marks its last row active (animated tool/spinner) and polls the transcript every second.
### Voice reliability: tap-to-talk, echo gate and hallucination filter
- Portal voice mode is now tap-to-talk: opening voice skips wake-word dormancy, tapping the center orb stops TTS and starts listening immediately, hold-to-talk remains.
- Disabled automatic barge listening while TTS/turns run; portal stops recording while TTS plays, delays re-listen until playback finishes, and no longer plays the wake chime into the mic.
- Raised pause floor from 3s to 4s, stopped using base.en fast transcription for wake clips.
- Expanded Whisper hallucination filtering: beep/here-we-go variants, repeated filler ("okay okay okay"), "if you're listening to this video"/"I'm just going to say" noise; pending confirmation answers bypass the short-answer filter.
- Desktop VoiceMic also refuses to start recording while TTS is queued/playing.
### Context budget/compaction-loop protection
- Repair conversation context limits before every turn: cap output reserve at 32K and always leave prompt room, so a model's raw max completion tokens (e.g. 943,718) cannot collapse the prompt budget to 1K and trigger repeated auto-compaction.
- Restored local-conv-59 pre-loop context/messages from the transcript backup and set its DeepSeek context to 1M with 32K output reserve.
### Wire preset tags + voiceNoThink scoping fix
- THE WIRE now supports optional `--preset` / `--preset-file` on send/reply; delivery wraps the text in `<harness-preset>` for Dev Local/Dev Cloud.
- Fixed `voiceNoThink` forcing an unsupported `none` reasoning tier on normal chats/wire turns; it now applies only to fast voice turns.
### AskUserQuestion for local agent + Agent tab build info
- Added an app-provided AskUserQuestion external tool to local agent sessions (the bundled Letta/Claude/Codex toolsets omit the interactive question tool and the SDK excludes it from turns). It emits the normal desktop/portal approval question, waits for the answer, and returns answers to the model as a tool result.
- Portal Agent tab now shows Build and connection info: desktop channel (stable/preview), commit, branch, version, app/userData paths, portal bind/port and bridge URL.
- Copied the game-dev-skill-acquisition skill, plan and catalog into the local Dev agent's memory tree as well as Dev Cloud's.
### Voice confirmations + game-dev skill workflow
- Voice-mode prompt contract now tells the agent that STT transcripts are noisy evidence, not automatic commands, and to confirm ambiguous/high-impact requests with AskUserQuestion (rarely, with clear options).
- Desktop voice mode speaks AskUserQuestion prompts/options and accepts voice answers, resolving the pending approval directly instead of sending them as chat turns.
- Portal renders pending questionnaire and tool-approval cards with options, custom answers, Allow/Deny, and voice answer matching; answers post through `/api/chat/approval` and the bridge `/portal/approval`, and question/question_done events flow through SSE and live tail.
- Added memory skill `game-dev-skill-acquisition`, plan `reference/projects/game-dev-skill-acquisition-plan.md`, and catalog `reference/projects/game-dev-skill-catalog.md` for research-driven game-dev skills.
### Final voice polish
- Voice capture timing & sensitivity settings moved beneath Speed in Settings > Voice and collapsed into a details panel (open only when needed).
- Fresh-install defaults locked by tests: pause 3s, no-speech reset 9s, max phrase 60s, wake follow-up 15s, RMS threshold 0.012, with range clamps.
- Mic orbit uses 16 radial strips with varied lengths/opacity (slow quiet / fast speech) instead of small dots.
- Mic Info bubble restyled to tour-window format; hover wording cleaned up. Always listening off now stops the mic; checkbox mirrors live active state.

### Voice meter minor smoothing, mic menu anchor, TTS stop icon, fuzzy wake/dev + chimes
- Mic meter smoothing reduced to near-live (analyser 0.2, fast attack 0.85/release 0.35, 50ms fill).
- Right-click mic controls anchored above the mic with absolute positioning so it stays on screen at zoom.
- Voice TTS now plays for every voice send mode, including push-to-talk (response-only mode keeps audio session alive until reply finishes). Mic button becomes a stop icon while TTS is speaking (click stops speech, keeps listening unless hold response-only); per-message SpeakButton also shows a stop icon while reading.
- Wake matching now fuzzy against STT mistakes (hey/hay/ok + edit-distance/sound-alike match, e.g. hey dev/deaf/dave, merged heydev, 15s follow-up), using live wake-word ref.
- Added notify ding when mic starts listening, wake accepted, and TTS queue finishes; added portal start/TTS-finish chimes in LettaRemote ui.py.
- Added custom hover Info bubble on the mic button (no native title), state-aware text for idle/listening/always/speaking, anchored above mic and hidden when the right-click menu opens. Restyled to match the tour-style info windows: eyebrow + title, accent-tinted key/action grid, concise note.
- Always listening checkbox now reflects actual active voice state (checked only when Always mode is actively listening), clears stored preference on stop/mic failure, and starts the mic when toggled on even if the previous persisted value was stale.
- Turning Always listening off now also stops voice/mic mode. Voice mic animation replaced with 8 dotted orbit around the icon: slow spin while quiet, fast spin while speech is detected. Added Voice capture timing settings (pause before transcription, no-speech reset, max phrase, wake follow-up, RMS speech threshold) persisted in app settings and read live by VoiceMic.

### VoiceMic wake word/always listening/hold-to-talk/stop, rotating ring, meter labeling
- Meter threshold labels repositioned at actual -18/-6 ticks; added Too quiet - speak louder state below -38 dB while recording.
- VoiceMic: click starts/stays on with rotating ring (white listening, yellow thinking/responding) and waiting-for-wake text under mic (reversed LoadHint line pointing up); after 5s quiet changes to Say hey <wake word>.
- Right-click voice controls popup (tour-styled): always-listening toggle remembered in localStorage, explanation/controls button and Voice settings shortcut. Clicking mic in always mode stops always mode + mic; hold mic is push-to-talk while held; wake-word gate in normal mode with 15s follow-up grace.
- Always listening keeps mic active through turns; speech queues mid-turn; saying stop ends turn and silences TTS. Normal mode also listens during turns for stop interruptions.

### Mic tester playback/smoothing + API voice thinking off
- Microphone test playback switched from blob HTMLAudio (blocked by CSP/no supported source) to Web Audio decodeAudioData + AudioBufferSource; CSP also allows blob media. Added fast-attack/slow-release dB smoothing and meter transition.
- Voice mode thinking off now works in API mode: Settings checkbox skips local model reload when an API model is active and runtime sends reasoningEffort "none" for voice-mode API turns when the model supports it; local mode still reloads reasoning off.
- Tour step copy fixes: removed unrelated Providers tab list, moved X-unload note to model chip step, removed hardcoded 16 GB GPU references.

### Agent setup model button removed + Voice microphone tester
- Removed the ModelPicker button from the New Agent create form (agent model can still be changed per chat / Agent settings).
- Agent deletion remains under the sidebar agent menu ? Agent settings... ? Delete..., requiring the exact agent name before enabling Delete permanently.
- Added Settings > Voice microphone tester: remembered input device dropdown, Refresh, live dB level meter with green/yellow (-18 dB) / red (-6 dB) zones and peak readout, Test microphone ? Stop & play back recording playback. VoiceMic uses the selected microphone.

### Context popover viewport fit + new-chat notes button
- Context window custom popover anchored above the ring with absolute right-0 instead of fixed viewport coordinates, keeping it on screen at zoom.
- Notes button now always renders in the chat header (including New chat, disabled until the chat starts) so the Notes tour step always has a real target and never centers/jumps.

### Context hover window, tour 7?8 stability, photo click-out, local missing-agent fallback
- Context ring now uses the same custom tour-styled hover/click window as demand pricing (no native title tooltip): API context shows API model context/output reserve/prompt budget with no GPU wording; local mode keeps slider/auto-fit/compact.
- Tour steps 12?20 reordered: Thinking, Permissions, Presets, Start chatting, Context ring, Voice, Hardware, Notes, Remote/phone.
- Fixed step 7?8 jitter: Cookbook stays mounted across Cookbook/Engines/API models steps; view switches without close/reopen.
- PhotoLightbox gets pointer-events-auto and backdrop click-out (image clicks stay open); works in Remote tour step and phone guide.
- Fixed red "Agent agent-local-default not found" chat error: local backend loadHistory now returns an empty transcript for missing/empty local conversations instead of falling through to SDK default-agent lookups.

### Tour flow, phone photos, smooth spotlight, API context popover
- Reordered tour: Welcome ? Agent ? Model ? Providers ? API Usage ? Cookbook/engines/API models ? Memory ? Dream ? folder/permissions ? Chat interface (composer, presets, thinking, context) ? Voice ? Hardware ? Notes ? Remote/phone.
- Tour spotlight/tip: stop 80ms rerender churn (only update changed rects), wait for async targets, hide tip until measured, add subtle spotlight/tip transitions and lower the Hardware tip below the top-right chip.
- Remote step: moved photos into the tour card (clickable with lightbox), added Safari Share > Add to Home Screen photo; fixed wording that the 6-digit pairing code appears on the PC; phone guide photos now enlarge and duplicate old photo grid removed.
- Context ring: API mode uses provider context immediately (1M) with its own popover (API model context, output reserve, prompt budget) and no GPU/auto-fit text.

### Tour expansion, demand pricing hover, usage badge cleanup
- Demand pricing pill: removed all native `title` attributes on its hover ancestry (chip now uses aria-label), so Windows no longer shows an OS tooltip; custom tour-styled pricing card opens on hover/click, stays while hovered, closes on leave/outside/Escape.
- Hide golden `x used` badge when usage is 0 (list and detail); keep only positive usage counters.
- Expanded tour to cover API Usage, Dream, Cookbook API models, Thinking, context ring, Hardware monitor/Performance Mode and Settings > Remote; added data-tour anchors and on-demand Settings/Cookbook API tab opening.
- Added two Remote photos (`tour-remote-desktop.png`, `tour-remote-mobile.png`) to tour and phone guide; phone guide now walks through Settings > Remote (Phone link, approval, 6-digit code, full/limited access, revoke).

### Model icon menu, API usage/most-used/capability filters, time-of-day pricing, connection race
- Model status icon now opens a right-click menu only: Select from disk / Restore default. Left click no longer launches the file picker. Verified menu via right-click.
- Fixed false launch toast "Not connected to Letta.": models.changed broadcasts during startup called loadProviders before the control socket target was ready. Guarded on connection.status === ready; ready handler loads models/providers. Verified clean notices after restart.
- API model list: added historical usage counters (x used) sourced from transcripts including OpenRouter provider-prefixed models, persisted Most Used toggle (oss-ui.api.mostUsed) sorting favorites first, and a Capabilities dropdown containing all six capabilities (Tools, Vision, Thinking/reasoning, Structured outputs, Parallel tool calls, Open weights) matching detail pane and row badges.
- API price min/max filter above list (higher of input/output $/M); verified 0.5 max narrows 442 to 70 models.
- Time-of-day demand pricing: OpenRouter endpoint pricing.overrides (UTC schedules) parsed in getApiModelPricing; model selector shows Peak demand / Low demand / Standard price pill next to API tag, and detail pane shows current lowest vs lowest available endpoint pricing with UTC override note. Verified DeepSeek V4.1 Flash shows Low demand at $0.05/M in, $0.24/M out.
- Demand pill opens a custom tour-styled pricing window (no native hover tooltip) with current/lowest rates and off-peak guidance; usage counter moved to a golden badge separate from capability tags.

## 2026-12-24

### Quick-fix batch from Dec 24 findings
- Copy conversation ID now uses a clipboard helper with DOM execCommand fallback and only shows "copied" on success.
- Presets dropdown is controlled and closes on an outside pointerdown while still allowing multi-select inside.
- Sidebar collapse tab lowered to z-20 so dialogs/cookbook cover it.
- Cookbook measured speed: removed "real" text marker, added gold underline with tooltip.
- Bash tool rows prefer the plain `description` reason instead of the raw command; Read rows show target path or description; per-statement shell action parsing prevents false Delete labels for multi-statement write-then-cleanup scripts and recognises WriteAllText/WriteAllBytes. Added format.test.ts regressions.
- Canceled turns propagate `cancelled` through runtime -> desktop store/terminal check and portal done ("Stopped"), showing X instead of check; terminal check error style added.
- Thinking rows show live token readout under Thought on desktop and mobile (`~N TOK - thinking?`).
- New chats preserve the selected/remembered model when created instead of falling back to the agent default.
- Desktop active beam sits below icons (z-index 1) but above rail.
- Notes pane polls the notes file while open so agent setNotes updates appear without reopening.

### Desktop message attachments (generalized)
- Composer now supports pending attachments of any file type (images, audio, video, PDF, docs, text, arbitrary files): attach button picks multiple files, drag/drop attaches, and paste handles clipboard images/files or file:// URI lists. Files are copied into userData/media, shown as chips above the input (click to preview, x to remove), and sent with the message via the standard attachment block; conversation Chat Media records them after send. Added saveMediaData IPC.

### Tasks panel + agent model sync
- Desktop task panel now understands UpdatePlan (Codex/Letta toolset used by local models) in addition to TaskCreate/TaskUpdate, so local agent plans appear as tasks; verified `tasks 0/1` and TaskUpdate deleted-status removal.
- Desktop setModel and startup refresh now sync the local agent default model to the selected/remembered model (prevents new chats/reflection turns using stale Dory2 when Qwen4 is selected). Verified agent list reports llama.cpp/Qwen4... after update.

### Cookbook hover stats + Wire target settings
- Cookbook: removed gold underline/real marker. Default row now shows capability estimates (params, quant, VRAM, native context, estimated speed/score); hovering a row swaps VRAM/Ctx/Speed/Score to values measured on this machine (actual loaded VRAM, served context, average measured tok/s and speed-adjusted score) and highlights improved values in green. Model speed storage now tracks turn count. Added nativeContext to CookbookRow.
- Settings: new Wire tab to edit the cloud agent ID and cloud chat/conversation ID used by THE WIRE for Dev Local -> Dev Cloud delivery. Saves to wire/links.json (cloud_chat) and wire/notify.json (cloud_conversation) via new getWireSettings/saveWireSettings IPC; shows the resulting chat.letta.com URL. Verified current IDs loaded and save confirmation.

### Tool icon inventory + generic fallback
- Added shared `src/ui/lib/toolIcons.ts` mapping built-in, toolset, mod and MCP tools to the 11 custom icons plus category heuristics; unknown tools now use `public/tool-icons/generic.svg` instead of a bare dot. Desktop ToolCall always renders the mapped icon with `data-tool-icon`. Added `tests/ui/toolIcons.test.ts` and `docs/TOOL-INVENTORY.md` covering tools, toolsets, mods, lifecycle/events and gaps.

### Self-development env hooks
- Added `OSS_UI_USER_DATA_DIR` override in main before `requestSingleInstanceLock` (mkdir + app.setPath) so preview/dev instances get isolated lock/settings/notes/media/pins.
- Added external backend attach via `OSS_UI_APP_SERVER_URL` (runtime never owns/terminates external server) and fixed-port spawn via `OSS_UI_APP_SERVER_PORT` in app-server.
- Added OSS_UI_VITE_PORT support (dev electron/app URL follows env) for isolated preview Vite ports.
- Added docs/SELF-DEVELOPMENT.md with verified architecture, env contract, two-clone preview->stable workflow, port plan and next stages.

### LettaLocalHarness preview environment
- Created C:\Users\PC\Documents\LettaLocalHarness with preview-env config, start-backend, launch-preview, stop-preview, stop-stable, promote-preview (-Approve) and rollback-preview (-Approve) scripts plus README.
- Created preview clone E:\letta-preview from stable E:\letta-oss-ui (own node_modules/Electron binary, origin GitHub).
- Verified fresh side-by-side preview launch: external backend 9891, Vite 5273, CDP 9433, own userData E:\letta-preview-state\oss-ui; stable 9333/5173/9880/9881/8099 stayed up; stop-preview cleaned only preview.
- Promote/rollback scripts syntax-checked; not executed. Portal backend.py respects LETTA_LOCAL_BACKEND_DIR (outside repo).

### Voice code-block summaries + harness .bat/smoke test
- Voice mode: prompt now forbids putting the main spoken answer/key data only in code blocks; mobile TTS extracts prose/data summaries from fenced blocks ("Summary from the block: ...") and falls back to the chat note for code-only blocks. Verified summary heuristic on markdown/text/code samples; JS syntax checked.
- Harness: added .bat wrappers/menu, smoke-test-preview.ps1 + smoke-preview.mjs (CDP/connection/isolation/disposable Preview Test Agent), and created a Preview Test Agent in the preview backend only. Smoke test passed; stop-preview port-based and stable-safe.
- Portal voice callout (outside repo): explicit memory/welding wait acknowledgement and multi-minute spoken stall updates.

### ARCHITECTURE.md
- Added top-level ARCHITECTURE.md covering process architecture, repository/module map, renderer components/libs, portal/mobile modules, turn/tool/spline data flows, attachments/media/audio, portal sync, voice mode, state paths/env, build/test, harness/preview/promotion, and known gotchas. Linked from README.md and AGENTS.md.

### Mid-turn messages + Obsidian-style notes
- Mid-turn send: Composer no longer blocks sending while a turn is running; when the active chat is busy, the store adds the optimistic user bubble and calls runtime.sendMessage immediately. Runtime queues the text through the active Letta SDK session (`session.send`) instead of rejecting with "still working"; stream loop ignores `queue_update` control events. Stop+Send remains available via the Stop button. Updated store test for mid-turn sends.
- Notes: NotesPane now has Preview/Edit toggle; Preview renders Markdown via the shared MDContent renderer with Obsidian-style `[[wiki links]]` and `> [!note]` callouts (`lib/notesFormat.ts`), plus a test. setNotes tool description now asks for structured Markdown; reply style adds explicit long-report formatting guidance (executive summary, headings, tables, checklists, blockquote warnings).

### Chat notes definition + deep-research notepad separation
- Clarified chat notes everywhere as short live working notes for the conversation (current objective, recent work/progress, next steps, open questions) - not a research report or durable memory.
- Notes tool description, agent-injected chat-notes prompt, NotesPane header/placeholder updated; deep-research notepads remain memory files (reference/research/<topic>.md) per deep-research skill.
- Notes pane remains Obsidian-style formatted Markdown preview/edit.

### Local engine toggle + llama prompt-cache flags + Strata probe
- llama-server launch now adds `--cache-reuse 256 --cache-disk %USERPROFILE%\.lmstudio\llama-cache --cache-disk-max-size 20480` for KV-shift prefix reuse and persistent prompt cache across restarts/eviction.
- Added IPC getStrataStatus/connectStrata probing Strata on :8091 (`/v1/models`) and connecting the openai-compatible provider; verified end-to-end with Strata Qwen4 smoke turn (`openai-compatible/qwen4-35b-a3b-gsq-rco-iq3_xxs` replied STRATA_OK in ~6s).
- ModelPicker Scan/Download now has an Engine toggle (llama.cpp :8099 vs Strata :8091) with live Strata status, plus an inferred `STRATA-LIKELY` cookbook filter (Qwen4 family; no official manifest).
- connectStrata now auto-launches the tuned Qwen4 Strata preset on :8091 when the endpoint is down (waits up to 3 min for /v1/models), so the Strata toggle works without manual terminal launch; added existsSync/import.

### Clean local engine switching
- Persisted `localEngine` / `lastLlamaModel` settings; added `switchLocalEngine` IPC orchestrating engines: Strata switch stops llama servers, starts/connects Strata preset (hidden cmd spawn, no console flash) and returns openai-compatible/<model>; llama switch stops Strata, loads last llama.cpp model and returns llama.cpp/<model>.
- ModelPicker active engine now comes from persisted `localEngine` (not inferred from model handle); engine buttons stay open, show switching status and do not silently revert. Cookbook row click respects active engine: under Strata Qwen4 rows select the Strata handle; under llama.cpp they load llama.
- Strata chip displays loaded/STRATA status (no cold checkmark/load attempt); clicking load on an openai-compatible handle routes to switchLocalEngine("strata") instead of llama fit.loadModel. Verified via CDP: chip showed STRATA, Qwen4 click kept STRATA, reopened picker still Active: strata.

### Chat notes redesign: section updates, overwrite refusal, history backups; per-model tok/s
- notesTool now uses operations: read, replace_section, append_section, append, replace_all (requires confirm_replace_all=true). A text-only write without operation is refused with existing section headings, preventing whole-notepad wipes. Every write backs up previous notes into notes-history/ (last 80). withNotes prompt and NotesPane wording updated to projects/open tasks, updated per section before ending a turn.
- Recovered Main chat's lost Window AC notes from transcript history and merged with current research notes; backup saved in notes-history.
- Footer tok/s average now uses per-model/engine measured averages (modelSpeeds), normalized across llama.cpp/llama-cpp/openai-compatible prefixes, instead of all-time chat average (which kept showing ~16 from llama after switching to Strata).
- Tests: notes section/guard/backup tests added (9 pass).

### Architecture guard + onboarding/turnover docs
- Added .githooks/check_architecture.py + pre-commit integration: auto-syncs/stages ARCHITECTURE.md module index on source module changes, blocks code commits unless ARCHITECTURE.md is staged, validates required sections. Added bun run arch:sync / arch:check.
- Added docs/HANDOFF.md turnover file (current state/in-flight work/open tasks); linked from README/AGENTS and ARCHITECTURE; updated cloud developing-oss-ui skill with Start Here onboarding and architecture guard.
- Tested hook in temp repo: code-only change blocked; new module auto-synced/staged; clean check passes.

### Shared Strata engine library + startup auto-launch
- Added src/electron/libs/strata.ts (shared hidden launcher/probe/ensure/stop, port 8091, preset Qwen4-GSQ-IQ3_XXS-128K).
- main.ts background ensureStrataEngine() for localEngine=strata: stops llama first if needing launch, brings Strata up, reconnects openai-compatible provider, broadcasts models.changed; restoreLastModel skips openai-compatible handles.
- ipc.ts connectStrata/switchLocalEngine refactored onto the shared lib; ModelPicker polls Strata status every 5s while open. fit.ts left untouched (Strata excluded from loaded-model probe).
- ARCHITECTURE.md prose + HANDOFF.md updated; module index auto-registered strata.ts. Authored by Dev Local, reviewed/committed by Dev Cloud (Wire m0042/m0043). Pre-existing lint errors in VoiceMic/markdown/tts/SettingsDialog remain out of scope.

### Accurate live/average tok/s + mid-turn turn stats
- Store now keeps a per-conversation stream meter: counts model-generated chars (assistant/reasoning text + tool-call arguments, excludes tool output), accumulates active streaming time (gaps >5s excluded), publishes `liveTps`, and records decode tps in `messageStats`; footer average is per model/engine. Transcript uses stored tps.
- Mid-turn user rows are tagged `midTurn` (store send + portal.sent when running) so live token counting and final turn stats no longer stop at a steering/Wire message; fixes missing elapsed/tok/s on turns ended by barge-in.
- ChatView live indicator shows measured generation speed while streaming, falling back to approximate rate only before the first measurement.

### Preview build watermark
- launch-preview.ps1 sets OSS_UI_BUILD_LABEL=PREVIEW BUILD; preload exposes window.bridge.buildLabel; App.tsx renders a large barely-visible rotated watermark plus a small corner badge. Live/promoted builds have no label env and show nothing.

### Deep Research preset enforcement + live footer average
- Deep Research preset prompt now explicitly requires loading the deep-research skill and creating/updating a memory notepad at reference/research/<topic>.md before searching (chat notes only short status). Existing stored Deep Research presets are migrated on bootstrap (upgradePresets).
- Footer per-model avg now folds liveModelSpeeds (current turn tokens/active streaming seconds) into the stored model average while a turn runs and updates during thinking/tool/write; commits to modelSpeeds at turn end.

### Preset redesign, fast splash launch, Strata chip safeguards, live speed meter fixes
- All built-in presets redesigned (v2) with explicit methodology, hard rules and output shape; versioned migration replaces older stored presets.
- Added frameless fast splash window shown immediately; main window stays hidden until renderer reports ready (or 15s fallback), then splash closes and main maximizes/shows.
- ModelPicker polls Strata status on mount/always (not only when open); Strata-selected chip now shows checking / STRATA / strata down instead of false cold; click starts Strata.
- Stream meter baseline fixed to exclude prior chat history (no 3k start, no 470 end); stale live speed clears after 3s without generated output (tool waits); footer average blends live model sample while running.

### One-shot presets
- Presets now apply to the current message only: store clears activePresets[chat] after successful send (and for first message/new conversation); PRESET_RULES text updated accordingly so Deep Research/Critic/etc cannot accidentally carry into the next turn.

### Settings save feedback
- SettingsDialog Save button now shows Saving..., then Saved check with success background for 2.4s and a "Settings saved." status line, so saving is visibly acknowledged.

### Notes pane fit + formatted default, header controls
- NotesPane defaults to formatted Preview (async notes load no longer leaves it stuck in raw Edit view), header subtitle shortened; pane is capped below the chat header (height calc(100% - 3rem)) so it matches chat content height.
- Hardware/zoom/theme AppearanceBar moved from fixed top-right overlay into ChatView's header right side.

### Local vs API provider clarity
- ProvidersPanel now marks each provider LOCAL or API with explanatory text and ALL/LOCAL/API filter; ModelPicker Cookbook labelled "Local only". This starts the API usage/local-vs-API clarity task (full monthly cost ledger/budget warnings still open).
- Settings Save feedback uses ASCII "Saved" (no Unicode glyph).

### Rich formatted message copy
- Assistant message copy now builds inline-styled HTML from the rendered markdown DOM and writes both text/html and text/plain through Electron ClipboardItem (`copyRichText` IPC), so pasting preserves headings, bold, lists, tables, code and links. Button shows "copied" briefly; plain-text fallback retained.

### Onboarding tour + preset migration test
- Added first-run Onboarding dialog (chat/models+engine, notes/memory, one-shot presets, iPhone Tailscale access); reopenable from Settings > Connection -> Tour.
- Added upgradePresets migration test (old stored presets -> v2; idempotent).

### API cost telemetry + Usage settings tab
- Added usage ledger (`libs/usage.ts`): runtime records provider-reported `totalCostUsd` per turn to userData/usage-ledger.json; Settings > Usage shows month spend, budget input (default $100), 70/85/95/over warnings, projection, per-model costs and billed turns. Local engines cost $0 and are not recorded. Added usage ledger tests.

### Search provider settings, preset descriptions, voice UX/speed, memory reset, dev onboarding
- Search providers redesigned as expandable per-provider cards with their own settings panels (SearXNG URL/Detect, Brave key, no-key notes for Google/Bing/DDG/Mojeek).
- Preset descriptions added (v3 migration) and shown in Settings > Presets and composer preset picker.
- Voice separator `?` labels fixed to ASCII; TTS speed now works on Phonon/Piper/Pocket via ffmpeg atempo (server.py).
- Disable memory now opens a fresh chat and notifies why earlier context is not carried over.
- Onboarding shows every launch during development (ALWAYS_SHOW_IN_DEV=true) pending proper interactive tour research (Wire m0053).

### Guided onboarding tour from research (m0054)
- Replaced info-only onboarding with a short spotlit tour using `data-tour` anchors: Welcome -> Settings/providers (local vs API) -> ModelPicker/engine -> Start chatting (composer, presets, notes/memory); skippable Feature Map screen covers presets, notes, memory, files, voice, iPhone/Tailscale, usage/budget.
- Accessibility: role dialog, aria-live, focus moves to tooltip without trapping, Esc closes, ArrowLeft/Right navigate; step state persisted; replay via Settings > Connection Tour; ALWAYS_SHOW_IN_DEV still true during development. No new dependency (hand-rolled overlay).
- Added one-shot preset footnote in composer picker.

### Memory-free plain agent, providers tab, search key fields, tour walkthrough, voice/spline polish
- Fixed stateless-session model error and implemented true Disable memory: new chats route to hidden memory-free plain agent (no MemFS/memory/notes/skills), toggle resets chat with notice.
- Wired missing Providers settings tab; search providers get optional key/token fields (SearXNG/Brave/Google/Bing/Mojeek), per-provider panels; template descriptions added.
- Onboarding now opens real UI targets (Providers, Memory, Notes), adds presets/notes/voice steps with shipped phone photo, phone Tailscale yes/no guide + download link, richer feature map, removes duplicated feature-map link.
- Spline continues to Responding dot with aligned text; composer blur height reduced/start lower; voice separators fixed; speed accepts 0.5 typing and works on Phonon via atempo; voice test note cleaned.

### Tour fixes, memory folder/search UX, archived chats, presets/settings cleanup, memory-free agent
- Onboarding: fixed step 2 Next (suppress Settings outside-close/escape during tour), added Cookbook step that opens ModelPicker, composer tooltip above box, voice photo as second side bubble, Memory More info expandable panel, taller/wider feature map (3-col), settings/providers/notes/memory steps open real UI.
- Memory view: top-level folder grouping (system/reference/notes/skills) with descriptions; system token estimate and 15k-token warning; Memory search highlights matches and dims other text.
- Sidebar Recent/Archived buttons filter; archived conversations retained with archived flag.
- Search providers: optional per-provider API key/token fields; Providers settings tab wired.
- Presets: auto-save, delete confirmation, clean metadata line; preset/template descriptions under names in chat selector; templates described.
- Settings modal wider responsive, tabs fixed, body scrolls; Wire wraps.
- Disable memory now uses hidden memory-free plain agent (no MemFS/memory/notes/skills), fixing stateless model error and leaking memory.
- Spline continues to Responding dot with aligned text; composer blur starts lower; voice speed accepts 0.5 and works on Phonon/Piper/Pocket via atempo; voice test note cleaned.

### Tour Cookbook fix, memory polish, buttons/settings/copy fixes, 3D map legend
- Tour: Cookbook tooltip bottom-right; next no longer closes tour (custom close-picker event instead of Escape); provider links in search settings; all steps audited.
- Memory: folder count inline `folder/ (n)`, removed folder prose from pane (kept in tour More info), root image (profile.png) grouped under attachments/, system token estimate kept; Memory search highlight/dim already in.
- Sidebar Recent/Archived restyled as separate glow pills; cursor/active text; memory-off X on memory button (matching New chat style); composer memory-off chip with red glow and X to re-enable; old chats explain memory-free restriction.
- Settings matches file-viewer blur/dim, tabs wrap (no vertical scroll), provider API docs/key links.
- Copy: error notices selectable/copyable; user message copy uses bridge fallback.
- MemoryMap3D mouse legend added; Wire m0061 sent for 3D memory map visual research.
- Plain memory-free agent falls back to lastModel to avoid placeholder OpenAI key error.

### Tour placement/notes/photo preview + tok/s spike fix
- Cookbook/voice tour bubbles anchored bottom/right above 72px taskbar-safe margin; composer bubble anchored above highlight; Notes step opens newest chat so Notes button exists; voice phone image is a second clickable bubble with full-screen preview; no overlap with voice button.
- Stream meter only counts measured streaming intervals; first chunk after prefill (>5s gap) excluded from numerator/time, preventing 3k tok/s spikes and slowing decay.

### Spline-to-Responding connection + dynamic chat bottom padding
- Running spline extends to group bottom; Responding dot/line now use the same mint rail color and connect across the grid gap.
- Chat transcript bottom padding is measured from the composer dock height (+20px) instead of fixed 220px, removing the empty gap and letting Responding scroll lower near the composer/blur band.

### 3D memory map solar layout, hover labels, particle flow, larger map + subtle UI fades
- Dev Local layout: Fibonacci folder hubs, skills inner shell, wider clusters, hover-only labels with radius fade. Dev Cloud polish: solar-system shells + dynamic subfolder subclusters, hovered label white/bold vs neighbors <=32% opacity, glow/line brightness reduced, slow sparse particles along hierarchy edges, larger square modal, pointer-leave clears hover.
- Added subtle Apple-style fades for chat<->memory view and Recent/Archived sidebar lists (reduced-motion aware).

### 3D memory map pivot/particles/layout restructure + Settings blur + more fades
- Planet-style memory layout (solar shells + dynamic subfolder buckets), slow sparse particle dots along hierarchy edges, reduced glow/line brightness, hovered label high contrast vs faded neighbors.
- OrbitControls pivot locked 22 units ahead of camera regardless of zoom (wheel moves camera; left drag orbits around near-view target).
- Memory view restructured: tree/search/controls above the left-half file viewer; 3D memory map always visible at right half; Back to chat button + sidebar Memory toggle returns to last chat.
- Settings dialog backdrop now darkens/blurs via inline backdrop-filter; Apple-style fades extended to Settings tabs, ModelPicker, memory file content.

### Flat-plane orbital memory map, sidebar memory tree, WASD fly, pivot lock
- Flat XZ solar-system layout: persona at center; hidden dynamic buckets from folder/subfolder paths sit on concentric orbit rings; files spread as golden-angle flat disks; skills inner shell, reference outer; orphan files outer flat ring.
- Memory tree/search/buttons now portal into the sidebar replacing the conversation list in Memory view; main area is left file viewer + right always-visible 3D map; Back to chat + sidebar Memory toggle.
- WASD flies camera only while holding left mouse; pivot locked 22 units ahead of camera regardless of zoom.
- Slow sparse particle dots along hierarchy; reduced glow; hovered label white/bold vs faded neighbors; larger map modal.

### 3D map tuning: zoom feel, particles, buckets, styles, perf; overlays blur
- WASD strafe corrected (A left, D right) and still only active with left mouse held; custom smooth wheel zoom: fast when far, slows near nearest dot with a floor to avoid getting stuck.
- Spline dots increased to up to 64, fade out starting at 80% toward destination; connection lines much less visible; memory dots colored by dynamic bucket; hover labels lazily created for performance; map no longer re-inits when selecting another file (onOpenRef).
- Bucket layout fixed: skills stays one bucket, small folders stay whole, large folders split by subfolder; ring radii account for disk sizes to stop overlapping blobs. Map style dropdown offers Solar orbits (flat), 3D sphere shells, Folder clusters.
- Memory sidebar toolbar compacted. Settings uses custom dark blurred overlay; FileViewer/MemoryMap/ModelPicker blur reduced ~30% to 17px.

### 3D map: bucket labels, A/D strafe fix, orbs/black hole, height + size variation
- Camera-facing bucket name labels above each group, colored by top-level folder and fading when the mouse is near; dots colored consistently by top-level folder.
- Fixed A/D: recenter pivot before controls.update so strafe translates camera instead of curving/panning; A=-right, D=+right; speed 34.
- Dot size variation increased with content size; shader halo/orb layer; gentle orbital height wave; subtle accretion ring + sparse starfield backdrop; memory view file selection no longer re-inits map (onOpenRef) and lazy labels/physics pass reductions for performance; memory sidebar toolbar compacted.
- Settings custom blurred overlay; FileViewer/MemoryMap/ModelPicker blur 17px (~30% less).

### 3D map: hide MEMORY.md, full screen, cleaner toolbar, show-unreferenced no-reset, 4x particles, stats
- MEMORY.md index files excluded from map; unreferenced = orphans (not linked/mentioned by another file); toggle hides/shows them in place without resetting camera; full-screen toggle + Esc; cleaned map toolbar with consistent select/chip and live fps/dots counter.
- Up to 256 moving particles (4x), strengthened black-hole rim/haze shader, sparse starfield; Wire m0063 sent for black-hole visual research.

### Black hole research implementation + root files centered, reference prefix stripped
- Based on Dev Local m0065 research: replaced layered ripple disk with dark shadow disk + one smooth Doppler-brightened accretion disk (no stacked bands) + single thin photon ring + sparse starfield; renderOrder additive layers behind nodes.
- Root-level core files group into system shell nearest persona; `REFERENCE /` stripped from nested bucket labels (PROJECTS, RESEARCH, TOPICS...); memoryLayout test updated for system count 3.

### Collapsible thought rail, restored thinking level selector with auto reload, engine tour step
- Clicking the vertical rail on an expanded Thought collapses it.
- Thinking level selector restored for llama.cpp / Strata (openai-compatible) / Ollama handles; choosing a level saves it and reloads the active local engine (llama.cpp unload/load; Strata restart with --thinking/--effort flags).
- Onboarding explains llama.cpp vs Strata clearly (general GGUF + disk cache vs Qwen4-tuned fast-restart pack, parked KV conversation cache, MTP drafts, one GPU at a time), plus More info and feature map update.

### Thinking reload notification, InstancedMesh fresnel orbs, persisted map style/look
- Thinking level change now shows a notification immediately while reload runs; selector label stays on chosen level.
- 3D memory dots replaced with a single InstancedMesh fresnel-rim shader (600 draw calls -> 1): glowing rim-lit orbs, fake top light, breathing pulse, distance fog, hover rim boost, per-node bucket color; aura halo retained. New Look dropdown: Cosmic orbs / Iridescent orbs (hue shift); map style + look remembered in localStorage.

### Memory map edit mode, persisted preferences, color/opacity controls, system sun glow, black hole polish
- Edit button: drag bucket labels on the plane; memory files/orphans follow with jelly springs, positions persist and load with camera preserved; Reset restores default layout.
- System files/persona glow prominently (warm glow sprites + orb shader boost). Black hole: removed photon ring/white circle and swirl, heavy fades at both disk ends, stronger Doppler. Unreferenced toggle persisted. Map toolbar single 50px row aligned with file header. Colors panel: bucket palettes, spline line/dot color+opacity, group-label color/match+opacity, orbs/aura/black-hole/stars opacity, all persisted.

### Smooth WASD easing + black hole swirl/fade
- WASD fly now eases in/out over ~0.5s (exponential velocity smoothing) instead of instant start/stop.
- Black hole shadow fades softly at its edge; accretion disk has pronounced two-harmonic spiral swirl and heavy inner/outer fades; colors retained.

### Map settings right panel, orb size/glow, inner-glow aura, twinkling stars, underside black hole
- Map appearance panel moved to transparent right-side overlay; Orb size slider auto-adjusts layout radii/spacing/shells; Outer glow slider controls fresnel rim + glow sprites; Inner glow (aura) is a center-origin radial glow always visible over opaque orbs.
- Starfield doubled to 480 points with varied size/brightness and per-star flicker/twinkle shader. Black hole shadow DoubleSide/depthWrite and accretion disk drawn after orbs so it renders from underneath.
- Local app remains Windows-focused in practice (VBS launcher/Windows paths/engine managers); Electron/React core is cross-platform but packaging would need portability work.

### Map polish: lines behind orbs, bucket names same height, black hole bowl, stars, grouped settings, link inference
- Lines/particles render behind orbs/spheres; bucket names share one height above the highest orb; black hole geometry is now a bowl below the lowest orb (no flat plane cutting spheres); shadow/ring bowl; Outer ring slider renamed (controls ring only); stars fixed visibility (larger point size) with 480 varied twinklers.
- Appearance panel split into Orbs / Spline lines / Spline dots (speed + amount sliders) / Group labels / Space.
- Link inference: cross-folder inferred links now require strong overlap (0.36) while same-folder links get a bonus; skills files connect directly to persona as well as skills hub.

### Mobile portal 3D memory map + shared desktop map styling
- Desktop MemoryMap saves its appearance/style/look/bucket offsets/unreferenced setting to userData/map-settings.json via saveMapSettings IPC.
- LettaRemote AGENT page links OPEN MEMORY MAP to /agent/memory-map, a Three.js 3D map using bundled static/three.module.js: instanced fresnel orbs with desktop palette/glow/opacity/size, inner glow aura, hierarchy lines, spline dots with speed/amount, twinkling stars, bowl black hole with edge fades, bucket labels, orbit/pinch/wheel/tap-to-read file sheet. MemFS metadata via /api/memory, file via /api/memory/file.
- Bowl edge fades use non-reversed smoothstep. Portal and desktop restarted; verified page/static/API 200 and 621 memory files. Fresh-eyes usability audit logged to memory tasks file.

### Connection recovery, provider discoverability, bowl center/fade, mobile Three core fix
- Auto-retry connection recovery (3 attempts with backoff) + global banner with live retry status, Retry now, Settings and Copy error diagnostics.
- Provider discoverability: persistent ChatView provider warning with Open Providers; Cookbook/ModelPicker header Providers shortcut.
- Bowl shadow now solid dark center to ~46% then heavy edge fade; mobile map fixed by bundling `three.core.js` (Three module imports it), mobile shadow matched.

### Portal Strata voice model fix, bowl 1.5x, unreferenced default off, mobile map animate fix
- Portal `_model_override` passes Strata `openai-compatible/...` handles through, fixing mobile voice "Unknown model ... for provider llama-cpp" after desktop localEngine=strata.
- Bowl 1.5x larger on desktop and mobile. Fresh-install Show unreferenced default is now off. Mobile 3D map no longer throws "Can't find variable: animate" (animate called inside buildScene).

### Fullscreen map edge-to-edge, mouse legend icons, Reset confirm/undo, dynamic persona/human centers
- Desktop fullscreen map removes p-4/borders and fills the window; legend redesigned with clean mouse icons (left/right button highlighted, orbit arcs, pan cross) instead of hands.
- Reset now requires Confirm reset and stores a backup with Undo reset. layoutMemory excludes MEMORY.md indexes everywhere and dynamically centers on persona - human core - system core, adding persona-core and human-hub edges; mobile map adds the same dynamic center orb.

### Black hole bowl as strict background layer
- Moved bowl shadow/accretion disk behind all map layers (depthTest false, renderOrder -18/-17) desktop + mobile; fixes the large blue/black bowl surface covering the map at low/underneath angles.

### Center black hole bowl on actual map bounds
- Bowl/starfield center and radius now computed from node bounds after saved bucket offsets; fixes the blue bowl appearing over/beside the map when buckets were dragged far from origin.

### Fix animated ring hard cutoff
- Bowl geometry local-centered with mesh positioned at map center so ring rotation spins in place; disabled frustum culling; initial camera and double-click reset now fit/center on map bounds and map radius (desktop + mobile).

### Unload Strata from model picker chip
- Strata-selected model chip now uses the same green-dot - hover X unload control as llama.cpp; clicking stops Strata via new `unloadStrata` IPC (`stopStrata`), shows progress/result notice, plays unload chime, and refreshes status.

### Strata unload verification, dotless model chip, agent icon states, menu/search copy cleanup
- Strata unload waits up to 60s for :8091 to stop and verifies probe before reporting success; X disables while stopping, error if still serving; model chip has no status dot (only unload X when loaded). AgentStatusIcon: light blue when model loaded, grey/dim unloaded, cyan glow only while agent running.
- Removed stray one-shot text from folder menu; Templates and Presets headers explain draft insertion vs one-shot instructions; Search toggle reduced to Off/Auto/Always with temporary notice explaining selection (Deep Research lives in Presets).

### Model load checkmark + Strata recovery, header lock/alignment, spline name tag, blur edge, copy cleanup
- Restored checkmark load button on model chip when model/Strata unloaded; X unloads loaded model/engine; engine toggle can start Strata when already selected but stopped; Strata stop verified before success.
- Agent icon: light blue loaded, grey unloaded, glow running, 450ms fade transitions. Header is full-width and locked when notes open; title/notes/tasks aligned from one parent; NotesPane fills below header. Spline agent tag is vertical dynamic name pill. Composer blur stops before scrollbar.
- Removed stray folder-menu one-shot text; Template/Preset menu headers explain difference; search modes Off/Auto/Always with notice.

### Spline robot/name above message, header alignment, tool calls panel, Strata stop retry
- Assistant spline rows show robot icon on rail and agent name above bubble, aligned; long names ellipsized without shifting layout.
- Header title/notes/tasks/tools share h-5 items-center alignment; ArtifactsPanel repurposed to Tool calls history with reasons/jump-to-call; button in header (no longer low/right overlay).
- Strata stop waits up to 120s with a halfway retry.

### Developer mode inspect element, Tool history button by hardware, larger agent name, Strata progress
- New Settings > Developer toggle enables Inspect element (Alt+Shift+I): click any UI element to see React components, source file/line links; click opens file in Files pane. Vite dev endpoint maps component names to file/line.
- Renamed Artifacts to Tool history, moved next to Hardware, bordered pill + hover glow. Agent name above outputs 11px bold, shifted 30px; robot icon aligned. Strata unload shows elapsed progress; stop waits 120s with halfway retry.

### Fix Strata launcher spawn (why unload/start was slow or failed)
- `runStrataHidden` now uses `spawn(strata.cmd, args, {shell:true})`; hand-built `cmd /s /c` quoting broke the launcher path, so launch/stop silently did nothing. Verified auto-start now comes up on :8091 in ~47s.

### Developer mode source search
- Added Search code button (Alt+Shift+F) in developer toolbar and Vite `/__source-search` endpoint scanning src files; results show file:line + snippet and open the file in Files pane.

### In-file search, code pane header alignment, developer buttons in chat header, manual code-comment pass
- FilePane: in-file Find (Ctrl+F / Find button in Developer mode) with highlight, match count, prev/next, active-match scroll; pane header now h-12 and top-aligned with chat header.
- Inspect and Search code moved from bottom-left toolbar to chat header far left of chat title.
- Started manual module-header documentation comments across store, main, ipc, runtime, FilePane, ModelPicker, MemoryMap3D, DeveloperInspector.

### Code viewer line numbers/jump, magnifier Find, Ctrl+Shift+J dev mode overlay, comment pass 2
- FilePane displays line numbers, opens source at target line with scroll+flash, Find is a magnifier icon top-right. Developer Inspect/Search results pass line numbers.
- Ctrl+Shift+J toggles Developer mode; red inner-glow border + large faint "Dev Mode" watermark; manual module comment pass continues on 8 more files.

### Line gutter far left, glow-only dev overlay, watermark behind panes, Inspect exact JSX/CSS lines, comment pass 3
- FilePane line numbers now sit at the far left; read content padded inside rows. Dev overlay keeps red inner glow without solid border; Dev Mode watermark limited to chat column and behind code/notes panes.
- Inspect now searches distinctive class names to show exact JSX/CSS lines (say-agent-head -> Transcript.tsx/index.css) alongside component declarations; manual comments batch 3 on 8 more files.

### Full-window dev watermark, inspect skips dev chrome, comment pass 4 complete
- Dev Mode watermark is full-viewport and not pushed/clipped by code pane; Inspect ignores dev overlay via data-dev-ignore while keeping Inspect/Search buttons clickable.
- Module header comments added to all remaining 49 source files + CSS section map.

### Persistent inspected-line highlight, code syntax highlighting, inline comments
- Inspected file line stays highlighted until clicking elsewhere/another inspected element; syntax highlighting added to code view with syntax token colors.
- Continued manual comment pass with inline section comments in MemoryMap3D, store, runtime.

### Session-only developer mode, close dev code pane on exit, notes/tasks pills, stable Hardware label
- Developer mode always starts off and is never persisted; exiting closes a code pane opened by Inspect/Search code. Notes/Tasks buttons restyled as always-bordered pills with hover/active glow; Hardware chip stays labeled "hardware".

### Auto-load earlier chat history, refined map defaults, WASD legend, memory map knowledge logged
- Scrolling near the top now auto-fetches the previous history page while preserving scroll; history verified intact on disk (Main has 500+ readable messages).
- Fresh-install memory map defaults now match the refined clusters/cosmic/mono/2.2/2 style (bucket offsets stay empty) on desktop + mobile; legend explicitly calls out left-click + WASD movement.

### Full local conversation history loader
- Root cause of missing older history: SDK listMessages only returns post-compaction in-context rows. New localHistory.ts reads lc-local-backend messages.jsonl (full transcript + tool calls + compactions) and runtime.loadHistory serves it in 250-row pages (HISTORY_STEP 500, auto-load at top). Main converts to 1856 rows from Dec 22.

### Cookbook scroll + GPU/RAM/SSD plan, compaction dividers live, voice latency improvements
- Cookbook header/engine/search/filters stay fixed; only model list scrolls. Rows show GPU/RAM/SSD memory plan against usable budgets; hub files show RAM/SSD offload; hardware chips include usable VRAM/RAM.
- Local history loads compaction records + alerts; live new compaction emitted as collapsed Context compacted block.
- Voice: lean simple-chat path works with Strata :8091 or llama :8099 even when desktop running; fast turns drop skills index; full agent retained for tasks/complex turns.

### Cookbook settings tab removal, HF notes/cards/sort, slash commands + /compact, voice thinking toggle
- Removed Cookbook Settings tab; HF search shows sort menu + downloads/likes counts; detail pulls README notes, capabilities/tags, links, dates.
- Composer slash menu renders /compact and /help; /compact invokes conversation_compact protocol, reloads history, shows compaction divider.
- Voice settings toggle reloads local model with thinking off (restores saved level when off); simple voice chat lean routing retained.

### Cookbook notes order, sort/browse/Strata label, README comments, compaction icon + context ring fix, turn total tokens
- Model notes moved above downloads with bounded 15rem scroll; sort icon fixed; Browse All / empty Enter shows HF models; Strata-Compatible rename; README strips comments and converts images to links.
- Compaction rows get robot icon on spline; context ring uses exact contextTokensAfter; turn-end check shows Total Turn tok; footer tok/s removed.

### Dream settings tab, terminal total alignment, Cookbook polish
- Settings > Dream: trigger Off / On compaction / Every N steps; merge auto vs agent explicit review; review instructions; saved through reflection settings protocol.
- Total Turn label muted and aligned to checkmark height; compaction ring uses exact stats.contextTokensAfter; Cookbook notes reorder/scroll, sort icon, Browse All, Strata-Compatible, README comment/image links.

### Chat gear settings, right-click mic voice settings, mobile terminal icon-only, Cookbook fit markers/download icons/notes images, voice thinking prompt cleanup
- Added chat gear popover (Show reasoning/tokens/compactions, Text size, Dreaming, Toolset); removed Voice pill/name; right-click mic opens Voice settings.
- Cookbook HF rows fit badges FIT: GPU/GPU+RAM/SSD; SVG download/like icons; notes 55vh above downloads; images resolve/lazy-render; file GB vs runtime plan legend.
- Mobile terminal text hidden leaving icon; voice presets no longer ask for thinking; Strata thinking off confirmed.

### Gear/theme outside-click, agent name in bubble, selectable agent icon + dominant glow, Dream UI, minimal voice chatter, terminal total time, README HTML cleanup
- Gear and theme menus close outside/Escape; SVG chevrons; glyph guard test added.
- Agent name moved inside output box before timestamp; robot icon and bubble aligned.
- Agent status icon click selects image; resized PNG icon + dominant-color glow applied to icon/spline.
- Dream cards selected state + step input only for step-count trigger.
- Voice callouts minimized; mobile stall speech reduced to 75s/4min.
- Turn duration moved to terminal checkmark before Total Turn tok.
- README raw HTML stripped/converted; images hug content.

### Persist final-output turn stats across reload
- Save lastTurn/lastTurnCancelled per conversation in localStorage (letta.lastTurns) and restore on history load; terminal check stats survive app restart.

### Model notes image/media polish, context ring accuracy, compaction persistence, recovered old turn stats, minimal voice chatter
- Model notes images capped/centered badges; click remote images/GIFs opens built-in FileViewer; README HTML cleaned. Context ring shows used/total and counts only post-compaction rows; latest compaction divider retained after restart; old turn stats estimated from transcript. New turn origin marker shown before rows. Voice callouts/stall speech minimized.

### Chronological local history, duplicate fix, media viewer/links, turn token format, context ring/compaction retention
- localHistory sorts rows chronologically and keeps assistant message ids; fixes duplicate/interleaved desktop output vs portal.
- Model notes images capped/center pills; clicking linked images opens FileViewer (remote GIF/photo) without navigating.
- Turn terminal stats format `<time> - Turn tok - <N>`; older turns estimated from transcript.
- ContextFill uses timestamps (fixes 190k jump), ring top-right used/total, newest compaction divider retained after restart, new-turn origin diamond on status.

### Cookbook raw web dump removed, effective context budget shown
- Removed getCookbook searchBrief web fallback (raw page dump) and its UI panel; HF hub search drives uninstalled model lookup.
- Backend conversation context_window_limit/max_tokens exposed to renderer; context ring + Cookbook header show effective prompt budget (128k window - 32k output reserve) with used/total.

### Cookbook hub default + Strata native 256K context
- Cookbook opens all HF models (trending), removed Browse All; Installed toggle switches views.
- Strata launch now requests 256K native context; conversation context limit auto-upgraded to 262144 for existing Strata chats; effective prompt budget 230144 (262144 - 32000 output).

### Cookbook capability dropdown, empty-filter guidance, README indentation/images, dynamic native context guidance
- Replaced tool/type chips with Capabilities dropdown; Most Used hidden outside Installed; empty states explain active filters with Clear.
- Model notes HTML indentation fix stops raw badge code blocks; images capped 140px/280px.
- Strata context metadata exposed to capabilities; ring + Cookbook header dynamically explain native max vs window and warn above native.

### Cookbook capability filters on HF results, sticky headers, compact hardware row, README image/indent polish
- Hub search uses HF full=true tags/pipeline/library for capability filtering; empty filter states list active filters.
- Installed table header sticky; hardware pills single non-wrapping row; removed verbose Scan/Memory-plan copy; README HTML indentation/images capped.

### Cookbook pull row removed, web capability filtering fixed, load more + two-row results, image caps
- Removed bottom pull-by-name row/PULL; hub results load 25 at a time with Load more.
- HF result rows now two-line: name + download/like icons + fit pill; second line capability pills + params/size/license/updated.
- Capability filter memo dependencies fixed (applies to web results); model notes images forced to 96px/240px.

### Cookbook auto-load filtered pages; first-run onboarding finalized + model guard
- HF results auto-fetch next page when filtered results <=10 (cap 300); Load more still available.
- Onboarding first-run only (no dev force-show); completion/skip metrics saved; Replay feature tour in Settings Connection; new Choose a model setup card with Open Cookbook/Providers.

### Onboarding required agent-install step + first-run model guard checklist
- New tour step right after welcome tells first-time users to create/install their agent; Create agent opens dialog above tour; Next blocked until an agent exists (Skip available).
- First-run guard cards include provider/agent/model checklist; composer requires a selected model; Choose a model card opens Cookbook/Providers.

### First-run tour agent + existing agent import, memory celebration, Fui default/adaptive zoom, no-memory state
- Tour agent step offers Letta's Tutor tour agent, blank create, or install existing agent from Agent File (.af) or local memory folder; dialog explains where data lives.
- Memory step opens Memory and celebrates with confetti + stat-aware phrase; no-agent memory view explains how to add an agent.
- Fui default theme, Original rename, first-launch adaptive zoom, smaller PREVIEW BUILD label, MemoryMap selector/control URL fixes.

### Quit model prompt, preview startup error fix, providers local-first/Ollama no-IP, celebration minimal text
- Quit asks Unload the model and Exit / Exit / Cancel when a model is loaded; unload includes Strata.
- Removed restoreLastModel largest-GGUF fallback (fixes preview NemoChonk load error); preview seed drops stable lastModel.
- Providers: local providers sorted first; Ollama hides IP field and explains default/local/remote usage.
- Celebration overlay dims screen only, no border/background card.

### Tour engines in Cookbook, persona default, dynamic Qwen4 fit/context, theme clickable during tour
- Engines tour step now opens Cookbook; Memory viewer opens persona.md by default; theme picker raised above tour overlay.
- Fit accounts for GPU+RAM offload (Qwen4 IQ3 marginal not NO FIT); context >=999k shown as 1m.
- Context limit sync queries actual engine-served window instead of hardcoded 262144/128k.

### Tour bottom-right lock, web search off by default with harness notice, quit Cancel stays open
- Engines + Cookbook tour boxes lock to the Cookbook dialog bottom-right corner.
- Search mode defaults to off; runtime removes external web tools and sends a harness preset telling agent to answer from memory and inform the user when web search is off; user can cycle Search to auto/always.
- Quit prompt now intercepts window close before destruction; Cancel keeps/reopens the window.

### Tour flow polish: no Cookbook flicker, engines highlight + installed toggle, full composer highlight, notes after voice, instant highlight, borderless celebration
- Step 5 highlights engines panel with INSTALLED on; step 6 switches to web HF catalog (INSTALLED off) while Cookbook stays open; tour tip locked bottom-right of Cookbook dialog.
- Step 7 highlights full composer box; notes now after voice; highlight updates pre-paint without animation; celebration adds no extra dim over tour.

### Default model chip: Click here to select model
- Unconnected harness default models (e.g. GPT 5.5) no longer appear selected; chip prompts to select a model; local provider models still resolve normally.

### Welcome attribution + detected-agent picker for existing agent install
- Tour welcome now says Welcome to Letta's OSS-UI and credits Letta core as Desenrad's customized fork.
- Import dialog detects named local agents (Tutor, Dev, etc.) with file counts; explains ~/.letta/agents is an id-keyed cache, not a name list; direct .af folder guidance.

### Existing-agent import: export instructions, most-files-first, progress, fast async copy; privacy naming
- Removed personal name from public UI/docs (Desenrad's fork).
- Import dialog shows detected agents sorted by most memory files, exact Letta API/SDK export instructions, and live stage/percentage progress.
- Import copies 622 files asynchronously in ~5s with one commit (no UI freeze); preview cleanup scripts added.

### Tour flow cleanup, glowing celebration, Features settings tab, memory map hint cleanup
- Step 4 copy no longer repeats provider/engine info; memory tour step moved right after Cookbook; notes stays after voice.
- Celebration text larger with soft glow; Settings has Features tab at end with tour button; connection replay removed; jelly motion hint removed from memory map edit.

### Tour first-use Settings fix, folder tour step, longer crossfade celebration, SFX pack, Documents default, memory map flash fix
- Step 3 providers retries opening; folder root step added after Cookbook; celebration stays 4.5s and crossfades smoothly.
- New notification/error/model load (reversed)/unload SFX wired; default cwd Documents; memory map edit hint restored and drag no longer rebuilds 3D scene.

### Open Cookbook fix, smooth celebration fade-out, notes tip pre-position, The Wire card, pulsing Click here to load hint
- Open Cookbook works while modal closed; celebration fades out smoothly; notes tour box waits for target instead of flashing center; Features card describes The Wire; unloaded model checkmark shows glowing pulsing Click here to load.

### Cookbook searched-model parameter stats fix
- Fixed params formula that divided by 100 (35B shown as ~0.4B); now reads total params from name (ignoring A3B active counts) with corrected size fallback; verified Qwen4 results show 35B.

### Tour Step 3 Next always advances
- Raised tour overlay above Settings portals and explicitly close Settings on Next/Back before advancing; verified real mouse clicks Step 3 -> Step 4.

### Step 3 Next: guard Radix focus/interact outside dismissal during tour
- SettingsDialog prevents focus/interact outside dismissal while tourActive, so clicking Next cannot close Settings before advancing; verified fresh flow create Tutor + Step 3 Next with real pointer events.

### Celebration fades when leaving Memory; spline animated Click here to load indicator
- Leaving memory step immediately fades celebration text; load hint has animated spline/dots and never returns after a confirmed successful load.

### Fix Unknown model for llama-cpp: auto-connect llama.cpp provider
- Connect llama-cpp provider after model load/switch/restart and on send/startup; wait for discovery; normalize saved model handles. Verified provider connection exposes llama.cpp/Qwen4 model and sends resolve.

### Local runtime guidance: llama.cpp provider banner + missing Ollama/llama.cpp install help
- Chat provider-missing banner opens Providers to connect llama.cpp; friendly Unknown model guidance; Cookbook/Providers/Dependencies explain how to install Ollama or llama.cpp when absent.

### Providers: llama.cpp classified LOCAL, no-fields Connect hint; working folder/permission copy clarified
- llama-cpp provider shows LOCAL and groups with local providers; optional forms explain Connect works with defaults; folder/permission wording matches harness confinement.

### Tour permissions step, interactive Providers step, last-step Start chatting, folder tip clamp, mojibake fix
- Added permission modes safety step; Providers clickable during tour with now-or-later note; Start chatting moved to final step; folder tip measured/clamped on-screen; fixed literal - in note.

### Strata auto-load notifications/sound + missing Qwen4 preflight guidance
- Switching to Strata from Cookbook/engine toggle now shows progress toast, completion/error toast, and load/error chime; missing Strata or Qwen4 files explain how to install/prepare.

### Permission modes tour gets color-coded graphical cards
- Three modes shown green/yellow/red with badge, glowing dot, power bars, and safety footer under concise intro.

### Quit-during-load safeguard for Strata and llama.cpp
- Closing while a model is still loading now shows the unload/exit/cancel prompt; Unload cancels pending llama-start and Strata startup so nothing keeps occupying GPU after the app closes.

### First-response warmup reassurance after 10s
- If a turn has produced no assistant/tool output for 10s, chat explains the local model is warming up (1-2 min possible) instead of looking hung.

### Sub-Agent chats under agent selector with status dots
- Sub-Agents section in agent selector lists hidden Task subagents with running/idle status dot and type; clicking shows their transcript view-only with shared-model note.

### Sub-agent transcripts: nerd stats + live background wake sync
- Ended subagent chats show duration/token stats; idle chat polling displays harness wake-up replies from background task notifications without sending a new message.

### Sub-agent reply cards in parent chat + manual delete
- Parent chat shows clickable "Sub-agent replied" cards; clicking opens the sub-agent transcript; view-only banner can delete idle sub-agents with confirm.

### ChatGPT/other AI memory migration + subagent reply cards at chat top
- Tour offers Migrate memory dialog (name/source/paste/file) creating a new agent with chunked reference memory + prepared organization prompt; subagent reply cards moved to top and hide deleted subagents.

### Tour dialog stacking, cookbook question marks, memory migration organization rules
- NewAgentDialog above tour; removed - separators/labels in cookbook plan/table; migration prompt + seeded skill enforce deferred memory and Letta initializing-memory workflow.

### Strata startup load notification + suppress Click here to load while loading
- Detect Strata loading process at launch, show progress/done/error toast + load chime, and hide/disable load hint while background model load is active.

### Imported-memory organization: one-time harness instruction + chat shortcut
- Migrated agents get a pending marker; first turn includes hidden organization instructions; chat shows Organize imported memory shortcut until a successful turn clears it.

### Tutor recommended on agent setup; migration skill Windows file-writing note
- Agent setup clearly recommends Tutor for new users; migration skill warns against PowerShell heredoc/BOM so future agents organize memory cleanly.

### Copyable agent ID in chat header; migration skill trim/encoding rules
- Agent ID chip copies full id; migration guidance warns PowerShell ANSI encoding and asks to trim duplicated core files after organizing.

### Diff counts/diff view for shell-written files, turn change totals, Copy ID in agent selector
- Bash/PowerShell file writes now render as Write with red -removed / green +added counts and highlighted diff expansion; turn check line sums changes; Copy ID moved onto agent selector trigger.

### Agent selector chevron, turn total order, ApplyPatch/pipe diff parsing, ApplyPatch skill guidance
- Chevron restored beside Copy ID; turn time left and change totals last; ApplyPatch and echo|Out-File writes get diff counts; skill teaches correct ApplyPatch syntax.

### Real Toolset settings panel + new agents default to Letta toolset
- Gear Toolset opens actual per-agent toolset selector with recommendations; new agents use Letta toolset instead of Auto/Codex; ApplyPatch Add File shows Write.

### Copy/resend checkmark feedback + Compact context button
- Copy/resend flash a checkmark on success; context ring menu has a Compact context button wired to compactConversation, disabled during running turns.

### Compaction row full-width glow + spinning context ring while compacting
- Compaction divider stretches full width with accent glow; context ring spins and tooltip/popup says Compacting context while compaction is running.

### Dream status card + Run Dream now
- Gear -> Dreaming now shows reflection step counters, running spinner, last Dream time, and a manual Run Dream now button backed by the local backend reflect command.

### Dream transcripts list + /dream slash command
- Dream settings shows reflection transcripts with Open transcript and tracks status by timestamps; `/dream` starts a reflection pass like `/compact` starts compaction.

### /dream preference, /remember command, Long Haul preset, 1h local provider timeout
- /dream accepts a plain preference; /remember saves user-stated memory via an agent memory turn; Long Haul preset drives extended polished sessions; local provider request timeout raised to 1h.

### Context limit sync guard + Long Haul quality-first preset wording
- Prevents context window reset while Strata loads; Long Haul no longer asks for a target duration and focuses on quality, research, iteration, and completion.

### Preset pills on user messages + Inspect presets; Deep Research/Long Haul coverage gates; context sync retry
- User bubbles show selected preset pills; Inspect lists presets and raw harness block; Deep Research skill/preset enforce coverage audit and file verification; context window retries to 256K after Strata loads.

### Context size change auto-restarts local model; new conversations use configured context
- Changing context window reloads Strata/llama with the new size; new chats start with configured limit; sync retries after Strata loads and respects pinned value.

### Harness long-run/research supervisor (auto-continue, gates, caps, UI, /research /longrun)
- Runtime-level supervisor persists PLAN/PROGRESS/state files, verifies plan/deliverable/research gates, auto-continues across turns, detects stalls/no-progress, caps turns/time, and exposes status bar, Stop/Resume/Dismiss, compact continuation cards, and /research /longrun commands.

### Merge supervisor run timings and accumulate file-change counts live
- Auto-continued supervisor turns stay in one turn group with continuous elapsed time and one cumulative footer; running status adds -removed/+added line counts as edits stream; no-progress detector no longer fooled by harness PROGRESS log.

### Bake deep-research skill into the harness
- App startup seeds canonical deep-research skill + script into ~/.letta/skills with a revision marker, preserving user edits and backing up unknown copies; packaged builds include bundled-skills.

### Strata memory map mode (research phase 1) + sticky turn-end line when scrolled up
- Memory Map Mode selector adds Strata time-column visualizer using real git history (recency/staleness/edits/search/folder/time scrub/open file); memoryLog reads preview local backend path. Latest turn checkmark/totals dock above composer while scrolled up.

### Orbital map wall/particles + human anchor + toolbar/header alignment
- Camera wall 3x farther with path clamp preserving view angle; wrapped near-camera dust/planet field for fast flight; human.md anchored beside persona; toolbar no-scroll with map overlay toggles and visible Full screen; file/map header heights aligned at 50px.

### CPU Die cyberpunk memory visualizer (new map mode)
- New Silicon/CPU map: memory files as chiplets on a routed PCB with central persona/human SOC dies, folder banks, 45-degree traces + moving signal pulses, neon scan sweep, loop auto-orbit, search/filter/detail/open.

### CPU Die P1/P2 visual upgrade from research
- Bloom pass + Glow toggle, directional chip shading/shadows, LOD, DIMM banks, layered SOC stack, decor layer, differential-pair links, patina/thermal/R{n}, and choreographed looping camera tour.

### Share prep: visible default map splines, context 90% auto-compact watchdog, fork README
- Fresh orbital maps start with visible spline lines; context watchdog auto-compacts if estimated fill nears 90% with no compaction running; README introduces fork features and media slots.

### Memory scroll fix, context 85/90 thresholds, README cleanup, upstream sync
- Fixed Memory file viewer scrolling (missing min-h-0 on file column). Auto-compaction now starts at 85% with a 90%+ watchdog retry. README rewritten shorter/user-facing with previews on top and technical notes under Development. Merged upstream commits 6c64563 and 7dbec61.

### CPU Die large-memory performance and camera controls
- Adaptive bank grids, pixel-footprint LOD, batched chips and traces, capped decor/bloom during drag, sampled pulses, and right-drag pan with wider zoom/pitch so 600+ chip memories stay interactive and readable.

### CPU Die subfolder buckets, board clipping, full orbital tilt
- Subfolder buckets/labels/colors for large folders; contents clipped to CPU border; pitch orbit unlocked to +/-1.45 rad.

### CPU Die semantic zoom + orthographic redesign
- Orthographic projection removes trapezoid distortion; overview aggregates chips into bucket modules and reference links into counted buses; click/filter a bucket to focus and inspect its chips/traces.

### Notes live updates, setNotes change counts, Letta toolset default
- Immediate notes.updated event on agent writes; setNotes reports +added/-removed lines in tool rows/totals; unset agent toolset preferences migrate to Letta instead of auto-Codex.

### Turn-end reasoning duplication + copy message ID
- History reasoning row keys now match live rows, eliminating duplicate thinking after final answer at turn end; copy chat/message ID uses bridge clipboard with fallback.

### Notes heading fix + animated change highlights
- Repairs duplicated `## ##` notes headings; notes previews flash added/removed updates; file pane adds fading line highlights with persistent +/- gutter markers.

### Notes diff blocks + duplicate turn fix
- Idle syncHistory replaces with authoritative history to stop duplicated turns after final output; notes highlight only changed markdown blocks with fade and persistent +/- markers.

### One-shot 5s glow, no +/- markers on notes/non-code
- Removed persistent gutter +/- markers and up/down counts from notes/MD/TXT tool rows; notes and file highlights appear once per change, hold 5s, then fade.

### Glow debug overlay + manual verification
- Added glow event debug registry, data-glow attributes, floating GlowDebugHud and Developer tab toggle; manually verified FilePane/NotesPane glow show/fade/clear in headless Edge.

### Verification
- typecheck clean; format tests + full vitest; live CDP/mobile checks pending in this entry (see commit verification).

### Spline, voice, and stats polish
- Agent selector: removed model name from trigger and dropdown rows; shows only agent name.
- Voice mode (mobile): TTS now speaks only the final assistant answer; tool callouts and intermediate tool-turn text are no longer read aloud.
- Mobile turn end: stop the spline beam animation and freeze the rail when `done` arrives; ResizeObserver can no longer re-arm beam animation after finish.
- Desktop spline: active turn animates a dotted beam from the previous icon to the latest tool/output; origin diamond is separated from a first Thought row; Thought rows always labelled `Thought` with the reasoning preview; horizontal positions (rail, origin, tool/think icons, DEV badge, terminal check, beam) all derive from one `--spline-x` CSS variable.
- Delete tool calls: `Remove-Item` target extraction resolves `-Path`/`-LiteralPath`, `Join-Path` forms and `$var = "..."` assignments; delete/remove input keys (`file`, `target`, `files`, etc.) are recognised so the deleted file shows after the tool name.
- Desktop portal-turn nerd stats: `turn.finished` now writes `messageStats` to top-level AppState (it had only been persisted to localStorage), so stats appear immediately under final outputs from mobile-started turns.
- Tooling: added CHANGELOG.md, required detailed commit bodies in AGENTS.md, and created the developing-oss-ui skill (live screenshot/app-interaction verification loop).

### Verification
- typecheck + 147 tests; live DOM geometry and screenshots via CDP for desktop spline; headless mobile checks for Thought/TTS/beam; portal py_compile.


### Audio, spline and portal UX overhaul
- Media preview: MediaSift-style audio/video playback with streaming letta-media protocol (HTTP Range), fixing the renderer freeze caused by reading binary m4a as text. Inline audio messages and a middle-right audio toast; removed full-screen audio viewing.
- Audio: real frequency-reactive waveform (Web Audio analyser) on desktop/mobile; fixed desktop silence by enabling CORS on letta-media and crossOrigin=anonymous so captureStream/analyser decode media; one audio plays at a time; speaker/mute icon.
- Spline: continuous per-turn rail desktop/mobile, CSS-variable rail alignment, dim/animated Thought bulb, Dev nametag badge, single terminal check, larger row spacing, active-turn beam.
- Chat: timestamps inside bubbles top-left, per-output duration/tok/s keyed by stable message id, removed token/tool-count noise, progressive blur and more transparent composer.
- Portal: independent tray-supervised portal process, live status badges (env SYNCED / oss-ui-UP / access=FULL), full-width mobile layout, merged path+#id header, progress bar at top, free scrolling during turns, duplicate media+text send fix, hidden skill_content injections, continuous mobile spline.
- Media popup: 80vw/vh blurred rounded viewer for video/photo with edge-colour glow; audio never opens it.
- Models: cookbook Usage column (ASCII Nx), GGUF metadata/params/quant from headers and shards, Qwen4 row fixed (35B, IQ3_XXS, 7.8 GB VRAM, 262144 ctx, PERFECT), served-id selection strips .gguf, Dory2 metadata populated.
- Preload: notification-only preload; model.preloading event drives Booting up model activity.
- Transcription: dual-endpoint progress (/api/progress + /portal/progress), Waiting for ... progress bars, fixed local transcribe script (large-v3-turbo default, progress, timestamps) and wait instructions.
- Mobile voice: wake-word robustness, no-thinking simple replies, source/URL stripping.
- Skill content/task-notification rows hidden from chat.

### Verification
- bun run typecheck clean; 147 vitest tests passing.
- Live CDP checks of desktop layout and audio graph (ctx=running, real analyser data); headless mobile checks of header/status/audio/progress; portal status endpoint; portal-to-desktop sync.

## Recent commits (pre-changelog)
- 355449a Fix desktop audio silence: media protocol CORS/crossOrigin for Web Audio.
- 12df000 Thought rail icons/Dev badges, terminal spacing, stale spinner fix, captureStream audio output, mobile spline rail and skill filter.
- 624059d Spline terminal check, thought rail icons, mobile header/status/full-width, reactive audio fixes, skill-content filter, progress bar top.
- 5a49c78 Desktop progress bar separator cleanup.
- c127fd3 Inline reactive audio messages, reactive waveform toast with pause toggle, audio viewer removed, 80% media popup with edge glow, desktop progress bar, sidebar toggle, timestamps/tool spacing.
- 6f14ae8 Media preview, stats persistence/separators/turn markers, progressive composer blur, preload status, model handle/fit fixes.
- f2ec1f7 Prefer filename parameter count for GGUF cookbook rows.
- 6c5f1c9 Fix serverModelInfo disk metadata fallback placement.
- aa54c85 Cookbook: disk metadata for non-running GGUFs.
- c34f951 Serve cookbook params/quant from GGUF stats.
- 518b607 Cookbook MOST USED filter, portal upload sync, 256k Dory2 KV.
- 05531d3 Cookbook MOST USED filter default-on, upload sync, portal model sync.