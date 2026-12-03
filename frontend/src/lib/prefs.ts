import { useSyncExternalStore } from "react";

export type EmailColors = "original" | "theme" | "dark";
export type ListSort = "newest" | "oldest" | "sender";
export const LIST_SORTS: ListSort[] = ["newest", "oldest", "sender"];

export type Prefs = {
  density: "comfortable" | "compact";
  conversations: boolean; // one row per conversation
  sort: ListSort; // order of the message list
  /** How emails are colored: as sent, dark when the app is, or always dark. */
  emailColors: EmailColors;
  notifications: boolean;
  closeToTray: boolean; // closing the window keeps the app running in the tray
  /** Ask Claude about new inbox mail the security checks find suspicious. */
  autoAICheck: boolean;
  /** With autoAICheck, also ask about all new mail from new senders. */
  aiCheckNewSenders: boolean;
  undoSeconds: number;
  signature: string; // plain text
  imageSenders: string[]; // addresses whose remote images load automatically
  collapsedLabels: string[]; // folded parents in the sidebar
};

const STORAGE_KEY = "uvro-prefs";
export const UNDO_CHOICES = [5, 10, 20, 30];

const DEFAULTS: Prefs = {
  density: "comfortable",
  conversations: true,
  sort: "newest",
  emailColors: "original",
  notifications: true,
  closeToTray: false,
  autoAICheck: false,
  aiCheckNewSenders: false,
  undoSeconds: 10,
  signature: "",
  imageSenders: [],
  collapsedLabels: [],
};

function load(): Prefs {
  let raw: Partial<Prefs> = {};
  try {
    raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") ?? {};
  } catch {
    /* unreadable: use the defaults */
  }
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  return {
    density: raw.density === "compact" ? "compact" : "comfortable",
    conversations: bool(raw.conversations, DEFAULTS.conversations),
    sort: LIST_SORTS.includes(raw.sort as ListSort) ? raw.sort! : DEFAULTS.sort,
    emailColors: emailColors(raw),
    notifications: bool(raw.notifications, DEFAULTS.notifications),
    closeToTray: bool(raw.closeToTray, DEFAULTS.closeToTray),
    autoAICheck: bool(raw.autoAICheck, DEFAULTS.autoAICheck),
    aiCheckNewSenders: bool(raw.aiCheckNewSenders, DEFAULTS.aiCheckNewSenders),
    undoSeconds: UNDO_CHOICES.includes(raw.undoSeconds as number) ? raw.undoSeconds! : DEFAULTS.undoSeconds,
    signature: typeof raw.signature === "string" ? raw.signature : "",
    imageSenders: strings(raw.imageSenders),
    collapsedLabels: strings(raw.collapsedLabels),
  };
}

// Older versions had a darkEmails checkbox: on meant "match the app theme".
function emailColors(raw: Partial<Prefs> & { darkEmails?: unknown }): EmailColors {
  if (raw.emailColors === "original" || raw.emailColors === "theme" || raw.emailColors === "dark") return raw.emailColors;
  return raw.darkEmails === true ? "theme" : DEFAULTS.emailColors;
}

let prefs = load();
const listeners = new Set<() => void>();

export const getPrefs = () => prefs;

export function setPrefs(change: Partial<Prefs>) {
  prefs = { ...prefs, ...change };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* not remembered, still works */
  }
  listeners.forEach((l) => l());
}

export function usePrefs(): Prefs {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, getPrefs);
}

// Whether the compose window is open, so toasts can stay out of its way.
let composing = false;
const composeListeners = new Set<() => void>();
export function setComposing(on: boolean) {
  composing = on;
  composeListeners.forEach((l) => l());
}
export function useComposing() {
  return useSyncExternalStore(
    (l) => {
      composeListeners.add(l);
      return () => composeListeners.delete(l);
    },
    () => composing,
  );
}
