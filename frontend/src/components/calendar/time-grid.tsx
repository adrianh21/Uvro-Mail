import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { eventClasses, eventStyle, titleOf } from "@/components/calendar/event-chip";
import {
  addDays,
  eventColor,
  eventTimes,
  fmtHour,
  fmtTime,
  isAllDayRow,
  layoutDay,
  overlapsDay,
  sameDay,
} from "@/lib/calendar";
import { cn } from "@/lib/utils";
import type { CalEvent, Calendar } from "../../../bindings/uvromail/internal/mail/models";

export const HOUR_PX = 48;
const SNAP = 30; // minutes

/** Day, work week and week: the days side by side with the hours down the side. */
export function TimeGrid({ days, events, calendars, use24h, onEvent, onSlot }: {
  days: Date[];
  events: CalEvent[];
  calendars: Map<string, Calendar>;
  use24h: boolean;
  onEvent: (e: CalEvent, el: HTMLElement) => void;
  /** A click on an empty slot: start of a new event (allDay: the day). */
  onSlot: (start: Date, allDay: boolean) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const now = useNow();
  const first = days[0].getTime();

  // Open at the morning, or near now when today is shown.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const showsToday = days.some((d) => sameDay(d, new Date()));
    const hour = showsToday ? Math.max(new Date().getHours() - 1, 0) : 7;
    el.scrollTop = hour * HOUR_PX;
    // Only when the days change, not on every minute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first, days.length]);

  const allDay = days.map((d) => events.filter((e) => isAllDayRow(e) && overlapsDay(e, d)));
  const cols = { gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))` };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Day names and the all-day row */}
      {/* The same scrollbar space as the hours below, so the columns line up. */}
      <div className="overflow-y-hidden border-b [scrollbar-gutter:stable]">
        <div className="grid" style={cols}>
          <div />
          {days.map((d) => {
            const today = sameDay(d, now);
            return (
              <div key={d.getTime()} className="flex flex-col items-center gap-0.5 border-l py-1.5">
                <span className={cn("text-xs text-muted-foreground", today && "text-primary")}>
                  {d.toLocaleDateString(undefined, { weekday: "short" })}
                </span>
                <span
                  className={cn(
                    "flex size-8 items-center justify-center rounded-full text-lg leading-none",
                    today && "bg-primary text-primary-foreground",
                  )}
                >
                  {d.getDate()}
                </span>
              </div>
            );
          })}
        </div>
        <div className="grid" style={cols}>
          <div className="self-center pr-2 text-right text-[10px] text-muted-foreground">All day</div>
          {days.map((d, i) => (
            <div
              key={d.getTime()}
              className="flex max-h-24 min-h-7 flex-col gap-0.5 overflow-y-auto border-l p-0.5"
              onClick={(ev) => ev.target === ev.currentTarget && onSlot(d, true)}
            >
              {allDay[i].map((e) => {
                const color = eventColor(e, calendars);
                const { start, end } = eventTimes(e);
                const before = start < d;
                const after = end > addDays(d, 1);
                return (
                  <button
                    key={e.id}
                    type="button"
                    onClick={(ev) => onEvent(e, ev.currentTarget)}
                    className={cn(
                      "truncate rounded border-l-[3px] px-1.5 py-0.5 text-left text-xs font-medium",
                      before && "rounded-l-none",
                      after && "rounded-r-none",
                      eventClasses(e),
                    )}
                    style={eventStyle(color, e, true)}
                  >
                    {before && "◂ "}
                    {titleOf(e)}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {/* The hours */}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-scroll [scrollbar-gutter:stable]">
        <div className="relative grid" style={{ ...cols, height: 24 * HOUR_PX }}>
          <div className="relative">
            {Array.from({ length: 23 }, (_, h) => (
              <span
                key={h}
                className="absolute right-2 -translate-y-1/2 text-[10px] text-muted-foreground tabular-nums"
                style={{ top: (h + 1) * HOUR_PX }}
              >
                {fmtHour(h + 1, use24h)}
              </span>
            ))}
          </div>
          {days.map((d) => (
            <DayColumn
              key={d.getTime()}
              day={d}
              events={events}
              calendars={calendars}
              use24h={use24h}
              now={now}
              onEvent={onEvent}
              onSlot={onSlot}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function DayColumn({ day, events, calendars, use24h, now, onEvent, onSlot }: {
  day: Date;
  events: CalEvent[];
  calendars: Map<string, Calendar>;
  use24h: boolean;
  now: Date;
  onEvent: (e: CalEvent, el: HTMLElement) => void;
  onSlot: (start: Date, allDay: boolean) => void;
}) {
  const placed = layoutDay(events, day);
  const today = sameDay(day, now);
  const nowTop = (now.getHours() * 60 + now.getMinutes()) * (HOUR_PX / 60);

  function click(ev: React.MouseEvent<HTMLDivElement>) {
    if (ev.target !== ev.currentTarget) return;
    const y = ev.clientY - ev.currentTarget.getBoundingClientRect().top;
    const minutes = Math.floor((y / HOUR_PX) * 60 / SNAP) * SNAP;
    const start = new Date(day);
    start.setMinutes(minutes);
    onSlot(start, false);
  }

  return (
    <div
      className="relative border-l"
      style={{
        backgroundImage: `repeating-linear-gradient(to bottom, var(--border) 0 1px, transparent 1px ${HOUR_PX}px)`,
      }}
      onClick={click}
    >
      {placed.map((p) => {
        const e = p.event;
        const color = eventColor(e, calendars);
        const { start, end } = eventTimes(e);
        const short = p.height < 45;
        return (
          <button
            key={e.id}
            type="button"
            onClick={(ev) => onEvent(e, ev.currentTarget)}
            className={cn(
              "absolute overflow-hidden rounded-md border-l-[3px] px-1.5 text-left text-xs leading-tight shadow-xs ring-1 ring-background transition-[filter] hover:brightness-95 dark:hover:brightness-110",
              short ? "flex items-center gap-1 py-0" : "py-1",
              eventClasses(e),
            )}
            style={{
              ...eventStyle(color, e),
              top: (p.top * HOUR_PX) / 60,
              height: Math.max((p.height * HOUR_PX) / 60 - 1, 14),
              left: `calc(${(p.col / p.cols) * 100}% + 1px)`,
              width: `calc(${100 / p.cols}% - 3px)`,
            }}
          >
            <span className="block truncate font-medium">{titleOf(e)}</span>
            <span className={cn("block truncate text-muted-foreground", short && "shrink-0")}>
              {p.continuesBefore ? "…" : fmtTime(start, use24h)}
              {!short && ` – ${p.continuesAfter ? "…" : fmtTime(end, use24h)}`}
            </span>
            {!short && e.location && p.height >= 75 && (
              <span className="block truncate text-muted-foreground">{e.location}</span>
            )}
          </button>
        );
      })}
      {today && (
        <div aria-hidden className="pointer-events-none absolute right-0 left-0 z-10" style={{ top: nowTop }}>
          <div className="absolute -top-[5px] -left-[5px] size-2.5 rounded-full bg-red-500" />
          <div className="h-0.5 bg-red-500" />
        </div>
      )}
    </div>
  );
}

/** The time, updated every minute. */
export function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
