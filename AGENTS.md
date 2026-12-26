# AGENTS.md

Read [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/HANDOFF.md](docs/HANDOFF.md) first for the fork's process/module map, data flows, and current working state. Architecture guard: code commits require ARCHITECTURE.md staged; run `bun run arch:sync` to refresh the module index.

## Commit hygiene (non-negotiable)

This repository is a **public fork** that Desenrad plans to share with the Letta community.

Before every `git commit` / `git push`:

1. **Never commit secrets or credentials**: API keys, tokens, passwords, cookies, `settings.json`, `settings.local.json`, `portal_config.json`, `auth.json`, `.env*`, private keys, auth stores.
2. **Never commit private memory or conversation data**: `.letta/`, `.searxng/`, MemFS memory files, conversation transcripts, logs, databases, exports.
3. **Never commit personal media**: photos/screenshots/recordings/PDFs from the user's machine. Only approved app assets (`public/`, `docs/images/`, `src/ui/assets/`, `tests/fixtures/`) belong here.
4. Prefer generic example paths in docs/tests (`C:\Users\example\...`), not the owner's real profile path.
5. Run the staged check explicitly when unsure: `python .githooks/check_staged.py`.
6. Local hooks are enabled with `git config core.hooksPath .githooks`; keep that configured for this checkout. The pre-commit hook blocks secrets, local state, and stray media.
7. The same rule applies to memory repositories and other projects: verify what is staged, never `git add -A` blindly when untracked personal files exist.

Additional context:
- Desktop voice mode uses the local LettaRemote voice service if present (`OSS_UI_VOICE_URL` / `OSS_UI_VOICE_TOKEN` or `Documents/LettaRemote/portal_config.json`); no voice tokens should ever be stored in this repo.
- Keep the working tree clean of scratch files (`_*.mjs`, `_*.py`) before committing.

## Commit logs (required)

Every change commit must include a detailed change log, not just a title:
- Update CHANGELOG.md under the current date (what changed, why, how verified).
- Write a git commit body with one bullet per user-visible change and a Verification line.
- Never commit secrets, local settings, conversation transcripts, or scratch files.
