import type { MessageSummary } from "../../bindings/uvromail/internal/mail/models";

/**
 * List rows are messages or conversations. A conversation's row id is made
 * from its thread, so it stays the same when a reply arrives. Messages in
 * spam or trash are a conversation of their own, hence the scope.
 */
type Scope = "" | "SPAM" | "TRASH";

// What each conversation row stands for, kept for actions that run later.
const members = new Map<string, { ids: string[]; replyTo: string }>();

export function toRows(msgs: MessageSummary[] | null): MessageSummary[] {
  return (msgs ?? []).map((m) => {
    if (!m.thread) return m;
    const scope: Scope = m.labels?.includes("TRASH") ? "TRASH" : m.labels?.includes("SPAM") ? "SPAM" : "";
    const id = `t:${scope}:${m.threadId}`;
    members.set(id, { ids: m.thread.ids ?? [m.id], replyTo: m.thread.replyTo });
    return { ...m, id };
  });
}

/** The thread and scope of a conversation row, or null for a message. */
export function threadOf(rowId: string): { threadId: string; scope: Scope } | null {
  const m = /^t:(SPAM|TRASH|):(.+)$/.exec(rowId);
  return m && { scope: m[1] as Scope, threadId: m[2] };
}

/** The messages a row stands for, oldest first. */
export const membersOf = (rowId: string): string[] => (threadOf(rowId) ? (members.get(rowId)?.ids ?? []) : [rowId]);

export function setMembers(rowId: string, ids: string[], replyTo?: string) {
  const old = members.get(rowId);
  members.set(rowId, { ids, replyTo: replyTo ?? old?.replyTo ?? ids[ids.length - 1] ?? "" });
}

/** The message that a reply to a row answers. */
export const replyTarget = (rowId: string) => (threadOf(rowId) ? (members.get(rowId)?.replyTo ?? "") : rowId);

export function newestOf(rowId: string) {
  const ids = membersOf(rowId);
  return ids[ids.length - 1] ?? "";
}
