import { useEffect, useSyncExternalStore } from "react";
import { Events } from "@wailsio/runtime";
import { errorMessage } from "@/lib/format";
import { usePrefs } from "@/lib/prefs";
import { PeopleService } from "../../bindings/uvromail/internal/mail";
import type { Person } from "../../bindings/uvromail/internal/mail/models";

/**
 * Your Google contacts as saved on this computer, loaded once and again
 * whenever Go says they changed. Shared by People and Mail's contact cards.
 */
type State = { list: Person[] | null; byEmail: Map<string, Person>; error: string | null };

let state: State = { list: null, byEmail: new Map(), error: null };
const listeners = new Set<() => void>();
let watching = false;
let loading: Promise<void> | null = null;

const notify = () => listeners.forEach((f) => f());

function set(next: Partial<State>) {
  state = { ...state, ...next };
  notify();
}

function load() {
  loading ??= PeopleService.Contacts()
    .then((list) => {
      const all = list ?? [];
      const byEmail = new Map<string, Person>();
      // Yours come first, so they win over people you've emailed.
      for (const p of all) for (const e of p.emails ?? []) if (!byEmail.has(e.value.toLowerCase())) byEmail.set(e.value.toLowerCase(), p);
      set({ list: all, byEmail });
    })
    .catch((e) => set({ list: state.list ?? [], error: errorMessage(e) }))
    .finally(() => (loading = null));
  return loading;
}

function subscribe(f: () => void) {
  if (!watching) {
    watching = true;
    Events.On("people:changed", () => void load());
    Events.On("accounts:changed", () => state.list !== null && void load());
  }
  listeners.add(f);
  return () => listeners.delete(f);
}

/** The contacts (null until loaded), with People on. */
export function usePeople() {
  const { people } = usePrefs();
  const s = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (people && s.list === null) void load();
  }, [people, s.list]);
  if (!people) return { list: [] as Person[], byEmail: new Map<string, Person>(), error: null };
  return s;
}

/** Forgets the loaded contacts (People was turned off). */
export function forgetPeople() {
  set({ list: null, byEmail: new Map(), error: null });
}

/**
 * Asks Go to load the contacts from Google again (it skips that if it just
 * did). Resolves to an error message, or null.
 */
export async function refreshPeople(): Promise<string | null> {
  try {
    await PeopleService.Refresh();
    set({ error: null });
    return null;
  } catch (e) {
    const msg = errorMessage(e);
    set({ error: msg });
    return msg;
  }
}

/** A contact's name as shown: their name, else company or address. */
export function personName(p: Person) {
  return p.name || p.company || p.emails?.[0]?.value || p.phones?.[0]?.value || "(No name)";
}

/** The first letter a contact is listed under, "#" for anything else. */
export function personLetter(p: Person) {
  const c = (p.name || p.company || p.emails?.[0]?.value || "").trim().charAt(0).toLocaleUpperCase();
  return /\p{L}/u.test(c) ? c : "#";
}

/** Whether every word of a search starts a word in the contact's details. */
export function matchesPerson(p: Person, words: string[]) {
  if (words.length === 0) return true;
  const hay = [
    p.name,
    p.company,
    p.jobTitle,
    ...(p.emails ?? []).flatMap((e) => [e.value, e.value.split("@")[1] ?? ""]),
    ...(p.phones ?? []).flatMap((ph) => [ph.value.replace(/[^\d+]/g, ""), ph.value.replace(/\D/g, "")]),
  ]
    .join(" ")
    .toLowerCase();
  const parts = hay.split(/[^\p{L}\p{N}@.+]+/u).filter(Boolean);
  return words.every((w) => parts.some((part) => part.startsWith(w)) || (w.includes("@") && hay.includes(w)));
}

/** Google's kinds for addresses and numbers, as the editor offers them. */
export const EMAIL_TYPES = ["home", "work", "other"];
export const PHONE_TYPES = ["mobile", "home", "work", "main", "other"];

/** "work" → "Work"; Google's own labels (already capitalized) stay. */
export function typeLabel(t: string) {
  return t ? t.charAt(0).toLocaleUpperCase() + t.slice(1) : "";
}

const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleString(undefined, { month: "long" }));

/** "1990-03-09" → "March 9, 1990"; "--03-09" → "March 9". */
export function formatBirthday(b: string) {
  const m = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(b);
  if (!m) return b;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (m[1] === "-") return new Date(2000, month - 1, day).toLocaleDateString(undefined, { month: "long", day: "numeric" });
  return new Date(Number(m[1]), month - 1, day).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
}

export { MONTHS };
