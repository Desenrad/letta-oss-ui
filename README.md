<div align="center">

# OSS-UI

> Architecture map for this fork: [ARCHITECTURE.md](ARCHITECTURE.md) (processes, module map, data flows, paths, build/test, harness).
> Current working state / turnover: [docs/HANDOFF.md](docs/HANDOFF.md).


**An open-source desktop app for Letta agents.**

Point an agent at a folder, describe a task, and watch it work.
The agent remembers what it learns across every chat.

[![License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey.svg)](#build-an-installer)
[![Built on the Letta Agent SDK](https://img.shields.io/badge/built%20on-Letta%20Agent%20SDK-black.svg)](https://docs.letta.com/agent-sdk)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
  <img src="docs/images/chat-light.png" alt="An OSS-UI chat. The agent reads four files, then answers with a table of the TODO comments it found." width="900">
</picture>

</div>

## About this fork

This is Desenrad's local-first fork of [Letta OSS-UI](https://github.com/letta-ai/letta-oss-ui). The goal is to make a desktop agent harness that feels genuinely owned by your machine: local models, durable memory you can see and shape, long-running work that does not stop after the first draft, and a memory visualizer that is interesting to look at instead of a graph of colored dots.

**Repo:** [Desenrad/letta-oss-ui](https://github.com/Desenrad/letta-oss-ui) (fork of `letta-ai/letta-oss-ui`). Provider keys, local settings, logs, `.letta/`, and `.searxng/` are intentionally not tracked.

> This is an experimental preview fork, not an official Letta release. The upstream architecture and build instructions below still apply.

## What this fork adds

### Long-running agents ? a harness, not a prompt
- **Long-run / research supervisor** in the runtime, not a text preset:
  - Start with the **Deep Research** or **Long Haul** preset, or `/research <task>` / `/longrun <task>`.
  - Creates a durable workspace per chat: `.letta/runs/<conversationId>/PLAN.md`, `PROGRESS.md`, `state.json`.
  - Checks real gates after every turn: plan checkboxes, deliverable file, and for research: distinct search queries, full-page reads, source URLs, report size/structure/citations.
  - **Auto-continues** with hidden supervisor turns when gates fail; agent self-reported completion is not trusted.
  - Turns no longer reset at continuation seams: elapsed run time, tokens, and code-change totals stay merged.
  - Caps (research 14 turns / 90 min; long task 10 turns / 60 min), repeated-action/no-progress stall detection, and a visible **Supervisor bar** with Stop / Resume / Dismiss / Details.
- **Chunked, cancellable work** stays visible while it runs: live file-change totals (`-removed / +added`), cumulative run time, and a docked latest-turn summary when you scroll up.

### Memory you can actually see
The **Memory** tab includes three map modes (select **Mode** in the map toolbar):
- **CPU Die (default ? cyberpunk silicon):** memory files are silicon chiplets on a routed PCB. `persona.md` and `human.md` are the central SOC dies; folders are DIMM-style banks with gold edge fingers; links are 45? copper traces with moving signal packets; reference links are magenta differential pairs. Includes layered substrate/interposer package stack, quarter-resolution bloom + Glow toggle, SMD passives, vias, fiducials, ground pour, `U{n}`/`DIMM{n}` designators, real-time freshness LEDs, verdigris patina/tarnished pins for stale memory, `R{n}` edit history, `THRM` overload warnings, LOD tiers, and a choreographed looping camera tour with a board-space scan sweep. Drag takes manual control; search, bank filter, click/double-click, keyboard, and reduced-motion are supported.
- **Orbital 3D map:** the original black-hole/orbital layout, with a 3x larger camera flight wall that stops on the movement path without changing view angle, and a GPU fly-through field of nearest-to-camera dust and planet sprites whose density rises with camera speed. On a fresh install the orbital spline lines now start slightly visible (22% opacity) instead of hidden.
- **Strata:** a time-column view where height is recency, folders are mineral veins, and staleness erodes the crystal. Includes git-time scrubbing.
- **Memory Timeline:** browse commits and diffs; restore earlier versions.

### Research and memory tools
- **Bundled Deep Research skill:** shipped with the harness and seeded into the shared Letta skills directory on startup, so every agent gets the same methodology (Completion Gate, primary-source reading, claim tracking, coverage audit, report verification) without a manual install.
- **Dream/reflection controls:** Gear ? Dreaming shows Dream status, step counters, last Dream time, running spinner, reflection transcript list with **Open transcript**, and **Run Dream now**. Start manually with `/dream [preference]`; add durable memories with `/remember <text>`.
- Context window controls: changing the context size now **auto-restarts** Strata/llama.cpp with the new size; new chats are created with the configured limit. A watchdog warns and automatically compacts when estimated context usage approaches 90%.
- `/compact` remains available from the composer or context ring.

### Local models and Strata
- Strata and llama.cpp engine support in the desktop app, including thinking-level controls, context-size restarts, model fit/cookbook helpers, and local discovery.
- Default local-provider request timeout raised to 1 hour so long thinking turns are not cut off at 5 minutes.
- Deep web tooling for research: `web_search` and `read_webpage` (12k chars) are supplied by the app so local models can actually read primary sources instead of inventing tools.
- Voice-mode integration and a loopback bridge for the LettaRemote mobile portal.

### Chat and transcript polish
- Per-message **preset pills** after the timestamp; right-click **Inspect message** shows the preset list and raw harness block.
- Copy/resend checkmark feedback; turn footers show duration, tokens, and file-line changes; running turns show live accumulating change counts.
- Sub-agent selector/transcripts, clickable Task completion cards, memory notes pane, file viewer, and the original OSS-UI approval/memory workflows.
- **Sticky latest-turn summary** above the composer while scrolled up, with a jump-to-latest control.

## Fork gallery (add your screenshots/GIFs here)

The slots below are wired to files under `docs/images/fork/`. Adding or replacing those files is all that is needed to update the README gallery.

| Preview | Suggested file |
| --- | --- |
| CPU Die cyberpunk memory map | `docs/images/fork/cpu-die-map.png` |
| Orbital 3D map / fly-through | `docs/images/fork/orbital-map.png` or `.gif` |
| Long-run supervisor in action | `docs/images/fork/long-run-supervisor.gif` |
| Research / Dream panel | `docs/images/fork/research-dream.png` |
| Chat polish / live change totals | `docs/images/fork/chat-polish.gif` |

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/fork/cpu-die-map.png" alt="CPU Die memory map: memory files as chiplets on a cyberpunk PCB with a central SOC package and routed neon traces">
      <br><sub>CPU Die memory map ? memory files as silicon chiplets</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/fork/orbital-map.png" alt="Orbital 3D memory map with a black hole and planets flying past">
      <br><sub>Orbital 3D map ? fly-through space particles</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/fork/long-run-supervisor.gif" alt="Long-run supervisor bar showing turn progress, gates, and auto-continuation">
      <br><sub>Long-run supervisor ? auto-continuation with real gates</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/fork/research-dream.png" alt="Dream panel with status card, reflection transcripts, and run controls">
      <br><sub>Research and Dream controls ? visible, inspectable, runnable</sub>
    </td>
  </tr>
</table>

**How to add or replace media**
1. Put your files in `docs/images/fork/` using the filenames in the table above (PNG/WebP for stills, GIF or short MP4/WebM for motion). For the existing upstream light/dark pairs, replace `docs/images/*-dark.png` and `*-light.png` in place.
2. Recommended stills: **1600?1000 px**, dark theme, PNG or WebP under ~800 KB. Recommended GIFs: **1200?1600 px wide**, 6?10 second seamless loop, under 8?10 MB.
3. If you use a GIF, either name it `.gif` and update the matching `<img src>` (or add a second slot). To show theme-aware images, use the upstream `<picture>` pattern with `prefers-color-scheme: dark` and `light`.
4. Commit the media files and README change together so GitHub renders the gallery.

## What it does

OSS-UI is a desktop app for [stateful agents](https://docs.letta.com/concepts/stateful-agents), built on the [Letta Agent SDK](https://docs.letta.com/agent-sdk).

- **Agents on your machine.** By default, agents and their memory are stored on your computer. You do not need an account.
- **Three backends.** Use the local runtime, Letta Cloud, or a Letta app server that you host.
- **Many agents, many chats.** Each agent has its own chats. Your history is there when you come back.
- **You stay in control.** The agent asks before it runs a command or edits a file, and shows you what it will write.
- **Any model.** Connect model providers in the app, then pick a model for each chat.
- **Memory you can read.** See what an agent remembers, edit it, and restore an earlier version.

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/approval-dark.png">
        <img src="docs/images/approval-light.png" alt="An approval prompt. The agent wants to write README.md and the prompt shows the text it will write.">
      </picture>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/images/memory-dark.png">
        <img src="docs/images/memory-light.png" alt="The Memory view. A list of memory files on the left and one file rendered on the right.">
      </picture>
    </td>
  </tr>
  <tr>
    <td align="center">Approve each change, or allow a kind of change for the session</td>
    <td align="center">Read and edit what the agent remembers</td>
  </tr>
</table>

## Quick start

You need [Bun](https://bun.sh/).

```bash
git clone https://github.com/Desenrad/letta-oss-ui.git
cd letta-oss-ui
bun install
bun run dev
```

Then:

1. **Connect a model provider.** The app asks for one the first time. Add an API key, or point to a local server such as Ollama or LM Studio.
2. **Create an agent.** Give it a name and pick a model.
3. **Choose a folder and send a message.** The agent works in that folder.

You can change providers at any time in **Settings > Model providers**. Providers that sign in with a subscription account are connected from the [Letta CLI](https://docs.letta.com/platform/cli): run `letta` and use `/connect`.

## Where your agents live

Open **Settings** (the gear in the sidebar, or `Cmd/Ctrl+,`) to choose a backend.

| Backend            | Agents are stored | Tools run        | You need                    |
| ------------------ | ----------------- | ---------------- | --------------------------- |
| This computer      | On this machine   | On this machine  | A model provider            |
| Letta Cloud        | In Letta Cloud    | On this machine  | A [Letta API key](https://app.letta.com/settings) |
| Self-hosted server | On your server    | On your server   | The server URL              |

To run your own server, see the [App Server docs](https://docs.letta.com/self-hosting/app-server):

```bash
letta server --backend local --listen ws://127.0.0.1:4500
```

Settings are saved in the app's user data folder. API keys and server tokens are encrypted with the operating system keychain when one is available.

In development you can set defaults in a `.env` file. Copy `.env.example` to `.env` and edit it. A value saved in Settings takes priority over the environment.

## Using the app

### Chats

- **Folder.** The folder chip in the message box sets where the agent works. Each chat remembers its folder.
- **Model.** The model chip changes the model for the current chat.
- **Permissions.** The shield chip sets what the agent may do without asking:
  - *Ask first* asks before commands and file edits.
  - *Accept edits* edits files freely and asks before commands.
  - *Full access* runs everything without asking.
- **Chat menu.** Rename a chat, archive it, or copy a command that resumes it in the Letta CLI.

### Agents

Use the agent menu at the top of the sidebar to switch agents or create one. **Agent settings** in that menu lets you rename the agent, change its description, default model, and system prompt, or delete it.

### Memory

The **Memory** button in the sidebar shows the selected agent's memory files.

- You can add, edit, and delete files.
- Each change is saved as a version. **History** shows earlier versions and can restore one.
- Letta checks every change against its memory rules. If a change is not allowed, the app undoes it and tells you why.

## Build an installer

```bash
bun run dist:mac-arm64   # macOS, Apple silicon
bun run dist:mac-x64     # macOS, Intel
bun run dist:linux       # Linux AppImage
bun run dist:win         # Windows portable .exe
```

Installers are written to `dist/`. Builds are not code signed unless you configure signing for [electron-builder](https://www.electron.build/code-signing).

## How it works

```text
React UI  <-- IPC -->  Electron main process  <-- WebSocket -->  Letta app server
(src/ui)               (src/electron)                            (local or remote)
```

- The main process owns one `LettaAgentClient`. For the local and cloud backends it starts one Letta app server (the CLI bundled with the SDK) and shares it across all chats. For the self-hosted backend it connects to your server.
- Each message opens an SDK session on its conversation, streams the turn, and closes the session. Conversations are durable. Sessions are not.
- The SDK's transcript accumulator turns the message stream and the saved history into the same rows, so a chat looks the same live and after a restart.
- Tool approvals go through the SDK's `canUseTool` callback and are answered in the UI.
- Model providers and memory files use app server protocol commands that the SDK does not wrap yet. `src/electron/libs/control.ts` sends them over a second connection to the same server.

`src/electron/types.ts` defines every message that crosses between the UI and the main process.

## Development

```bash
bun run dev        # Start the app with hot reload
bun run check      # Type-check, lint, and run the tests
bun run test       # Run the tests only
bun run build      # Build the UI bundle
```

Tests live in `tests/` and run with [Vitest](https://vitest.dev/). They cover the UI store, the transcript projection, the memory and provider layers, and settings. They do not start Electron or a Letta runtime.

### Upgrading the SDK

`@letta-ai/letta-agent-sdk` and `@letta-ai/letta-code` depend on each other at exact versions. `package.json` pins both in `dependencies` and in `overrides` so that one copy of each is installed. When you upgrade the SDK, change both packages in both places. This command shows which `@letta-ai/letta-code` version an SDK release needs:

```bash
npm view @letta-ai/letta-agent-sdk@<version> dependencies
```

## License

OSS-UI is licensed under the [Apache License 2.0](LICENSE).

It began as a fork of [Open-Claude-Cowork](https://github.com/DevAgentForge/Open-Claude-Cowork) and replaces the Claude SDK with [`@letta-ai/letta-agent-sdk`](https://www.npmjs.com/package/@letta-ai/letta-agent-sdk). See [NOTICE](NOTICE).
