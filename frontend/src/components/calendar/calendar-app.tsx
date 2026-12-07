import { useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { AgendaView } from "@/components/calendar/agenda-view";
import { titleOf } from "@/components/calendar/event-chip";
import { type EventDraft, EventEditor } from "@/components/calendar/event-editor";
import { EventPeek } from "@/components/calendar/event-peek";
import { MiniMonth } from "@/components/calendar/mini-month";
import { MonthView } from "@/components/calendar/month-view";
import { TimeGrid } from "@/components/calendar/time-grid";
import { confirmDialog } from "@/components/app-dialogs";
import { ErrorBox } from "@/components/error-box";
import { IconButton } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { appActions } from "@/lib/app-module";
import {
  addDays,
  CALENDAR_VIEWS,
  type CalendarView,
  eventColor,
  eventTimes,
  rangeTitle,
  refreshEvents,
  stepAnchor,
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
import { CalendarService } from "../../../bindings/uvromail/internal/mail";
import type { CalEvent, Calendar } from "../../../bindings/uvromail/internal/mail/models";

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
type ScopeAsk = { title: string; action: string; resolve: (series: boolean | null) => void };

function CalendarMain({ active }: { active: boolean }) {
  const prefs = usePrefs();
  const view = prefs.calendarView;
  const [anchor, setAnchor] = useState(() => new Date());
  const [peek, setPeek] = useState<Peek | null>(null);
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [scopeAsk, setScopeAsk] = useState<ScopeAsk | null>(null);
  const { data, error: dataError } = useCalendarData(true);

  const settings = data?.settings;
  const weekStart = settings?.weekStart ?? 0;
  const use24h = settings?.use24h ?? false;
  const calendars = useMemo(() => data?.calendars ?? [], [data]);
  const byId = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
  const visible = (c: Calendar) => prefs.calendarVisibility[c.id] ?? (c.selected || c.primary);
  const visibleIds = calendars.filter(visible).map((c) => c.id);
  const range = viewRange(view, anchor, weekStart);
  const { events, loading, error } = useEvents(visibleIds, range.start, range.end);
  const defaultCalendar = calendars.find((c) => c.primary && c.canWrite) ?? calendars.find((c) => c.canWrite);
  const lastPeekEl = useRef<HTMLElement | null>(null);

  const setView = (v: CalendarView) => setPrefs({ calendarView: v });
  const today = () => setAnchor(new Date());
  const step = (dir: 1 | -1) => setAnchor((a) => stepAnchor(view, a, dir));

  function openEvent(e: CalEvent, el: HTMLElement) {
    lastPeekEl.current = el;
    setPeek({ event: e, rect: el.getBoundingClientRect() });
  }

  /** "This event" (false) or "all events" (true); null if cancelled. Asked only for repeating events. */
  function askScope(e: CalEvent, title: string, action: string): Promise<boolean | null> {
    if (!e.recurringEventId) return Promise.resolve(false);
    return new Promise((resolve) => setScopeAsk({ title, action, resolve }));
  }

  function newEvent(start: Date, allDay: boolean) {
    if (!defaultCalendar) {
      toast.error("None of your calendars can take new events.");
      return;
    }
    setPeek(null);
    setDraft({
      event: null,
      series: false,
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
    const series = await askScope(e, "Edit a repeating event", "Edit");
    if (series === null) return;
    setPeek(null);
    let recurrence: string[] | null = e.recurrence ?? null;
    if (series) {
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
      series,
      calendarId: e.calendarId,
      allDay: e.allDay,
      start,
      end: e.allDay ? addDays(end, -1) : end,
      recurrence,
    });
  }

  async function deleteEvent(e: CalEvent) {
    let series = false;
    if (e.recurringEventId) {
      const choice = await askScope(e, "Delete a repeating event", "Delete");
      if (choice === null) return;
      series = choice;
    } else {
      const guests = (e.attendees ?? []).some((a) => !a.self && !a.resource);
      const ok = await confirmDialog({
        title: `Delete “${titleOf(e)}”?`,
        description: guests && !e.myResponse ? "The guests will be emailed that it's cancelled." : "It's removed from your calendar.",
        confirmLabel: "Delete",
        destructive: true,
      });
      if (!ok) return;
    }
    setPeek(null);
    try {
      await CalendarService.DeleteEvent(e.calendarId, e.id, series, !e.myResponse);
      toast(series ? "Series deleted" : "Event deleted");
      refreshEvents();
    } catch (err) {
      notifyError(err);
    }
  }

  async function respond(e: CalEvent, answer: string) {
    const series = await askScope(e, "Answer a repeating event", "Answer");
    if (series === null) return;
    try {
      const saved = await CalendarService.Respond(e.calendarId, e.id, answer, series);
      setPeek((p) => (p && p.event.id === e.id ? { ...p, event: saved } : p));
      refreshEvents();
    } catch (err) {
      notifyError(err);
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
      <aside className="flex w-64 shrink-0 flex-col gap-4 overflow-y-auto border-r bg-sidebar p-3">
        <Button onClick={newEventNow} disabled={!defaultCalendar}>
          <Plus /> New event
        </Button>
        <MiniMonth anchor={anchor} weekStart={weekStart} shown={range.days} onPick={setAnchor} />
        <CalendarList title="My calendars" list={mine} visible={visible} />
        {others.length > 0 && <CalendarList title="Other calendars" list={others} visible={visible} />}
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-1 border-b px-3">
          <Button variant="outline" size="sm" onClick={today} className="mr-1">
            Today
          </Button>
          <IconButton label="Previous" tip="Previous (K)" onClick={() => step(-1)}>
            <ChevronLeft />
          </IconButton>
          <IconButton label="Next" tip="Next (J)" onClick={() => step(1)}>
            <ChevronRight />
          </IconButton>
          <h1 className="ml-2 min-w-0 truncate text-base font-semibold">{rangeTitle(view, range.days)}</h1>
          {loading && <Loader2 className="ml-1 size-4 shrink-0 animate-spin text-muted-foreground" aria-label="Loading" />}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <div role="radiogroup" aria-label="View" className="flex rounded-lg border p-0.5">
              {CALENDAR_VIEWS.map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={view === v}
                  onClick={() => setView(v)}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
                    view === v && "bg-accent text-foreground",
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
            onDay={(d) => {
              setAnchor(d);
              setView("day");
            }}
          />
        ) : view === "agenda" ? (
          <AgendaView days={range.days} events={events} calendars={byId} use24h={use24h} loading={loading} onEvent={openEvent} />
        ) : (
          <TimeGrid days={range.days} events={events} calendars={byId} use24h={use24h} onEvent={openEvent} onSlot={newEvent} />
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
        onClose={() => setDraft(null)}
        onSaved={(e) => {
          setDraft(null);
          toast(`Saved “${titleOf(e)}”`);
          refreshEvents();
        }}
      />
      <ScopeDialog ask={scopeAsk} onDone={() => setScopeAsk(null)} />
    </div>
  );
}

/** Calendars with a colored box to show or hide each. */
function CalendarList({ title, list, visible }: { title: string; list: Calendar[]; visible: (c: Calendar) => boolean }) {
  const prefs = usePrefs();
  return (
    <section>
      <h2 className="mb-1 px-1 text-xs font-medium text-muted-foreground">{title}</h2>
      <ul>
        {list.map((c) => {
          const on = visible(c);
          return (
            <li key={c.id}>
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() => setPrefs({ calendarVisibility: { ...prefs.calendarVisibility, [c.id]: !on } })}
                className="flex w-full items-center gap-2.5 rounded-md px-1.5 py-1 text-left text-sm hover:bg-sidebar-accent"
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
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Asks whether a change is for this occurrence or the whole series. */
function ScopeDialog({ ask, onDone }: { ask: ScopeAsk | null; onDone: () => void }) {
  const answer = (series: boolean | null) => {
    ask?.resolve(series);
    onDone();
  };
  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && answer(null)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{ask?.title}</DialogTitle>
          <DialogDescription>Only this one, or every event in the series?</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:justify-between">
          <Button variant="outline" onClick={() => answer(null)}>
            Cancel
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => answer(false)}>
              {ask?.action} this event
            </Button>
            <Button onClick={() => answer(true)}>{ask?.action} all events</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
