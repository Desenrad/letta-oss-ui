import { memo, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";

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
  if (!src || failed) return null;
  const isWeb = /^https?:\/\//i.test(src);
  return (
    <figure className="group mt-3 max-w-full">
      <div className="relative overflow-hidden rounded-xl border border-border">
        <img
          className="max-h-80 w-auto max-w-full object-contain"
          src={src}
          alt={alt}
          loading="lazy"
          onError={() => setFailed(true)}
        />
        {isWeb ? (
          <button
            type="button"
            className="absolute right-2 top-2 rounded-md bg-black/60 px-2 py-1 text-[11px] text-white opacity-0 transition-opacity hover:bg-black/80 group-hover:opacity-100"
            onClick={async () => {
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

/**
 * Text that reads as a recommendation gets the green marker: the word
 * "recommended" (or a check prefix) right after an option's bold label.
 */
const RECOMMENDED = /(?:^|\s)(?:\((recommended|[✓✔] recommended)\)|(?:recommended|best choice)[:.]?)/i;

// Raw HTML in agent output is deliberately not rendered: it is shown as text.
function MDContent({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHighlight]}
      components={{
        h1: (props) => <h1 className="mt-4 text-xl font-semibold text-ink-900" {...props} />,
        h2: (props) => <h2 className="mt-4 text-lg font-semibold text-ink-900" {...props} />,
        h3: (props) => <h3 className="mt-3 text-base font-semibold text-ink-800" {...props} />,
        p: (props) => <p className="mt-2 leading-relaxed text-ink-800 first:mt-0" {...props} />,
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
        pre: (props) => (
          <pre
            className="mt-3 max-w-full overflow-x-auto rounded-xl bg-surface-tertiary p-3 text-[13px] leading-relaxed text-ink-800"
            {...props}
          />
        ),
        code: ({ children, className, ...rest }) => {
          const isBlock = /language-/.test(className ?? "") || String(children).includes("\n");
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
