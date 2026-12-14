import { useSyncExternalStore } from "react";

/** The parts of the app, switched from the rail on the left. */
export const APP_MODULES = ["mail", "calendar", "people"] as const;
export type AppModule = (typeof APP_MODULES)[number];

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

/** A person to show in People, by address or Google's name for them. */
export type PersonRequest = { email?: string; name?: string; resourceName?: string; edit?: boolean };

let personRequest: PersonRequest | null = null;
const personListeners = new Set<() => void>();

/** Switches to People and shows someone there. */
export function openPerson(r: PersonRequest) {
  personRequest = r;
  setAppModule("people");
  personListeners.forEach((f) => f());
}

/** The person People was asked to show; done() when it's shown. */
export function usePersonRequest() {
  const r = useSyncExternalStore(
    (f) => {
      personListeners.add(f);
      return () => personListeners.delete(f);
    },
    () => personRequest,
  );
  const done = () => {
    personRequest = null;
    personListeners.forEach((f) => f());
  };
  return [r, done] as const;
}

/**
 * Things any part of the app can ask for, filled in by the part that owns
 * them (Mail has the settings dialog and the compose window).
 */
export const appActions = {
  openSettings: () => {},
  openAISettings: () => {},
  /** Shows an account's inbox, in Mail. */
  showInbox: (_account: string) => {},
  addAccount: () => {},
  signIn: (_account: string) => {},
  signOut: (_account: string) => {},
  /** Starts a new message to someone, in Mail. */
  writeTo: (_to: { name: string; email: string }) => {},
  /** Opens a message in Mail. */
  openMessage: (_id: string) => {},
};
