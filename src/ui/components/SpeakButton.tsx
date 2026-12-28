/* Text-to-speech button for assistant messages/outputs; requests bridge speech and plays audio. */
import { useEffect, useRef, useState } from "react";
import { VoiceSpeechFilter } from "../lib/tts";
import { useAppStore } from "../store";
import { SpeakerIcon, StopIcon } from "./icons";

let stopActiveSpeech: (() => void) | null = null;

function base64ToBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

/** Speaker button under an agent message: reads the answer aloud, sanitized. */
export function SpeakButton({ text, className = "" }: { text: string; className?: string }) {
  const [active, setActive] = useState(false);
  const activeRef = useRef(false);
  const stopRef = useRef<(() => void) | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);

  const stop = () => {
    activeRef.current = false;
    stopRef.current?.();
    stopRef.current = null;
    if (stopActiveSpeech === stop) stopActiveSpeech = null;
    setActive(false);
  };

  const start = async () => {
    if (stopActiveSpeech) stopActiveSpeech();
    const filter = new VoiceSpeechFilter();
    const chunks = [...filter.feed(text), ...filter.finish()];
    if (chunks.length === 0) {
      useAppStore.getState().setNotice("Nothing to read aloud in that message.");
      return;
    }
    if (!ctxRef.current) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      ctxRef.current = Ctor ? new Ctor() : new AudioContext();
    }
    const ctx = ctxRef.current;
    if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
    activeRef.current = true;
    setActive(true);
    let source: AudioBufferSourceNode | null = null;
    stopRef.current = () => {
      try {
        source?.stop();
      } catch {
        // already stopped
      }
    };
    stopActiveSpeech = stop;
    for (const chunk of chunks) {
      if (!activeRef.current) break;
      const result = await window.bridge.voiceSpeak(chunk);
      if (!result.ok || !result.audioBase64) {
        if (!activeRef.current) break;
        useAppStore.getState().setNotice(result.error ?? "Could not read the message aloud", "error");
        break;
      }
      if (!activeRef.current) break;
      try {
        const buffer = await ctx.decodeAudioData(base64ToBuffer(result.audioBase64));
        if (!activeRef.current) break;
        await new Promise<void>((resolve) => {
          source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          source.onended = () => resolve();
          try {
            source.start();
          } catch {
            resolve();
          }
        });
      } catch {
        break;
      }
    }
    if (activeRef.current) {
      activeRef.current = false;
      stopRef.current = null;
      if (stopActiveSpeech === stop) stopActiveSpeech = null;
      setActive(false);
    }
  };

  const toggle = () => {
    if (activeRef.current) stop();
    else void start();
  };

  useEffect(() => {
    return () => {
      stopActiveSpeech = null;
      activeRef.current = false;
      stopRef.current?.();
    };
  }, []);

  return (
    <button
      type="button"
      aria-label={active ? "Stop reading this answer" : "Listen to this answer"}
      title={active ? "Stop reading" : "Listen to this answer"}
      onClick={toggle}
      className={`inline-flex items-center gap-1 rounded px-1 py-0.5 text-[10px] transition-colors ${
        active ? "text-accent animate-pulse" : "text-muted-light hover:text-ink-800"
      } ${className}`}
    >
      {active ? <StopIcon className="h-3 w-3" /> : <SpeakerIcon className="h-3 w-3" />}
    </button>
  );
}
