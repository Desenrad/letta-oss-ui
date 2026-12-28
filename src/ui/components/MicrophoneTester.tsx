/* Microphone picker + live input-level meter + record/playback test for Settings > Voice. */
import { useEffect, useRef, useState } from "react";
import { micAudioConstraints, readMicDeviceId, saveMicDeviceId } from "../lib/microphone";
import { Spinner } from "./icons";

const DB_MIN = -60;
const DB_QUIET = -38;
const DB_YELLOW = -18;
const DB_RED = -6;

type MicDevice = { deviceId: string; label: string };

function dbToPercent(db: number): number {
  return Math.max(0, Math.min(100, ((db - DB_MIN) / (0 - DB_MIN)) * 100));
}

function levelTone(
  db: number,
  recording: boolean,
): { fill: string; text: string; label: string } {
  if (db >= DB_RED) return { fill: "bg-error", text: "text-error", label: "Red - too loud" };
  if (db >= DB_YELLOW) return { fill: "bg-warning", text: "text-warning", label: "Yellow - loud" };
  if (db < DB_QUIET) {
    return recording
      ? { fill: "bg-muted", text: "text-warning", label: "Too quiet - speak louder" }
      : { fill: "bg-muted", text: "text-muted", label: "Silent" };
  }
  return { fill: "bg-success", text: "text-success", label: "Green - good" };
}

