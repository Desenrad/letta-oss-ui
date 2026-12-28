/*
 * Left sidebar: agent switcher, new chat, Memory/Chat view toggle, chat
 * search, pinned/recent/archived conversations, chat media strip, connection
 * badge and settings button. Owns its own dropdown menus; all data comes from
 * the store and actions call store methods.
 */
import { useEffect, useState, useRef,
} from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { relativeTime } from "../lib/format";
import { copyText } from "../lib/clipboard";
import { useAppStore } from "../store";
import { PhoneLinkButton } from "./PhoneConnect";
import { formatConnectionDetail } from "../lib/connectionDisplay";
import type { ConnectionState, ConversationSummary } from "../types";
import { ChatMedia } from "./ChatMedia";
import {
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  MemoryIcon,
  MoreIcon,
  PlusIcon,
  SettingsIcon,
  Spinner,
  TrashIcon,
} from "./icons";

const isMac = window.bridge.platform === "darwin";

const menuContent =
  "z-50 min-w-[220px] rounded-xl border border-border bg-surface p-1 shadow-elevated";
const menuItem =
  "flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-ink-800 outline-none data-[highlighted]:bg-surface-tertiary";

function AgentSwitcher() {
  const agents = useAppStore((state) => state.agents);
  const subagents = useAppStore((state) => state.subagents);
  const agentId = useAppStore((state) => state.agentId);
  const selectAgent = useAppStore((state) => state.selectAgent);
  const refreshSubagents = useAppStore((state) => state.refreshSubagents);
  const setNewAgentOpen = useAppStore((state) => state.setNewAgentOpen);
  const setAgentSettingsOpen = useAppStore((state) => state.setAgentSettingsOpen);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const current = agents.find((agent) => agent.id === agentId) ?? subagents.find((agent) => agent.id === agentId);
  const mainAgents = agents.filter((agent) => !agent.subagent);
  const parentAgentId = current?.subagent ? (current.parentAgentId ?? null) : agentId;
  const visibleSubagents = parentAgentId
    ? subagents.filter((agent) => agent.parentAgentId === parentAgentId)
    : [];

  useEffect(() => {
    if (!menuOpen || !parentAgentId) return;
    void refreshSubagents(parentAgentId);
    const timer = window.setInterval(() => void refreshSubagents(parentAgentId), 4000);
    return () => window.clearInterval(timer);
  }, [menuOpen, parentAgentId, refreshSubagents]);

  const copyAgentId = async () => {
    if (!current?.id) return;
    let ok: boolean;
    try {
      ok = await window.bridge.copyText(current.id);
    } catch {
      ok = false;
    }
    if (!ok) ok = await copyText(current.id);
    if (!ok) return;
    setCopiedId(true);
    window.setTimeout(() => setCopiedId(false), 1_200);
  };

  return (
    <DropdownMenu.Root onOpenChange={setMenuOpen}>
      <div className="relative">
      <DropdownMenu.Trigger data-tour="agent-menu" className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 pr-[4.5rem] text-left hover:bg-ink-900/5 transition-colors outline-none">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-ink-900">
            {current?.name ?? "No agent"}
          </span>
          {current?.subagent ? (
            <span className="block truncate text-[10px] text-muted">
              Sub-agent{current.subagentType ? ` - ${current.subagentType}` : ""}
            </span>
          ) : null}
        </span>
      </DropdownMenu.Trigger>
      <ChevronDownIcon className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
      {current?.id ? (
        <button
          type="button"
          title={`Copy agent ID: ${current.id}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            void copyAgentId();
          }}
          className="absolute right-7 top-1/2 -translate-y-1/2 rounded border border-border bg-surface-secondary px-1.5 py-0.5 text-[9px] font-medium text-muted hover:text-ink-800"
        >
          {copiedId ? "Copied" : "Copy ID"}
        </button>
      ) : null}
      </div>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className={`${menuContent} w-[276px]`} align="start" sideOffset={6}>
          <div className="max-h-80 overflow-y-auto">
            {mainAgents.map((agent) => (
              <DropdownMenu.Item
                key={agent.id}
                className={menuItem}
                onSelect={() => agent.id !== agentId && void selectAgent(agent.id)}
              >
                <span className="w-4 shrink-0">
                  {agent.id === agentId && <CheckIcon className="h-4 w-4 text-accent" />}
                </span>
                <span className="min-w-0">
                  <span className="block truncate">{agent.name}</span>
                </span>
              </DropdownMenu.Item>
            ))}
            {visibleSubagents.length > 0 ? (
              <>
                <DropdownMenu.Separator className="my-1 h-px bg-border" />
                <DropdownMenu.Label className="px-3 pb-1 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
                  Sub-Agents
                </DropdownMenu.Label>
                {visibleSubagents.map((agent) => {
                  const status = agent.subagentStatus ?? "idle";
                  const dot =
                    status === "running"
                      ? "bg-success animate-pulse"
                      : status === "error"
                        ? "bg-error"
                        : "bg-muted-light";
                  return (
                    <DropdownMenu.Item
                      key={agent.id}
                      className={menuItem}
                      onSelect={() => agent.id !== agentId && void selectAgent(agent.id, { persist: false })}
                    >
                      <span className="flex w-4 shrink-0 items-center justify-center">
                        <span
                          className={`h-2 w-2 rounded-full ${dot}`}
                          title={status === "running" ? "Running" : status === "error" ? "Error" : "Idle"}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{agent.name}</span>
                        {agent.subagentType ? (
                          <span className="block truncate text-[10px] text-muted">{agent.subagentType}</span>
                        ) : null}
                      </span>
                      {agent.id === agentId ? <CheckIcon className="h-4 w-4 shrink-0 text-accent" /> : null}
                    </DropdownMenu.Item>
                  );
                })}
              </>
            ) : null}
          </div>
          {mainAgents.length > 0 && <DropdownMenu.Separator className="my-1 h-px bg-border" />}
          {current && !current.subagent && (
            <DropdownMenu.Item className={menuItem} onSelect={() => setAgentSettingsOpen(true)}>
              <SettingsIcon className="h-4 w-4 shrink-0 text-muted" />
              Agent settings...
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item className={menuItem} onSelect={() => setNewAgentOpen(true)}>
            <PlusIcon className="h-4 w-4 shrink-0 text-muted" />
            New agent...
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function ConversationItem({
  conversation,
  now,
  onRename,
  onResume,
  onDelete,
  showTrash,
}: {
  conversation: ConversationSummary;
  now: number;
  onRename: (conversation: ConversationSummary) => void;
  onResume: (conversation: ConversationSummary) => void;
  onDelete: (conversation: ConversationSummary, quick: boolean) => void;
  showTrash: boolean;
}) {
  const active = useAppStore(
    (state) => state.view === "chat" && state.activeId === conversation.id,
  );
  const running = useAppStore((state) => state.chats[conversation.id]?.running ?? false);
  const waiting = useAppStore((state) => (state.chats[conversation.id]?.approvals.length ?? 0) > 0);
  const openChat = useAppStore((state) => state.openChat);
  const archiveConversation = useAppStore((state) => state.archiveConversation);
  const unarchiveConversation = useAppStore((state) => state.unarchiveConversation);
  const pinned = useAppStore((state) => state.pinned.includes(conversation.id));
  const togglePin = useAppStore((state) => state.togglePin);
  const branchChat = useAppStore((state) => state.branchChat);

  return (
    <div
      className={`group relative flex items-center rounded-lg transition-colors ${active ? "bg-ink-900/8" : "hover:bg-ink-900/5"}`}
    >
      <button
        type="button"
        onClick={() => openChat(conversation.id)}
        className="flex min-w-0 flex-1 items-center gap-2 py-2 pl-2.5 pr-1 text-left outline-none"
      >
        <span className={`min-w-0 flex-1 truncate text-sm ${active ? "text-ink-900" : "text-ink-800"}`}>
          {conversation.title || "New chat"}
        </span>
        {pinned ? (
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" title="Pinned" />
        ) : null}
        {running ? (
          waiting ? (
            <span className="h-2 w-2 shrink-0 rounded-full bg-warning" title="Waiting for you" />
          ) : (
            <Spinner className="h-3.5 w-3.5 shrink-0 text-muted" />
          )
        ) : (
          <span className="shrink-0 text-xs text-muted-light group-hover:hidden">
            {relativeTime(conversation.updatedAt, now)}
          </span>
        )}
      </button>
      {showTrash ? (
        <button
          type="button"
          aria-label="Delete chat"
          title="Delete chat permanently (Shift held - no confirmation)"
          className="mr-1 shrink-0 rounded-md p-1 text-muted hover:bg-error/10 hover:text-error"
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onDelete(conversation, true);
          }}
        >
          <TrashIcon className="h-3.5 w-3.5" />
        </button>
      ) : null}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          aria-label="Chat options"
          className="mr-1 hidden shrink-0 rounded-md p-1 text-muted hover:bg-ink-900/10 hover:text-ink-800 group-hover:block data-[state=open]:block outline-none"
        >
          <MoreIcon className="h-4 w-4" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className={menuContent} align="start" sideOffset={6}>
            <DropdownMenu.Item className={menuItem} onSelect={() => onRename(conversation)}>
              Rename
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={menuItem}
              onSelect={() => void branchChat(conversation.id)}
            >
              Branch chat
            </DropdownMenu.Item>
            <DropdownMenu.Item className={menuItem} onSelect={() => onResume(conversation)}>
              Resume in Letta Code
            </DropdownMenu.Item>
            <DropdownMenu.Item className={menuItem} onSelect={() => togglePin(conversation.id)}>
              {pinned ? "Unpin" : "Pin to top"}
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 h-px bg-border" />
            {!conversation.archived ? (
              <DropdownMenu.Item
                className={menuItem}
                onSelect={() => void archiveConversation(conversation.id)}
              >
                Archive
              </DropdownMenu.Item>
            ) : (
              <DropdownMenu.Item
                className={menuItem}
                onSelect={() => void unarchiveConversation(conversation.id)}
              >
                Unarchive
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item
              className={`${menuItem} text-error`}
              onSelect={() => onDelete(conversation, false)}
            >
              Delete chat
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}

function ConnectionBadge({ connection }: { connection: ConnectionState | null }) {
  if (!connection || connection.status === "connecting") {
    return (
      <span className="flex min-w-0 items-center gap-2 text-xs text-muted">
        <Spinner className="h-3 w-3 shrink-0" />
        Connecting
      </span>
    );
  }
  const ready = connection.status === "ready";
  return (
    <span
      className="flex min-w-0 items-center gap-2 text-xs text-muted"
      title={ready ? formatConnectionDetail(connection.detail, connection.backend) : connection.error}
    >
      <span className={`h-2 w-2 shrink-0 rounded-full ${ready ? "bg-success" : "bg-error"}`} />
      <span className="truncate">{ready ? `Connected to ${formatConnectionDetail(connection.detail, connection.backend)}` : "Not connected"}</span>
    </span>
  );
}

const dialogOverlay = "fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]";
const dialogContent =
  "fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border bg-surface p-5 shadow-elevated focus:outline-none";

function RenameDialog({
  conversation,
  onClose,
}: {
  conversation: ConversationSummary;
  onClose: () => void;
}) {
  const renameConversation = useAppStore((state) => state.renameConversation);
  const [title, setTitle] = useState(conversation.title);

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={dialogOverlay} />
        <Dialog.Content className={dialogContent} aria-describedby={undefined}>
          <Dialog.Title className="text-base font-semibold text-ink-900">Rename chat</Dialog.Title>
          <form
            className="mt-3 grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (title.trim()) void renameConversation(conversation.id, title);
              onClose();
            }}
          >
            <input
              autoFocus
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className="field"
            />
            <div className="flex justify-end gap-2">
              <button type="button" className="button-secondary" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="button-primary" disabled={!title.trim()}>
                Rename
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function DeleteChatDialog({
  conversation,
  onClose,
}: {
  conversation: ConversationSummary;
  onClose: () => void;
}) {
  const deleteConversation = useAppStore((state) => state.deleteConversation);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={dialogOverlay} />
        <Dialog.Content className={dialogContent} aria-describedby={undefined}>
          <Dialog.Title className="text-base font-semibold text-ink-900">Delete chat?</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted">
            Permanently delete "{conversation.title || "New chat"}" and its transcript. This cannot be undone.
          </Dialog.Description>
          {error ? <p className="mt-2 text-xs text-error">{error}</p> : null}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="button-secondary" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="rounded-lg border border-error/60 bg-error/15 px-3 py-1.5 text-xs font-medium text-error hover:bg-error/25 disabled:opacity-50"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError("");
                void deleteConversation(conversation.id)
                  .then(() => onClose())
                  .catch((failure: unknown) => {
                    setError(failure instanceof Error ? failure.message : String(failure));
                    setBusy(false);
                  });
              }}
            >
              {busy ? "Deleting..." : "Delete permanently"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ResumeDialog({
  conversation,
  onClose,
}: {
  conversation: ConversationSummary;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const command = `letta --conv ${conversation.id}`;

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className={dialogOverlay} />
        <Dialog.Content className={dialogContent}>
          <Dialog.Title className="text-base font-semibold text-ink-900">
            Resume in Letta Code
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted">
            Run this in a terminal to continue the chat from the command line.
          </Dialog.Description>
          <div className="mt-3 flex items-center gap-2 rounded-xl bg-surface-tertiary px-3 py-2">
            <code className="min-w-0 flex-1 break-all font-mono text-xs text-ink-900">{command}</code>
            <button
              type="button"
              className="button-secondary shrink-0"
              onClick={() => {
                void navigator.clipboard.writeText(command).then(() => setCopied(true));
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function Sidebar() {
  const conversations = useAppStore((state) => state.conversations);
  const conversationsLoaded = useAppStore((state) => state.conversationsLoaded);
  const pinnedIds = useAppStore((state) => state.pinned);
  const pinnedSet = new Set(pinnedIds);
  const [listFilter, setListFilter] = useState<"recent" | "archived">("recent");
  const recentConversations = conversations.filter((conversation) => !conversation.archived);
  const archivedConversations = conversations.filter((conversation) => conversation.archived);
  const pinnedConversations = recentConversations.filter((conversation) => pinnedSet.has(conversation.id));
  const otherConversations = recentConversations.filter((conversation) => !pinnedSet.has(conversation.id));
  const agentId = useAppStore((state) => state.agentId);
  const connection = useAppStore((state) => state.connection);
  const openChat = useAppStore((state) => state.openChat);
  const openMemory = useAppStore((state) => state.openMemory);
  const activeId = useAppStore((state) => state.activeId);
  const openSettings = useAppStore((state) => state.openSettings);
  const memoryOpen = useAppStore((state) => state.view === "memory");
  const memoryDisabled = useAppStore((state) => state.settings?.memoryDisabled ?? false);
  const setMemorySidebarSlot = useAppStore((state) => state.setMemorySidebarSlot);
  const memorySlotRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!memoryOpen) return;
    setMemorySidebarSlot(memorySlotRef.current);
    return () => setMemorySidebarSlot(null);
  }, [memoryOpen, setMemorySidebarSlot]);
  const saveSettings = useAppStore((state) => state.saveSettings);
  const setNotice = useAppStore((state) => state.setNotice);
  const [renaming, setRenaming] = useState<ConversationSummary | null>(null);
  const [resuming, setResuming] = useState<ConversationSummary | null>(null);
  const [deleting, setDeleting] = useState<ConversationSummary | null>(null);
  const [showTrash, setShowTrash] = useState(false);
  const deleteConversation = useAppStore((state) => state.deleteConversation);
  const handleDelete = (conversation: ConversationSummary, quick: boolean) => {
    if (quick) {
      // Holding Shift is the explicit approval: delete immediately, no dialog.
      void deleteConversation(conversation.id);
    } else {
      setDeleting(conversation);
    }
  };
  const [now, setNow] = useState(() => Date.now());

  // Keep the relative timestamps fresh.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  // Hold Shift to reveal trash buttons on every chat for quick cleanup.
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.key === "Shift") setShowTrash(true);
    };
    const up = (event: KeyboardEvent) => {
      if (event.key === "Shift") setShowTrash(false);
    };
    const blur = () => setShowTrash(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  // The job ledger: which chats are working right now, and for how long.
  const chats = useAppStore((state) => state.chats);
  const runningConversations = conversations.filter(
    (conversation) => chats[conversation.id]?.running === true,
  );
  const runningCount = runningConversations.length;
  const [clock, setClock] = useState(() => Date.now());

  useEffect(() => {
    if (runningCount === 0) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [runningCount]);

  return (
    <aside className="sidebar-pane flex w-[272px] shrink-0 flex-col border-r border-border bg-sidebar">
      <div className={`app-drag shrink-0 ${isMac ? "h-12" : "h-3"}`} />
      <div className="px-2.5">
        <AgentSwitcher />
        <button
          type="button"
          disabled={!agentId}
          onClick={() => openChat(null)}
          className="mt-2 flex w-full items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium text-ink-800 hover:bg-surface-tertiary transition-colors disabled:cursor-not-allowed disabled:opacity-50"
        >
          <PlusIcon className="h-4 w-4" />
          New chat
          <kbd className="ml-auto font-sans text-xs text-muted-light">{isMac ? "⌘N" : "Ctrl+N"}</kbd>
        </button>
        <div className="relative mt-1">
          <button
            type="button"
            disabled={!agentId}
            data-tour="memory"
            onClick={() => {
              if (memoryOpen) openChat(activeId);
              else openMemory();
            }}
            aria-pressed={memoryOpen}
            title={memoryOpen ? "Back to the last chat" : "Open memory"}
            className={`flex w-full items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm font-medium text-ink-800 transition-colors hover:bg-surface-tertiary disabled:cursor-not-allowed disabled:opacity-50 ${memoryOpen ? "bg-surface-tertiary" : ""}`}
          >
            <MemoryIcon className="h-4 w-4" />
            Memory
          </button>
          {memoryDisabled ? (
            <button
              type="button"
              title="Memory is off - click to enable memory"
              aria-label="Enable memory"
              onClick={(event) => {
                event.stopPropagation();
                void saveSettings({ memoryDisabled: false }).then(() => {
                  setNotice("Memory enabled - new turns can use memory files and skills again.", "info");
                });
              }}
              className="absolute right-2 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-full border border-border bg-surface-secondary text-muted hover:text-ink-900"
            >
              <CloseIcon className="h-3 w-3" />
            </button>
          ) : null}
        </div>
      </div>

      <nav className={`${memoryOpen ? "mt-1" : "mt-3"} min-h-0 flex-1 overflow-y-auto px-2.5 pb-2`}>
        {memoryOpen ? (
          <div ref={memorySlotRef} className="flex h-full min-h-0 flex-col" />
        ) : (
        <>
        <div className="mb-2 flex items-center gap-2">
          {(["recent", "archived"] as const).map((value) => {
            const active = listFilter === value;
            return (
              <button
                key={value}
                type="button"
                onClick={() => setListFilter(value)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide transition-all ${
                  active
                    ? "border-accent/55 text-white shadow-[0_0_10px_rgba(154,245,220,0.18)]"
                    : "border-border text-muted shadow-[0_0_6px_rgba(154,245,220,0.06)] hover:border-accent/40 hover:text-ink-800"
                }`}
              >
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? "bg-accent" : "bg-muted-light"}`} />
                {value === "recent" ? `Recent (${recentConversations.length})` : `Archived (${archivedConversations.length})`}
              </button>
            );
          })}
        </div>
        {listFilter === "recent" && agentId && conversationsLoaded && recentConversations.length === 0 && (
          <p className="px-2.5 py-3 text-xs text-muted">No chats yet.</p>
        )}
        {listFilter === "archived" && archivedConversations.length === 0 && (
          <p className="px-2.5 py-3 text-xs text-muted">No archived chats.</p>
        )}
        {runningCount > 0 ? (
          <div className="mb-2 rounded-lg border border-border bg-surface-secondary px-2.5 py-2">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted">Working</p>
            {runningConversations.map((conversation) => {
              const chat = chats[conversation.id];
              const waiting = (chat?.approvals.length ?? 0) > 0;
              const elapsed = chat?.startedAt ? Math.max(0, clock - chat.startedAt) : 0;
              const clockText = `${String(Math.floor(elapsed / 60_000)).padStart(2, "0")}:${String(
                Math.floor((elapsed % 60_000) / 1_000),
              ).padStart(2, "0")}`;
              return (
                <div key={conversation.id} className="mt-1 flex items-baseline gap-2 text-[11px]">
                  <span className="shrink-0 tabular-nums text-muted">{clockText}</span>
                  <span
                    className={`min-w-0 flex-1 truncate ${waiting ? "text-warning" : "text-ink-800"}`}
                  >
                    {conversation.title || "New chat"}
                  </span>
                  {chat?.activity ? (
                    <span className="max-w-[45%] truncate text-muted">{chat.activity}</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
        {listFilter === "archived" ? (
          <div key="archived" className="ui-list-fade flex flex-col gap-0.5">
            {archivedConversations.map((conversation) => (
              <ConversationItem
                key={conversation.id}
                conversation={conversation}
                now={now}
                onRename={setRenaming}
                onResume={setResuming}
                onDelete={handleDelete}
                showTrash={showTrash}
              />
            ))}
          </div>
        ) : null}
        {listFilter === "recent" && pinnedConversations.length > 0 ? (
          <p className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wide text-muted">
            Pinned
          </p>
        ) : null}
        <div className={`flex flex-col gap-0.5 ${listFilter === "recent" ? "" : "hidden"}`}>
          {pinnedConversations.map((conversation) => (
            <ConversationItem
              key={conversation.id}
              conversation={conversation}
              now={now}
              onRename={setRenaming}
              onResume={setResuming}
              onDelete={handleDelete}
              showTrash={showTrash}
            />
          ))}
        </div>
        {listFilter === "recent" && pinnedConversations.length > 0 && otherConversations.length > 0 ? (
          <p className="px-2.5 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-wide text-muted">
            Recent
          </p>
        ) : null}
        <div key="recent" className={`ui-list-fade flex flex-col gap-0.5 ${listFilter === "recent" ? "" : "hidden"}`}>
          {otherConversations.map((conversation) => (
            <ConversationItem
              key={conversation.id}
              conversation={conversation}
              now={now}
              onRename={setRenaming}
              onResume={setResuming}
              onDelete={handleDelete}
              showTrash={showTrash}
            />
          ))}
        </div>
        </>
        )}
      </nav>

      {!memoryOpen ? <ChatMedia /> : null}

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-3.5 py-2.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <ConnectionBadge connection={connection} />
          <PhoneLinkButton />
        </div>
        <button
          type="button"
          data-tour="settings"
          onClick={() => openSettings("connection")}
          aria-label="Settings"
          title="Settings"
          className="shrink-0 rounded-lg p-1.5 text-muted hover:bg-ink-900/8 hover:text-ink-800 transition-colors"
        >
          <SettingsIcon className="h-4 w-4" />
        </button>
      </div>

      {renaming && <RenameDialog conversation={renaming} onClose={() => setRenaming(null)} />}
      {resuming && <ResumeDialog conversation={resuming} onClose={() => setResuming(null)} />}
      {deleting && <DeleteChatDialog conversation={deleting} onClose={() => setDeleting(null)} />}
    </aside>
  );
}
