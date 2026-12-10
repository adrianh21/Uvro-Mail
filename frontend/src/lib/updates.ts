import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Events } from "@wailsio/runtime";
import { notifyError } from "@/lib/notify";
import { UpdateService } from "../../bindings/uvromail/internal/desktop";
import type { UpdateStatus } from "../../bindings/uvromail/internal/desktop/models";

// One copy of the update status for the whole app, kept current by the
// "update:status" event from Go.
let current: UpdateStatus | null = null;
const listeners = new Set<() => void>();

function set(s: UpdateStatus) {
  const was = current?.state;
  current = s;
  listeners.forEach((l) => l());
  if (s.state === "ready" && was !== "ready") announceReady(s);
}

let started = false;
function start() {
  if (started) return;
  started = true;
  Events.On("update:status", (ev) => set(ev.data));
  UpdateService.Status()
    .then((s) => current ?? set(s))
    .catch(() => {});
}

function subscribe(l: () => void) {
  start();
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Where updating stands, or null until it's known. */
export function useUpdateStatus() {
  return useSyncExternalStore(subscribe, () => current);
}

/** Start listening for updates (so the "ready" toast shows up). */
export const watchUpdates = start;

export async function checkForUpdates() {
  try {
    set(await UpdateService.CheckForUpdates());
  } catch (e) {
    notifyError(e);
  }
}

// Set while a restart is being asked for, so a second click (the toast's
// Restart and Settings' button, or a double click) doesn't ask twice.
let restarting = false;

export async function restartToUpdate() {
  if (restarting) return;
  restarting = true;
  toast.dismiss("update-ready");
  try {
    await UpdateService.RestartToUpdate();
  } catch (e) {
    restarting = false;
    notifyError(e);
  }
}

function announceReady(s: UpdateStatus) {
  toast(`Uvro Mail ${s.available} is ready`, {
    id: "update-ready",
    description: "Restart Uvro Mail to start using it.",
    duration: Infinity,
    action: { label: "Restart", onClick: () => void restartToUpdate() },
  });
}