export function MicrophoneTester() {
  const [devices, setDevices] = useState<MicDevice[]>([]);
  const [deviceId, setDeviceId] = useState(readMicDeviceId);
  const [recording, setRecording] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [levelDb, setLevelDb] = useState(DB_MIN);
  const [peakDb, setPeakDb] = useState(DB_MIN);
  const [note, setNote] = useState("Mic is idle.");
  const [error, setError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const meterTimerRef = useRef<number | null>(null);
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const playbackSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const smoothDbRef = useRef(DB_MIN);
  const startedAtRef = useRef(0);

  const refreshDevices = async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const inputs = list
        .filter((item) => item.kind === "audioinput")
        .map((item, index) => ({
          deviceId: item.deviceId,
          label: item.label || `Microphone ${index + 1}`,
        }));
      if (mountedRef.current) setDevices(inputs);
    } catch {
      // device enumeration is optional; the default microphone still works
    }
  };

  const clearMeter = () => {
    if (meterTimerRef.current !== null) {
      window.clearInterval(meterTimerRef.current);
      meterTimerRef.current = null;
    }
    try {
      sourceRef.current?.disconnect();
    } catch {
      // already disconnected
    }
    sourceRef.current = null;
    analyserRef.current = null;
    for (const track of streamRef.current?.getTracks() ?? []) track.stop();
    streamRef.current = null;
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
  };

  const clearPlayback = () => {
    try {
      playbackSourceRef.current?.stop();
    } catch {
      // source already stopped
    }
    playbackSourceRef.current = null;
    if (playbackCtxRef.current) {
      void playbackCtxRef.current.close().catch(() => undefined);
      playbackCtxRef.current = null;
    }
    if (mountedRef.current) setPlaying(false);
  };

  useEffect(() => {
    mountedRef.current = true;
    void refreshDevices();
    const media = navigator.mediaDevices;
    const onDeviceChange = () => void refreshDevices();
    media?.addEventListener?.("devicechange", onDeviceChange);
    return () => {
      mountedRef.current = false;
      media?.removeEventListener?.("devicechange", onDeviceChange);
      if (meterTimerRef.current !== null) window.clearInterval(meterTimerRef.current);
      try {
        if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop();
      } catch {
        // recorder already stopped
      }
      clearMeter();
      clearPlayback();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startMeter = (stream: MediaStream) => {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    audioCtxRef.current = ctx;
    void ctx.resume().catch(() => undefined);
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.2;
    source.connect(analyser);
    sourceRef.current = source;
    analyserRef.current = analyser;
    const samples = new Float32Array(analyser.fftSize);
    meterTimerRef.current = window.setInterval(() => {
      const active = analyserRef.current;
      if (!active) return;
      active.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let index = 0; index < samples.length; index += 1) {
        const value = samples[index] ?? 0;
        sum += value * value;
      }
      const rms = Math.sqrt(sum / samples.length);
      const rawDb = Math.max(DB_MIN, Math.min(0, 20 * Math.log10(Math.max(rms, 0.001))));
      // Fast attack, slow release so the meter rises quickly and falls smoothly.
      const previous = smoothDbRef.current;
      const smoothed = previous + (rawDb - previous) * (rawDb > previous ? 0.85 : 0.35);
      smoothDbRef.current = smoothed;
      if (!mountedRef.current) return;
      setLevelDb(smoothed);
      setPeakDb((peak) => Math.max(peak, rawDb));
    }, 50);
  };

  const playRecording = async (blob: Blob, seconds: number) => {
    clearPlayback();
    if (blob.size === 0) {
      setStopping(false);
      setError("No audio was captured. Check the selected microphone and try again.");
      setNote("Mic is idle.");
      return;
    }
    setStopping(false);
    setPlaying(true);
    setNote(`Recorded ${seconds.toFixed(1)}s - playing back...`);
    try {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) throw new Error("Audio playback is not supported");
      const ctx = new Ctor();
      playbackCtxRef.current = ctx;
      await ctx.resume().catch(() => undefined);
      const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
      if (!mountedRef.current) {
        void ctx.close().catch(() => undefined);
        return;
      }
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      playbackSourceRef.current = source;
      source.onended = () => {
        if (playbackSourceRef.current !== source) return;
        clearPlayback();
        if (mountedRef.current) setNote("Playback finished.");
      };
      source.start();
    } catch {
      clearPlayback();
      if (mountedRef.current) {
        setStopping(false);
        setError("Could not play the recording back.");
        setNote("Mic is idle.");
      }
    }
  };

  const startTest = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Microphone testing is not supported in this environment.");
      return;
    }
    clearPlayback();
    clearMeter();
    setError(null);
    setStarting(true);
    setNote("Requesting microphone...");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: micAudioConstraints(deviceId) });
      if (!mountedRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
      void refreshDevices();
      startMeter(stream);
      const mimeCandidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
      const mimeType = mimeCandidates.find((candidate) => MediaRecorder.isTypeSupported?.(candidate));
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        clearMeter();
        if (!mountedRef.current) return;
        setRecording(false);
        setStopping(false);
        setStarting(false);
        setError("Microphone recording failed.");
      };
      recorder.onstop = () => {
        const seconds = Math.max(0.1, (Date.now() - startedAtRef.current) / 1000);
        const chunks = chunksRef.current;
        chunksRef.current = [];
        recorderRef.current = null;
        clearMeter();
        if (!mountedRef.current) return;
        setRecording(false);
        setNote("Recorded - playing back...");
        void playRecording(new Blob(chunks, { type: recorder.mimeType || "audio/webm" }), seconds);
      };
      startedAtRef.current = Date.now();
      smoothDbRef.current = DB_MIN;
      setLevelDb(DB_MIN);
      setPeakDb(DB_MIN);
      recorder.start();
      setRecording(true);
      setStarting(false);
      setStopping(false);
      setNote("Recording... speak normally.");
    } catch (failure) {
      clearMeter();
      if (!mountedRef.current) return;
      setStarting(false);
      setRecording(false);
      setError(
        `Microphone access failed: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
      setNote("Mic is idle.");
    }
  };

  const stopTest = () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    setStopping(true);
    setNote("Stopping recording...");
    try {
      recorder.stop();
    } catch {
      setStopping(false);
      setRecording(false);
      clearMeter();
    }
  };

  const tone = levelTone(levelDb, recording);
  const percent = dbToPercent(levelDb);

  return (
    <section className="grid gap-3 rounded-xl border border-border bg-surface-secondary p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink-900">Microphone test</h3>
          <p className="mt-0.5 text-[11px] leading-snug text-muted">
            Pick the input, press Test microphone and speak. Press Stop &amp; play back to hear your recording.
          </p>
        </div>
        <span className="rounded-full border border-border bg-surface px-2 py-0.5 text-[10px] font-medium text-muted">
          {recording ? "LIVE" : playing ? "PLAYBACK" : "READY"}
        </span>
      </div>
      <label className="grid gap-1.5">
        <span className="text-[11px] font-medium text-ink-700">Microphone input</span>
        <div className="flex items-center gap-2">
          <select
            className="field min-w-0 flex-1"
            value={deviceId}
            disabled={recording || starting || stopping}
            onChange={(event) => {
              const next = event.target.value;
              setDeviceId(next);
              saveMicDeviceId(next);
              setError(null);
              setNote(next ? "Microphone selected." : "Using system default microphone.");
            }}
          >
            <option value="">System default microphone</option>
            {devices.map((device, index) => (
              <option key={device.deviceId || `mic-${index}`} value={device.deviceId}>
                {device.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="button-secondary h-8 shrink-0 px-2.5 text-[11px]"
            disabled={recording || starting || stopping}
            onClick={() => void refreshDevices()}
            title="Refresh the list of microphones"
          >
            Refresh
          </button>
        </div>
        <span className="text-[10px] text-muted-light">
          Device names appear after microphone access is allowed. The selection is remembered for voice mode.
        </span>
      </label>

      <div className="rounded-lg border border-border bg-surface p-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">Input level</span>
          <span className="flex items-baseline gap-2">
            <span className={`font-mono text-xs font-semibold tabular-nums ${tone.text}`}>
              {levelDb <= DB_MIN ? "-60" : levelDb.toFixed(0)} dB
            </span>
            <span className={`text-[10px] font-medium ${tone.text}`}>{tone.label}</span>
          </span>
        </div>
        <div className="relative mt-2 h-3 overflow-hidden rounded-full border border-border bg-surface-tertiary">
          <div className="absolute inset-y-0 left-0 w-[70%] bg-success/10" />
          <div className="absolute inset-y-0 left-[70%] w-[20%] bg-warning/15" />
          <div className="absolute inset-y-0 right-0 w-[10%] bg-error/15" />
          <div
            className={`relative h-full rounded-full transition-[width,background-color] duration-[50ms] ease-out ${tone.fill}`}
            style={{ width: `${percent}%`, boxShadow: levelDb >= DB_RED ? "0 0 10px var(--color-error)" : undefined }}
          />
          <span className="absolute inset-y-0 left-[70%] w-px bg-warning/70" title="Loud threshold (-18 dB)" />
          <span className="absolute inset-y-0 left-[90%] w-px bg-error/70" title="Too loud threshold (-6 dB)" />
        </div>
        <div className="relative mt-1 h-3.5 text-[9px] text-muted-light">
          <span className="absolute left-0 top-0">-60 dB</span>
          <span className="absolute left-[70%] top-0 -translate-x-1/2 text-warning/80">-18 yellow</span>
          <span className="absolute left-[90%] top-0 -translate-x-1/2 text-error/80">-6 red</span>
          <span className="absolute right-0 top-0">0 dB</span>
        </div>
        {peakDb > DB_MIN ? (
          <div className="mt-1 text-right text-[10px] text-muted">Peak: {peakDb.toFixed(0)} dB</div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={recording ? "button-primary" : "button-secondary"}
          disabled={starting || stopping}
          onClick={() => (recording ? stopTest() : void startTest())}
        >
          {starting || stopping ? <Spinner className="h-3.5 w-3.5" /> : null}
          {starting ? "Opening mic..." : stopping ? "Stopping..." : recording ? "Stop & play back" : playing ? "Test again" : "Test microphone"}
        </button>
        {playing ? (
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              clearPlayback();
              setNote("Playback stopped.");
            }}
          >
            Stop playback
          </button>
        ) : null}
        <span className="text-[11px] text-muted">{note}</span>
      </div>
      {error ? (
        <p className="text-xs text-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
