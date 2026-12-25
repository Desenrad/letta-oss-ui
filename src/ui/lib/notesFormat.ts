/** Convert lightweight Obsidian-style note syntax to GFM markdown. */
export function obsidianToMarkdown(text: string): string {
  return String(text || "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "[$2]($1)")
    .replace(/\[\[([^\]]+)\]\]/g, "[$1]($1)")
    .replace(/^>\s*\[!(note|tip|info|important|warning|caution|danger|todo)\][+-]?\s*(.*)$/gim, (_, kind: string, title: string) => {
      const label = String(kind || "note").toUpperCase();
      return `> **${label}**${title ? ` - ${title}` : ""}`;
    });
}
