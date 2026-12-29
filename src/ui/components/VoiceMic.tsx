/* Composer microphone/voice controls: recording, transcription, wake/voice session state and send integration. */
import { useEffect, useRef, useState } from "react";
import { VoiceSpeechFilter } from "../lib/tts";
import { micAudioConstraints } from "../lib/microphone";
import { NEW_CHAT, selectModel, useAppStore } from "../store";
import type { ApprovalRequest } from "../types";
import { MicIcon, StopIcon } from "./icons";
import { playChime } from "../lib/chime";

const ALWAYS_LISTENING_KEY = "oss-ui.voice.alwaysListening";

function readAlwaysListening(): boolean {
  try {
    return localStorage.getItem(ALWAYS_LISTENING_KEY) === "1";
  } catch {
    return false;
  }
}

function cleanWakeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const saved = row[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + cost);
      diagonal = saved;
    }
  }
  return row[b.length]!;
}

function wakeTokenMatches(token: string, wakeWord: string): boolean {
  const t = cleanWakeToken(token);
  const w = cleanWakeToken(wakeWord);
  if (!t || !w) return false;
  if (t === w) return true;
  if (w.length >= 3) {
    const maxDistance = w.length <= 5 ? 2 : Math.max(2, Math.floor(w.length / 3));
    if (editDistance(t, w) <= maxDistance) return true;
    if (t.startsWith(w) && t.length - w.length <= 2) return true;
  }
  return false;
}

/** Extract "hey <wake>" (allowing common STT spellings) from a transcript. */
function extractWakePhrase(spokenRaw: string, wakeWord: string): { remainder: string } | null {
  const rawWords = spokenRaw.trim().split(/\s+/).filter(Boolean);
  if (rawWords.length === 0) return null;
  const cleaned = rawWords.map(cleanWakeToken);
  const prefixes = new Set(["hey", "hay", "hi", "he", "hello", "ok", "okay", "k", "a", "the"]);
  for (let index = 0; index < Math.min(cleaned.length, 5); index += 1) {
    const token = cleaned[index] ?? "";
    for (const prefix of ["hey", "hay", "ok", "okay"]) {
      if (token.startsWith(prefix) && token.length > prefix.length && wakeTokenMatches(token.slice(prefix.length), wakeWord)) {
        const before = index > 0 && cleaned[index - 1] === prefix ? rawWords.slice(0, index - 1) : rawWords.slice(0, index);
        return { remainder: [...before, ...rawWords.slice(index + 1)].join(" ").trim() };
      }
    }
    if (!wakeTokenMatches(token, wakeWord)) continue;
    const previous = index > 0 ? (cleaned[index - 1] ?? "") : "";
    if (index === 0 || prefixes.has(previous)) {
      const before = index > 0 && prefixes.has(previous) ? rawWords.slice(0, index - 1) : rawWords.slice(0, index);
      return { remainder: [...before, ...rawWords.slice(index + 1)].join(" ").trim() };
    }
  }
  return null;
}

async function voiceModelReadiness(): Promise<{ ok: boolean; reason?: string }> {
  const state = useAppStore.getState();
  const key = state.activeId ?? NEW_CHAT;
  const handle = selectModel(state, key) ?? state.settings?.lastModel ?? "";
  if (!handle) {
    return { ok: false, reason: "No model is selected. Load a model in the Cookbook before using voice." };
  }
  const localPrefixes = new Set(["llama.cpp", "llama-cpp", "ollama", "lmstudio", "openai-compatible"]);
  const slash = handle.indexOf("/");
  const prefix = slash >= 0 ? handle.slice(0, slash) : "";
  const isLocal = slash >= 0 && localPrefixes.has(prefix);
  if (!isLocal) {
    const listed = state.models.some((option) => option.handle === handle);
    if (!listed) {
      return {
        ok: false,
        reason: "The selected API model is not available. Check Settings > Providers before using voice.",
      };
    }
    return { ok: true };
  }
  if (prefix === "openai-compatible") {
    const status = await window.bridge.getStrataStatus().catch(() => null);
    if (!status?.running) {
      return {
        ok: false,
        reason: "The selected Strata model is not loaded. Load it in the Cookbook before using voice.",
      };
    }
    return { ok: true };
  }
  const loaded = await window.bridge.getLoadedModels().catch(() => null);
  const wanted = handle.slice(slash + 1);
  const wantedBare = wanted.replace(/\.gguf$/i, "");
  const found = (loaded?.models ?? []).some((model) => {
    const name = String(model.name ?? "");
    return name === wanted || name === wantedBare || name.replace(/\.gguf$/i, "") === wantedBare;
  });
  if (!found) {
    return {
      ok: false,
      reason: "The selected local model is not loaded. Load it in the Cookbook before using voice.",
    };
  }
  return { ok: true };
}

