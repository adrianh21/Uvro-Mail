import { useSyncExternalStore } from "react";
import { Events } from "@wailsio/runtime";
import type { AccountInfo } from "../../bindings/uvromail/internal/mail/models";

/**
 * Your Gmail accounts. Every ID from Go says whose it is: "<account>:<id>"
 * ("2:18f…", "2:Label_5"); Gmail's own labels (INBOX, STARRED…) stay plain
 * and are every account's. A view can be one account's ("2:INBOX") or all of
 * them ("INBOX").
 */

let accounts: AccountInfo[] = [];
const listeners = new Set<() => void>();
let watching = false;

export function setAccounts(list: AccountInfo[] | null | undefined) {
  accounts = list ?? [];
  listeners.forEach((f) => f());
}

export const getAccounts = () => accounts;

function subscribe(f: () => void) {
  if (!watching) {
    watching = true;
    Events.On("accounts:changed", (ev) => setAccounts(ev.data as AccountInfo[]));
  }
  listeners.add(f);
  return () => {
    listeners.delete(f);
  };
}

export function useAccounts(): AccountInfo[] {
  return useSyncExternalStore(subscribe, getAccounts);
}

/** The account an ID belongs to ("" for an untagged one). A conversation's
 * row in the list ("t:<scope>:<thread>", see threads.ts) is its thread's. */
export function accountOf(id: string | null | undefined): string {
  if (!id) return "";
  const row = /^t:(?:SPAM|TRASH|):(.+)$/.exec(id);
  if (row) id = row[1];
  const i = id.indexOf(":");
  return i > 0 ? id.slice(0, i) : "";
}

/** An ID without its account, as Gmail knows it. */
export function ownID(id: string): string {
  const i = id.indexOf(":");
  return i > 0 ? id.slice(i + 1) : id;
}

/** The kind of view regardless of account: "2:INBOX" is an inbox; a label
 * stays itself. */
export function baseView(view: string): string {
  const own = ownID(view);
  return own.startsWith("Label_") ? view : own;
}

/** A view of one account ("2:INBOX"). */
export const accountView = (account: string, view: string) => `${account}:${view}`;

export function accountByKey(key: string): AccountInfo | undefined {
  return accounts.find((a) => a.key === key);
}

/** How an account is named in the app: its address. */
export function accountLabel(key: string): string {
  return accountByKey(key)?.email || "Account";
}

/** A color per account, to tell their mail apart in the combined views. */
const COLORS = ["#14a3a3", "#e8833a", "#d94f7a", "#3b82f6", "#4caf50", "#b08a1e"];
export function accountColor(key: string): string {
  const i = accounts.findIndex((a) => a.key === key);
  return COLORS[(i < 0 ? 0 : i) % COLORS.length];
}

/** The accounts of a set of IDs. */
export function accountsOf(ids: string[]): string[] {
  return [...new Set(ids.map(accountOf))];
}
