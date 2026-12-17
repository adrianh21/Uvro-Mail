import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { justDragged, startDrag, useDayDrag } from "@/components/calendar/drag";
import { eventClasses, eventKey, eventStyle, titleOf } from "@/components/calendar/event-chip";
import {
  addDays,
  dateKey,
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
const SNAP = 30; // minutes, for a click on an empty slot
const DRAG_SNAP = 15; // minutes, for dragging
const EDGE_PX = 32; // dragging this close to the top or bottom scrolls

/** An event being dragged, where it would land. */
type Preview = { event: CalEvent; start: Date; end: Date };

/** A time to the nearest quarter of an hour, in local time. */
function snap(ms: number) {
  const d = new Date(ms);
  const minutes = d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
  d.setHours(0, Math.round(minutes / DRAG_SNAP) * DRAG_SNAP, 0, 0);
  return d.getTime();
}

/** Day, work week and week: the days side by side with the hours down the side. */
export function TimeGrid({ days, events, calendars, use24h, onEvent, onSlot, onMove }: {
  days: Date[];
  events: CalEvent[];
  calendars: Map<string, Calendar>;
  use24h: boolean;
  onEvent: (e: CalEvent, el: HTMLElement) => void;
  /** A click on an empty slot: start of a new event (allDay: the day). */
  onSlot: (start: Date, allDay: boolean) => void;
  /** An event dragged to new times. */
  onMove: (e: CalEvent, start: Date, end: Date) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const columns = useRef<HTMLDivElement>(null);
  const now = useNow();
  const first = days[0].getTime();
  const [preview, setPreview] = useState<Preview | null>(null);
  const dayDrag = useDayDrag(onMove);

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

  /** Moving (or with resize, stretching) a timed event. */
  function dragTimed(down: React.PointerEvent, e: CalEvent, resize: boolean) {
    const el = scroller.current;
    const cols = [...(columns.current?.querySelectorAll<HTMLElement>("[data-day-col]") ?? [])];
    if (!e.canEdit || !el || cols.length === 0) return;
    const column = (x: number) => {
      let at = 0;
      cols.forEach((c, i) => x >= c.getBoundingClientRect().left && (at = i));
      return at;
    };
    const fromColumn = column(down.clientX);
    const y0 = down.clientY;
    const scroll0 = el.scrollTop;
    const { start, end } = eventTimes(e);
    const length = end.getTime() - start.getTime();
    let latest: Preview | null = null;

    startDrag(down, {
      move: (pe) => {
        const r = el.getBoundingClientRect();
        if (pe.clientY < r.top + EDGE_PX) el.scrollTop -= 16;
        else if (pe.clientY > r.bottom - EDGE_PX) el.scrollTop += 16;
        const minutes = ((pe.clientY - y0 + el.scrollTop - scroll0) / HOUR_PX) * 60;
        if (resize) {
          const to = Math.max(snap(end.getTime() + minutes * 6e4), start.getTime() + DRAG_SNAP * 6e4);
          latest = { event: e, start, end: new Date(to) };
        } else {
          const from = snap(addDays(start, column(pe.clientX) - fromColumn).getTime() + minutes * 6e4);
          latest = { event: e, start: new Date(from), end: new Date(from + length) };
        }
        setPreview(latest);
      },
      drop: () => {
        setPreview(null);
        if (latest && (latest.start.getTime() !== start.getTime() || latest.end.getTime() !== end.getTime())) {
          onMove(e, latest.start, latest.end);
        }
      },
      cancel: () => setPreview(null),
    });
  }

  const allDay = days.map((d) => events.filter((e) => isAllDayRow(e) && overlapsDay(e, d)));
  const cols = { gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))` };
  const dragging = preview ? eventKey(preview.event) : dayDrag.drag ? eventKey(dayDrag.drag.event) : null;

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
              data-day={dateKey(d)}
              className={cn(
                "flex max-h-24 min-h-7 flex-col gap-0.5 overflow-y-auto border-l p-0.5",
                dayDrag.drag?.over === dateKey(d) && "bg-primary/10 ring-2 ring-primary/40 ring-inset",
              )}
              onClick={(ev) => ev.target === ev.currentTarget && !justDragged() && onSlot(d, true)}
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
                    data-event-key={eventKey(e)}
                    onPointerDown={(ev) => dayDrag.begin(ev, e, d)}
                    onClick={(ev) => !justDragged() && onEvent(e, ev.currentTarget)}
                    className={cn(
                      "truncate rounded border-l-[3px] px-1.5 py-0.5 text-left text-xs font-medium",
                      before && "rounded-l-none",
                      after && "rounded-r-none",
                      dragging === eventKey(e) && "opacity-40",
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
        <div ref={columns} className="relative grid" style={{ ...cols, height: 24 * HOUR_PX }}>
          <div className="relative">
            {Array.from({ length: 23 }, (_, h) => (
              <span
                key={h}
                className="absolute right-2 -translate-y-1/2 text-[11px] font-medium text-muted-foreground tabular-nums"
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
              preview={preview}
              dragging={dragging}
              onEvent={onEvent}
              onSlot={onSlot}
              onDrag={dragTimed}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function DayColumn({ day, events, calendars, use24h, now, preview, dragging, onEvent, onSlot, onDrag }: {
  day: Date;
  events: CalEvent[];
  calendars: Map<string, Calendar>;
  use24h: boolean;
  now: Date;
  preview: Preview | null;
  dragging: string | null;
  onEvent: (e: CalEvent, el: HTMLElement) => void;
  onSlot: (start: Date, allDay: boolean) => void;
  onDrag: (down: React.PointerEvent, e: CalEvent, resize: boolean) => void;
}) {
  const placed = layoutDay(events, day);
  const today = sameDay(day, now);
  const nowTop = (now.getHours() * 60 + now.getMinutes()) * (HOUR_PX / 60);

  function click(ev: React.MouseEvent<HTMLDivElement>) {
    if (ev.target !== ev.currentTarget || justDragged()) return;
    const y = ev.clientY - ev.currentTarget.getBoundingClientRect().top;
    const minutes = Math.floor((y / HOUR_PX) * 60 / SNAP) * SNAP;
    const start = new Date(day);
    start.setMinutes(minutes);
    onSlot(start, false);
  }

  return (
    <div
      data-day-col
      className={cn("relative border-l", today && "bg-primary/3")}
      style={{
        backgroundImage: [
          `repeating-linear-gradient(to bottom, color-mix(in oklab, var(--foreground) 15%, transparent) 0 1px, transparent 1px ${HOUR_PX}px)`,
          `repeating-linear-gradient(to bottom, transparent 0 ${HOUR_PX / 2}px, color-mix(in oklab, var(--border) 32%, transparent) ${HOUR_PX / 2}px ${HOUR_PX / 2 + 1}px, transparent ${HOUR_PX / 2 + 1}px ${HOUR_PX}px)`,
        ].join(","),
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
            data-event-key={eventKey(e)}
            onPointerDown={(ev) => onDrag(ev, e, false)}
            onClick={(ev) => !justDragged() && onEvent(e, ev.currentTarget)}
            className={cn(
              "absolute overflow-hidden rounded-md border-l-[3px] px-1.5 text-left text-xs leading-tight shadow-xs ring-1 ring-background transition-[filter] hover:brightness-95 dark:hover:brightness-110",
              short ? "flex items-center gap-1 py-0" : "py-1",
              dragging === eventKey(e) && "opacity-40",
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
            {e.canEdit && !p.continuesAfter && (
              // Drag the bottom edge to change when it ends.
              <span
                aria-hidden
                className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
                onPointerDown={(ev) => {
                  ev.stopPropagation();
                  onDrag(ev, e, true);
                }}
              />
            )}
          </button>
        );
      })}
      {preview && <DragPreview preview={preview} day={day} color={eventColor(preview.event, calendars)} use24h={use24h} />}
      {today && (
        <div aria-hidden className="pointer-events-none absolute right-0 left-0 z-10" style={{ top: nowTop }}>
          <div className="absolute -top-[5px] -left-[5px] size-2.5 rounded-full bg-red-500" />
          <div className="h-0.5 bg-red-500" />
        </div>
      )}
    </div>
  );
}

/** Where a dragged event would land, on this day. */
function DragPreview({ preview, day, color, use24h }: { preview: Preview; day: Date; color: string; use24h: boolean }) {
  const dayStart = day.getTime();
  const dayEnd = addDays(day, 1).getTime();
  const s = Math.max(preview.start.getTime(), dayStart);
  const e = Math.min(preview.end.getTime(), dayEnd);
  if (e <= s) return null;
  const top = ((s - dayStart) / 6e4) * (HOUR_PX / 60);
  const height = Math.max(((e - s) / 6e4) * (HOUR_PX / 60) - 1, 14);
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute right-1 left-0.5 z-20 overflow-hidden rounded-md border-l-[3px] px-1.5 py-0.5 text-xs leading-tight shadow-lg ring-2 ring-primary/50"
      style={{ ...eventStyle(color, preview.event, true), top, height }}
    >
      <span className="block truncate font-medium">{titleOf(preview.event)}</span>
      <span className="block truncate opacity-90">
        {fmtTime(preview.start, use24h)} – {fmtTime(preview.end, use24h)}
      </span>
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
