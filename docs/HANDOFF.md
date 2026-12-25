# OSS-UI Fork Handoff / Working State

Last updated: Dec 25 2026 (post `f734ffd`; Strata integration in progress by Dev Local).

## Read this first
1. `ARCHITECTURE.md` - process/module map + data flows + auto-generated source module index (keep it current; pre-commit guard).
2. This file - what is in flight, what was just fixed, what is next.
3. `docs/SELF-DEVELOPMENT.md` - preview clone / LettaLocalHarness / promotion / isolation.
4. `docs/TOOL-INVENTORY.md` - harness/OSS-UI/mod/MCP tools and icon categories.
5. `AGENTS.md` + `CHANGELOG.md` - commit rules and recent verified changes.
6. `git log --oneline -15` and memory notes `notes/letta-oss-ui-dec24-findings*.md`.

## Current state (Dec 25 2026)
- Active workspace: `E:\letta-oss-ui` (stable clone). Preview clone: `E:\letta-preview` via LettaLocalHarness.
- Local engine switching added (`localEngine` in settings): llama.cpp (8099, now with `--cache-reuse 256 --cache-disk ...`) vs Strata (8091, openai-compatible provider, tuned Qwen4 preset). ModelPicker has Engine toggle + STRATA-LIKELY filter; chip shows STRATA when selected.
- Strata was tested end-to-end (smoke turn succeeded ~6s); engine 0.1.94; llama flags verified in running cmdline. Last known state: Strata running on :8091, `localEngine=strata`; switching was being refined.
- Dev Local's Strata integration edits are in (reviewed by Dev Cloud, commit pending live restart verification):
  - `src/electron/libs/strata.ts` shared launcher/probe/ensure/stop (hidden spawn, preset Qwen4-GSQ-IQ3_XXS-128K on :8091).
  - `main.ts` background `ensureStrataEngine()` when `localEngine=strata` (stops llama, ensures Strata, reconnects openai-compatible provider, broadcasts models.changed); `restoreLastModel` skips openai-compatible handles.
  - `ipc.ts` `connectStrata`/`switchLocalEngine` use shared lib; `fit.ts` left untouched (Strata excluded from global loaded probe).
  - `ModelPicker.tsx` polls Strata status every 5s while open.
  - Ownership thread closed via Wire m0042/m0043.
- Chat notes redesign: section operations (`read`/`replace_section`/`append_section`/`append`/`replace_all` + `confirm_replace_all`), automatic `notes-history/` backups, overwrite refusal. Window AC project notes recovered from transcript and merged.
- Blank-renderer regression fixed: unstable ChatView speed selector -> useMemo over stable `modelSpeeds`. Footer avg tok/s is per model/engine.
- Notes overwrite incident caused by text-only setNotes; do NOT revert the section API or backups.

## Known open work
- Finish and verify Strata engine switch (startup auto-launch/reconnect, fit loaded probe, ModelPicker status polling; cold switch test).
- Architecture pre-commit guard: `.githooks/check_architecture.py`; module index auto-sync via `bun run arch:sync`; code commits need ARCHITECTURE.md staged.
- Remaining queue: full pre-compaction history loading; path-guard permissions; transcription UX; cost telemetry/API usage + model picker Local vs API clarity; onboarding/agent import + preview build label + remote phone access; ARCHITECTURE/HANDOFF upkeep.
- Local memory sync: baseline/tool in `LettaRemote/tools/memory_sync.py`; keep syncing Dev Local's memory changes from memfs repo.

## Turnover ritual
- Before ending a session: update this file's current state/open work, update ARCHITECTURE.md if module/data-flow/layout changed, run `bun run typecheck`, relevant tests, and live verification note in CHANGELOG.
- Architecture guard: `.githooks/pre-commit` runs `check_staged.py` then `check_architecture.py --hook`; auto-syncs module index; blocks code-only commits without ARCHITECTURE.md staged. Use `bun run arch:sync` / `bun run arch:check`.