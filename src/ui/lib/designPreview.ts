/*
 * Developer design previews (Developer mode only).
 *
 * DESIGN SETTINGS: add/rename previewable UI states in PREVIEW_GROUPS below.
 * Toggling one only fakes the visual state ? it never changes app data or runs
 * backend work ? so design changes can be inspected and tested at will.
 */
import { create } from "zustand";

export type DesignPreviewToggle =
  | "running"
  | "warmup"
  | "progress"
  | "approval"
  | "error"
  | "preloading"
  | "subagentReplies"
  | "subagentBanner"
  | "dream"
  | "performance"
  | "commandConsole";

export type PreviewSupervisorSelection =
  | null
  | { mode: "long" | "research"; status: "running" | "continuing" | "completed" | "stopped" | "stalled" | "blocked" | "paused" | "failed" };

/** Grouped labels for the Developer -> Preview UI panel (edit here to add states). */
export const PREVIEW_GROUPS: Array<{
  title: string;
  items: Array<{ key: DesignPreviewToggle; label: string }>;
}> = [
  {
    title: "Chat and turn",
    items: [
      { key: "running", label: "Running turn / Responding line" },
      { key: "warmup", label: "First-response warmup hint" },
      { key: "progress", label: "Turn progress bar" },
      { key: "preloading", label: "Booting up model" },
      { key: "approval", label: "Tool approval prompt" },
      { key: "error", label: "Error alert" },
      { key: "commandConsole", label: "Command console progress" },
    ],
  },
  {
    title: "Sub-agents and Dream",
    items: [
      { key: "subagentReplies", label: "Sub-agent replied notifications" },
      { key: "subagentBanner", label: "Sub-agent transcript banner" },
      { key: "dream", label: "Dream is making memories (header + settings)" },
    ],
  },
  {
    title: "Banners",
    items: [{ key: "performance", label: "Performance Mode banner" }],
  },
];

export const SUPERVISOR_PREVIEW_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "None" },
  { value: "long:running", label: "Long-run: Running" },
  { value: "long:continuing", label: "Long-run: Continuing" },
  { value: "long:completed", label: "Long-run: Complete" },
  { value: "long:stopped", label: "Long-run: Stopped" },
  { value: "long:stalled", label: "Long-run: Stalled" },
  { value: "long:blocked", label: "Long-run: Blocked" },
  { value: "long:paused", label: "Long-run: Paused" },
  { value: "long:failed", label: "Long-run: Failed" },
  { value: "research:running", label: "Research: Running" },
];

type DesignPreviewState = Record<DesignPreviewToggle, boolean> & {
  supervisor: PreviewSupervisorSelection;
  toggle: (key: DesignPreviewToggle) => void;
  setSupervisor: (value: PreviewSupervisorSelection) => void;
  reset: () => void;
};

const OFF: Record<DesignPreviewToggle, boolean> = {
  running: false,
  warmup: false,
  progress: false,
  approval: false,
  error: false,
  preloading: false,
  subagentReplies: false,
  subagentBanner: false,
  dream: false,
  performance: false,
  commandConsole: false,
};

export const useDesignPreview = create<DesignPreviewState>((set) => ({
  ...OFF,
  supervisor: null,
  toggle: (key) => set((state) => ({ [key]: !state[key] }) as Partial<DesignPreviewState>),
  setSupervisor: (supervisor) => set({ supervisor }),
  reset: () => set({ ...OFF, supervisor: null }),
}));
