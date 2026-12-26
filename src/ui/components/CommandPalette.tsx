/* Ctrl/Cmd+K command palette: fuzzy navigation/actions (chats, views, settings, agents). */
import { useEffect, useMemo, useState } from "react";
import { useAppStore } from "../store";

type Action = {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
};

/**
 * Ctrl+K palette. Everything reachable without hunting through menus: new chat,
 * memory, settings, plus every agent and chat by name.
 */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);

  const agents = useAppStore((state) => state.agents);
  const conversations = useAppStore((state) => state.conversations);
  const openChat = useAppStore((state) => state.openChat);
  const openMemory = useAppStore((state) => state.openMemory);
  const openSettings = useAppStore((state) => state.openSettings);
  const selectAgent = useAppStore((state) => state.selectAgent);
  const sessionGrants = useAppStore((state) => state.sessionGrants);
  const revokeGrants = useAppStore((state) => state.revokeGrants);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
        setQuery("");
        setIndex(0);
      } else if (event.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const actions = useMemo<Action[]>(() => {
    return [
      { id: "new-chat", label: "New chat", hint: "Ctrl+N", run: () => openChat(null) },
      { id: "memory", label: "Open memory", run: openMemory },
      { id: "settings", label: "Settings", hint: "Ctrl+,", run: () => openSettings("connection") },
      ...(sessionGrants.length > 0
        ? [
            {
              id: "revoke-grants",
              label: `Revoke session approvals (${sessionGrants.join(", ")})`,
              hint: "permissions",
              run: revokeGrants,
            },
          ]
        : []),
      ...agents.map((agent) => ({
        id: `agent:${agent.id}`,
        label: `Switch to ${agent.name}`,
        hint: "agent",
        run: () => void selectAgent(agent.id),
      })),
      ...conversations.map((conversation) => ({
        id: `chat:${conversation.id}`,
        label: `Open ${conversation.title || "New chat"}`,
        hint: "chat",
        run: () => openChat(conversation.id),
      })),
    ];
  }, [
    agents,
    conversations,
    openChat,
    openMemory,
    openSettings,
    selectAgent,
    sessionGrants,
    revokeGrants,
  ]);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = needle
      ? actions.filter((action) => action.label.toLowerCase().includes(needle))
      : actions;
    return matched.slice(0, 40);
  }, [actions, query]);

  if (!open) return null;

  const runAt = (position: number) => {
    const action = results[position];
    if (!action) return;
    action.run();
    setOpen(false);
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center bg-black/50 p-4 pt-[12vh]"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border border-border bg-surface shadow-elevated"
        onClick={(event) => event.stopPropagation()}
      >
        <input
          autoFocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setIndex((current) => Math.min(current + 1, results.length - 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setIndex((current) => Math.max(current - 1, 0));
            } else if (event.key === "Enter") {
              event.preventDefault();
              runAt(index);
            } else if (event.key === "Escape") {
              setOpen(false);
            }
          }}
          placeholder="Search chats, agents and actions"
          className="w-full bg-surface px-4 py-3 text-sm text-ink-900 placeholder:text-muted focus:outline-none"
        />
        <div className="max-h-80 overflow-y-auto border-t border-border p-1">
          {results.length === 0 ? (
            <p className="px-3 py-4 text-center text-xs text-muted">Nothing matches.</p>
          ) : null}
          {results.map((action, position) => (
            <button
              key={action.id}
              type="button"
              onMouseEnter={() => setIndex(position)}
              onClick={() => runAt(position)}
              className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm ${
                position === index ? "bg-surface-tertiary text-ink-900" : "text-ink-800"
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{action.label}</span>
              {action.hint ? (
                <span className="shrink-0 text-[10px] uppercase text-muted">{action.hint}</span>
              ) : null}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
