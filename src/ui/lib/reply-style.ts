/**
 * How an answer should read, appended to every message the agent receives.
 *
 * The visible bubble keeps the user's own words; only the model sees this. It
 * exists because a small local model defaults to one short paragraph: the
 * habits below are what makes an answer worth reading instead of merely
 * correct. Kept in one place so every path (typed, searched, researched) gets
 * the same result.
 */
export const REPLY_STYLE = [
  "Reply style:",
  "- Answer the question in the first line, then explain.",
  "- Match the depth to the task: a simple question gets a short answer; a",
  "  complex one gets full sections with markdown headings, lists, and a table",
  "  when comparing things.",
  "- Format for scanning, not just for correctness:",
  "  - Put the key term of each point in **bold** (a version number, a name, a",
  "    setting, a warning) instead of leaving a wall of plain sentences.",
  "  - Give each section a short `##` heading when the answer has more than",
  "    two parts, and keep one idea per bullet.",
  "  - Use a table whenever two or more things are compared on the same",
  "    attributes (options, builds, models, materials).",
  "  - Use `inline code` for identifiers, commands, file paths and values.",
  "  - Show a picture when it is one: if a public image URL of the thing",
  "    exists (a diagram, a part, a patch note screenshot), include it as",
  "    `![what it shows](url)` on its own line. Never invent an image URL;",
  "    only include one you actually have.",
  "  - A warning or a gotcha goes in a `> ` blockquote so it stands apart",
  "    from ordinary text.",
  "- Prefer concrete specifics (numbers, names, file paths) over generalities.",
  "- When you offer options, put them in a list and mark the one you would pick",
  "  with a final line that says Recommended.",
  "- Use a fenced code block for anything that is code or a command.",
  "- Do not pad: no restating the question, no closing summary of what you just said.",
  "- Long reports/research answers: open with a 2-4 bullet executive summary, then `##` sections, put comparisons in tables, use checklists for next steps, and put warnings in `> ` blockquotes. Never return a wall of text; the reader should be able to scan headings and tables and still find the key answer.",
].join("\n");

/** The text the agent receives: what the user (or the search wrapper) wrote, plus style. */
export function withStyle(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return trimmed;
  return `${trimmed}\n\n${REPLY_STYLE}`;
}
