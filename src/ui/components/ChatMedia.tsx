/* Sidebar section listing files attached to the active chat, with open/play/remove actions. */
import { useAppStore } from "../store";
import { CloseIcon, FolderIcon } from "./icons";

/**
 * Files dropped into the open chat, listed at the bottom of the sidebar. The
 * list is per conversation and persisted, so it survives a restart; clicking an
 * entry opens it in the right pane, where the agent can also read it by path.
 */
export function ChatMedia() {
  const activeId = useAppStore((state) => state.activeId);
  const media = useAppStore((state) => (state.activeId ? state.media[state.activeId] : undefined));
  const openDroppedFile = useAppStore((state) => state.openDroppedFile);
  const removeMedia = useAppStore((state) => state.removeMedia);
  const openAudioToast = useAppStore((state) => state.openAudioToast);
  const audioToast = useAppStore((state) => state.audioToast);
  const audioToastPlaying = useAppStore((state) => state.audioToastPlaying);

  if (!activeId || !media || media.length === 0) return null;

  return (
    <section className="shrink-0 border-t border-border">
      <p className="px-3.5 pb-1 pt-2.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
        Chat Media
      </p>
      <ul className="max-h-48 overflow-y-auto px-2 pb-2">
        {media.map((item) => {
          const isAudio = /\.(m4a|mp3|wav|ogg|opus|aac|flac)$/i.test(item.name);
          return (
          <li key={item.path} className="group flex items-center gap-1.5 rounded-md hover:bg-ink-900/6">
            {isAudio ? (
              <button
                type="button"
                title={audioToast?.path === item.path && audioToastPlaying ? `Pause ${item.name}` : `Play ${item.name}`}
                aria-label={audioToast?.path === item.path && audioToastPlaying ? `Pause ${item.name}` : `Play ${item.name}`}
                onClick={(event) => {
                  event.stopPropagation();
                  if (audioToast?.path === item.path) {
                    window.dispatchEvent(new Event("audio-toast-toggle"));
                  } else {
                    openAudioToast(item.path, item.name);
                  }
                }}
                className="shrink-0 rounded p-1 text-accent hover:bg-accent/15"
              >
                {audioToast?.path === item.path && audioToastPlaying ? "\u23f8" : "\u25b6"}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void openDroppedFile(item.path)}
              title={item.path}
              className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 py-1 text-left text-[11px] text-ink-800"
            >
              <FolderIcon className="h-3 w-3 shrink-0 text-muted" />
              <span className="min-w-0 truncate">{item.name}</span>
            </button>
            <button
              type="button"
              aria-label={`Remove ${item.name} from this chat`}
              title="Remove from this chat"
              onClick={() => void removeMedia(activeId, item.path)}
              className="mr-1 shrink-0 rounded p-0.5 text-muted opacity-0 hover:text-error group-hover:opacity-100"
            >
              <CloseIcon className="h-3 w-3" />
            </button>
          </li>
          );
        })}
      </ul>
    </section>
  );
}
