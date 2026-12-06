import { useEffect, useSyncExternalStore } from "react";
import { Events } from "@wailsio/runtime";
import { blobURL } from "@/lib/blob-url";
import { usePrefs } from "@/lib/prefs";
import { MailService } from "../../bindings/uvromail/internal/mail";

/**
 * Contact photos, asked for in batches as avatars appear and kept for the
 * session: address → blob: URL, or null when there's no photo. An address
 * not in the map hasn't been asked about yet.
 */
const photos = new Map<string, string | null>();
const wanted = new Set<string>();
const listeners = new Set<() => void>();
const BATCH = 100;
let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;
let watching = false;

const notify = () => listeners.forEach((f) => f());

function subscribe(f: () => void) {
  if (!watching) {
    watching = true;
    // The photos changed in Go (refreshed, turned on or off): ask again.
    Events.On("contact:photos", forgetContactPhotos);
  }
  listeners.add(f);
  return () => listeners.delete(f);
}

/** Drops the photos so they're asked for again. */
export function forgetContactPhotos() {
  generation++;
  for (const url of photos.values()) if (url) URL.revokeObjectURL(url);
  photos.clear();
  notify();
}

function request(email: string) {
  if (wanted.has(email)) return;
  wanted.add(email);
  timer ??= setTimeout(flush, 30);
}

function flush() {
  timer = null;
  const batch = [...wanted].slice(0, BATCH);
  batch.forEach((e) => wanted.delete(e));
  if (wanted.size > 0) timer = setTimeout(flush, 0);
  const asked = generation;
  MailService.ContactPhotos(batch)
    .then((list) => {
      if (asked !== generation) {
        batch.forEach(request); // forgotten meanwhile: these are still on screen
        return;
      }
      const got = new Map((list ?? []).map((p) => [p.email, blobURL(p.data, p.contentType)]));
      for (const e of batch) photos.set(e, got.get(e) ?? null);
      notify();
    })
    .catch(() => {
      if (asked !== generation) return;
      for (const e of batch) photos.set(e, null); // initials it is
      notify();
    });
}

/** The photo for an address, if contact photos are on and there is one. */
export function useContactPhoto(email: string): string | null {
  const { contactPhotos } = usePrefs();
  const key = email.trim().toLowerCase();
  const state = useSyncExternalStore(subscribe, () => (photos.has(key) ? photos.get(key) : undefined));
  useEffect(() => {
    if (contactPhotos && key && state === undefined) request(key);
  }, [contactPhotos, key, state]);
  return contactPhotos ? (state ?? null) : null;
}
