/* Phone connection popover: Tailscale MagicDNS link, status, and copy action. */
import { useEffect, useRef, useState } from "react";
import type { PhoneLinkInfo } from "../../electron/types";
import { copyText } from "../lib/clipboard";
import { CloseIcon, PhoneIcon, Spinner } from "./icons";

export function PhoneLinkButton() {
  const [info, setInfo] = useState<PhoneLinkInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<"link" | "command" | "">("");
  const [loading, setLoading] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      setInfo(await window.bridge.getPhoneLinkInfo());
    } catch {
      setInfo({
        tailscaleInstalled: false,
        tailscaleOnline: false,
        state: "error",
        hostname: null,
        phoneUrl: null,
        serveConfigured: false,
        portalRunning: false,
        detail: "Could not read phone connection status.",
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 15000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!open) return;
    void load();
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (buttonRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const ready = info?.state === "ready" && Boolean(info.hostname);
  const dotClass = ready && info?.portalRunning && info.serveConfigured
    ? "bg-success"
    : info?.tailscaleInstalled
      ? "bg-warning"
      : "bg-muted-light";
  const command = info?.serveCommand || "tailscale serve --bg http://127.0.0.1:9880";

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label="Phone connection"
        title={info?.detail || "Check phone connection"}
        className="relative inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-surface-secondary/90 text-muted transition-colors hover:border-accent/50 hover:text-ink-800"
      >
        <PhoneIcon className="h-3.5 w-3.5" />
        <span className={`absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full border border-surface ${dotClass}`} />
      </button>
      {open ? (
        <div ref={panelRef} className="fixed bottom-14 left-3 z-[130] w-[min(380px,92vw)] rounded-xl border border-border bg-surface p-3 text-xs shadow-elevated">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-semibold text-ink-900">Phone connection</span>
            <button
              type="button"
              aria-label="Close phone connection"
              className="rounded p-0.5 text-muted hover:text-ink-900"
              onClick={() => setOpen(false)}
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>
          {loading && !info ? (
            <p className="flex items-center gap-2 text-muted"><Spinner className="h-3.5 w-3.5" /> Checking Tailscale...</p>
          ) : info ? (
            <div className="grid gap-2">
              <p className="leading-snug text-muted">{info.detail}</p>
              <p className="leading-snug text-muted">
                Tailscale is a free private network app. Install it on this PC and on your phone,
                sign in with the same Tailscale account on both devices, and make sure Tailscale is
                connected on both. Then the phone link works from anywhere without port forwarding
                or knowing your IP address.
              </p>
              {info.state === "not-installed" ? (
                <a className="text-accent underline underline-offset-2" href="https://tailscale.com/download" target="_blank" rel="noreferrer">
                  Download Tailscale for this PC and your phone
                </a>
              ) : null}
              {info.state === "needs-login" || info.state === "stopped" ? (
                <p className="text-muted">Open Tailscale on this PC and your phone, sign in to the same account, and connect both, then refresh.</p>
              ) : null}
              {ready ? (
                <>
                  <div className="rounded-lg border border-border bg-surface-secondary p-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">Phone address</div>
                    <div className="mt-0.5 break-all font-mono text-[11px] text-ink-800">{info.hostname}</div>
                  </div>
                  {!info.serveConfigured ? (
                    <div className="grid gap-1.5 rounded-lg border border-warning/40 bg-warning/10 p-2">
                      <p className="leading-snug text-ink-800">HTTPS Serve is not proxying to the mobile portal yet. Run this on the PC:</p>
                      <div className="flex items-center gap-1.5">
                        <code className="min-w-0 flex-1 break-all rounded bg-surface px-1.5 py-1 font-mono text-[10px]">{command}</code>
                        <button
                          type="button"
                          className="button-secondary h-6 shrink-0 px-2 text-[10px]"
                          onClick={() => void copyText(command).then((ok) => ok && setCopied("command"))}
                        >
                          {copied === "command" ? "Copied" : "Copy"}
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {!info.portalRunning ? (
                    <p className="text-warning">The mobile portal is not running on this PC (port 9880).</p>
                  ) : null}
                  <button
                    type="button"
                    className="button-primary h-7 px-3 text-xs"
                    disabled={!info.phoneUrl || !info.serveConfigured}
                    onClick={() => void copyText(info.phoneUrl || "").then((ok) => ok && setCopied("link"))}
                    title={info.phoneUrl ? "Copy the private Tailscale HTTPS link" : "Phone link is not ready"}
                  >
                    {copied === "link" ? "Copied phone link" : "Copy phone link"}
                  </button>
                  <p className="text-[10px] leading-snug text-muted">
                    This link only works while Tailscale is installed, connected, and signed in to the
                    same account on both this PC and your phone. Copy it to your phone and open it.
                    Your local IP address is never shown or copied.
                  </p>
                </>
              ) : null}
              {info.state === "error" ? <p className="text-error">Tailscale status could not be determined.</p> : null}
              <button type="button" className="justify-self-start text-[10px] text-accent underline underline-offset-2" onClick={() => void load()}>
                Refresh status
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
