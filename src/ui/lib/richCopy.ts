/** Build clipboard HTML with inline styles from a rendered message DOM node. */
const TAG_STYLES: Record<string, string> = {
  H1: "font-size:22px;font-weight:700;margin:12px 0 6px;line-height:1.25;",
  H2: "font-size:18px;font-weight:700;margin:10px 0 5px;line-height:1.3;",
  H3: "font-size:15px;font-weight:700;margin:8px 0 4px;",
  H4: "font-size:14px;font-weight:700;margin:8px 0 4px;",
  P: "margin:6px 0;line-height:1.5;",
  STRONG: "font-weight:700;",
  B: "font-weight:700;",
  EM: "font-style:italic;",
  I: "font-style:italic;",
  CODE: "font-family:Consolas,monospace;font-size:90%;background:#f1f5f9;padding:1px 4px;border-radius:4px;",
  PRE: "font-family:Consolas,monospace;font-size:12px;background:#f1f5f9;padding:8px 10px;border-radius:6px;white-space:pre-wrap;overflow-x:auto;line-height:1.45;",
  UL: "margin:6px 0;padding-left:22px;",
  OL: "margin:6px 0;padding-left:22px;",
  LI: "margin:2px 0;line-height:1.5;",
  TABLE: "border-collapse:collapse;margin:8px 0;width:100%;",
  TH: "border:1px solid #cbd5e1;padding:5px 8px;background:#f8fafc;text-align:left;font-weight:600;vertical-align:top;",
  TD: "border:1px solid #cbd5e1;padding:5px 8px;text-align:left;vertical-align:top;",
  BLOCKQUOTE: "margin:8px 0;padding:6px 12px;border-left:3px solid #94a3b8;color:#475569;",
  A: "color:#0f766e;text-decoration:underline;",
  HR: "border:none;border-top:1px solid #cbd5e1;margin:10px 0;",
  IMG: "max-width:100%;height:auto;",
};

/** Serialize a rendered markdown message into clipboard HTML with inline styles. */
export function richMessageHtml(root: HTMLElement | null): string {
  if (!root) return "";
  const clone = root.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("button").forEach((button) => button.remove());
  clone.querySelectorAll("*").forEach((element) => {
    const tag = element.tagName;
    const style = TAG_STYLES[tag];
    if (style) {
      const existing = element.getAttribute("style") ?? "";
      element.setAttribute("style", existing ? `${style}${existing}` : style);
    }
    element.removeAttribute("class");
  });
  return `<div style="font-family:'Segoe UI',Arial,sans-serif;font-size:14px;line-height:1.5;color:#0f172a;">${clone.innerHTML}</div>`;
}