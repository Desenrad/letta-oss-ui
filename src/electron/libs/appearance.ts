/* Window zoom bounds + appearance bridge (electron zoom factor, current zoom). */
import { BrowserWindow } from "electron";
import type { AppearanceState } from "../types.js";

export const MIN_ZOOM = 0.6;
export const MAX_ZOOM = 2.4;

/**
 * Zoom lives in the renderer so the main process stays stateless across restarts:
 * the UI remembers the factor and re-applies it on mount.
 */
export function setZoomFactor(factor: number): AppearanceState {
  const wanted = Number.isFinite(factor) ? factor : 1;
  const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, wanted));
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.setZoomFactor(clamped);
  }
  return { zoomFactor: clamped };
}

export function getAppearance(): AppearanceState {
  const window = BrowserWindow.getAllWindows()[0];
  const zoomFactor = window && !window.isDestroyed() ? window.webContents.getZoomFactor() : 1;
  return { zoomFactor };
}