function MicStatusHint({ text }: { text: string }) {
  return (
    <>
      <span className="load-hint-glow pointer-events-none absolute left-1/2 top-[calc(100%+21px)] z-40 -translate-x-1/2 whitespace-nowrap rounded-full border border-accent/40 bg-surface px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-accent">
        {text}
      </span>
      <svg
        className="pointer-events-none absolute left-1/2 top-[calc(100%+2px)] z-40 h-4 w-2 -translate-x-1/2 overflow-visible text-accent"
        viewBox="0 0 8 16"
        aria-hidden="true"
      >
        <path d="M4 16 C4 11 4 6 4 1" fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="1" strokeLinecap="round" />
        <circle r="1.4" fill="currentColor" opacity="0">
          <animateMotion dur="1.5s" begin="0s" repeatCount="indefinite" path="M4 16 C4 11 4 6 4 1" />
          <animate attributeName="opacity" dur="1.5s" begin="0s" repeatCount="indefinite" values="0;1;1;0" keyTimes="0;0.16;0.78;1" calcMode="spline" keySplines="0.3 0 0.7 1;0.3 0 0.7 1;0.3 0 0.7 1" />
        </circle>
        <circle r="1.1" fill="currentColor" opacity="0">
          <animateMotion dur="1.5s" begin="-0.75s" repeatCount="indefinite" path="M4 16 C4 11 4 6 4 1" />
          <animate attributeName="opacity" dur="1.5s" begin="-0.75s" repeatCount="indefinite" values="0;1;1;0" keyTimes="0;0.16;0.78;1" calcMode="spline" keySplines="0.3 0 0.7 1;0.3 0 0.7 1;0.3 0 0.7 1" />
        </circle>
      </svg>
    </>
  );
}

// Temporary wake-word bypass: keep the wake-word implementation, but pass every
// utterance through without requiring "Hey <name>". Set to true to restore gating.
const WAKE_WORD_ENABLED = false;
const VOICE_PAUSE_MS = 3_000;
const NO_SPEECH_MS = 9_000;
const MAX_RECORD_MS = 60_000;
const RMS_THRESHOLD = 0.012;

const VOICE_PRESET =
  "[VOICE MODE: This conversation is spoken aloud. Do not think step by step; answer directly. Never repeat a sentence you already said. " +
  "Prefer concise spoken answers when natural, but finish your complete thought; give a longer answer when asked for an idea, explanation, or opinion. " +
  "For simple replies or direct questions, answer immediately with no preamble and no 'working on it' line. When a request needs tools or is a longer task, begin with one short natural spoken sentence telling the user what you are about to do before any tool call. " +
  "Use web search/fetch or other tools ONLY when the request actually needs current facts, a lookup, or an action. " +
  "For opinions, explanations, ideas, or questions about your own behavior, answer directly without searching. " +
  "When you do use sources, include their URLs as markdown links. " +
  "If the task will take a while (like deep research), mention a rough time estimate such as about ten minutes and that you will keep working even if voice mode is stopped. " +
  "Add brief natural progress notes when useful, then give the final result. " +
  "Voice input is automatic speech recognition and may contain fragments, background speech, or misheard words; treat transcripts as noisy evidence, not automatic commands. " +
  "If a request is ambiguous, changes a plan or file, is destructive or expensive, or you are unsure what the user intends, briefly say what you heard and ask for confirmation before acting. " +
  "For a confirmation, use AskUserQuestion with one short question and 2-4 clear options (for example Yes, No, Let me explain); if that tool is unavailable, ask a short plain question and wait. Keep confirmations rare and only when accuracy matters. " +
  "Never treat silence, noise, or an unclear reply as yes. After confirmation, restate the understood request in one sentence and proceed.]";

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

type VoiceQuestion = {
  question: string;
  header?: string;
  options?: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
};

function questionListFromRequest(request: ApprovalRequest): VoiceQuestion[] {
  if (request.toolName !== "AskUserQuestion") return [];
  const raw = (request.input as { questions?: unknown }).questions;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is VoiceQuestion => Boolean(item && typeof item === "object" && typeof (item as VoiceQuestion).question === "string"))
    .map((item) => ({
      question: String(item.question),
      header: item.header ? String(item.header) : undefined,
      multiSelect: Boolean(item.multiSelect),
      options: Array.isArray(item.options)
        ? item.options
            .filter((option): option is { label: string; description?: string } =>
              Boolean(option && typeof option === "object" && typeof (option as { label?: unknown }).label === "string"),
            )
            .map((option) => ({ label: String(option.label), description: option.description ? String(option.description) : undefined }))
        : [],
    }));
}

