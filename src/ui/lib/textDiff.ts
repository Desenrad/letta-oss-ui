/* Line-level diff helpers for animated text/file change highlights. */

export type LineDiffHighlights = {
  /** 0-based line indices in the new text that were added/changed. */
  added: number[];
  /** 0-based new-line index beside which old lines were removed. */
  removed: number[];
  /** Removed source lines for the brief red ghost animation. */
  ghosts: Array<{ at: number; text: string }>;
};

/** Split text into lines the same way the file/notes editors render it. */
export function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, "\n").split("\n");
}

/**
 * Compute changed line markers between two revisions.
 * Uses LCS for normal sizes; huge files fall back to a common-prefix/suffix
 * changed block so the UI never does a multi-million-cell diff.
 */
export function diffLineHighlights(before: string, after: string): LineDiffHighlights {
  const a = splitLines(before);
  const b = splitLines(after);
  const added = new Set<number>();
  const removed = new Set<number>();
  const ghosts: Array<{ at: number; text: string }> = [];
  const addMarker = (index: number) => {
    if (index >= 0 && index < b.length) added.add(index);
  };
  const removeMarker = (index: number) => {
    if (b.length === 0) return;
    removed.add(Math.max(0, Math.min(b.length - 1, index)));
  };

  if (a.length * b.length > 120_000) {
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
    let endA = a.length - 1;
    let endB = b.length - 1;
    while (endA >= start && endB >= start && a[endA] === b[endB]) {
      endA -= 1;
      endB -= 1;
    }
    for (let index = start; index <= endB; index += 1) addMarker(index);
    if (endA >= start) {
      removeMarker(start);
      for (let index = start; index <= Math.min(endA, start + 80); index += 1) {
        ghosts.push({ at: Math.min(start, Math.max(0, b.length - 1)), text: a[index] ?? "" });
      }
    }
    return { added: [...added].sort((x, y) => x - y), removed: [...removed].sort((x, y) => x - y), ghosts };
  }

  const width = b.length + 1;
  const dp = new Int32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i * width + j] =
        a[i] === b[j]
          ? (dp[(i + 1) * width + (j + 1)] ?? 0) + 1
          : Math.max(dp[(i + 1) * width + j] ?? 0, dp[i * width + (j + 1)] ?? 0);
    }
  }

  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    const down = dp[(i + 1) * width + j] ?? 0;
    const right = dp[i * width + (j + 1)] ?? 0;
    if (down >= right) {
      removeMarker(j);
      ghosts.push({ at: Math.min(j, Math.max(0, b.length - 1)), text: a[i] ?? "" });
      i += 1;
    } else {
      addMarker(j);
      j += 1;
    }
  }
  while (i < a.length) {
    removeMarker(j);
    ghosts.push({ at: Math.min(j, Math.max(0, b.length - 1)), text: a[i] ?? "" });
    i += 1;
  }
  while (j < b.length) {
    addMarker(j);
    j += 1;
  }

  return {
    added: [...added].sort((x, y) => x - y),
    removed: [...removed].sort((x, y) => x - y),
    ghosts,
  };
}
