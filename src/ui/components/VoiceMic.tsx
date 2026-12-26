/* Composer microphone/voice controls: recording, transcription, wake/voice session state and send integration. */
import { useEffect, useRef, useState } from "react";
import { VoiceSpeechFilter } from "../lib/tts";
import { useAppStore } from "../store";
import { MicIcon } from "./icons";

const VOICE_PAUSE_MS = 3_000;
const NO_SPEECH_MS = 9_000;
const MAX_RECORD_MS = 60_000;
const RMS_THRESHOLD = 0.012;

const VOICE_PRESET =
  "[VOICE MODE: This conversation is spoken aloud. Do not think step by step; answer directly. Never repeat a sentence you already said. " +
  "Prefer concise spoken answers when natural, but finish your complete thought ? give a longer answer when asked for an idea, explanation, or opinion. " +
  "For simple replies or direct questions, answer immediately with no preamble and no 'working on it' line. When a request needs tools or is a longer task, begin with one short natural spoken sentence telling the user what you are about to do before any tool call. " +
  "Use web search/fetch or other tools ONLY when the request actually needs current facts, a lookup, or an action. " +
  "For opinions, explanations, ideas, or questions about your own behavior, answer directly without searching. " +
  "When you do use sources, include their URLs as markdown links. " +
  "If the task will take a while (like deep research), mention a rough time estimate such as about ten minutes and that you will keep working even if voice mode is stopped. " +
  "Add brief natural progress notes when useful, then give the final result.]";

type VoiceUiMode = "off" | "listening" | "transcribing";

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result ?? "");
      resolve(value.includes(",") ? value.slice(value.indexOf(",") + 1) : value);
    };
    reader.onerror = () => reject(reader.error ?? new Error("could not read recording"));
    reader.readAsDataURL(blob);
  });
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

/**
 * Desktop microphone button: click to talk in a continuous voice loop.
 * White pulse = listening, yellow pulse = transcribing/working, grey = off.
 * Timing mirrors the mobile portal: 3s silence ends the phrase, then Whisper
 * transcribes it, the message goes into the active chat, and the agent's reply
 * is spoken with code blocks/tables/markdown stripped.
 */