function normalizeSpeech(value: string): string {
  return String(value || "").toLowerCase().replace(/[^a-z0-9\s']/g, " ").replace(/\s+/g, " ").trim();
}

function speechTokens(value: string): string[] {
  return normalizeSpeech(value).split(" ").filter(Boolean);
}

function optionMatchesSpeech(label: string, spoken: string): boolean {
  const spokenNorm = normalizeSpeech(spoken);
  const labelNorm = normalizeSpeech(label);
  if (!spokenNorm || !labelNorm) return false;
  if (spokenNorm === labelNorm || spokenNorm.includes(labelNorm) || labelNorm.includes(spokenNorm)) return true;
  const labelWords = speechTokens(label).filter((word) => word.length > 2);
  const spokenWords = new Set(speechTokens(spoken));
  if (labelWords.length > 0 && labelWords.every((word) => spokenWords.has(word))) return true;
  const yesOption = /\b(?:yes|yeah|yep|yup|correct|confirm|do it|go ahead|sure|ok|okay|allow|proceed|accept|continue|delete|remove)\b/i.test(labelNorm);
  const noOption = /\b(?:no|nope|nah|cancel|deny|skip|stop|never|reject|keep|don't|do not)\b/i.test(labelNorm);
  if (yesOption && /\b(?:yes|yeah|yep|yup|correct|confirm|confirmed|do it|go ahead|sure|ok|okay|allow|proceed|accept|continue)\b/i.test(spokenNorm)) return true;
  if (noOption && /\b(?:no|nope|nah|cancel|deny|skip|stop|never|reject|don't|do not|keep)\b/i.test(spokenNorm)) return true;
  return false;
}

function voiceQuestionAnswers(questions: VoiceQuestion[], spokenRaw: string): Record<string, string> | null {
  const spoken = String(spokenRaw || "").trim();
  const normalized = normalizeSpeech(spoken);
  if (!spoken || !normalized) return null;
  if (/^(?:uh|um|hmm|hm|ah|oh|okay|ok)$/.test(normalized)) return null;
  if (!questions.length) return null;
  if (questions.length > 1) {
    const answers: Record<string, string> = {};
    for (const question of questions) {
      const match = (question.options ?? []).find((option) => optionMatchesSpeech(option.label, spoken));
      if (!match) return null;
      answers[question.question] = match.label;
    }
    return answers;
  }
  const question = questions[0]!;
  const options = question.options ?? [];
  const matched = options.find((option) => optionMatchesSpeech(option.label, spoken));
  if (matched) return { [question.question]: matched.label };
  if (question.multiSelect) {
    const picked = options.filter((option) => optionMatchesSpeech(option.label, spoken)).map((option) => option.label);
    if (picked.length) return { [question.question]: picked.join(", ") };
  }
  if (spoken.length >= 2 && speechTokens(spoken).length >= 1) {
    return { [question.question]: spoken.slice(0, 240) };
  }
  return null;
}

function questionSpeechText(questions: VoiceQuestion[]): string {
  return questions
    .map((question) => {
      const labels = (question.options ?? []).map((option) => option.label);
      return labels.length ? `${question.question}. Choices: ${labels.join(", ")}.` : question.question;
    })
    .join(" ");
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
  const [alwaysListening, setAlwaysListening] = useState(readAlwaysListening);
  const [wakePrompt, setWakePrompt] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuHelp, setMenuHelp] = useState(false);
  const [holdHint, setHoldHint] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [hoverInfo, setHoverInfo] = useState(false);
  const [micSpeech, setMicSpeech] = useState(false);
  const uiModeRef = useRef<VoiceUiMode>("off");
  const activeRef = useRef(false);
  const alwaysListeningRef = useRef(alwaysListening);
  const wakeWordRef = useRef("Agent");
  const wakePromptRef = useRef(false);
  const lastVoiceAtRef = useRef(Date.now());
  const awakeUntilRef = useRef(0);
  const holdModeRef = useRef(false);
  const holdReleasedRef = useRef(false);
  const holdTimerRef = useRef<number | null>(null);
  const holdingRef = useRef(false);
  const suppressClickRef = useRef(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const speechEpochRef = useRef(0);
  const hoverTimerRef = useRef<number | null>(null);
  const micSpeechRef = useRef(false);
  const speechHoldUntilRef = useRef(0);
  const timingRef = useRef({
    pauseMs: VOICE_PAUSE_MS,
    noSpeechMs: NO_SPEECH_MS,
    maxRecordMs: MAX_RECORD_MS,
    followupMs: 15_000,
    rmsThreshold: RMS_THRESHOLD,
  });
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
  const holdResponseOnlyRef = useRef(false);
  const sawRunningRef = useRef(false);
  const turnFinishedRef = useRef(false);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const questionRequestRef = useRef<ApprovalRequest | null>(null);
  const seenQuestionIdRef = useRef("");
  const [questionHint, setQuestionHint] = useState(false);

  const agentName = useAppStore((state) => state.agents.find((item) => item.id === state.agentId)?.name?.trim() || "Agent");
  const storedWake = useAppStore((state) => state.settings?.voiceWakeName?.trim() || agentName);
  const wakeWord = storedWake.replace(/^(?:hey|hay)\s+/i, "").split(/\s+/)[0] || storedWake || "Agent";
  const turnRunning = useAppStore((state) => (state.activeId ? Boolean(state.chats[state.activeId]?.running) : false));
  const activeQuestionRequest = useAppStore((state) => {
    const approvals = state.activeId ? state.chats[state.activeId]?.approvals ?? [] : [];
    return approvals.find((item) => item.toolName === "AskUserQuestion") ?? null;
  });
  const voiceActive = uiMode !== "off";
  const voicePauseMs = useAppStore((state) => state.settings?.voicePauseMs ?? VOICE_PAUSE_MS);
  const voiceNoSpeechMs = useAppStore((state) => state.settings?.voiceNoSpeechMs ?? NO_SPEECH_MS);
  const voiceMaxRecordMs = useAppStore((state) => state.settings?.voiceMaxRecordMs ?? MAX_RECORD_MS);
  const voiceFollowupMs = useAppStore((state) => state.settings?.voiceFollowupMs ?? 15_000);
  const voiceRmsThreshold = useAppStore((state) => state.settings?.voiceRmsThreshold ?? RMS_THRESHOLD);
  useEffect(() => {
    timingRef.current = {
      pauseMs: voicePauseMs,
      noSpeechMs: voiceNoSpeechMs,
      maxRecordMs: voiceMaxRecordMs,
      followupMs: voiceFollowupMs,
      rmsThreshold: voiceRmsThreshold,
    };
  }, [voicePauseMs, voiceNoSpeechMs, voiceMaxRecordMs, voiceFollowupMs, voiceRmsThreshold]);
  useEffect(() => {
    alwaysListeningRef.current = alwaysListening;
  }, [alwaysListening]);
  useEffect(() => {
    wakeWordRef.current = wakeWord;
  }, [wakeWord]);
  useEffect(() => {
    if (!WAKE_WORD_ENABLED || !voiceActive || alwaysListening) {
      wakePromptRef.current = false;
      setWakePrompt(false);
      return;
    }
    lastVoiceAtRef.current = Date.now();
    wakePromptRef.current = false;
    setWakePrompt(false);
    const timer = window.setInterval(() => {
      if (!activeRef.current || alwaysListeningRef.current) return;
      const next = Date.now() - lastVoiceAtRef.current > 5000;
      if (next !== wakePromptRef.current) {
        wakePromptRef.current = next;
        setWakePrompt(next);
      }
    }, 400);
    return () => window.clearInterval(timer);
  }, [voiceActive, alwaysListening]);
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return;
      setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);
  const markVoiceActivity = () => {
    lastVoiceAtRef.current = Date.now();
    if (wakePromptRef.current) {
      wakePromptRef.current = false;
      setWakePrompt(false);
    }
  };
  const persistAlwaysListening = (on: boolean) => {
    alwaysListeningRef.current = on;
    setAlwaysListening(on);
    try {
      if (on) localStorage.setItem(ALWAYS_LISTENING_KEY, "1");
      else localStorage.removeItem(ALWAYS_LISTENING_KEY);
    } catch {
      // storage unavailable; mode still applies this session
    }
    if (on && uiModeRef.current === "off") void startVoice();
  };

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
    const epoch = speechEpochRef.current;
    try {
      const ctx = ensureAudioContext();
      if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
      const buffer = await ctx.decodeAudioData(base64ToArrayBuffer(base64));
      if (epoch !== speechEpochRef.current || !activeRef.current) return;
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
    const epoch = speechEpochRef.current;
    ttsPendingRef.current += 1;
    setSpeaking(true);
    speechQueueRef.current = speechQueueRef.current
      .then(async () => {
        if (!activeRef.current || epoch !== speechEpochRef.current) return;
        const result = await window.bridge.voiceSpeak(clean);
        if (!activeRef.current || epoch !== speechEpochRef.current) return;
        if (result.ok && result.audioBase64) await playAudio(result.audioBase64);
      })
      .catch(() => undefined)
      .finally(() => {
        ttsPendingRef.current = Math.max(0, ttsPendingRef.current - 1);
        if (ttsPendingRef.current === 0) {
          if (activeRef.current) {
            setSpeaking(false);
            if (!holdResponseOnlyRef.current) void playChime("notify").catch(() => undefined);
          }
          maybeResumeListening();
        }
      });
  };

  useEffect(() => {
    if (!activeQuestionRequest) {
      questionRequestRef.current = null;
      seenQuestionIdRef.current = "";
      setQuestionHint(false);
      return;
    }
    questionRequestRef.current = activeQuestionRequest;
    if (seenQuestionIdRef.current === activeQuestionRequest.requestId) return;
    seenQuestionIdRef.current = activeQuestionRequest.requestId;
    const questions = questionListFromRequest(activeQuestionRequest);
    if (!questions.length || !activeRef.current) return;
    setQuestionHint(true);
    enqueueSpeech(questionSpeechText(questions) + " Please answer yes, no, or one of the choices.");
    setMode("listening");
  }, [activeQuestionRequest?.requestId]);

  const restartListening = (delay = 150) => {
    window.setTimeout(() => {
      if (activeRef.current && !recordingRef.current) startSegment();
    }, delay);
  };

  const interruptTurn = () => {
    speechEpochRef.current += 1;
    if (sourceRef.current) {
      try {
        sourceRef.current.stop();
      } catch {
        // already stopped
      }
      sourceRef.current = null;
    }
    ttsPendingRef.current = 0;
    speechQueueRef.current = Promise.resolve();
    filtersRef.current.clear();
    awaitingRef.current = false;
    turnFinishedRef.current = true;
    setSpeaking(false);
    useAppStore.getState().stop();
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
        const timing = timingRef.current;
        if (rms > timing.rmsThreshold) {
          spokeAtRef.current = now;
          markVoiceActivity();
          speechHoldUntilRef.current = now + 450;
          if (!micSpeechRef.current) {
            micSpeechRef.current = true;
            setMicSpeech(true);
          }
        } else if (micSpeechRef.current && now > speechHoldUntilRef.current) {
          micSpeechRef.current = false;
          setMicSpeech(false);
        }
      }
      const timing = timingRef.current;
      if (spokeAtRef.current && now - spokeAtRef.current > timing.pauseMs) {
        stopSegment(false);
      } else if (!spokeAtRef.current && now - segmentStartedAtRef.current > timing.noSpeechMs) {
        stopSegment(true);
      } else if (now - segmentStartedAtRef.current > timing.maxRecordMs) {
        stopSegment(false);
      }
    }, 120);
  };

  const stopSegment = (discard: boolean) => {
    if (micSpeechRef.current) {
      micSpeechRef.current = false;
      setMicSpeech(false);
    }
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
    if (holdResponseOnlyRef.current) {
      if (ttsPendingRef.current === 0 && !awaitingRef.current) {
        holdResponseOnlyRef.current = false;
        stopVoice();
      }
      return;
    }
    // Do not open the mic while TTS is queued/playing or an audio source is active.
    if (
      !activeRef.current ||
      recordingRef.current ||
      ttsPendingRef.current > 0 ||
      sourceRef.current ||
      awaitingRef.current
    ) return;
    turnFinishedRef.current = false;
    setMode("listening");
    startSegment();
  };

  const resumeAfterSegment = (delay = 150) => {
    if (holdModeRef.current) {
      stopVoice();
      return;
    }
    setMode("listening");
    restartListening(delay);
  };

  const handleRecorderStop = async () => {
    if (!activeRef.current) return;
    if (discardRef.current) {
      discardRef.current = false;
      resumeAfterSegment(150);
      return;
    }
    if (chunksRef.current.length === 0 || !spokeAtRef.current) {
      resumeAfterSegment(200);
      return;
    }
    const type = recorderRef.current?.mimeType || "audio/webm";
    const blob = new Blob(chunksRef.current, { type });
    if (blob.size < 600) {
      resumeAfterSegment(200);
      return;
    }
    setMode("transcribing");
    let base64: string;
    try {
      base64 = await blobToBase64(blob);
    } catch {
      if (activeRef.current) resumeAfterSegment(150);
      return;
    }
    let result: Awaited<ReturnType<typeof window.bridge.voiceTranscribe>>;
    try {
      result = await window.bridge.voiceTranscribe(base64, type);
    } catch (failure) {
      result = { ok: false, error: failure instanceof Error ? failure.message : String(failure) } as Awaited<
        ReturnType<typeof window.bridge.voiceTranscribe>
      >;
    }
    if (!activeRef.current) return;
    if (!result.ok) {
      noticeError(result.error ?? "Voice transcription failed");
      stopVoice();
      return;
    }
    const spokenRaw = String(result.text ?? "").trim();
    if (!spokenRaw) {
      resumeAfterSegment(150);
      return;
    }
    markVoiceActivity();
    const normalized = spokenRaw
      .toLowerCase()
      .replace(/[^a-z0-9\s']/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const state = useAppStore.getState();
    const chatRunning = Boolean(state.activeId && state.chats[state.activeId]?.running);
    const turnInProgress =
      chatRunning || awaitingRef.current || ttsPendingRef.current > 0 || Boolean(sourceRef.current);

    // Voice interruption: "stop" ends the current turn and silences speech.
    if (/^(?:stop|stop it|stop talking|please stop|shut up)$/.test(normalized)) {
      if (turnInProgress) interruptTurn();
      setMode("listening");
      restartListening(180);
      return;
    }

    const pendingQuestion = questionRequestRef.current;
    if (pendingQuestion) {
      const questions = questionListFromRequest(pendingQuestion);
      const answers = voiceQuestionAnswers(questions, spokenRaw);
      if (!answers) {
        enqueueSpeech("I did not catch an answer. Please say yes, no, or one of the choices.");
        setMode("listening");
        restartListening(180);
        return;
      }
      useAppStore.getState().respondApproval(pendingQuestion.requestId, {
        behavior: "allow",
        updatedInput: { ...pendingQuestion.input, answers },
      });
      questionRequestRef.current = null;
      seenQuestionIdRef.current = "";
      setQuestionHint(false);
      setMode("listening");
      restartListening(150);
      return;
    }

    if (holdModeRef.current) {
      const ready = await voiceModelReadiness();
      if (!ready.ok) {
        noticeError(ready.reason ?? "No model is loaded. Load a model in the Cookbook before using voice.");
        holdModeRef.current = false;
        setHoldHint(false);
        stopVoice();
        return;
      }
      holdModeRef.current = false;
      setHoldHint(false);
      holdResponseOnlyRef.current = true;
      setMode("transcribing");
      // Stop capturing the mic now, but keep the voice session alive so the
      // agent's reply is still spoken through TTS; then shut down cleanly.
      clearSilenceTimer();
      for (const track of streamRef.current?.getTracks() ?? []) track.stop();
      streamRef.current = null;
      analyserRef.current = null;
      await sendTranscript(spokenRaw, { hold: true });
      if (!activeRef.current) return;
      if (!awaitingRef.current) {
        holdResponseOnlyRef.current = false;
        stopVoice();
      }
      return;
    }

    let toSend = spokenRaw;
    if (!alwaysListeningRef.current) {
      // Normal mode: while a turn is in progress only "stop" is accepted.
      if (turnInProgress) {
        setMode("listening");
        restartListening(160);
        return;
      }
      // Wake-word gate: "Hey <wake word> ..." (fuzzy against common STT spellings).
      // Bypassed while WAKE_WORD_ENABLED is false: every transcript goes through verbatim.
      const wake = WAKE_WORD_ENABLED ? extractWakePhrase(spokenRaw, wakeWordRef.current) : null;
      const awakeRecently = WAKE_WORD_ENABLED && Date.now() < awakeUntilRef.current;
      if (wake) {
        toSend = wake.remainder;
        if (!toSend) {
          awakeUntilRef.current = Date.now() + timingRef.current.followupMs;
          if (!holdModeRef.current) void playChime("notify").catch(() => undefined);
          setMode("listening");
          restartListening(150);
          return;
        }
        awakeUntilRef.current = 0;
      } else if (awakeRecently) {
        awakeUntilRef.current = 0;
      } else if (WAKE_WORD_ENABLED) {
        setMode("listening");
        restartListening(150);
        return;
      }
      const ready = await voiceModelReadiness();
      if (!ready.ok) {
        noticeError(ready.reason ?? "No model is loaded. Load a model in the Cookbook before using voice.");
        stopVoice();
        return;
      }
      await sendTranscript(toSend);
      setMode("listening");
      restartListening(180);
      return;
    }

    // Always listening: send immediately; if a turn is already running, the
    // store queues this as a mid-turn steer and we keep recording.
    const ready = await voiceModelReadiness();
    if (!ready.ok) {
      noticeError(ready.reason ?? "No model is loaded. Load a model in the Cookbook before using voice.");
      stopVoice();
      return;
    }
    void sendTranscript(toSend, { midTurn: turnInProgress });
    setMode("listening");
    restartListening(180);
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

  const sendTranscript = async (
    text: string,
    options?: { midTurn?: boolean; hold?: boolean },
  ) => {
    const state = useAppStore.getState();
    const alreadyAwaiting = awaitingRef.current;
    awaitingRef.current = true;
    trackedConvRef.current = state.activeId ?? null;
    if (!alreadyAwaiting) {
      baselineKeysRef.current = new Set((state.activeId ? (state.chats[state.activeId]?.rows ?? []) : []).map((row) => row.key));
      filtersRef.current.clear();
      sawRunningRef.current = false;
      turnFinishedRef.current = false;
    }
    const outbound = `${text}\n\n<harness-preset>\n${VOICE_PRESET}\n</harness-preset>`;
    if (options?.midTurn) {
      void useAppStore
        .getState()
        .send(text, outbound)
        .catch((error) => {
          awaitingRef.current = false;
          noticeError(error instanceof Error ? error.message : String(error));
        });
      return;
    }
    try {
      await useAppStore.getState().send(text, outbound);
    } catch (error) {
      awaitingRef.current = false;
      noticeError(error instanceof Error ? error.message : String(error));
      turnFinishedRef.current = true;
      if (activeRef.current && !options?.hold) {
        setMode("listening");
        restartListening(180);
      }
      if (holdResponseOnlyRef.current) {
        holdResponseOnlyRef.current = false;
        stopVoice();
      }
    }
  };

  const releaseAudio = () => {
    speechEpochRef.current += 1;
    if (sourceRef.current) {
      try {
        sourceRef.current.stop();
      } catch {
        // already stopped
      }
      sourceRef.current = null;
    }
    ttsPendingRef.current = 0;
    speechQueueRef.current = Promise.resolve();
    setSpeaking(false);
  };
  const stopSpeakingOnly = () => {
    releaseAudio();
    filtersRef.current.clear();
    if (holdResponseOnlyRef.current) {
      holdResponseOnlyRef.current = false;
      stopVoice();
      return;
    }
    maybeResumeListening();
  };

  const stopVoice = () => {
    if (alwaysListeningRef.current) persistAlwaysListening(false);
    activeRef.current = false;
    awaitingRef.current = false;
    turnFinishedRef.current = false;
    holdModeRef.current = false;
    holdReleasedRef.current = false;
    holdResponseOnlyRef.current = false;
    holdingRef.current = false;
    setHoldHint(false);
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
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
    releaseAudio();
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    analyserRef.current = null;
    filtersRef.current.clear();
    wakePromptRef.current = false;
    setWakePrompt(false);
    micSpeechRef.current = false;
    setMicSpeech(false);
    setMode("off");
  };

  const startVoice = async (options?: { hold?: boolean }) => {
    if (disabled || activeRef.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      noticeError("Voice mode is not supported in this environment.");
      return;
    }
    const ready = await voiceModelReadiness();
    if (!ready.ok) {
      noticeError(ready.reason ?? "No model is loaded. Load a model in the Cookbook before using voice.");
      if (alwaysListeningRef.current) persistAlwaysListening(false);
      holdModeRef.current = false;
      setHoldHint(false);
      return;
    }
    holdModeRef.current = Boolean(options?.hold);
    holdReleasedRef.current = false;
    holdResponseOnlyRef.current = false;
    micSpeechRef.current = false;
    setMicSpeech(false);
    activeRef.current = true;
    lastVoiceAtRef.current = Date.now();
    awakeUntilRef.current = 0;
    wakePromptRef.current = false;
    setWakePrompt(false);
    try {
      const ctx = ensureAudioContext();
      if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: micAudioConstraints() });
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
      if (!holdModeRef.current) void playChime("notify").catch(() => undefined);
      if (holdModeRef.current && holdReleasedRef.current) {
        holdReleasedRef.current = false;
        stopSegment(false);
      }
    } catch (error) {
      activeRef.current = false;
      holdModeRef.current = false;
      if (alwaysListeningRef.current) persistAlwaysListening(false);
      setMode("off");
      noticeError(`Could not start the microphone: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const toggle = () => {
    if (speaking) {
      stopSpeakingOnly();
      return;
    }
    if (uiModeRef.current === "off") {
      void startVoice();
      return;
    }
    if (alwaysListeningRef.current) persistAlwaysListening(false);
    stopVoice();
  };

  const openVoiceMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    hideHoverInfo();
    setMenuHelp(false);
    setMenuOpen(true);
  };

  const onMicPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || event.button !== 0) return;
    suppressClickRef.current = false;
    if (uiModeRef.current !== "off") return;
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      holdingRef.current = true;
      setHoldHint(true);
      void startVoice({ hold: true });
    }, 220);
  };

  const finishHoldPress = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (!holdingRef.current) return;
    holdingRef.current = false;
    suppressClickRef.current = true;
    setHoldHint(false);
    if (recordingRef.current) stopSegment(false);
    else holdReleasedRef.current = true;
  };

  useEffect(() => {
    return () => {
      activeRef.current = false;
      if (holdTimerRef.current !== null) window.clearTimeout(holdTimerRef.current);
      if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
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

  const showHoverInfo = () => {
    if (disabled || menuOpen) return;
    if (hoverTimerRef.current !== null) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      setHoverInfo(true);
    }, 220);
  };
  const hideHoverInfo = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverInfo(false);
  };
  const workingRing = voiceActive && (uiMode === "transcribing" || turnRunning || speaking);
  const stateClass =
    uiMode === "off"
      ? "voice-mic"
      : workingRing
        ? "voice-mic voice-mic--transcribing"
        : `voice-mic voice-mic--listening${micSpeech ? " voice-mic--speech" : ""}`;
  const title =
    uiMode === "off"
      ? "Start voice mode"
      : workingRing
        ? "Agent is thinking / responding - mic is on. Click to stop."
        : WAKE_WORD_ENABLED
          ? "Listening - say hey " + wakeWord + ". Click to stop."
          : "Listening - speak now. Click to stop.";
  const hintText = !voiceActive || speaking || holdResponseOnlyRef.current
    ? null
    : questionHint
      ? "Answer the question - say yes / no / a choice, or use the buttons."
      : holdHint || holdModeRef.current
      ? "Listening..."
      : alwaysListening || !WAKE_WORD_ENABLED
        ? "Listening - speak now"
        : wakePrompt
          ? `Say hey ${wakeWord}`
          : "Waiting for wake word";
  const info = !voiceActive
    ? {
        title: "Microphone",
        rows: [
          ["Click", WAKE_WORD_ENABLED ? "Turn the mic on and wait for the wake word" : "Turn the mic on and speak"],
          ["Hold", "Push-to-talk while held; release to send"],
          ["Right-click", "Voice controls, Always listening and settings"],
        ] as Array<[string, string]>,
        note: WAKE_WORD_ENABLED
          ? `Wake word: "Hey ${wakeWord}". After 5 seconds of quiet, the mic reminds you.`
          : "Wake word is bypassed for now; everything you say is sent.",
      }
    : speaking
      ? {
          title: "Speaking reply",
          rows: [["Click stop icon", "Silence speech and clear the queued audio"]] as Array<[string, string]>,
          note: "The mic stays on unless this reply came from push-to-talk.",
        }
      : holdHint || holdModeRef.current
        ? {
            title: "Push-to-talk",
            rows: [
              ["Keep holding", "Recording while you hold the mic"],
              ["Release", "Send and hear the reply"],
            ] as Array<[string, string]>,
            note: "The mic turns off after the reply finishes.",
          }
        : alwaysListening
          ? {
              title: "Always listening",
              rows: [
                ["Speak", "No wake word needed"],
                ['Say "stop"', "End the current turn"],
                ["Click mic", "Stop Always listening"],
              ] as Array<[string, string]>,
              note: "Speech during a reply is sent mid-turn.",
            }
          : {
              title: "Listening",
              rows: [
                [
                  WAKE_WORD_ENABLED ? "Say" : "Speak",
                  WAKE_WORD_ENABLED ? `"Hey ${wakeWord}", then speak` : "Everything you say is sent",
                ],
                ["Click", "Turn the mic off"],
                ["Right-click", "Voice controls"],
              ] as Array<[string, string]>,
              note: WAKE_WORD_ENABLED
                ? "Turn on Always listening to speak without the wake word."
                : "Wake word is bypassed for now; no wake phrase needed.",
            };

  return (
    <span className="relative inline-flex shrink-0">
      <button
        type="button"
        data-tour="voice"
        aria-label={`${title} Right-click for voice controls.`}
        aria-pressed={voiceActive}
        onPointerEnter={showHoverInfo}
        onPointerDown={(event) => {
          hideHoverInfo();
          onMicPointerDown(event);
        }}
        onPointerUp={finishHoldPress}
        onPointerCancel={finishHoldPress}
        onPointerLeave={() => {
          hideHoverInfo();
          if (holdingRef.current) finishHoldPress();
          else if (holdTimerRef.current !== null) {
            window.clearTimeout(holdTimerRef.current);
            holdTimerRef.current = null;
          }
        }}
        onClick={() => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          toggle();
        }}
        onContextMenu={openVoiceMenu}
        disabled={disabled}
        className={`${stateClass} relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-40`}
      >
        <span aria-hidden="true" className="voice-mic-dots">
          {Array.from({ length: 16 }, (_, index) => (
            <span key={index} style={{ transform: `rotate(${index * 22.5}deg) translateY(-17px)` }} />
          ))}
        </span>
        {speaking ? <StopIcon className="h-3.5 w-3.5" /> : <MicIcon className="h-4 w-4" />}
      </button>
      {hintText ? <MicStatusHint text={hintText} /> : null}
      {hoverInfo && !menuOpen ? (
        <div
          role="tooltip"
          className="pointer-events-none absolute bottom-[calc(100%+10px)] right-0 z-[160] w-[min(88vw,330px)] rounded-2xl border border-border bg-surface p-4 text-left shadow-2xl"
        >
          <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-accent">Voice mode</span>
          <h2 className="mt-1 text-base font-semibold text-ink-900">{info.title}</h2>
          <div className="mt-2 grid gap-1.5 rounded-lg border border-accent/35 bg-accent/10 px-2.5 py-2 text-[11px] text-ink-800">
            {info.rows.map(([label, text]) => (
              <div key={label} className="flex items-baseline gap-2">
                <span className="w-[78px] shrink-0 text-[10px] font-semibold uppercase tracking-wide text-accent">
                  {label}
                </span>
                <span className="min-w-0 leading-snug">{text}</span>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[10px] leading-relaxed text-muted">{info.note}</p>
        </div>
      ) : null}
      {menuOpen ? (
        <div
          ref={menuRef}
          role="dialog"
          aria-label="Microphone controls"
          className="absolute bottom-[calc(100%+10px)] right-0 z-[170] w-[min(88vw,330px)] rounded-2xl border border-border bg-surface p-4 text-left shadow-2xl outline-none"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <span className="text-[10px] font-semibold uppercase tracking-[0.18em] text-accent">Voice controls</span>
              <h2 className="mt-1 text-base font-semibold text-ink-900">Microphone</h2>
            </div>
            <button type="button" className="text-xs text-muted hover:text-ink-800" onClick={() => setMenuOpen(false)}>
              Close
            </button>
          </div>
          <label className="mt-3 flex items-start justify-between gap-3 rounded-lg border border-border bg-surface-secondary px-2.5 py-2">
            <span className="min-w-0">
              <span className="block text-xs font-medium text-ink-900">Always listening</span>
              <span className="mt-0.5 block text-[10px] leading-snug text-muted">
                Speak without saying the wake word. Keeps listening during replies; say "stop" to end a turn.
              </span>
            </span>
            <input
              type="checkbox"
              className="mt-1 accent-[var(--color-accent)]"
              checked={alwaysListening && voiceActive}
              onChange={(event) => {
                if (event.target.checked) {
                  persistAlwaysListening(true);
                } else {
                  persistAlwaysListening(false);
                  stopVoice();
                }
              }}
            />
          </label>
          <div className="mt-2 flex items-center justify-between gap-2">
            <button type="button" className="text-xs text-accent underline" onClick={() => setMenuHelp((value) => !value)}>
              {menuHelp ? "Hide controls" : "Voice controls"}
            </button>
            <button
              type="button"
              className="button-secondary h-7 px-2.5 text-[11px]"
              onClick={() => {
                setMenuOpen(false);
                useAppStore.getState().openSettings("voice");
              }}
            >
              Voice settings...
            </button>
          </div>
          {menuHelp ? (
            <div className="mt-2 grid gap-1.5 rounded-lg border border-accent/35 bg-accent/10 p-2.5 text-[11px] leading-relaxed text-ink-800">
              <div>
                <strong>Click mic:</strong> keeps the mic on. Say <span className="font-mono">Hey {wakeWord}</span> then
                speak; click again to stop. After 5 seconds of quiet it prompts you.
              </div>
              <div>
                <strong>Hold mic:</strong> push-to-talk while held; releasing sends what you said.
              </div>
              <div>
                <strong>Always listening:</strong> talk without the wake word and keep the mic on through replies. Say{" "}
                <span className="font-mono">stop</span> to end the turn; speech during a reply is sent mid-turn. Click
                the mic to stop always listening.
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </span>
  );
}
