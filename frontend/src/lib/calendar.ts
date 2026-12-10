import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Events } from "@wailsio/runtime";
import { errorMessage } from "@/lib/format";
import { CalendarService } from "../../bindings/uvromail/internal/mail";
import type { CalEvent, Calendar, CalendarSettings } from "../../bindings/uvromail/internal/mail/models";

export type CalendarView = "day" | "workweek" | "week" | "month" | "agenda";
export const CALENDAR_VIEWS: CalendarView[] = ["day", "workweek", "week", "month", "agenda"];
export const VIEW_NAMES: Record<CalendarView, string> = {
  day: "Day",
  workweek: "Work week",
  week: "Week",
  month: "Month",
  agenda: "Agenda",
};

// --- dates, in local time ---

export function startOfDay(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

/** Calendar days later (not 24-hour steps, so clock changes don't matter). */
export function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

export function addMonths(d: Date, n: number) {
  const first = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  first.setDate(Math.min(d.getDate(), last));
  return first;
}

export function startOfWeek(d: Date, weekStart: number) {
  const s = startOfDay(d);
  return addDays(s, -((s.getDay() - weekStart + 7) % 7));
}

export const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const pad = (n: number) => String(n).padStart(2, "0");

/** YYYY-MM-DD in local time. */
export const dateKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function parseDateKey(s: string) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** RFC 3339 with this computer's offset. */
export function toRFC3339(d: Date) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const a = Math.abs(off);
  return `${dateKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:00${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

export const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The days a view shows around a date ([start, end) and each day). */
export function viewRange(view: CalendarView, anchor: Date, weekStart: number) {
  let start: Date;
  let count: number;
  switch (view) {
    case "day":
      start = startOfDay(anchor);
      count = 1;
      break;
    case "workweek":
      start = startOfWeek(anchor, 1);
      count = 5;
      break;
    case "week":
      start = startOfWeek(anchor, weekStart);
      count = 7;
      break;
    case "month": {
      const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
      start = startOfWeek(first, weekStart);
      const daysIn = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate();
      const lead = Math.round((first.getTime() - start.getTime()) / 864e5);
      count = Math.ceil((lead + daysIn) / 7) * 7;
      break;
    }
    case "agenda":
      start = startOfDay(anchor);
      count = 28;
      break;
  }
  const days = Array.from({ length: count }, (_, i) => addDays(start, i));
  return { start, end: addDays(start, count), days };
}

/** Moves a view's date back or forward one step. */
export function stepAnchor(view: CalendarView, anchor: Date, dir: 1 | -1) {
  switch (view) {
    case "day":
      return addDays(anchor, dir);
    case "workweek":
    case "week":
      return addDays(anchor, 7 * dir);
    case "month":
      return addMonths(anchor, dir);
    case "agenda":
      return addDays(anchor, 28 * dir);
  }
}

// --- formatting ---

export function fmtTime(d: Date, use24h: boolean) {
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", hour12: !use24h });
}

/** "9 AM" / "09:00" for the hour labels down the side. */
export function fmtHour(h: number, use24h: boolean) {
  const d = new Date(2000, 0, 1, h);
  return use24h ? `${pad(h)}:00` : d.toLocaleTimeString(undefined, { hour: "numeric", hour12: true });
}

export function rangeTitle(view: CalendarView, days: Date[]) {
  const a = days[0];
  const b = days[days.length - 1];
  if (view === "day") return a.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  if (view === "month") {
    const mid = days[Math.floor(days.length / 2)];
    return mid.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  }
  // "Dec 7 – 13, 2026", "Nov 30 – Dec 6, 2026", in the user's own date order.
  const fmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
  return (fmt as Intl.DateTimeFormat & { formatRange(a: Date, b: Date): string }).formatRange(a, b);
}

/** "Mon, Dec 7, 9:00 – 10:00 AM" and the like. */
export function whenText(e: CalEvent, use24h: boolean) {
  const { start, end } = eventTimes(e);
  const day = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  if (e.allDay) {
    const last = addDays(end, -1);
    return sameDay(start, last) ? `${day(start)} · All day` : `${day(start)} – ${day(last)}`;
  }
  if (sameDay(start, end)) return `${day(start)}, ${fmtTime(start, use24h)} – ${fmtTime(end, use24h)}`;
  return `${day(start)}, ${fmtTime(start, use24h)} – ${day(end)}, ${fmtTime(end, use24h)}`;
}

// --- events ---

export function eventTimes(e: CalEvent) {
  if (e.allDay) return { start: parseDateKey(e.start), end: parseDateKey(e.end) };
  return { start: new Date(e.start), end: new Date(e.end) };
}

/** Whether an event shows in the all-day row (all-day or a day or longer). */
export function isAllDayRow(e: CalEvent) {
  if (e.allDay) return true;
  const { start, end } = eventTimes(e);
  return end.getTime() - start.getTime() >= 864e5;
}

export function overlapsDay(e: CalEvent, day: Date) {
  const { start, end } = eventTimes(e);
  const next = addDays(day, 1);
  return start < next && (end > day || (end.getTime() === start.getTime() && sameDay(start, day)));
}

export type PlacedEvent = {
  event: CalEvent;
  /** Minutes from midnight. */
  top: number;
  height: number;
  col: number;
  cols: number;
  /** The event runs on from the day before / into the next day. */
  continuesBefore: boolean;
  continuesAfter: boolean;
};

const MIN_HEIGHT = 20; // minutes, so short events stay clickable

/** Places a day's timed events in columns where they overlap. */
export function layoutDay(events: CalEvent[], day: Date): PlacedEvent[] {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = addDays(day, 1).getTime();
  const items = events
    .filter((e) => !isAllDayRow(e) && overlapsDay(e, day))
    .map((event) => {
      const { start, end } = eventTimes(event);
      const s = Math.max(start.getTime(), dayStart);
      const en = Math.min(Math.max(end.getTime(), start.getTime()), dayEnd);
      const top = (s - dayStart) / 6e4;
      const height = Math.max((en - s) / 6e4, MIN_HEIGHT);
      return {
        event,
        top,
        height,
        col: 0,
        cols: 1,
        continuesBefore: start.getTime() < dayStart,
        continuesAfter: end.getTime() > dayEnd,
      };
    })
    .sort((a, b) => a.top - b.top || b.height - a.height);

  // Groups of events that overlap each other share the width.
  let group: PlacedEvent[] = [];
  let groupEnd = -1;
  let colEnds: number[] = [];
  const finish = () => {
    for (const p of group) p.cols = colEnds.length;
    group = [];
    colEnds = [];
  };
  for (const p of items) {
    if (p.top >= groupEnd) {
      finish();
      groupEnd = -1;
    }
    let col = colEnds.findIndex((end) => end <= p.top);
    if (col < 0) {
      col = colEnds.length;
      colEnds.push(0);
    }
    colEnds[col] = p.top + p.height;
    p.col = col;
    group.push(p);
    groupEnd = Math.max(groupEnd, p.top + p.height);
  }
  finish();
  return items;
}

/** An event's color: its own, else its calendar's. */
export function eventColor(e: CalEvent, calendars: Map<string, Calendar>) {
  return e.color || calendars.get(e.calendarId)?.color || "var(--primary)";
}

// --- reminders ---

/** "1 hour 30 minutes", "2 days", "1 week". */
export function amountText(minutes: number) {
  const unit = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n} ${one}s`);
  if (minutes < 60) return unit(minutes, "minute");
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${unit(h, "hour")} ${unit(m, "minute")}` : unit(h, "hour");
  }
  if (minutes % (7 * 24 * 60) === 0) return unit(minutes / (7 * 24 * 60), "week");
  return unit(Math.round(minutes / (24 * 60)), "day");
}

/**
 * When a reminder comes: minutes before a timed event's start, or before
 * midnight starting an all-day one ("The day before at 5 PM").
 */
export function reminderText(minutes: number, allDay: boolean, use24h: boolean) {
  if (!allDay) return minutes === 0 ? "At the start" : `${amountText(minutes)} before`;
  const days = Math.ceil(minutes / (24 * 60));
  const at = fmtTime(new Date(2000, 0, 1, 0, days * 24 * 60 - minutes), use24h);
  if (days === 0) return "At the start of the day";
  if (days === 1) return `The day before at ${at}`;
  return `${days % 7 === 0 ? amountText(days * 24 * 60) : `${days} days`} before at ${at}`;
}

/** Reminders to pick from, in minutes. */
export const TIMED_REMINDERS = [0, 5, 10, 15, 30, 60, 120, 24 * 60, 2 * 24 * 60, 7 * 24 * 60];
/** The day before at 5 PM or 9 AM, 2 days or a week before at 9 AM. */
export const ALL_DAY_REMINDERS = [420, 900, 2340, 10980];

// --- repeating ---

/** Which events of a series a change is for. */
export type Scope = "one" | "following" | "all";

export type Repeat = "none" | "daily" | "weekdays" | "weekly" | "monthly" | "yearly" | "custom";
const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

export function repeatRules(repeat: Repeat, start: Date): string[] | null {
  switch (repeat) {
    case "none":
      return [];
    case "daily":
      return ["RRULE:FREQ=DAILY"];
    case "weekdays":
      return ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"];
    case "weekly":
      return [`RRULE:FREQ=WEEKLY;BYDAY=${BYDAY[start.getDay()]}`];
    case "monthly":
      return [`RRULE:FREQ=MONTHLY;BYMONTHDAY=${start.getDate()}`];
    case "yearly":
      return ["RRULE:FREQ=YEARLY"];
    case "custom":
      return null; // left as it is
  }
}

/** Which of the simple choices a series' rules are. */
export function repeatOf(rules: string[] | null | undefined, start: Date): Repeat {
  const r = (rules ?? []).filter((x) => x.startsWith("RRULE:"));
  if (r.length === 0) return "none";
  if (r.length > 1 || (rules ?? []).length !== r.length) return "custom";
  for (const choice of ["daily", "weekdays", "weekly", "monthly", "yearly"] as Repeat[]) {
    if (repeatRules(choice, start)?.[0] === r[0]) return choice;
  }
  return "custom";
}

export function repeatLabel(repeat: Repeat, start: Date) {
  switch (repeat) {
    case "none":
      return "Doesn't repeat";
    case "daily":
      return "Every day";
    case "weekdays":
      return "Every weekday (Monday to Friday)";
    case "weekly":
      return `Every week on ${start.toLocaleDateString(undefined, { weekday: "long" })}`;
    case "monthly":
      return `Every month on day ${start.getDate()}`;
    case "yearly":
      return `Every year on ${start.toLocaleDateString(undefined, { month: "long", day: "numeric" })}`;
    case "custom":
      return "Custom (set in Google Calendar)";
  }
}

// --- loading ---

/** Bumped after a change so every view loads its events again. */
let version = 0;
const versionListeners = new Set<() => void>();
export function refreshEvents() {
  version++;
  versionListeners.forEach((f) => f());
}
// An account added or removed brings or takes its calendars.
let watchingAccounts = false;
const useVersion = () =>
  useSyncExternalStore(
    (f) => {
      if (!watchingAccounts) {
        watchingAccounts = true;
        Events.On("accounts:changed", refreshEvents);
      }
      versionListeners.add(f);
      return () => versionListeners.delete(f);
    },
    () => version,
  );

/** The error Google Calendar gives when it can't be reached. */
export const isOfflineError = (message: string) => message.toLowerCase().includes("can't reach google calendar");

export type CalendarData = {
  calendars: Calendar[];
  settings: CalendarSettings;
};

/** Your calendars and Calendar settings. */
export function useCalendarData(enabled: boolean) {
  const [data, setData] = useState<CalendarData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const v = useVersion();
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    Promise.all([CalendarService.Calendars(), CalendarService.Settings()])
      .then(([calendars, settings]) => {
        if (cancelled) return;
        setData({ calendars: calendars ?? [], settings });
        setError(null);
      })
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [enabled, v]);
  return { data, error };
}

const REFRESH_EVERY = 5 * 60_000;

/**
 * The events of calendars in [start, end): the ones saved on this computer
 * at once, then Google's. offline is set while Google can't be reached.
 */
export function useEvents(calendarIds: string[], start: Date, end: Date) {
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [tick, setTick] = useState(0);
  const v = useVersion();
  const key = `${calendarIds.join(",")}|${start.getTime()}|${end.getTime()}`;
  const shown = useRef("");

  // Again when the window comes back and every few minutes.
  useEffect(() => {
    const again = () => setTick((t) => t + 1);
    const timer = setInterval(again, REFRESH_EVERY);
    window.addEventListener("focus", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, []);

  useEffect(() => {
    if (calendarIds.length === 0) {
      setEvents([]);
      shown.current = key;
      return;
    }
    let cancelled = false;
    let live = false;
    setLoading(true);
    if (shown.current !== key) {
      CalendarService.CachedEvents(calendarIds, start.getTime(), end.getTime())
        .then((list) => {
          if (cancelled || live || !list?.length) return;
          setEvents(list);
          shown.current = key;
        })
        .catch(() => {}); // Google's come anyway
    }
    CalendarService.Events(calendarIds, start.getTime(), end.getTime())
      .then((list) => {
        live = true;
        if (cancelled) return;
        setEvents(list ?? []);
        shown.current = key;
        setError(null);
        setOffline(false);
      })
      .catch((e) => {
        live = true;
        if (cancelled) return;
        const message = errorMessage(e);
        if (isOfflineError(message)) {
          setOffline(true);
          setError(null);
          // What's saved, or nothing: the view shows this range either way.
          if (shown.current !== key) {
            setEvents([]);
            shown.current = key;
            CalendarService.CachedEvents(calendarIds, start.getTime(), end.getTime())
              .then((list) => !cancelled && setEvents(list ?? []))
              .catch(() => {});
          }
        } else {
          setError(message);
        }
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key covers them
  }, [key, v, tick]);

  // Events of another range aren't shown while this one loads.
  const ready = shown.current === key;
  return { events: ready ? events : [], loading, error, offline, ready };
}

let savedUse24h: boolean | null = null;

/** Whether Google Calendar shows times on a 24-hour clock (asked once). */
export function useUse24h(enabled: boolean) {
  const [use24h, setUse24h] = useState(savedUse24h ?? false);
  useEffect(() => {
    if (!enabled) return;
    if (savedUse24h !== null) {
      setUse24h(savedUse24h);
      return;
    }
    let cancelled = false;
    CalendarService.Settings()
      .then((s) => {
        savedUse24h = s.use24h;
        if (!cancelled) setUse24h(s.use24h);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return use24h;
}