export function VoiceMic({ disabled }: { disabled: boolean }) {
  const [uiMode, setUiMode] = useState<VoiceUiMode>("off");
  const uiModeRef = useRef<VoiceUiMode>("off");
  const activeRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const silenceTimerRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const recordingRef = useRef(false);
  const discardRef = useRef(false);
  const spokeAtRef = useRef(0);
  const segmentStartedAtRef = useRef(0);
  const awaitingRef = useRef(false);
  const trackedConvRef = useRef<string | null>(null);
  const baselineKeysRef = useRef<Set<string>>(new Set());
  const filtersRef = useRef<Map<string, { filter: VoiceSpeechFilter; len: number }>>(new Map());
  const speechQueueRef = useRef<Promise<void>>(Promise.resolve());
  const ttsPendingRef = useRef(0);
  const sawRunningRef = useRef(false);
  const turnFinishedRef = useRef(false);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const setMode = (next: VoiceUiMode) => {
    uiModeRef.current = next;
    setUiMode(next);
  };

  const noticeError = (message: string) => {
    useAppStore.getState().setNotice(message, "error");
  };

  const ensureAudioContext = (): AudioContext => {
    if (!audioCtxRef.current) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      audioCtxRef.current = Ctor ? new Ctor() : new AudioContext();
    }
    return audioCtxRef.current;
  };

  const clearSilenceTimer = () => {
    if (silenceTimerRef.current !== null) {
      window.clearInterval(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  };

  const playAudio = async (base64: string): Promise<void> => {
    if (!base64 || !activeRef.current) return;
    try {
      const ctx = ensureAudioContext();
      if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
      const buffer = await ctx.decodeAudioData(base64ToArrayBuffer(base64));
      await new Promise<void>((resolve) => {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        sourceRef.current = source;
        source.onended = () => {
          if (sourceRef.current === source) sourceRef.current = null;
          resolve();
        };
        try {
          source.start();
        } catch {
          resolve();
        }
      });
    } catch {
      // Speech playback is best-effort; text is still in the chat.
    }
  };

  const enqueueSpeech = (text: string) => {
    const clean = String(text || "").trim();
    if (!clean || !activeRef.current) return;
    ttsPendingRef.current += 1;
    speechQueueRef.current = speechQueueRef.current
      .then(async () => {
        if (!activeRef.current) return;
        const result = await window.bridge.voiceSpeak(clean);
        if (!activeRef.current) return;
        if (result.ok && result.audioBase64) await playAudio(result.audioBase64);
      })
      .catch(() => undefined)
      .finally(() => {
        ttsPendingRef.current = Math.max(0, ttsPendingRef.current - 1);
        maybeResumeListening();
      });
  };

  const startSegment = () => {
    if (!activeRef.current || !streamRef.current || recordingRef.current) return;
    let mime = "";
    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/mp4;codecs=mp4a.40.2", "audio/ogg;codecs=opus"];
    for (const candidate of candidates) {
      if (!mime && MediaRecorder.isTypeSupported?.(candidate)) mime = candidate;
    }
    const recorder = mime ? new MediaRecorder(streamRef.current, { mimeType: mime }) : new MediaRecorder(streamRef.current);
    recorderRef.current = recorder;
    chunksRef.current = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.onstop = () => {
      void handleRecorderStop();
    };
    recorder.start();
    recordingRef.current = true;
    discardRef.current = false;
    spokeAtRef.current = 0;
    segmentStartedAtRef.current = Date.now();
    setMode("listening");

    const samples = new Uint8Array(256);
    clearSilenceTimer();
    silenceTimerRef.current = window.setInterval(() => {
      if (!recordingRef.current) return;
      const now = Date.now();
      const analyser = analyserRef.current;
      if (analyser) {
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (let index = 0; index < samples.length; index += 1) {
          const value = (samples[index] - 128) / 128;
          sum += value * value;
        }
        const rms = Math.sqrt(sum / samples.length);
        if (rms > RMS_THRESHOLD) spokeAtRef.current = now;
      }
      if (spokeAtRef.current && now - spokeAtRef.current > VOICE_PAUSE_MS) {
        stopSegment(false);
      } else if (!spokeAtRef.current && now - segmentStartedAtRef.current > NO_SPEECH_MS) {
        stopSegment(true);
      } else if (now - segmentStartedAtRef.current > MAX_RECORD_MS) {
        stopSegment(false);
      }
    }, 120);
  };

  const stopSegment = (discard: boolean) => {
    clearSilenceTimer();
    if (!recordingRef.current) return;
    recordingRef.current = false;
    discardRef.current = discard;
    try {
      recorderRef.current?.stop();
    } catch {
      // already stopped
    }
  };

  const maybeResumeListening = () => {
    if (!activeRef.current) return;
    if (awaitingRef.current || ttsPendingRef.current > 0 || recordingRef.current) return;
    if (!turnFinishedRef.current) return;
    turnFinishedRef.current = false;
    setMode("listening");
    startSegment();
  };

  const handleRecorderStop = async () => {
    if (!activeRef.current) return;
    if (discardRef.current) {
      discardRef.current = false;
      setMode("listening");
      window.setTimeout(() => {
        if (activeRef.current) startSegment();
      }, 150);
      return;
    }
    if (chunksRef.current.length === 0 || !spokeAtRef.current) {
      setMode("listening");
      window.setTimeout(() => {
        if (activeRef.current) startSegment();
      }, 200);
      return;
    }
    const type = recorderRef.current?.mimeType || "audio/webm";
    const blob = new Blob(chunksRef.current, { type });
    if (blob.size < 600) {
      setMode("listening");
      window.setTimeout(() => {
        if (activeRef.current) startSegment();
      }, 200);
      return;
    }
    setMode("transcribing");
    let base64 = "";
    try {
      base64 = await blobToBase64(blob);
    } catch {
      setMode("listening");
      startSegment();
      return;
    }
    const result = await window.bridge.voiceTranscribe(base64, type);
    if (!activeRef.current) return;
    if (!result.ok) {
      noticeError(result.error ?? "Voice transcription failed");
      stopVoice();
      return;
    }
    const spoken = String(result.text ?? "").trim();
    if (!spoken) {
      setMode("listening");
      startSegment();
      return;
    }
    await sendTranscript(spoken);
  };

  const onStoreChange = () => {
    if (!activeRef.current || !awaitingRef.current) return;
    const state = useAppStore.getState();
    if (!trackedConvRef.current) {
      if (!state.activeId) return;
      trackedConvRef.current = state.activeId;
    }
    const chat = state.chats[trackedConvRef.current];
    if (!chat) return;
    if (chat.running) sawRunningRef.current = true;
    for (const row of chat.rows) {
      if (row.kind !== "assistant") continue;
      if (baselineKeysRef.current.has(row.key)) continue;
      let entry = filtersRef.current.get(row.key);
      if (!entry) {
        entry = { filter: new VoiceSpeechFilter(), len: 0 };
        filtersRef.current.set(row.key, entry);
      }
      if (row.text.length > entry.len) {
        const delta = row.text.slice(entry.len);
        entry.len = row.text.length;
        for (const chunk of entry.filter.feed(delta)) enqueueSpeech(chunk);
      }
    }
    const finished = (sawRunningRef.current && !chat.running) || Boolean(chat.error);
    if (finished && awaitingRef.current) {
      awaitingRef.current = false;
      turnFinishedRef.current = true;
      for (const entry of filtersRef.current.values()) {
        for (const chunk of entry.filter.finish()) enqueueSpeech(chunk);
      }
      if (chat.error) noticeError(chat.error);
      maybeResumeListening();
    }
  };

  const sendTranscript = async (text: string) => {
    awaitingRef.current = true;
    trackedConvRef.current = null;
    baselineKeysRef.current = new Set();
    filtersRef.current.clear();
    sawRunningRef.current = false;
    turnFinishedRef.current = false;
    const state = useAppStore.getState();
    if (state.activeId) {
      trackedConvRef.current = state.activeId;
      baselineKeysRef.current = new Set((state.chats[state.activeId]?.rows ?? []).map((row) => row.key));
    }
    const outbound = `${text}\n\n<harness-preset>\n${VOICE_PRESET}\n</harness-preset>`;
    try {
      await useAppStore.getState().send(text, outbound);
    } catch (error) {
      awaitingRef.current = false;
      noticeError(error instanceof Error ? error.message : String(error));
      turnFinishedRef.current = true;
      if (activeRef.current) {
        setMode("listening");
        startSegment();
      }
    }
  };

  const stopVoice = () => {
    activeRef.current = false;
    awaitingRef.current = false;
    turnFinishedRef.current = false;
    clearSilenceTimer();
    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }
    if (recordingRef.current) {
      recordingRef.current = false;
      discardRef.current = true;
      try {
        recorderRef.current?.stop();
      } catch {
        // ignore
      }
    }
    if (sourceRef.current) {
      try {
        sourceRef.current.stop();
      } catch {
        // ignore
      }
      sourceRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    analyserRef.current = null;
    ttsPendingRef.current = 0;
    filtersRef.current.clear();
    setMode("off");
  };

  const startVoice = async () => {
    if (disabled || activeRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      noticeError("Voice mode is not supported in this environment.");
      return;
    }
    activeRef.current = true;
    try {
      const ctx = ensureAudioContext();
      if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!activeRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.75;
      source.connect(analyser);
      analyserRef.current = analyser;
      unsubscribeRef.current = useAppStore.subscribe(() => onStoreChange());
      startSegment();
    } catch (error) {
      activeRef.current = false;
      setMode("off");
      noticeError(`Could not start the microphone: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const toggle = () => {
    if (uiModeRef.current === "off") void startVoice();
    else stopVoice();
  };

  useEffect(() => {
    return () => {
      activeRef.current = false;
      clearSilenceTimer();
      unsubscribeRef.current?.();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      try {
        recorderRef.current?.stop();
      } catch {
        // ignore
      }
      try {
        sourceRef.current?.stop();
      } catch {
        // ignore
      }
    };
  }, []);

  const stateClass =
    uiMode === "listening"
      ? "voice-mic voice-mic--listening"
      : uiMode === "transcribing"
        ? "voice-mic voice-mic--transcribing"
        : "voice-mic";
  const title =
    uiMode === "off"
      ? "Start voice mode"
      : uiMode === "listening"
        ? "Listening ? click to stop"
        : "Transcribing / replying ? click to stop";

  return (
    <button
      type="button"
      data-tour="voice"
      aria-label="Voice mode"
      aria-pressed={uiMode !== "off"}
      title={`${title} (right-click for voice settings)`}
      onClick={toggle}
      onContextMenu={(event) => {
        event.preventDefault();
        useAppStore.getState().openSettings("voice");
      }}
      disabled={disabled}
      className={`${stateClass} flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-40`}
    >
      <MicIcon className="h-4 w-4" />
    </button>
  );
}
