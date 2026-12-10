import { useMemo } from "react";
import { ChevronRight } from "lucide-react";
import { titleOf } from "@/components/calendar/event-chip";
import { useNow } from "@/components/calendar/time-grid";
import { ItemButton } from "@/components/ui/item-button";
import { openCalendarEvent, setAppModule } from "@/lib/app-module";
import {
  addDays,
  eventColor,
  eventTimes,
  fmtTime,
  startOfDay,
  useCalendarData,
  useEvents,
  useUse24h,
} from "@/lib/calendar";
import { setPrefs, usePrefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import type { CalEvent } from "../../bindings/uvromail/internal/mail/models";

// The most events listed; the rest are a click away in Calendar.
const MAX_SHOWN = 4;

/** What's left of today's events (or tomorrow's), at the bottom of the Mail sidebar. */
export function TodayAgenda() {
  const prefs = usePrefs();
  const { data } = useCalendarData(true);
  const use24h = useUse24h(true);
  const now = useNow();
  const today = startOfDay(now);
  const from = today.getTime();
  const [start, end] = useMemo(() => [new Date(from), addDays(new Date(from), 2)], [from]);
  const calendars = useMemo(() => new Map((data?.calendars ?? []).map((c) => [c.id, c])), [data]);
  const ids = useMemo(
    () =>
      (data?.calendars ?? [])
        .filter((c) => prefs.calendarVisibility[c.id] ?? (c.selected || c.primary))
        .map((c) => c.id),
    [data, prefs.calendarVisibility],
  );
  const { events, ready } = useEvents(ids, start, end);

  const tomorrow = addDays(today, 1);
  const going = events.filter((e) => e.status !== "cancelled" && e.myResponse !== "declined");
  const onDay = (day: Date) =>
    going
      .filter((e) => {
        const t = eventTimes(e);
        return t.start < addDays(day, 1) && t.end > day && (e.allDay || t.end > now);
      })
      .sort((a, b) => Number(b.allDay) - Number(a.allDay) || eventTimes(a).start.getTime() - eventTimes(b).start.getTime());
  const left = onDay(today);
  const showTomorrow = left.length === 0;
  const list = showTomorrow ? onDay(tomorrow) : left;
  const folded = prefs.mailAgendaFolded;

  return (
    <section aria-label="Today's agenda" className="w-full border-t pt-2 pb-1">
      <button
        type="button"
        aria-expanded={!folded}
        onClick={() => setPrefs({ mailAgendaFolded: !folded })}
        className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <ChevronRight className={cn("size-3.5 transition-transform", !folded && "rotate-90")} />
        <span className="flex-1 text-left">Today</span>
        <span className="font-normal">{now.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</span>
      </button>
      {!folded && (
        <div className="mt-1 space-y-0.5">
          {!ready && events.length === 0 ? (
            <p className="px-1.5 py-1 text-xs text-muted-foreground">Loading…</p>
          ) : (
            <>
              {showTomorrow && (
                <p className="px-1.5 py-1 text-xs text-muted-foreground">
                  Nothing else today.{list.length > 0 && " Tomorrow:"}
                </p>
              )}
              {list.slice(0, MAX_SHOWN).map((e) => (
                <AgendaRow key={`${e.calendarId}:${e.id}`} event={e} now={now} use24h={use24h} color={eventColor(e, calendars)} />
              ))}
              {list.length > MAX_SHOWN && (
                <button
                  type="button"
                  onClick={() => {
                    setPrefs({ calendarView: "day" });
                    setAppModule("calendar");
                  }}
                  className="px-1.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
                >
                  {list.length - MAX_SHOWN} more in Calendar
                </button>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function AgendaRow({ event: e, now, use24h, color }: { event: CalEvent; now: Date; use24h: boolean; color: string }) {
  const { start, end } = eventTimes(e);
  const ongoing = !e.allDay && start <= now && end > now;
  const minutes = Math.round((start.getTime() - now.getTime()) / 60_000);
  const when = e.allDay ? "All day" : ongoing ? "Now" : minutes <= 30 ? `In ${minutes} min` : fmtTime(start, use24h);
  return (
    <ItemButton
      onClick={() => openCalendarEvent({ calendarId: e.calendarId, eventId: e.id, start: e.start })}
      className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs hover:bg-sidebar-accent"
      title={titleOf(e)}
    >
      <span aria-hidden className="h-7 w-[3px] shrink-0 rounded-full" style={{ background: color }} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{titleOf(e)}</span>
        <span className={cn("block truncate text-muted-foreground", (ongoing || (!e.allDay && minutes <= 30)) && "text-primary")}>
          {when}
          {e.location && ` · ${e.location}`}
        </span>
      </span>
    </ItemButton>
  );
}
