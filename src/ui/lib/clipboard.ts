/** Copy text with a DOM fallback because Electron/Chromium can reject the async clipboard. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (window.bridge?.copyText && (await window.bridge.copyText(text))) return true;
  } catch {
    // fall through to navigator/DOM copy
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy selection copy
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
