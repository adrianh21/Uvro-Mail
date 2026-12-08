import { useSyncExternalStore } from "react";

/** The parts of the app, switched from the rail on the left. */
export type AppModule = "mail" | "calendar";

let current: AppModule = "mail";
const listeners = new Set<() => void>();

export function setAppModule(m: AppModule) {
  if (m === current) return;
  current = m;
  listeners.forEach((f) => f());
}

export function useAppModule() {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => current,
  );
}

/** An event to show in Calendar (a reminder was clicked). */
export type EventRequest = { calendarId: string; eventId: string; start: string };

let eventRequest: EventRequest | null = null;
const requestListeners = new Set<() => void>();

/** Switches to Calendar and shows an event there. */
export function openCalendarEvent(r: EventRequest) {
  eventRequest = r;
  setAppModule("calendar");
  requestListeners.forEach((f) => f());
}

/** The event Calendar was asked to show; done() when it's shown. */
export function useEventRequest() {
  const r = useSyncExternalStore(
    (f) => {
      requestListeners.add(f);
      return () => requestListeners.delete(f);
    },
    () => eventRequest,
  );
  const done = () => {
    eventRequest = null;
    requestListeners.forEach((f) => f());
  };
  return [r, done] as const;
}

/**
 * Things any part of the app can ask for, filled in by the part that owns
 * them (Mail has the settings dialog).
 */
export const appActions = {
  openSettings: () => {},
};
