/* Markdown renderer (react-markdown + remark-gfm + highlight.js) used for assistant messages, memory and notes, with safe link/asset handling. */
import { isValidElement, memo, useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import { useAppStore } from "../store";

/**
 * A citation: a markdown link rendered as a compact chip with the domain and a
 * hover card, the way chat UIs tuck sources under a claim instead of inlining
 * a wall of URL. External links keep the plain link style.
 */
function CitationChip({ href, label }: { href: string; label: string }) {
  let host = href;
  try {
    host = new URL(href).hostname.replace(/^www\./, "");
  } catch {
    // Not a parseable URL: show it as written.
  }
  const text = label && label !== href ? label : host;
  return (
    <a
      className="mx-0.5 inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-surface-tertiary px-2 py-0.5 align-baseline text-[11px] font-medium text-ink-700 no-underline hover:border-accent hover:text-accent"
      href={href}
      target="_blank"
      rel="noreferrer"
      title={href}
    >
      <span className="min-w-0 truncate">{text}</span>
    </a>
  );
}

/** An image from the web: shown inline, with a save button and a caption. */
function InlineImage({ src, alt }: { src: string; alt: string }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const openFileViewer = useAppStore((state) => state.openFileViewer);
  if (!src || failed) return null;
  const isWeb = /^https?:\/\//i.test(src);
  return (
    <figure className="md-inline-image group mt-3 w-fit max-w-full">
      <div
        className={`relative inline-block max-w-full overflow-hidden rounded-xl border border-border ${isWeb ? "cursor-zoom-in" : ""}`}
        onClick={(event) => {
          if (!isWeb) return;
          event.preventDefault();
          event.stopPropagation();
          openFileViewer({ path: src, name: alt || "image", kind: "image" });
        }}
      >
        <img
          className="block max-h-80 w-auto max-w-full object-contain"
          src={src}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(true)}
        />
        {isWeb ? (
          <button
            type="button"
            className="absolute right-2 top-2 rounded-md bg-black/60 px-2 py-1 text-[11px] text-white opacity-0 transition-opacity hover:bg-black/80 group-hover:opacity-100"
            onClick={async (event) => {
              event.stopPropagation();
              const result = await window.bridge.saveImage(src);
              setSaved(result.ok ? (result.path ?? "saved") : (result.error ?? "failed"));
            }}
          >
            {saved ? "saved" : "save"}
          </button>
        ) : null}
      </div>
      {alt || saved ? (
        <figcaption className="mt-1 truncate text-[11px] text-muted" title={saved ?? alt}>
          {saved ? `Saved to ${saved}` : alt}
        </figcaption>
      ) : null}
    </figure>
  );
}

/** A checkbox that can be ticked in the chat: GFM task lists render as real input. */
function TaskItem({ checked, children }: { checked: boolean; children: React.ReactNode }) {
  const [done, setDone] = useState(checked);
  return (
    <li className="flex min-w-0 list-none items-start gap-2 text-ink-800">
      <input
        type="checkbox"
        checked={done}
        onChange={() => setDone((value) => !value)}
        className="mt-1 h-3.5 w-3.5 shrink-0 accent-[var(--color-accent)]"
      />
      <span className={done ? "text-muted line-through" : undefined}>{children}</span>
    </li>
  );
}

type ChartHour = {
  time?: string;
  label?: string;
  temp?: string | number;
  temperature?: string | number;
  icon?: string;
  emoji?: string;
  precip?: string | number;
  precipitation?: string | number;
  rain?: string | number;
  condition?: string;
  wind?: string | number;
};

type ChartSpec = {
  title?: string;
  subtitle?: string;
  hours?: ChartHour[];
  items?: ChartHour[];
};

