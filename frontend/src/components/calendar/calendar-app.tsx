import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, CloudOff, Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { AgendaView } from "@/components/calendar/agenda-view";
import { eventKey, titleOf } from "@/components/calendar/event-chip";
import { type EventDraft, EventEditor } from "@/components/calendar/event-editor";
import { EventPeek } from "@/components/calendar/event-peek";
import { AddCalendarMenu, CalendarMenu } from "@/components/calendar/manage-calendars";
import { AccountMenu } from "@/components/account-menu";
import { MiniMonth } from "@/components/calendar/mini-month";
import { MonthView } from "@/components/calendar/month-view";
import { TimeGrid } from "@/components/calendar/time-grid";
import { confirmDialog } from "@/components/app-dialogs";
import { CheckboxField } from "@/components/checkbox-field";
import { ErrorBox } from "@/components/error-box";
import { IconButton, Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { appActions, useEventRequest } from "@/lib/app-module";
import {
  addDays,
  CALENDAR_VIEWS,
  type CalendarView,
  dateKey,
  eventColor,
  eventTimes,
  localTimeZone,
  parseDateKey,
  rangeTitle,
  refreshEvents,
  type Scope,
  stepAnchor,
  toRFC3339,
  useCalendarData,
  useEvents,
  VIEW_NAMES,
  viewRange,
} from "@/lib/calendar";
import { errorMessage } from "@/lib/format";
import { notifyError } from "@/lib/notify";
import { setPrefs, usePrefs } from "@/lib/prefs";
import { useShortcuts } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useAccounts } from "@/lib/accounts";
import { CalendarService } from "../../../bindings/uvromail/internal/mail";
import type { CalEvent, Calendar } from "../../../bindings/uvromail/internal/mail/models";

/**
 * Calls then with an event's chip once it's drawn (Calendar may only just
 * have opened), or with null if it isn't within a second.
 */
function whenDrawn(key: string, then: (el: HTMLElement | null) => void, frames = 60) {
  const el = document.querySelector<HTMLElement>(`[data-event-key="${CSS.escape(key)}"]`);
  if (el && el.getBoundingClientRect().width > 0) then(el);
  else if (frames <= 0) then(null);
  else requestAnimationFrame(() => whenDrawn(key, then, frames - 1));
}

/** Google Calendar, beside Mail. */
export function CalendarApp({ active }: { active: boolean }) {
  const { calendar } = usePrefs();
  return calendar ? <CalendarMain active={active} /> : <ConnectCalendar />;
}

/** Shown until Google Calendar is connected. */
function ConnectCalendar() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function connect() {
    setBusy(true);
    setError(null);
    try {
      await CalendarService.Enable();
      setPrefs({ calendar: true });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-md space-y-4 text-center">
        <CalendarDays className="mx-auto size-10 text-primary" />
        <h1 className="text-xl font-semibold">Your Google Calendar, next to your mail</h1>
        <p className="text-sm text-muted-foreground">
          See your calendars by day, week or month, add and change events, and answer invitations. Google will ask you
          to let Uvro Mail see your calendars and edit their events. It can't delete or share your calendars.
        </p>
        <Button onClick={() => void connect()} disabled={busy}>
          {busy && <Loader2 className="animate-spin" />} Connect Google Calendar
        </Button>
        {busy && <p className="text-xs text-muted-foreground">If your browser opens, allow access there and come back.</p>}
        {error && <ErrorBox text={error} className="text-left" />}
        <p className="text-xs text-muted-foreground">
          The Google Calendar API must be turned on in your Google Cloud project (APIs &amp; Services → Library).
        </p>
      </div>
    </div>
  );
}

type Peek = { event: CalEvent; rect: DOMRect };
type Change = { scope: Scope; notify: boolean };
type ChangeAsk = {
  title: string;
  description?: string;
  action: string;
  /** The events of a series it can be for; none: no choice. */
  scopes: Scope[];
  /** Offer to email the guests. */
  guests: boolean;
  destructive?: boolean;
  resolve: (c: Change | null) => void;
};

const ALL_SCOPES: Scope[] = ["one", "following", "all"];

/** You organize it, and there are guests to tell about changes. */
const hasGuests = (e: CalEvent) => !e.myResponse && (e.attendees ?? []).some((a) => !a.self && !a.resource);

