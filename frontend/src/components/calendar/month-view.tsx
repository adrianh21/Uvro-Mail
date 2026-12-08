import { useLayoutEffect, useRef, useState } from "react";
import { justDragged, useDayDrag } from "@/components/calendar/drag";
import { eventClasses, eventKey, eventStyle, titleOf } from "@/components/calendar/event-chip";
import { useNow } from "@/components/calendar/time-grid";
import { dateKey, eventColor, eventTimes, fmtTime, isAllDayRow, overlapsDay, sameDay } from "@/lib/calendar";
import { cn } from "@/lib/utils";
import type { CalEvent, Calendar } from "../../../bindings/uvromail/internal/mail/models";

const CHIP_PX = 22;

/** The month as weeks of days, each with as many events as fit. */
export function MonthView({ days, month, events, calendars, use24h, onEvent, onSlot, onMove, onDay }: {
  days: Date[];
  month: number;
  events: CalEvent[];
  calendars: Map<string, Calendar>;
  use24h: boolean;
  onEvent: (e: CalEvent, el: HTMLElement) => void;
  onSlot: (start: Date, allDay: boolean) => void;
  /** An event dragged to another day. */
  onMove: (e: CalEvent, start: Date, end: Date) => void;
  /** "+3 more": open that day. */
  onDay: (d: Date) => void;
}) {
  const now = useNow();
  const weeks = days.length / 7;
  const grid = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(3);
  const { drag, begin } = useDayDrag(onMove);

  // As many events per day as the cells have room for.
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => {
      const cell = el.clientHeight / weeks;
      setFit(Math.max(1, Math.floor((cell - 28) / CHIP_PX)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [weeks]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid grid-cols-7 border-b">
        {days.slice(0, 7).map((d) => (
          <div key={d.getTime()} className="py-1.5 text-center text-xs text-muted-foreground">
            {d.toLocaleDateString(undefined, { weekday: "short" })}
          </div>
        ))}
      </div>
      <div ref={grid} className="grid min-h-0 flex-1 grid-cols-7" style={{ gridTemplateRows: `repeat(${weeks}, minmax(0, 1fr))` }}>
        {days.map((d, i) => {
          const list = events
            .filter((e) => overlapsDay(e, d))
            .sort((a, b) => Number(isAllDayRow(b)) - Number(isAllDayRow(a)) || a.start.localeCompare(b.start));
          const shown = list.length > fit ? list.slice(0, fit - 1) : list;
          const more = list.length - shown.length;
          const today = sameDay(d, now);
          const key = dateKey(d);
          return (
            <div
              key={d.getTime()}
              data-day={key}
              className={cn(
                "flex min-h-0 flex-col gap-px overflow-hidden border-b p-1",
                i % 7 !== 0 && "border-l",
                drag?.over === key && "bg-primary/10 ring-2 ring-primary/40 ring-inset",
              )}
              onClick={(ev) => {
                if (ev.target !== ev.currentTarget || justDragged()) return;
                const start = new Date(d);
                start.setHours(9);
                onSlot(start, false);
              }}
            >
              <button
                type="button"
                onClick={() => onDay(d)}
                className={cn(
                  "mb-0.5 flex size-6 shrink-0 items-center justify-center self-start rounded-full text-xs hover:bg-accent",
                  d.getMonth() !== month && "text-muted-foreground",
                  today && "bg-primary text-primary-foreground hover:bg-primary/90",
                )}
                aria-label={d.toLocaleDateString(undefined, { dateStyle: "full" })}
              >
                {d.getDate()}
              </button>
              {shown.map((e) => {
                const color = eventColor(e, calendars);
                const band = isAllDayRow(e);
                return (
                  <button
                    key={e.id}
                    type="button"
                    data-event-key={eventKey(e)}
                    onPointerDown={(ev) => begin(ev, e, d)}
                    onClick={(ev) => !justDragged() && onEvent(e, ev.currentTarget)}
                    className={cn(
                      "flex h-5 shrink-0 items-center gap-1.5 truncate rounded px-1.5 text-left text-xs",
                      drag && eventKey(drag.event) === eventKey(e) && "opacity-40",
                      band ? "font-medium" : "hover:bg-accent",
                      band && eventClasses(e),
                      !band && e.myResponse === "declined" && "line-through opacity-60",
                    )}
                    style={band ? eventStyle(color, e, true) : undefined}
                  >
                    {!band && <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color }} />}
                    {!band && <span className="shrink-0 text-muted-foreground tabular-nums">{fmtTime(eventTimes(e).start, use24h)}</span>}
                    <span className="truncate">{titleOf(e)}</span>
                  </button>
                );
              })}
              {more > 0 && (
                <button
                  type="button"
                  onClick={() => onDay(d)}
                  className="h-5 shrink-0 rounded px-1.5 text-left text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  {more} more
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
