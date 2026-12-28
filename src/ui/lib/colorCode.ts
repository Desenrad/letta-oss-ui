/* Hex color scanning for inline color pickers in the code pane. */

export type HexColorToken = {
  raw: string;
  start: number;
  end: number;
  /** Six-digit #rrggbb suitable for <input type="color">. */
  hex6: string;
  /** Alpha suffix preserved when replacing #rgba/#rrggbbaa, otherwise empty. */
  alpha: string;
};

function toHex6(raw: string): string {
  const body = raw.slice(1);
  if (body.length === 3 || body.length === 4) {
    return `#${body[0]}${body[0]}${body[1]}${body[1]}${body[2]}${body[2]}`.toLowerCase();
  }
  return `#${body.slice(0, 6)}`.toLowerCase();
}

/** All hex color literals on one line, in source order. */
export function findHexColors(line: string): HexColorToken[] {
  const tokens: HexColorToken[] = [];
  const re = /#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(line))) {
    const raw = match[0];
    const body = raw.slice(1);
    tokens.push({
      raw,
      start: match.index,
      end: match.index + raw.length,
      hex6: toHex6(raw),
      alpha: body.length === 4 ? body.slice(3) : body.length === 8 ? body.slice(6) : "",
    });
  }
  return tokens;
}

/** Replace one hex color token on a line with the picker's #rrggbb (keeping alpha). */
export function replaceHexColor(line: string, token: HexColorToken, nextHex: string): string {
  const next = nextHex.toLowerCase().replace(/^#?/, "#");
  return line.slice(0, token.start) + next + token.alpha + line.slice(token.end);
}