function CalendarMain({ active }: { active: boolean }) {
  const prefs = usePrefs();
  // With several accounts, each one's calendars are listed under it.
  const signedIn = useAccounts().filter((a) => a.signedIn);
  const [reminderView, setReminderView] = useState<CalendarView | null>(null);
  const view = reminderView ?? prefs.calendarView;
  const [anchor, setAnchor] = useState(() => new Date());
  const [peek, setPeek] = useState<Peek | null>(null);
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [changeAsk, setChangeAsk] = useState<ChangeAsk | null>(null);
  // Events dragged to new times, shown there until Google has them.
  const [moved, setMoved] = useState<Map<string, CalEvent>>(() => new Map());
  const { data, error: dataError } = useCalendarData(true);
  const mainRef = useRef<HTMLElement>(null);

  const settings = data?.settings;
  const weekStart = settings?.weekStart ?? 0;
  const use24h = settings?.use24h ?? false;
  const calendars = useMemo(() => data?.calendars ?? [], [data]);
  const byId = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const visible = (c: Calendar) => prefs.calendarVisibility[c.id] ?? (c.selected || c.primary);
  const visibleIds = calendars.filter(visible).map((c) => c.id);
  const range = viewRange(view, anchor, weekStart);
  const { events: loaded, loading, error, offline, ready } = useEvents(visibleIds, range.start, range.end);
  const events = useMemo(
    () => (moved.size ? loaded.map((e) => moved.get(eventKey(e)) ?? e) : loaded),
    [loaded, moved],
  );
  // Google's events have the moves once they're loaded again.
  useEffect(() => setMoved((m) => (m.size ? new Map() : m)), [loaded]);
  const defaultCalendar = calendars.find((c) => c.primary && c.canWrite) ?? calendars.find((c) => c.canWrite);

  const setView = (v: CalendarView) => {
    setReminderView(null);
    setPrefs({ calendarView: v });
  };
  const today = () => setAnchor(new Date());
  const step = (dir: 1 | -1) => setAnchor((a) => stepAnchor(view, a, dir));

  function openEvent(e: CalEvent, el: HTMLElement | null) {
    // Scrolled to, so the details show beside it.
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    let rect = el?.getBoundingClientRect();
    if (!rect) {
      // Not on screen: by the top of the view.
      const m = mainRef.current?.getBoundingClientRect();
      const area = m && m.width > 0 ? m : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
      rect = new DOMRect(area.left + area.width / 2 - 192, area.top + 56, 1, 1);
    }
    setPeek({ event: e, rect });
  }

  // A clicked reminder: go to its day and show it.
  const [request, requestDone] = useEventRequest();
  useEffect(() => {
    if (!request) return;
    const start = request.start.length === 10 ? parseDateKey(request.start) : new Date(request.start);
    if (Number.isNaN(start.getTime())) return;
    const target = viewRange(prefs.calendarView, start, weekStart);
    setReminderView(start < target.start || start >= target.end ? "day" : null);
    setAnchor(start);
  }, [request, prefs.calendarView, weekStart]);
  useEffect(() => {
    if (!request || !active || !ready) return;
    const start = request.start.length === 10 ? parseDateKey(request.start) : new Date(request.start);
    if (start < range.start || start >= range.end) return; // not there yet
    const e = events.find((x) => x.id === request.eventId && x.calendarId === request.calendarId);
    if (e) {
      requestDone();
      whenDrawn(eventKey(e), (el) => openEvent(e, el));
    } else if (!loading) {
      requestDone();
      CalendarService.Event(request.calendarId, request.eventId)
        .then((ev) => openEvent(ev, null))
        .catch(notifyError);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs as the events come in
  }, [request, active, ready, loading, events]);

  /** Asks which events a change is for and whether to tell the guests. */
  function askChange(ask: Omit<ChangeAsk, "resolve">): Promise<Change | null> {
    return new Promise((resolve) => setChangeAsk({ ...ask, resolve }));
  }

  function newEvent(start: Date, allDay: boolean) {
    if (!defaultCalendar) {
      toast.error("None of your calendars can take new events.");
      return;
    }
    setPeek(null);
    setDraft({
      event: null,
      scope: "one",
      calendarId: defaultCalendar.id,
      allDay,
      start,
      end: allDay ? start : new Date(start.getTime() + 60 * 60_000),
      recurrence: null,
    });
  }

  function newEventNow() {
    const start = new Date();
    start.setMinutes(start.getMinutes() < 30 ? 30 : 60, 0, 0);
    // On the day being looked at, if it isn't today.
    if (view === "day") start.setFullYear(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
    newEvent(start, false);
  }

  async function editEvent(e: CalEvent) {
    let scope: Scope = "one";
    if (e.recurringEventId) {
      const c = await askChange({ title: "Edit a repeating event", action: "Edit", scopes: ALL_SCOPES, guests: false });
      if (!c) return;
      scope = c.scope;
    }
    setPeek(null);
    let recurrence: string[] | null = e.recurrence ?? null;
    if (scope !== "one") {
      try {
        recurrence = (await CalendarService.Event(e.calendarId, e.recurringEventId)).recurrence ?? null;
      } catch (err) {
        notifyError(err);
        return;
      }
    }
    const { start, end } = eventTimes(e);
    setDraft({
      event: e,
      scope,
      calendarId: e.calendarId,
      allDay: e.allDay,
      start,
      end: e.allDay ? addDays(end, -1) : end,
      recurrence,
    });
  }

  async function deleteEvent(e: CalEvent) {
    const guests = hasGuests(e);
    let change: Change | null;
    if (e.recurringEventId) {
      change = await askChange({
        title: "Delete a repeating event",
        action: "Delete",
        scopes: ALL_SCOPES,
        guests,
        destructive: true,
      });
    } else {
      const ok = await confirmDialog({
        title: `Delete “${titleOf(e)}”?`,
        description: guests ? "The guests will be emailed that it's cancelled." : "It's removed from your calendar.",
        confirmLabel: "Delete",
        destructive: true,
      });
      change = ok ? { scope: "one", notify: guests } : null;
    }
    if (!change) return;
    setPeek(null);
    try {
      await CalendarService.DeleteEvent(e.calendarId, e.id, change.scope, change.notify);
      toast(
        { one: "Event deleted", following: "This and the following events deleted", all: "Series deleted" }[change.scope],
      );
      refreshEvents();
    } catch (err) {
      notifyError(err);
    }
  }

  async function respond(e: CalEvent, answer: string) {
    let series = false;
    if (e.recurringEventId) {
      const c = await askChange({ title: "Answer a repeating event", action: "Answer", scopes: ["one", "all"], guests: false });
      if (!c) return;
      series = c.scope === "all";
    }
    try {
      const saved = await CalendarService.Respond(e.calendarId, e.id, answer, series);
      setPeek((p) => (p && p.event.id === e.id ? { ...p, event: saved } : p));
      refreshEvents();
    } catch (err) {
      notifyError(err);
    }
  }

  /** An event dragged to new times (all-day ones: new days, end exclusive). */
  async function moveEvent(e: CalEvent, start: Date, end: Date) {
    const guests = hasGuests(e);
    let change: Change = { scope: "one", notify: false };
    if (e.recurringEventId || guests) {
      // Same start: the end was dragged.
      const resized = eventTimes(e).start.getTime() === start.getTime();
      const c = await askChange({
        title: resized
          ? e.recurringEventId
            ? "Change a repeating event"
            : `Change when “${titleOf(e)}” ends?`
          : e.recurringEventId
            ? "Move a repeating event"
            : `Move “${titleOf(e)}”?`,
        action: resized ? "Change" : "Move",
        scopes: e.recurringEventId ? ALL_SCOPES : [],
        guests,
      });
      if (!c) return;
      change = c;
    }
    const fmt = (d: Date) => (e.allDay ? dateKey(d) : toRFC3339(d));
    const key = eventKey(e);
    setMoved((m) => new Map(m).set(key, { ...e, start: fmt(start), end: fmt(end) }));
    try {
      await CalendarService.MoveEvent({
        calendarId: e.calendarId,
        id: e.id,
        allDay: e.allDay,
        start: fmt(start),
        end: fmt(end),
        timeZone: e.timeZone || localTimeZone(),
        scope: change.scope,
        notify: change.notify,
      });
      refreshEvents();
    } catch (err) {
      notifyError(err);
      setMoved((m) => {
        const next = new Map(m);
        next.delete(key);
        return next;
      });
    }
  }

  useShortcuts(
    {
      t: today,
      j: () => step(1),
      n: () => step(1),
      k: () => step(-1),
      p: () => step(-1),
      d: () => setView("day"),
      x: () => setView("workweek"),
      w: () => setView("week"),
      m: () => setView("month"),
      a: () => setView("agenda"),
      c: newEventNow,
      "ctrl+,": () => appActions.openSettings(),
    },
    active,
  );

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        {dataError ? (
          <ErrorBox text={dataError} onRetry={refreshEvents} className="max-w-md" />
        ) : (
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        )}
      </div>
    );
  }

  const mine = calendars.filter((c) => c.canWrite);
  const others = calendars.filter((c) => !c.canWrite);
  const peekCalendar = peek ? byId.get(peek.event.calendarId) : undefined;

  return (
    <div className="flex h-full overflow-hidden bg-background text-foreground">
      <aside className="flex w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar">
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3">
        <Button onClick={newEventNow} disabled={!defaultCalendar}>
          <Plus /> New event
        </Button>
        <MiniMonth anchor={anchor} weekStart={weekStart} shown={range.days} onPick={setAnchor} />
        {signedIn.length > 1 ? (
          // Each account's own calendars under its address.
          signedIn.map((a) => {
            const list = mine.filter((c) => c.account === a.key);
            return (
              list.length > 0 && <CalendarList key={a.key} title={a.email} list={list} visible={visible} addTo={a.key} />
            );
          })
        ) : (
          <CalendarList title="My calendars" list={mine} visible={visible} addTo={signedIn[0]?.key} />
        )}
        {others.length > 0 && <CalendarList title="Other calendars" list={others} visible={visible} />}
        </div>
        <div className="mx-3 border-t border-sidebar-border py-2">
          <AccountMenu />
        </div>
      </aside>

      <main ref={mainRef} className="@container flex min-w-0 flex-1 flex-col">
        <header className="app-toolbar flex shrink-0 flex-wrap items-center gap-1 py-1.5 @min-[640px]:h-12 @min-[640px]:flex-nowrap @min-[640px]:py-0">
          <Button variant="outline" size="sm" onClick={today} className="mr-1">
            Today
          </Button>
          <IconButton label="Previous" tip="Previous (K)" onClick={() => step(-1)}>
            <ChevronLeft />
          </IconButton>
          <IconButton label="Next" tip="Next (J)" onClick={() => step(1)}>
            <ChevronRight />
          </IconButton>
          <h1 className="app-heading order-last min-w-0 basis-full pb-1 @min-[640px]:order-none @min-[640px]:ml-2 @min-[640px]:basis-auto @min-[640px]:truncate @min-[640px]:pb-0">{rangeTitle(view, range.days)}</h1>
          {loading && <Loader2 className="ml-1 size-4 shrink-0 animate-spin text-muted-foreground" aria-label="Loading" />}
          {offline && !loading && (
            <Tip label="Google Calendar can't be reached. These are the events saved on this computer; changes wait until you're back online.">
              <span className="ml-2 flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                <CloudOff className="size-3.5" /> Offline
              </span>
            </Tip>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Select value={view} onValueChange={(v) => setView(v as CalendarView)}>
              <SelectTrigger aria-label="Calendar view" className="@min-[640px]:hidden"><SelectValue /></SelectTrigger>
              <SelectContent>
                {CALENDAR_VIEWS.map((v) => <SelectItem key={v} value={v}>{VIEW_NAMES[v]}</SelectItem>)}
              </SelectContent>
            </Select>
            <div role="radiogroup" aria-label="View" className="hidden rounded-lg border p-0.5 @min-[640px]:flex">
              {CALENDAR_VIEWS.map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={view === v}
                  onClick={() => setView(v)}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
                    view === v && "app-nav-active",
                  )}
                >
                  {VIEW_NAMES[v]}
                </button>
              ))}
            </div>
            <IconButton label="Refresh" onClick={refreshEvents}>
              <RefreshCw />
            </IconButton>
          </div>
        </header>
        {error && <ErrorBox text={error} onRetry={refreshEvents} className="m-2" />}
        {view === "month" ? (
          <MonthView
            days={range.days}
            month={anchor.getMonth()}
            events={events}
            calendars={byId}
            use24h={use24h}
            onEvent={openEvent}
            onSlot={newEvent}
            onMove={moveEvent}
            onDay={(d) => {
              setAnchor(d);
              setView("day");
            }}
          />
        ) : view === "agenda" ? (
          <AgendaView days={range.days} events={events} calendars={byId} use24h={use24h} loading={loading} onEvent={openEvent} />
        ) : (
          <TimeGrid
            days={range.days}
            events={events}
            calendars={byId}
            use24h={use24h}
            onEvent={openEvent}
            onSlot={newEvent}
            onMove={moveEvent}
          />
        )}
      </main>

      <EventPeek
        event={peek?.event ?? null}
        anchor={peek?.rect ?? null}
        calendar={peekCalendar}
        color={peek ? eventColor(peek.event, byId) : ""}
        use24h={use24h}
        onClose={() => setPeek(null)}
        onEdit={(e) => void editEvent(e)}
        onDelete={(e) => void deleteEvent(e)}
        onRespond={respond}
      />
      <EventEditor
        draft={draft}
        calendars={calendars}
        use24h={use24h}
        onClose={() => setDraft(null)}
        onSaved={(e) => {
          setDraft(null);
          toast(`Saved “${titleOf(e)}”`);
          refreshEvents();
        }}
      />
      <ChangeDialog ask={changeAsk} onDone={() => setChangeAsk(null)} />
    </div>
  );
}

