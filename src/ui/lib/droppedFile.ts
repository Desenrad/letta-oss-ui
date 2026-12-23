/**
 * The real path of a dropped file. Electron removed `File.path` in v32, so the
 * preload exposes `webUtils.getPathForFile` as `electronFiles.pathFor`.
 */
export function droppedFilePath(file: File): string {
  const bridge = (window as unknown as { electronFiles?: { pathFor?: (f: File) => string } })
    .electronFiles;
  return bridge?.pathFor?.(file) ?? (file as File & { path?: string }).path ?? "";
}
