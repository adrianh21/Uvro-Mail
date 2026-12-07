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

/**
 * Things any part of the app can ask for, filled in by the part that owns
 * them (Mail has the settings dialog).
 */
export const appActions = {
  openSettings: () => {},
};