/** Calendars with a colored box to show or hide each. */
function CalendarList({ title, list, visible, addTo }: {
  title: string;
  list: Calendar[];
  visible: (c: Calendar) => boolean;
  /** The account a + by the title adds calendars to; none without it. */
  addTo?: string;
}) {
  const prefs = usePrefs();
  return (
    <section>
      <div className="mb-1 flex items-center gap-1 px-1">
        <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">{title}</h2>
        {addTo !== undefined && <AddCalendarMenu account={addTo} where={title} />}
      </div>
      <ul>
        {list.map((c) => {
          const on = visible(c);
          return (
            <li key={c.id} className="group flex items-center">
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() => setPrefs({ calendarVisibility: { ...prefs.calendarVisibility, [c.id]: !on } })}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-1.5 py-1 text-left text-sm hover:bg-sidebar-accent"
              >
                <span
                  aria-hidden
                  className="flex size-4 shrink-0 items-center justify-center rounded-[4px] border-2"
                  style={{ borderColor: c.color, background: on ? c.color : "transparent" }}
                >
                  {on && (
                    <svg viewBox="0 0 12 12" className="size-3" style={{ color: c.textColor || "white" }}>
                      <path d="M2.5 6.2 5 8.5l4.5-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                    </svg>
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
              </button>
              <CalendarMenu calendar={c} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const SCOPE_NAMES: Record<Scope, string> = {
  one: "This event",
  following: "This and following events",
  all: "All events",
};

/** Asks which events of a series a change is for, and whether to email the guests. */
function ChangeDialog({ ask, onDone }: { ask: ChangeAsk | null; onDone: () => void }) {
  const id = useId();
  const [scope, setScope] = useState<Scope>("one");
  const [notify, setNotify] = useState(true);
  useEffect(() => {
    if (!ask) return;
    setScope("one");
    setNotify(true);
  }, [ask]);

  const answer = (ok: boolean) => {
    ask?.resolve(ok ? { scope: ask.scopes.length > 0 ? scope : "one", notify: !!ask.guests && notify } : null);
    onDone();
  };

  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && answer(false)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{ask?.title}</DialogTitle>
          <DialogDescription className={cn(!ask?.description && "sr-only")}>
            {ask?.description ?? "Which events, and whether to tell the guests"}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(ev) => {
            ev.preventDefault();
            answer(true);
          }}
        >
          {ask && ask.scopes.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="sr-only">Which events</legend>
              {ask.scopes.map((s) => (
                <label key={s} htmlFor={`${id}-${s}`} className="flex cursor-pointer items-center gap-2.5 text-sm">
                  <input
                    id={`${id}-${s}`}
                    type="radio"
                    name={`${id}-scope`}
                    className="size-4 accent-primary"
                    checked={scope === s}
                    onChange={() => setScope(s)}
                  />
                  {SCOPE_NAMES[s]}
                </label>
              ))}
            </fieldset>
          )}
          {ask?.guests && <CheckboxField label="Email the guests about it" checked={notify} onChange={setNotify} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => answer(false)}>
              Cancel
            </Button>
            <Button type="submit" variant={ask?.destructive ? "destructive" : "default"} autoFocus>
              {ask?.action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