/** A tiny fenced ```chart JSON block rendered as an hourly timeline. */
function ChartBlock({ raw }: { raw: string }) {
  let spec: ChartSpec;
  try {
    const parsed = JSON.parse(raw) as ChartSpec;
    if (!parsed || typeof parsed !== "object") return <pre className="mt-3 overflow-x-auto rounded-xl bg-surface-tertiary p-3 text-[13px] text-ink-800">{raw}</pre>;
    spec = parsed;
  } catch {
    return (
      <pre className="mt-3 overflow-x-auto rounded-xl bg-surface-tertiary p-3 font-mono text-[13px] text-ink-800">
        {raw}
      </pre>
    );
  }
  const hours = Array.isArray(spec.hours) ? spec.hours : Array.isArray(spec.items) ? spec.items : [];
  if (hours.length === 0) {
    return (
      <pre className="mt-3 overflow-x-auto rounded-xl bg-surface-tertiary p-3 font-mono text-[13px] text-ink-800">
        {raw}
      </pre>
    );
  }
  return (
    <div className="mt-3 overflow-hidden rounded-2xl border border-border bg-surface-secondary">
      {spec.title || spec.subtitle ? (
        <div className="border-b border-border px-4 py-2.5">
          {spec.title ? <div className="text-sm font-semibold text-ink-900">{spec.title}</div> : null}
          {spec.subtitle ? <div className="text-xs text-muted">{spec.subtitle}</div> : null}
        </div>
      ) : null}
      <div className="flex gap-2 overflow-x-auto p-3">
        {hours.map((hour, index) => {
          const temp = hour.temp ?? hour.temperature;
          const precip = hour.precip ?? hour.precipitation ?? hour.rain;
          const icon = hour.icon ?? hour.emoji ?? "\u2022";
          return (
            <div
              key={index}
              className="flex min-w-[76px] flex-1 flex-col items-center gap-1 rounded-xl border border-border bg-surface px-2 py-2.5 text-center"
            >
              <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                {hour.time ?? hour.label ?? ""}
              </span>
              <span className="text-2xl leading-none" aria-hidden="true">{icon}</span>
              {temp !== undefined && temp !== "" ? (
                <span className="text-sm font-semibold tabular-nums text-ink-900">{temp}</span>
              ) : null}
              {hour.condition ? (
                <span className="max-w-full truncate text-[10px] text-muted">{hour.condition}</span>
              ) : null}
              {precip !== undefined && precip !== "" ? (
                <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[10px] tabular-nums text-accent">
                  {precip}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Text that reads as a recommendation gets the green marker: the word
 * "recommended" (or a check prefix) right after an option's bold label.
 */
const RECOMMENDED = /(?:^|\s)(?:\((recommended|[✓✔] recommended)\)|(?:recommended|best choice)[:.]?)/i;

// Raw HTML in agent output is deliberately not rendered: it is shown as text.
export type MarkdownLineDiff = { added: readonly number[]; removed: readonly number[] };

type MdNode = {
  type?: string;
  value?: string;
  url?: string;
  title?: string;
  position?: { start?: { line?: number }; end?: { line?: number } };
  data?: { hProperties?: Record<string, unknown> };
  children?: MdNode[];
};

/** Annotate changed markdown blocks with data-diff for line-level notes flashes. */
function remarkMarkdownDiff(diff?: MarkdownLineDiff) {
  return () => (tree: unknown) => {
    if (!diff) return;
    const added = new Set(diff.added.map((line) => line + 1));
    const removed = new Set(diff.removed.map((line) => line + 1));
    const visit = (node: MdNode) => {
      const start = node.position?.start?.line;
      const end = node.position?.end?.line;
      if (
        typeof start === "number" &&
        typeof end === "number" &&
        (node.type === "paragraph" || node.type === "heading" || node.type === "code" || node.type === "table")
      ) {
        let hitAdded = false;
        let hitRemoved = false;
        for (let line = Math.max(1, start); line <= end; line += 1) {
          if (added.has(line)) hitAdded = true;
          if (removed.has(line)) hitRemoved = true;
        }
        if (hitAdded || hitRemoved) {
          node.data = node.data ?? {};
          node.data.hProperties = {
            ...(node.data.hProperties ?? {}),
            "data-diff": hitAdded ? "add" : "remove",
          };
        }
      }
      node.children?.forEach(visit);
    };
    visit(tree as MdNode);
  };
}

const LOCAL_PATH_RE = /("(?:[A-Za-z]:[\\/]|\\\\)[^"\n]+")|((?:[A-Za-z]:[\\/]|\\\\)[^\s<>"'`|]+)/g;

function isLocalPath(value: unknown): boolean {
  const text = String(value ?? "").trim();
  return (
    /^(?:file:\/\/\/?)?[A-Za-z]:[\\/]/i.test(text) ||
    /^file:\/\//i.test(text) ||
    /^\\\\[^\\]/.test(text)
  );
}

function cleanLocalPath(value: unknown): string {
  let path = String(value ?? "").trim().replace(/^["']|["']$/g, "");
  if (/^file:\/\//i.test(path)) {
    try {
      path = decodeURIComponent(path.replace(/^file:\/\/\/?/i, ""));
    } catch {
      // keep encoded path as-is
    }
    if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
  }
  return path.replace(/[.,;:!?)\]]+$/, "");
}

function openLocalPathInSystem(path: string): void {
  const target = cleanLocalPath(path);
  if (!target || !window.bridge?.openPath) return;
  void window.bridge.openPath(target).then((result) => {
    if (!result.ok) {
      useAppStore
        .getState()
        .setNotice(`Could not open ${target}`, "error", result.error ?? "The file or folder could not be opened.");
    }
  });
}

function LocalPathLink({ path, label, className }: { path: string; label: string; className?: string }) {
  return (
    <a
      href={path}
      title={`Open ${path} in File Explorer`}
      className={
        className ??
        "break-all text-accent underline underline-offset-2 hover:opacity-80"
      }
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        openLocalPathInSystem(path);
      }}
    >
      {label}
    </a>
  );
}

/** Turn bare Windows/UNC file and folder paths in prose into clickable links. */
function remarkLocalPaths() {
  return (tree: unknown) => {
    const visit = (node: MdNode) => {
      if (
        !node ||
        !node.children ||
        node.type === "code" ||
        node.type === "inlineCode" ||
        node.type === "link" ||
        node.type === "linkReference"
      ) {
        return;
      }
      const next: MdNode[] = [];
      for (const child of node.children) {
        if (child.type === "text" && typeof child.value === "string") {
          const text = child.value;
          const regex = new RegExp(LOCAL_PATH_RE.source, "g");
          let match: RegExpExecArray | null;
          let last = 0;
          let changed = false;
          while ((match = regex.exec(text))) {
            const quoted = Boolean(match[1]);
            const raw = match[0];
            const source = quoted ? match[1].slice(1, -1) : match[2];
            const path = cleanLocalPath(source);
            if (!path) continue;
            changed = true;
            const before = text.slice(last, match.index);
            if (before) next.push({ type: "text", value: before });
            next.push({
              type: "link",
              url: path,
              title: `Open ${path} in File Explorer`,
              children: [{ type: "text", value: path }],
              data: { hProperties: { className: "local-path-link" } },
            });
            const trailing = quoted ? "" : source.slice(path.length);
            if (trailing) next.push({ type: "text", value: trailing });
            last = match.index + raw.length - trailing.length;
          }
          if (!changed) {
            next.push(child);
          } else if (last < text.length) {
            next.push({ type: "text", value: text.slice(last) });
          }
        } else {
          visit(child);
          next.push(child);
        }
      }
      node.children = next;
    };
    visit(tree as MdNode);
  };
}

function MDContent({ text, diff }: { text: string; diff?: MarkdownLineDiff }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkLocalPaths, remarkMarkdownDiff(diff) as never]}
      rehypePlugins={[rehypeHighlight]}
      urlTransform={(url) => (isLocalPath(url) ? url : defaultUrlTransform(url))}
      components={{
        h1: (props) => <h1 className="mt-4 text-xl font-semibold text-ink-900" {...props} />,
        h2: (props) => <h2 className="mt-4 text-lg font-semibold text-ink-900" {...props} />,
        h3: (props) => <h3 className="mt-3 text-base font-semibold text-ink-800" {...props} />,
        p: ({ children, ...props }) => {
          const items = Array.isArray(children) ? children : [children];
          const meaningful = items.filter((child) => !(typeof child === "string" && child.trim() === ""));
          const isMediaOrLink = (child: unknown) => {
            if (!isValidElement<{ href?: unknown; src?: unknown }>(child)) return false;
            return (
              typeof child.props.href === "string" ||
              typeof child.props.src === "string" ||
              (child.type as { name?: string })?.name === "InlineImage"
            );
          };
          const pillsOnly = meaningful.length > 0 && meaningful.every(isMediaOrLink);
          return (
            <p
              className={
                pillsOnly
                  ? "mt-2 flex flex-wrap items-center justify-center gap-1.5 leading-relaxed text-ink-800 first:mt-0"
                  : "mt-2 leading-relaxed text-ink-800 first:mt-0"
              }
              {...props}
            >
              {children}
            </p>
          );
        },
        ul: (props) => <ul className="mt-2 ml-5 grid list-disc gap-1" {...props} />,
        ol: (props) => <ol className="mt-2 ml-5 grid list-decimal gap-1" {...props} />,
        li: ({ children, ...props }) => {
          // GFM turns "- [ ] item" into a li with a checkbox input child.
          const flat = Array.isArray(children) ? children : [children];
          const box = flat.find(
            (child) =>
              child && typeof child === "object" && "props" in child &&
              (child as { props?: { type?: string } }).props?.type === "checkbox",
          ) as { props?: { checked?: boolean } } | undefined;
          if (box) {
            const rest = flat.filter((child) => child !== box);
            return <TaskItem checked={Boolean(box.props?.checked)}>{rest}</TaskItem>;
          }
          // "**Option A** (Recommended)" : mark the option itself.
          const joined = flat.map((child) => (typeof child === "string" ? child : "")).join(" ");
          if (RECOMMENDED.test(joined)) {
            return (
              <li className="min-w-0 text-ink-800" {...props}>
                <span className="mr-1.5 inline-flex items-center rounded-full bg-success/15 px-1.5 py-0.5 align-baseline text-[10px] font-semibold uppercase tracking-wide text-success">
                  Recommended
                </span>
                {children}
              </li>
            );
          }
          return <li className="min-w-0 text-ink-800" {...props}>{children}</li>;
        },
        strong: (props) => <strong className="font-semibold text-ink-900" {...props} />,
        em: (props) => <em className="italic text-ink-700" {...props} />,
        mark: (props) => (
          <mark className="rounded-sm bg-accent/15 px-0.5 text-inherit" {...props} />
        ),
        a: ({ href, children, ...props }) => {
          const label =
            typeof children === "string"
              ? children
              : Array.isArray(children)
                ? children.join("")
                : "";
          if (!href) return <span {...props}>{children}</span>;
          if (isLocalPath(href)) {
            return <LocalPathLink path={cleanLocalPath(href)} label={label || cleanLocalPath(href)} {...props} />;
          }
          // A numbered marker or a source-style label is a citation: chip it.
          if (/^(\[\d+\]|\d+\.?)$/.test(label.trim()) || /^(source|citation|\[\d+\])/i.test(label)) {
            return <CitationChip href={href} label={label.trim()} />;
          }
          // A bare pasted URL is unreadable in a chat. Show a shortened label and
          // keep the full address in the tooltip and the href.
          const isBare = label === href;
          const withoutScheme = href.replace(/^https?:\/\//, "");
          const short =
            withoutScheme.length > 46 ? `${withoutScheme.slice(0, 46)}…` : withoutScheme;
          return (
            <a
              className="text-accent underline underline-offset-2 hover:opacity-80"
              target="_blank"
              rel="noreferrer"
              href={href}
              title={href}
              {...props}
            >
              {isBare && short ? short : children}
            </a>
          );
        },
        img: ({ src, alt }) =>
          typeof src === "string" && src ? <InlineImage src={src} alt={alt ?? ""} /> : null,
        blockquote: (props) => (
          <blockquote className="mt-2 border-l-2 border-border pl-3 text-ink-600" {...props} />
        ),
        table: (props) => (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse text-sm" {...props} />
          </div>
        ),
        th: (props) => (
          <th className="border-b border-border px-2 py-1.5 text-left font-semibold" {...props} />
        ),
        td: (props) => <td className="border-b border-border px-2 py-1.5 align-top" {...props} />,
        pre: ({ children, ...props }) => {
          const child = Array.isArray(children) ? children[0] : children;
          const childProps = (child as { props?: { className?: string; children?: unknown } } | null)?.props;
          const className = childProps?.className ?? "";
          if (/language-(chart|timeline)/.test(className)) {
            const raw = String(childProps?.children ?? "").replace(/\n$/, "");
            return <ChartBlock raw={raw} />;
          }
          return (
            <pre
              className="mt-3 max-w-full overflow-x-auto rounded-xl bg-surface-tertiary p-3 text-[13px] leading-relaxed text-ink-800"
              {...props}
            >
              {children}
            </pre>
          );
        },
        code: ({ children, className, ...rest }) => {
          const isBlock = /language-/.test(className ?? "") || String(children).includes("\n");
          const inlineText = String(children ?? "").trim();
          if (!isBlock && isLocalPath(inlineText)) {
            return (
              <LocalPathLink
                path={cleanLocalPath(inlineText)}
                label={inlineText}
                className="rounded bg-surface-tertiary px-1.5 py-0.5 font-mono text-[0.9em] text-accent underline underline-offset-2 hover:opacity-80"
              />
            );
          }
          return isBlock ? (
            <code className={`${className ?? ""} font-mono`} {...rest}>
              {children}
            </code>
          ) : (
            <code
              className="rounded bg-surface-tertiary px-1.5 py-0.5 font-mono text-[0.9em] text-ink-900"
              {...rest}
            >
              {children}
            </code>
          );
        },
      }}
    >
      {text}
    </ReactMarkdown>
  );
}

export default memo(MDContent);
