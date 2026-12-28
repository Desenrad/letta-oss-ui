/*
 * Developer mode tools (only rendered when Settings ? Developer is enabled).
 *
 * 1. Inspect (Alt+Shift+I): click a UI element to read its React fiber owner
 *    chain, map component names to source via /__component-sources (Vite dev
 *    middleware), and open the file in the right pane.
 * 2. Search code (Alt+Shift+F): query /__source-search and list
 *    file:line + snippet matches; click to open in the right pane.
 * File mapping is dev-server only; production falls back to component names.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useAppStore } from "../store";
import {
  PREVIEW_GROUPS,
  SUPERVISOR_PREVIEW_OPTIONS,
  useDesignPreview,
  type PreviewSupervisorSelection,
} from "../lib/designPreview";
import { CloseIcon } from "./icons";

type SourceEntry = { file: string; line: number };
type ComponentMap = { root: string; components: Record<string, SourceEntry[]> };

type Selection = {
  tag: string;
  id: string;
  classes: string;
  text: string;
  componentNames: string[];
  sources: Array<{ name: string; file: string; line: number }>;
};

function componentNamesFor(element: Element): string[] {
  const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
  if (!key) return [];
  let fiber = (element as unknown as Record<string, unknown>)[key] as {
    type?: unknown;
    return?: unknown;
  } | null;
  const names: string[] = [];
  for (let depth = 0; fiber && depth < 40; depth += 1) {
    const type = fiber.type as
      | { displayName?: string; name?: string; type?: { name?: string }; render?: { name?: string } }
      | string
      | undefined;
    const name =
      typeof type === "string"
        ? ""
        : (type?.displayName || type?.name || type?.type?.name || type?.render?.name || "").trim();
    if (name && name !== "Provider" && name !== "Consumer" && !name.startsWith("_") && !names.includes(name)) {
      names.push(name);
    }
    fiber = fiber.return as typeof fiber;
  }
  return names;
}

function describe(element: Element): Omit<Selection, "sources"> {
  const htmlElement = element as HTMLElement;
  return {
    tag: element.tagName.toLowerCase(),
    id: element.id || "",
    classes: typeof htmlElement.className === "string" ? htmlElement.className : "",
    text: (htmlElement.innerText || element.textContent || "").replace(/\s+/g, " ").trim().slice(0, 160),
    componentNames: componentNamesFor(element),
  };
}

const UTILITY_CLASS = /^(flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|items-|justify-|content-|self-|gap-|space-|p[xytrbl]?-|m[xytrbl]?-|w-|h-|min-|max-|text-|font-|leading-|tracking-|rounded|border|bg-|shadow|opacity-|overflow|shrink|grow|basis|truncate|whitespace|break-|select-|cursor-|pointer-|transition|duration-|ease-|animate-|hover:|focus:|disabled:|group|sr-only|uppercase|lowercase|capitalize|tabular|z-|top-|left-|right-|bottom-|inset-|col-|row-|order-|translate-|scale-|rotate-|origin-|will-change|uppercase|lowercase)/;

function distinctiveClasses(className: string): string[] {
  return className
    .split(/\s+/)
    .filter((name) => name.length >= 5 && !UTILITY_CLASS.test(name))
    .sort((a, b) => {
      const score = (value: string) => (value.includes("__") ? 4 : value.includes("--") ? 3 : value.includes("-") ? 2 : 1) * 10 + value.length;
      return score(b) - score(a);
    })
    .slice(0, 4);
}

/** Appears only when Developer mode is enabled in Settings. */
export function DeveloperInspector() {
  const enabled = useAppStore((state) => state.developerMode);
  const openDroppedFile = useAppStore((state) => state.openDroppedFile);
  const [active, setActive] = useState(false);
  const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [map, setMap] = useState<ComponentMap | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const preview = useDesignPreview();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Array<{ file: string; line: number; text: string }>>([]);
  const [searching, setSearching] = useState(false);
  const selectionSeq = useRef(0);

  useEffect(() => {
    if (!enabled) {
      const timer = window.setTimeout(() => {
        setActive(false);
        setRect(null);
        setSelection(null);
        setSearchOpen(false);
        setPreviewOpen(false);
        setQuery("");
        setResults([]);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    let live = true;
    fetch("/__component-sources", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: ComponentMap | null) => {
        if (live && data) setMap(data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !searchOpen) return;
    const trimmed = query.trim();
    const timer = window.setTimeout(() => {
      if (!trimmed) {
        setResults([]);
        setSearching(false);
        return;
      }
      setSearching(true);
      fetch(`/__source-search?q=${encodeURIComponent(trimmed)}`, { cache: "no-store" })
        .then((response) => (response.ok ? response.json() : { matches: [] }))
        .then((data: { matches?: Array<{ file: string; line: number; text: string }> }) => {
          setResults(data.matches ?? []);
        })
        .catch(() => setResults([]))
        .finally(() => setSearching(false));
    }, 220);
    return () => window.clearTimeout(timer);
  }, [enabled, searchOpen, query]);

  useEffect(() => {
    if (!enabled || !active) return;
    const previousCursor = document.documentElement.style.cursor;
    document.documentElement.style.cursor = "crosshair";
    const isInspector = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest("[data-dev-inspector], [data-dev-ignore]"));
    const onMove = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || isInspector(target)) {
        setRect(null);
        return;
      }
      const box = target.getBoundingClientRect();
      setRect({ left: box.left, top: box.top, width: box.width, height: box.height });
    };
    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element) || isInspector(target)) return;
      event.preventDefault();
      event.stopPropagation();
      const info = describe(target);
      const sources: Selection["sources"] = [];
      for (const name of info.componentNames) {
        const entries = map?.components[name] ?? [];
        for (const entry of entries.slice(0, 2)) sources.push({ name, ...entry });
        if (sources.length >= 4) break;
      }
      setSelection({ ...info, sources });
      setActive(false);
      setRect(null);
      // Component source info only points at the component declaration. Search
      // the element's distinctive class names to also surface the exact JSX
      // line (e.g. say-agent-head) and its CSS rule.
      const seq = ++selectionSeq.current;
      const classes = distinctiveClasses(info.classes);
      if (classes.length > 0) {
        void Promise.all(
          classes.map((name) =>
            fetch(`/__source-search?q=${encodeURIComponent(name)}`, { cache: "no-store" })
              .then((response) => (response.ok ? response.json() : { matches: [] }))
              .then((data: { matches?: Array<{ file: string; line: number; text: string }> }) =>
                (data.matches ?? [])
                  .filter((match) => match.text.toLowerCase().includes(name.toLowerCase()))
                  .slice(0, 2)
                  .map((match) => ({ name: `class ${name}`, file: match.file, line: match.line })),
              )
              .catch(() => []),
          ),
        ).then((groups) => {
          const seen = new Set<string>();
          const extra = groups.flat().filter((entry) => {
            const key = `${entry.file}:${entry.line}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          if (extra.length === 0 || seq !== selectionSeq.current) return;
          setSelection((current) =>
            current ? { ...current, sources: [...extra, ...current.sources].slice(0, 8) } : current,
          );
        });
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setActive(false);
        setRect(null);
      }
    };
    document.addEventListener("pointermove", onMove, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.documentElement.style.cursor = previousCursor;
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [active, enabled, map]);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey && event.shiftKey && event.key.toLowerCase() === "i") {
        event.preventDefault();
        setActive((value) => !value);
      }
      if (event.altKey && event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setSearchOpen((value) => !value);
        setActive(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);

  const summary = useMemo(() => {
    if (!selection) return "";
    return [
      `<${selection.tag}${selection.id ? ` id="${selection.id}"` : ""}${selection.classes ? ` class="${selection.classes}"` : ""}>`,
      selection.componentNames.length ? `Components: ${selection.componentNames.join(" > ")}` : "",
      selection.text ? `Text: ${selection.text}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  }, [selection]);

  if (!enabled) return null;

  return (
    <>
      <div data-dev-inspector className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            setActive((value) => !value);
            setRect(null);
            setPreviewOpen(false);
          }}
          className={`inline-flex h-6 shrink-0 items-center rounded-full border px-2.5 text-[11px] font-medium transition-all ${
            active
              ? "border-accent bg-accent/15 text-accent shadow-[0_0_10px_rgba(154,245,220,0.25)]"
              : "border-border bg-surface-secondary/90 text-muted hover:border-accent/50 hover:text-ink-800 hover:shadow-[0_0_10px_rgba(154,245,220,0.18)]"
          }`}
          title="Inspect element (Alt+Shift+I): click any UI element to see its source file and line"
        >
          {active ? "Selecting..." : "Inspect"}
        </button>
        <button
          type="button"
          onClick={() => {
            setSearchOpen((value) => !value);
            setActive(false);
            setPreviewOpen(false);
          }}
          className={`inline-flex h-6 shrink-0 items-center rounded-full border px-2.5 text-[11px] font-medium transition-all ${
            searchOpen
              ? "border-accent bg-accent/15 text-accent shadow-[0_0_10px_rgba(154,245,220,0.25)]"
              : "border-border bg-surface-secondary/90 text-muted hover:border-accent/50 hover:text-ink-800 hover:shadow-[0_0_10px_rgba(154,245,220,0.18)]"
          }`}
          title="Search source code (Alt+Shift+F): find text in files, click a result to open it"
        >
          Search code
        </button>
        <button
          type="button"
          onClick={() => {
            setPreviewOpen((value) => !value);
            setActive(false);
            setSearchOpen(false);
            setSelection(null);
          }}
          className={`inline-flex h-6 shrink-0 items-center rounded-full border px-2.5 text-[11px] font-medium transition-all ${
            previewOpen
              ? "border-accent bg-accent/15 text-accent shadow-[0_0_10px_rgba(154,245,220,0.25)]"
              : "border-border bg-surface-secondary/90 text-muted hover:border-accent/50 hover:text-ink-800 hover:shadow-[0_0_10px_rgba(154,245,220,0.18)]"
          }`}
          title="Preview UI states and features without triggering them (inspect them to edit their design)"
        >
          Preview UI
        </button>
      </div>

      {active && rect ? (
        <div
          data-dev-inspector
          className="pointer-events-none fixed z-[190] rounded-sm border border-accent bg-accent/10"
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
        >
          <span className="absolute -top-5 left-0 rounded bg-accent px-1.5 py-0.5 font-mono text-[10px] text-brand-content">
            {rect.width.toFixed(0)} x {rect.height.toFixed(0)}
          </span>
        </div>
      ) : null}

      {previewOpen ? (
        <div
          data-dev-inspector
          className="fixed bottom-14 left-3 z-[200] flex max-h-[75vh] w-[min(420px,94vw)] flex-col rounded-xl border border-border bg-surface p-3 text-xs shadow-elevated"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-semibold text-ink-900">Design preview</span>
            <span className="flex items-center gap-1.5">
              <button
                type="button"
                className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface-tertiary hover:text-ink-800"
                onClick={() => preview.reset()}
              >
                Reset all
              </button>
              <button
                type="button"
                aria-label="Close preview panel"
                className="rounded p-0.5 text-muted hover:text-ink-900"
                onClick={() => setPreviewOpen(false)}
              >
                <CloseIcon className="h-4 w-4" />
              </button>
            </span>
          </div>
          <p className="mb-2 text-[10px] leading-snug text-muted">
            Fakes the visual state only. Close this panel, then use Inspect on the preview element to jump
            to its source, or Search code to open the component/CSS file. Changes here never run backend work.
          </p>
          <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
            {PREVIEW_GROUPS.map((group) => (
              <div key={group.title} className="mb-2.5">
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
                  {group.title}
                </div>
                <div className="grid gap-1">
                  {group.items.map((item) => (
                    <label
                      key={item.key}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-border bg-surface-secondary px-2 py-1.5 text-[11px] text-ink-800 hover:border-accent/40"
                    >
                      <input
                        type="checkbox"
                        className="accent-[var(--color-accent)]"
                        checked={preview[item.key]}
                        onChange={() => preview.toggle(item.key)}
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
              Supervisor status bar
            </div>
            <select
              value={
                preview.supervisor ? `${preview.supervisor.mode}:${preview.supervisor.status}` : ""
              }
              onChange={(event) => {
                const value = event.target.value;
                const [mode, status] = value.split(":");
                const next: PreviewSupervisorSelection =
                  mode === "long" || mode === "research"
                    ? {
                        mode,
                        status: status as NonNullable<PreviewSupervisorSelection>["status"],
                      }
                    : null;
                preview.setSupervisor(next);
              }}
              className="field h-8 w-full py-1 text-[11px]"
            >
              {SUPERVISOR_PREVIEW_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-[10px] leading-snug text-muted">
              Dream toggle also previews the Dreaming state in Settings ? Dream. Sub-agent reply
              previews can be dismissed with their X button. Color tokens and hex colors in code files
              now show a color swatch/picker in the file pane.
            </p>
          </div>
        </div>
      ) : null}

      {searchOpen ? (
        <div
          data-dev-inspector
          className="fixed bottom-14 left-3 z-[200] flex max-h-[70vh] w-[min(440px,94vw)] flex-col rounded-xl border border-border bg-surface p-3 text-xs shadow-elevated"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-semibold text-ink-900">Search source code</span>
            <button
              type="button"
              aria-label="Close source search"
              className="rounded p-0.5 text-muted hover:text-ink-900"
              onClick={() => setSearchOpen(false)}
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find text in src/... e.g. say-agent-head"
            spellCheck={false}
            className="field mb-2 w-full py-1.5 text-xs"
          />
          <div className="min-h-0 flex-1 overflow-y-auto">
            {searching ? (
              <p className="px-1 py-2 text-[11px] text-muted">Searching...</p>
            ) : query.trim() && results.length === 0 ? (
              <p className="px-1 py-2 text-[11px] text-muted">No matches in src/.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {results.map((result, index) => (
                  <li key={`${result.file}:${result.line}:${index}`}>
                    <button
                      type="button"
                      onClick={() => {
                        if (map) void openDroppedFile(`${map.root.endsWith("/") ? map.root.slice(0, -1) : map.root}/${result.file}`, result.line, "dev");
                      }}
                      className="flex w-full flex-col gap-0.5 rounded-lg border border-border bg-surface-secondary px-2.5 py-1.5 text-left transition-colors hover:border-accent/50 hover:bg-surface-tertiary"
                    >
                      <span className="font-mono text-[10px] font-medium text-accent underline underline-offset-2">
                        {result.file}:{result.line}
                      </span>
                      <span className="line-clamp-2 break-all font-mono text-[10px] text-muted">{result.text}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      {selection ? (
        <div
          data-dev-inspector
          className="fixed bottom-14 left-3 z-[200] w-[min(380px,92vw)] max-h-[60vh] overflow-y-auto rounded-xl border border-border bg-surface p-3 text-xs shadow-elevated"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-semibold text-ink-900">Inspected element</span>
            <button
              type="button"
              aria-label="Close inspector"
              className="rounded p-0.5 text-muted hover:text-ink-900"
              onClick={() => setSelection(null)}
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>
          <pre className="mb-2 max-h-28 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-secondary p-2 font-mono text-[10px] text-ink-700">
            {summary}
          </pre>
          {selection.sources.length > 0 && map ? (
            <div className="grid gap-1.5">
              {selection.sources.map((source, index) => (
                <button
                  key={`${source.file}:${source.line}:${index}`}
                  type="button"
                  onClick={() => {
                    const base = map.root.endsWith("/") ? map.root.slice(0, -1) : map.root;
                    const absolute = `${base}/${source.file}`;
                    void openDroppedFile(absolute, source.line, "dev");
                  }}
                  className="flex flex-col items-start rounded-lg border border-border bg-surface-secondary px-2.5 py-1.5 text-left transition-colors hover:border-accent/50 hover:bg-surface-tertiary"
                  title="Open this file in the Files pane"
                >
                  <span className="font-mono text-[11px] font-medium text-accent underline underline-offset-2">
                    {source.file}:{source.line}
                  </span>
                  <span className="text-[10px] text-muted">{source.name}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-[11px] leading-snug text-muted">
              No source mapping found (production build, or the element is inside a library component). Component
              names: {selection.componentNames.length ? selection.componentNames.join(" > ") : "none detected"}.
            </p>
          )}
        </div>
      ) : null}
    </>
  );
}