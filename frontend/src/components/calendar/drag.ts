import { useState } from "react";
import { addDays, dateKey, eventTimes, parseDateKey } from "@/lib/calendar";
import type { CalEvent } from "../../../bindings/uvromail/internal/mail/models";

// Dragging events to other times and days. A press only becomes a drag once
// the pointer moves a little, so clicks still open the event; Escape puts it
// back.

const THRESHOLD = 5; // pixels

let suppressUntil = 0;

/** A drag just ended: the click that follows it isn't a click. */
export const justDragged = () => Date.now() < suppressUntil;

type DragHandlers = {
  /** The pointer moved (the drag has started). */
  move: (e: PointerEvent) => void;
  drop: (e: PointerEvent) => void;
  cancel: () => void;
};

/** Follows a press on an event until it's let go. */
export function startDrag(down: React.PointerEvent, h: DragHandlers) {
  if (down.button !== 0) return;
  const x0 = down.clientX;
  const y0 = down.clientY;
  let dragging = false;
  const body = document.body.style;
  const was = { userSelect: body.userSelect, cursor: body.cursor };

  const end = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", key, true);
    body.userSelect = was.userSelect;
    body.cursor = was.cursor;
    if (dragging) suppressUntil = Date.now() + 250;
  };
  const move = (e: PointerEvent) => {
    if (!dragging) {
      if (Math.hypot(e.clientX - x0, e.clientY - y0) < THRESHOLD) return;
      dragging = true;
      body.userSelect = "none";
      body.cursor = "grabbing";
    }
    h.move(e);
  };
  const up = (e: PointerEvent) => {
    end();
    if (dragging) h.drop(e);
  };
  const cancel = () => {
    end();
    if (dragging) h.cancel();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !dragging) return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("keydown", key, true);
}

/** The day (data-day="YYYY-MM-DD") under the pointer. */
function dayAt(e: PointerEvent) {
  return document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-day]")?.dataset.day ?? null;
}

const daysBetween = (a: string, b: string) => Math.round((parseDateKey(b).getTime() - parseDateKey(a).getTime()) / 864e5);

/** Moving events to other days, onto cells marked with data-day. */
export function useDayDrag(onMove: (e: CalEvent, start: Date, end: Date) => void) {
  const [drag, setDrag] = useState<{ event: CalEvent; over: string | null } | null>(null);

  function begin(down: React.PointerEvent, e: CalEvent, day: Date) {
    if (!e.canEdit) return;
    const from = dateKey(day);
    startDrag(down, {
      move: (pe) => setDrag({ event: e, over: dayAt(pe) }),
      drop: (pe) => {
        setDrag(null);
        const to = dayAt(pe);
        if (!to || to === from) return;
        const n = daysBetween(from, to);
        const { start, end } = eventTimes(e);
        onMove(e, addDays(start, n), addDays(end, n));
      },
      cancel: () => setDrag(null),
    });
  }

  return { drag, begin };
}
