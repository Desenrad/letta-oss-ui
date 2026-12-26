/* Opens the voice settings popover/dialog from the composer. */
import { useEffect, useState } from "react";
import { useAppStore } from "../store";
import { SpeakerIcon } from "./icons";

/** Small voice button beside the mic: opens Settings > Voice and shows the
 * active voice's name to its right. */
export function VoiceSettingsButton() {
  const openSettings = useAppStore((state) => state.openSettings);
  const [voice, setVoice] = useState("");
  const [backend, setBackend] = useState("");

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      window.bridge
        .getVoiceSettings()
        .then((payload) => {
          if (cancelled) return;
          setVoice(payload.voice || "");
          setBackend(payload.backend || "");
        })
        .catch(() => {
          // voice service can be offline; keep the label empty
        });
    };
    load();
    const timer = window.setInterval(load, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button
        type="button"
        onClick={() => openSettings("voice")}
        title="Change voice model and voice (Settings > Voice)"
        aria-label="Voice settings"
        className="flex h-8 shrink-0 items-center gap-1 rounded-full border border-border bg-surface-secondary px-2.5 text-[10px] text-muted transition-colors hover:text-ink-800"
      >
        <SpeakerIcon className="h-3.5 w-3.5" />
        Voice
      </button>
      <span
        className="max-w-[96px] truncate text-[10px] text-muted-light"
        title={backend ? `${backend} / ${voice}` : voice || undefined}
      >
        {voice}
      </span>
    </div>
  );
}
