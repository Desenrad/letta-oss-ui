# Remote Instance design note

Goal: run the main OSS-UI desktop app + model on a host PC, pair a laptop/phone over Tailscale, and let the laptop use the host's models remotely.

## Naming
- Host desktop: **This instance** (also the local paired-browser entry).
- Paired client running on another machine: **Remote Instance**.
- Header should show an explicit `REMOTE INSTANCE ? <hostname>` badge on the client so the user always knows where turns and models run.

## Access
- Pairing code is hidden until the host picks a clearance: Full access or Limited (1 hour / 1 day / 1 week / 1 month).
- Devices list shows local loopback sessions as **This instance**; remote machines show their device name.
- Revoke immediately invalidates the device cookie; clients receiving 401 redirect to the Request Access page.

## Model selection
- Model picker needs a source label per model: `This PC` vs `Remote ? <host>`.
- The host advertises available local models and loaded state through the portal bridge; the client fetches that catalog and proxies load/select actions to the host.
- Turns run on the host runtime so transcripts, tools, memory, and model state stay in one place; the remote client is a live view/controller.

## Still to design
- Host discovery and connection status on the client (Tailscale hostname + tunnel health).
- What is allowed locally on the client (files, memory map, settings) versus host-only surfaces.
- Ownership/conflict rules if both host desktop and remote instance send turns.
