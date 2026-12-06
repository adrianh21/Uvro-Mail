import { useSyncExternalStore } from "react";

/**
 * Where a reply can be written in place: the bottom of the conversation open
 * in the reading pane. The reading pane registers it; the compose window
 * moves into it when it's answering that conversation.
 */
export type ReplyDock = {
  /** The open row (message or conversation). */
  rowId: string;
  el: HTMLElement;
};

let dock: ReplyDock | null = null;
const listeners = new Set<() => void>();

export function setReplyDock(next: ReplyDock | null) {
  dock = next;
  listeners.forEach((l) => l());
}

/** Clears the dock only if it's still this one (the next view may have set its own). */
export function clearReplyDock(el: HTMLElement) {
  if (dock?.el === el) setReplyDock(null);
}

export function useReplyDock(): ReplyDock | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => dock,
  );
}
