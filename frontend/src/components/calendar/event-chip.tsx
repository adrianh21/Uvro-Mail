import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import type { CalEvent } from "../../../bindings/uvromail/internal/mail/models";

/** How an event looks: tinted in its color, faded and struck through if you said no. */
export function eventStyle(color: string, e: CalEvent, solid = false): CSSProperties {
  const tentative = e.myResponse === "needsAction" || e.myResponse === "tentative";
  return {
    background: solid && !tentative ? color : `color-mix(in oklab, ${color} 22%, var(--background))`,
    borderColor: color,
    color: solid && !tentative ? "white" : undefined,
  };
}

export function eventClasses(e: CalEvent) {
  return cn(
    e.myResponse === "declined" && "line-through opacity-60",
    (e.myResponse === "needsAction" || e.myResponse === "tentative") && "border-dashed",
  );
}

/** "(No title)" for events without one. */
export const titleOf = (e: CalEvent) => e.title.trim() || "(No title)";

/** Tells events apart across calendars (the same invitation can be in two). */
export const eventKey = (e: CalEvent) => `${e.calendarId}:${e.id}`;
