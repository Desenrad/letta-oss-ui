# OSS-UI feature test prompts

Paste these into the composer one at a time. Each line says what to look at, so a
failure points at one feature instead of "the UI".

## Your messages read as you wrote them
1. `Fix the parser bug in rows.ts` then reopen the chat (or scroll up).
   - Bubble shows only your words: no `<system-reminder>` text, no "Reply style:" block.
2. After a long conversation gets compacted (context ring near full), scroll back.
   - The compaction notice reads "Earlier messages were summarized to fit the context window." instead of a wall of JSON.

## File pane
3. Ask: `Open C:\path\to\project\main.py in the file pane` (or drag any file onto the app).
   - The pane's top edge starts exactly where the chat box does; the hardware + zoom pill is fully visible above it.
   - Pane header shows the file name, Save, and the close button; Esc closes it.
4. In the pane, select a few lines of text.
   - The composer gains a reference to that file range.
5. Edit a line in the pane and wait 2 seconds.
   - Status goes "saving…" then "saved"; the file on disk changed.

## Context-aware search
6. `Who makes the RTX 5070 Ti?` then `and how much VRAM does it have?`
   - The second search resolves "it" to the graphics card (check the query it shows).
7. `What's the price of a Miller XMT 350?`
   - Words like "price" stay in the query; the answer cites real sources.

## Rich rendering
8. `Show me a comparison table of FCAW vs GMAW, with the pros and cons as bullets.`
   - Headings, a real table, and bullets render styled, not as raw `|` pipes.
9. `Which wire should I use for 1 inch plate outside? Give me one recommendation.`
   - The recommended option carries a green "Recommended" badge.
10. `Show me an image of a T-joint weld` (or ask it to include any image URL).
    - The image renders inline; hovering shows Save, which writes it to the media folder.
11. Have the agent create tasks (`Add three tasks: check gas, inspect root, cap pass`).
    - The task list is checkable in the chat; clicking a box toggles it.
12. `Quote what docs.letta.com says about memory blocks.`
    - Citation chips appear and open the source.

## Detailed answer style
13. Any broad question, e.g. `Explain the difference between a WPS and a PQR.`
    - Structured reply with headings/sections, no closing summary padding.

## Presets
14. Open the Presets picker in the composer.
    - "Detailed answers" is listed; applying it fills the draft with its instructions.

## Model unload on exit
15. Load a model, then close OSS-UI.
    - `llama-server` (and the Ollama model) are gone afterwards: run `Get-Process llama-server` and `curl http://127.0.0.1:11434/api/ps` in a terminal.
