import { CalendarX2, Video } from "lucide-react";
import { eventKey, titleOf } from "@/components/calendar/event-chip";
import { useNow } from "@/components/calendar/time-grid";
import { eventColor, eventTimes, fmtTime, overlapsDay, sameDay } from "@/lib/calendar";
import { cn } from "@/lib/utils";
import type { CalEvent, Calendar } from "../../../bindings/uvromail/internal/mail/models";

/** The coming weeks as a list, day by day (days without events left out). */
export function AgendaView({ days, events, calendars, use24h, loading, onEvent }: {
  days: Date[];
  events: CalEvent[];
  calendars: Map<string, Calendar>;
  use24h: boolean;
  loading: boolean;
  onEvent: (e: CalEvent, el: HTMLElement) => void;
}) {
  const now = useNow();
  const groups = days
    .map((d) => ({ day: d, list: events.filter((e) => overlapsDay(e, d)) }))
    .filter((g) => g.list.length > 0);

  if (groups.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
        <CalendarX2 className="size-8 opacity-50" />
        {loading ? "Loading…" : "Nothing planned for these four weeks."}
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-3xl px-4 py-3">
        {groups.map(({ day, list }) => {
          const today = sameDay(day, now);
          return (
            <section key={day.getTime()} className="flex gap-4 border-b py-3 last:border-b-0">
              <div className="w-20 shrink-0 pt-1">
                <div className={cn("text-2xl leading-none font-medium", today && "text-primary")}>{day.getDate()}</div>
                <div className="mt-1 text-xs text-muted-foreground">
                  {day.toLocaleDateString(undefined, { weekday: "short", month: "short" })}
                </div>
              </div>
              <ul className="min-w-0 flex-1 space-y-0.5">
                {list.map((e) => {
                  const { start, end } = eventTimes(e);
                  const when = e.allDay
                    ? "All day"
                    : `${start < day ? "…" : fmtTime(start, use24h)} – ${sameDay(end, day) ? fmtTime(end, use24h) : "…"}`;
                  return (
                    <li key={e.id}>
                      <button
                        type="button"
                        data-event-key={eventKey(e)}
                        onClick={(ev) => onEvent(e, ev.currentTarget)}
                        className={cn(
                          "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent",
                          e.myResponse === "declined" && "line-through opacity-60",
                        )}
                      >
                        <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: eventColor(e, calendars) }} />
                        <span className="w-40 shrink-0 text-muted-foreground tabular-nums">{when}</span>
                        <span className="min-w-0 flex-1 truncate font-medium">{titleOf(e)}</span>
                        {e.location && <span className="hidden max-w-48 truncate text-xs text-muted-foreground md:inline">{e.location}</span>}
                        {e.meet && <Video className="size-4 shrink-0 text-muted-foreground" aria-label="Video call" />}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
