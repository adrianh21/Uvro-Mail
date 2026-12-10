import { useSyncExternalStore } from "react";
import { CALENDAR_VIEWS, type CalendarView } from "@/lib/calendar";
import type { ReadingPane } from "@/lib/panes";

export type EmailColors = "original" | "theme" | "dark";
export type ListSort = "newest" | "oldest" | "sender";
export const LIST_SORTS: ListSort[] = ["newest", "oldest", "sender"];

/** The app's highlight color (selection, unread, buttons). */
export type Accent = "violet" | "blue" | "teal" | "green" | "orange" | "rose";
export const ACCENTS: Accent[] = ["violet", "blue", "teal", "green", "orange", "rose"];
const READING_PANES: ReadingPane[] = ["right", "below", "off"];

/** A saved reply: rich text to insert while writing. */
export type Template = { id: string; name: string; html: string };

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
  templates: Template[];
  /** Suggest following up on sent mail that got no answer. */
  nudges: boolean;
  readingPane: ReadingPane;
  accent: Accent;
  /** Photos from your Google contacts instead of initials. */
  contactPhotos: boolean;
  /** Google Calendar is connected. */
  calendar: boolean;
  calendarView: CalendarView;
  /** Calendars shown or hidden here (others follow Google Calendar). */
  calendarVisibility: Record<string, boolean>;
  /** Event reminders pop up as notifications. */
  calendarReminders: boolean;
  /** Today's events at the bottom of the Mail sidebar. */
  mailAgenda: boolean;
  /** That agenda folded to its heading. */
  mailAgendaFolded: boolean;
  /** Google contacts are connected (People). */
  people: boolean;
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
  templates: [],
  nudges: true,
  readingPane: "right",
  accent: "violet",
  contactPhotos: false,
  calendar: false,
  calendarView: "week",
  calendarVisibility: {},
  calendarReminders: true,
  mailAgenda: true,
  mailAgendaFolded: false,
  people: false,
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
    collapsedLabels: strings(raw.collapsedLabels).map(firstAccount),
    templates: templates(raw.templates),
    nudges: bool(raw.nudges, DEFAULTS.nudges),
    readingPane: READING_PANES.includes(raw.readingPane as ReadingPane) ? raw.readingPane! : DEFAULTS.readingPane,
    accent: ACCENTS.includes(raw.accent as Accent) ? raw.accent! : DEFAULTS.accent,
    contactPhotos: bool(raw.contactPhotos, DEFAULTS.contactPhotos),
    calendar: bool(raw.calendar, DEFAULTS.calendar),
    calendarView: CALENDAR_VIEWS.includes(raw.calendarView as CalendarView) ? raw.calendarView! : DEFAULTS.calendarView,
    calendarVisibility: visibility(raw.calendarVisibility),
    calendarReminders: bool(raw.calendarReminders, DEFAULTS.calendarReminders),
    mailAgenda: bool(raw.mailAgenda, DEFAULTS.mailAgenda),
    mailAgendaFolded: bool(raw.mailAgendaFolded, DEFAULTS.mailAgendaFolded),
    people: bool(raw.people, DEFAULTS.people),
  };
}

/** The accent is a data attribute on the page; index.css has the colors. */
function applyAccent(a: Accent) {
  if (a === "violet") delete document.documentElement.dataset.accent;
  else document.documentElement.dataset.accent = a;
}

function visibility(v: unknown): Record<string, boolean> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(
    Object.entries(v)
      .filter(([, on]) => typeof on === "boolean")
      .map(([id, on]) => [firstAccount(id), on]),
  );
}

/** Saved before there were several accounts, an ID or label path was the
 * first account's; now they say whose they are ("1:…"). */
function firstAccount(id: string): string {
  return /^\d+:/.test(id) ? id : `1:${id}`;
}

function templates(v: unknown): Template[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (t): t is Template =>
      !!t && typeof t.id === "string" && typeof t.name === "string" && typeof t.html === "string",
  );
}

// Older versions had a darkEmails checkbox: on meant "match the app theme".
function emailColors(raw: Partial<Prefs> & { darkEmails?: unknown }): EmailColors {
  if (raw.emailColors === "original" || raw.emailColors === "theme" || raw.emailColors === "dark") return raw.emailColors;
  return raw.darkEmails === true ? "theme" : DEFAULTS.emailColors;
}

let prefs = load();
applyAccent(prefs.accent);
const listeners = new Set<() => void>();

export const getPrefs = () => prefs;

export function setPrefs(change: Partial<Prefs>) {
  prefs = { ...prefs, ...change };
  if (change.accent) applyAccent(prefs.accent);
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
