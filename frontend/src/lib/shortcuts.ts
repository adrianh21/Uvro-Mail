import { useEffect, useRef } from "react";

/**
 * Gmail-style single-key shortcuts, plus two-key sequences like "g i".
 *
 * Keys are written as the KeyboardEvent.key value with optional modifiers,
 * e.g. "j", "shift+j", "ctrl+a", "#", "?", "Delete", "g i".
 * Shortcuts are ignored while typing, while a dialog or menu is open, while
 * focus is in the compose window, and
 * when the handler returns false (the event is then left alone).
 */
export type ShortcutMap = Record<string, () => boolean | void>;

const SEQUENCE_TIMEOUT = 1200;

export function isTypingTarget(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable=false])");
}

export function overlayOpen() {
  return !!document.querySelector("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]");
}

/** Normalizes an event to the "mod+key" form used in ShortcutMap. */
export function keyName(e: KeyboardEvent) {
  let key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  // Shifted symbols ("#", "?", "*") already encode shift in the key itself.
  const symbol = e.key.length === 1 && !/[a-z0-9]/i.test(e.key);
  if (symbol) key = e.key;
  const mods = [
    (e.ctrlKey || e.metaKey) && "ctrl",
    e.altKey && "alt",
    e.shiftKey && !symbol && "shift",
  ].filter(Boolean);
  return [...mods, key].join("+");
}

export function useShortcuts(map: ShortcutMap, enabled = true) {
  const mapRef = useRef(map);
  mapRef.current = map;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    let pending: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function onKey(e: KeyboardEvent) {
      if (!enabledRef.current || e.defaultPrevented || e.isComposing) return;
      if (isTypingTarget(e.target) || overlayOpen()) return;
      // The compose window has its own keys.
      if ((e.target as Element | null)?.closest?.("[data-compose]")) return;
      if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;

      const name = keyName(e);
      const m = mapRef.current;
      let combo = name;
      if (pending) {
        combo = `${pending} ${name}`;
        pending = null;
        clearTimeout(timer);
        if (!m[combo]) return; // unknown sequence: swallow the second key
      } else if (Object.keys(m).some((k) => k.startsWith(name + " "))) {
        // First key of a sequence.
        pending = name;
        timer = setTimeout(() => (pending = null), SEQUENCE_TIMEOUT);
        e.preventDefault();
        return;
      }

      const handler = m[combo];
      if (!handler) return;
      if (handler() === false) return;
      e.preventDefault();
    }

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      clearTimeout(timer);
    };
  }, []);
}

export const SHORTCUT_HELP: { group: string; items: [keys: string, description: string][] }[] = [
  {
    group: "Navigation",
    items: [
      ["j / ↓", "Next message"],
      ["k / ↑", "Previous message"],
      ["n / p", "Next or previous message in the conversation"],
      ["o / Enter", "Open the message and move into it"],
      ["u", "Back to the list"],
      ["Enter", "Edit the selected draft"],
      ["Ctrl + K", "Command palette"],
      ["/", "Search"],
      ["g then i", "Go to Inbox"],
      ["g then s", "Go to Starred"],
      ["g then t", "Go to Sent"],
      ["g then d", "Go to Drafts"],
      ["g then a", "Go to All Mail"],
      ["Ctrl + B", "Collapse or expand the sidebar"],
      ["Ctrl + ,", "Settings"],
    ],
  },
  {
    group: "Selection",
    items: [
      ["x", "Select or deselect message"],
      ["Shift + j / k", "Extend selection"],
      ["Ctrl + A", "Select all loaded messages"],
      ["Esc", "Clear selection, or go back to the list"],
    ],
  },
  {
    group: "Actions",
    items: [
      ["c", "Compose"],
      ["r", "Reply"],
      ["a", "Reply all"],
      ["f", "Forward"],
      ["e", "Archive"],
      ["# / Delete", "Delete (discard in Drafts)"],
      ["!", "Report spam"],
      ["l", "Label…"],
      ["v", "Move to…"],
      ["b", "Snooze or unsnooze"],
      ["m", "Mute or unmute"],
      ["Ctrl + P", "Print or save as PDF"],
      ["s", "Star or unstar"],
      ["Shift + i", "Mark as read"],
      ["Shift + u", "Mark as unread"],
      ["z", "Undo last action or send"],
      ["Shift + s", "Summarize with AI"],
      ["Shift + r", "Draft a reply with AI"],
      ["?", "Show this list"],
    ],
  },
];
