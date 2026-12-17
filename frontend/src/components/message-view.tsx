import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Events } from "@wailsio/runtime";
import {
  AlarmClockOff,
  Archive,
  ArrowLeft,
  Bell,
  BellOff,
  CalendarX,
  ListFilter,
  MailMinus,
  Printer,
  ShieldOff,
  Clock,
  Copy,
  Download,
  Eye,
  FolderOpen,
  Forward,
  ImageOff,
  Info,
  KeyRound,
  Inbox as InboxIcon,
  Loader2,
  Mail,
  Moon,
  MoreVertical,
  Paperclip,
  PenSquare,
  Reply,
  ReplyAll,
  Sparkles,
  ShieldAlert,
  ShieldCheck,
  Star,
  StarOff,
  Sun,
  Tag,
  Trash2,
  Undo2,
} from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { ContactCardAvatar } from "@/components/contact-card";
import { SenderAvatar } from "@/components/sender-avatar";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ItemButton } from "@/components/ui/item-button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorBox } from "@/components/error-box";
import { LabelBadge, LabelDot } from "@/components/mail-label";
import { IconButton, Tip } from "@/components/tip";
import { EmailFrame, linkParts } from "@/components/email-frame";
import { confirmDialog } from "@/components/app-dialogs";
import { formatSnooze } from "@/components/snooze";
import { printMessages } from "@/lib/print";
import { Browser } from "@wailsio/runtime";
import { MessageDetailsDialog } from "@/components/message-details-dialog";
import { AttachmentPreviewDialog, canPreview, useThumbnails } from "@/components/attachment-preview";
import { SecurityBanner } from "@/components/security";
import { askClaudeOnce, isAIAlarming, isAlarming, useCachedSecurityAI, useSecurityReport } from "@/lib/security";
import { SummaryCard } from "@/components/ai";
import { InviteCard } from "@/components/invite-card";
import type { ComposeMode } from "@/components/compose-dialog";
import { cn } from "@/lib/utils";
import { errorMessage, formatMailDate } from "@/lib/format";
import { notifyError } from "@/lib/notify";
import { getPrefs, setPrefs, usePrefs } from "@/lib/prefs";
import { setMembers, threadOf } from "@/lib/threads";
import { clearReplyDock, setReplyDock } from "@/lib/reply-dock";
import { accountLabel, accountOf, useAccounts } from "@/lib/accounts";
import { AccountDot } from "@/components/account-dot";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Label, MessageDetail, MessageSummary } from "../../bindings/uvromail/internal/mail/models";

/** Ids are row ids (a conversation or a message), except where noted. */
export type MessageActions = {
  archive: (id: string) => void;
  /** Asks when to bring it back. */
  snooze: (id: string) => void;
  unsnooze: (id: string) => void;
  moveToInbox: (id: string) => void;
  trash: (id: string) => void;
  restore: (id: string) => void;
  markUnread: (id: string) => void;
  spam: (id: string) => void;
  notSpam: (id: string) => void;
  mailto: (href: string) => void;
  /** For a conversation, replies to its newest message from someone else. */
  compose: (mode: ComposeMode, id: string) => void;
  /** Opens the AI reply dialog (or AI settings when no key is saved). */
  aiReply: (id: string) => void;
  /** Returns false (and opens AI settings) when AI isn't set up. */
  requireAI: () => boolean;
  /** Takes a message id. */
  editDraft: (id: string) => void;
  /** Takes a message id. */
  discardDraft: (id: string) => void;
  /** Resolves once it's saved, to whether it was. */
  toggleLabel: (id: string, labelId: string, on: boolean) => Promise<boolean>;
  /** Called after star changes so the list can update. */
  updated: (id: string, change: { starred?: boolean }) => void;
  mute: (id: string) => void;
  unmute: (id: string) => void;
  /** Takes a message id; the draft stays in Drafts. */
  cancelSchedule: (id: string) => void;
  /** Opens the rule dialog for mail from an address. */
  makeRule: (from: string) => void;
};

/** Lets keyboard shortcuts act on what's open through its own state. */
export type MessageViewHandle = {
  /** The row. */
  id: string;
  /** The message a reply answers. */
  messageId: string;
  toggleStar: () => void;
  summarize: () => void;
  print: () => void;
  /** Mutes, or unmutes a muted conversation. */
  toggleMute: () => void;
  /** Opens the next message of the conversation. False at the last one. */
  next: () => boolean;
  /** Opens the previous message. False at the first one. */
  prev: () => boolean;
  /** Moves keyboard focus into the reading pane. */
  focus: () => void;
};

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const has = (m: MessageSummary, label: string) => !!m.labels?.includes(label);
const isDraftMessage = (m: MessageSummary) => has(m, "DRAFT") && !has(m, "SENT");

/** Stands in for a message that isn't in the local copy. */
const stub = (id: string): MessageSummary => ({
  account: accountOf(id),
  id,
  threadId: "",
  fromName: "",
  fromEmail: "",
  subject: "",
  snippet: "",
  date: 0,
  unread: false,
  starred: false,
  to: "",
  labels: [],
  thread: null,
  security: "",
  attachments: false,
  code: "",
  snoozedUntil: 0,
  muted: false,
  scheduledAt: 0,
});

/**
 * Shows a message, or a whole conversation. Give it the row id as its key, so
 * each row starts fresh.
 */
export function MessageView({ id, openIds, userLabels, actions, handle, onBack }: {
  id: string;
  /** Messages to open at first (the unread ones). The newest always is. */
  openIds: string[];
  userLabels: Label[];
  actions: MessageActions;
  handle?: RefObject<MessageViewHandle | null>;
  /** Set when the message covers the list: shows a Back button. */
  onBack?: () => void;
}) {
  const [thread] = useState(() => threadOf(id));
  const several = useAccounts().length > 1;
  const [items, setItems] = useState<MessageSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0); // bumped by Retry
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [current, setCurrent] = useState<string | null>(null); // the message opened last by hand
  const [summaryFor, setSummaryFor] = useState<string | null>(null);
  const [firstOpen] = useState(openIds);
  const newest = useRef<number | null>(null); // date of the newest message shown so far
  const pending = useRef(0); // our own star/label changes still being saved
  const seq = useRef(0);
  const paneRef = useRef<HTMLDivElement>(null);
  // Where a reply to this conversation is written in place.
  const dockEl = useRef<HTMLDivElement | null>(null);
  const dockRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (el) setReplyDock({ rowId: id, el });
      else if (dockEl.current) clearReplyDock(dockEl.current);
      dockEl.current = el;
    },
    [id],
  );
  if (handle) handle.current = null; // set again below once the message has loaded

  const load = useCallback(async () => {
    const n = ++seq.current;
    if (pending.current > 0) return; // loaded again when those finish
    const list =
      (thread
        ? await MailService.GetConversation(thread.threadId, thread.scope)
        : await MailService.GetSummaries([id])) ?? [];
    if (n !== seq.current || pending.current > 0) return;
    if (!thread && list.length === 0) list.push(stub(id));
    const sent = list.filter((m) => !isDraftMessage(m));
    if (thread && sent.length > 0) {
      setMembers(
        id,
        sent.map((m) => m.id),
        ([...sent].reverse().find((m) => !has(m, "SENT")) ?? sent[sent.length - 1]).id,
      );
    }
    const last = sent[sent.length - 1] ?? list[list.length - 1];
    if (last) {
      const before = newest.current;
      newest.current = Math.max(before ?? 0, last.date);
      const open =
        before === null ? [...firstOpen, last.id] : sent.filter((m) => m.date > before).map((m) => m.id);
      if (open.length > 0) setExpanded((e) => new Set([...e, ...open]));
    }
    setItems(list);
    setError(null);
  }, [id, thread, firstOpen]);

  // Loads, and stays current: new replies, bulk actions, undo, other devices.
  useEffect(() => {
    const first = () => load().catch((e) => setError(errorMessage(e)));
    first().then(() => {
      // Adds old messages that aren't in the local copy yet.
      if (thread) MailService.CompleteThreads([thread.threadId], thread.scope).catch(() => {});
    });
    const off = Events.On("mail:changed", () => void load().catch(() => {}));
    return () => {
      seq.current++;
      off();
    };
  }, [load, thread, attempt]);

  const back = onBack && (
    <IconButton label="Back to list (Esc)" onClick={onBack}>
      <ArrowLeft />
    </IconButton>
  );

  if (!items) {
    return (
      <div className="space-y-4 p-4">
        {back}
        {error ? (
          <ErrorBox text={error} onRetry={() => setAttempt((n) => n + 1)} />
        ) : (
          <>
            <Skeleton className="h-7 w-2/3" />
            <div className="flex items-center gap-3">
              <Skeleton className="size-8 rounded-full" />
              <Skeleton className="h-4 w-48" />
            </div>
            <Skeleton className="h-64 w-full" />
          </>
        )}
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="flex flex-1 flex-col p-4">
        <div>{back}</div>
        <p className="m-auto text-sm text-muted-foreground">This conversation isn't here anymore.</p>
      </div>
    );
  }

  const real = items.filter((m) => !isDraftMessage(m));
  const single = items.length === 1;
  const isDraft = single && real.length === 0;
  const anyHas = (label: string) => real.some((m) => has(m, label));
  const inInbox = anyHas("INBOX");
  const inTrash = thread ? thread.scope === "TRASH" : anyHas("TRASH");
  const inSpam = thread ? thread.scope === "SPAM" : anyHas("SPAM") && !inTrash;
  const starred = real.some((m) => m.starred);
  const snoozed = real.some((m) => m.snoozedUntil > 0);
  const received = real.filter((m) => !has(m, "SENT"));
  const target =
    real.find((m) => m.id === current) ?? received[received.length - 1] ?? real[real.length - 1] ?? items[items.length - 1];
  const subject = (real[0] ?? items[0]).subject;

  async function change(apply: (m: MessageSummary) => MessageSummary, save: () => Promise<unknown>) {
    const before = items;
    setItems((l) => l && l.map(apply));
    pending.current++;
    try {
      await save();
      return true;
    } catch (e) {
      setItems(before);
      notifyError(e);
      return false;
    } finally {
      pending.current--;
      load().catch(() => {});
    }
  }

  async function star(ids: string[], on: boolean) {
    const ok = await change(
      (m) => (ids.includes(m.id) ? { ...m, starred: on } : m),
      () => MailService.SetStarred(ids, on),
    );
    if (ok) actions.updated(id, { starred: real.some((m) => (ids.includes(m.id) ? on : m.starred)) });
  }

  /** Stars the newest message; removing takes the star off all of them. */
  const toggleStar = () => {
    if (real.length === 0) return;
    if (starred) star(real.filter((m) => m.starred).map((m) => m.id), false);
    else star([real[real.length - 1].id], true);
  };

  const toggleLabel = (labelId: string, on: boolean) =>
    change(
      (m) => {
        const rest = (m.labels ?? []).filter((l) => l !== labelId);
        return isDraftMessage(m) ? m : { ...m, labels: on ? [...rest, labelId] : rest };
      },
      () => actions.toggleLabel(id, labelId, on),
    );

  function summarize(messageId: string) {
    if (!actions.requireAI()) return;
    setSummaryFor(messageId);
    setExpanded((e) => new Set(e).add(messageId));
  }

  function toggle(messageId: string) {
    const open = expanded.has(messageId);
    setExpanded((e) => {
      const next = new Set(e);
      if (open) next.delete(messageId);
      else next.add(messageId);
      return next;
    });
    if (open) {
      if (current === messageId) setCurrent(null);
      return;
    }
    const m = items?.find((x) => x.id === messageId);
    if (!m || isDraftMessage(m)) return;
    setCurrent(messageId);
    if (m.unread) {
      change(
        (x) => (x.id === messageId ? { ...x, unread: false } : x),
        () => MailService.SetUnread([messageId], false),
      );
    }
  }

  const muted = real.some((m) => m.muted);
  const toggleMute = () => (muted ? actions.unmute(id) : actions.mute(id));
  const prefs = getPrefs();

  /** Prints the conversation (or message), as in the reading pane. */
  async function printOne(messageId: string) {
    try {
      const d = await MailService.GetMessage(messageId);
      printMessages(d.subject || subject, [d], !inSpam && prefs.imageSenders.includes(d.fromEmail.toLowerCase()));
    } catch (e) {
      notifyError(e);
    }
  }

  async function print() {
    const toPrint = real.length > 0 ? real : items!;
    const t = toast.loading("Preparing to print…");
    try {
      const details = await Promise.all(toPrint.map((m) => MailService.GetMessage(m.id)));
      const senders = details.map((d) => d.fromEmail.toLowerCase());
      const allowRemote = !inSpam && senders.every((s) => prefs.imageSenders.includes(s));
      toast.dismiss(t);
      printMessages(subject, details, allowRemote);
    } catch (e) {
      toast.dismiss(t);
      notifyError(e, () => void print());
    }
  }

  /** Opens the next or previous message of the conversation. */
  function step(delta: number) {
    const ids = items!.map((m) => m.id);
    const at = ids.indexOf(current ?? target.id);
    const next = at < 0 ? 0 : at + delta;
    if (next < 0 || next >= ids.length) return false;
    const to = ids[next];
    setExpanded((e) => new Set(e).add(to));
    setCurrent(to);
    // After the card has opened, so there is a box to scroll to.
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(to) + '"]')?.scrollIntoView({ block: "nearest" }),
    );
    return true;
  }

  if (handle)
    handle.current = {
      id,
      messageId: target.id,
      toggleStar,
      summarize: () => summarize(target.id),
      print: () => void print(),
      toggleMute,
      next: () => step(1),
      prev: () => step(-1),
      focus: () => paneRef.current?.focus(),
    };
  const sender = received[received.length - 1]?.fromEmail;

  const applied = userLabels.filter((l) => anyHas(l.id));
  const all = single ? "" : "conversation ";

  // A long run of closed messages at the top is folded to its ends.
  const firstShown = items.findIndex((m) => expanded.has(m.id));
  const folded = !showAll && firstShown > 3 ? firstShown - 2 : 0;

  return (
    <div ref={paneRef} tabIndex={-1} className="@container flex min-h-0 flex-1 flex-col outline-none">
      {/* Toolbar */}
      {isDraft ? (
        <div className="app-toolbar flex h-12 shrink-0 items-center gap-2">
          {back}
          <Button size="sm" onClick={() => actions.editDraft(target.id)}>
            <PenSquare /> Edit draft
          </Button>
          <span className="hidden truncate text-xs text-muted-foreground xl:inline">
            or press Enter, or double-click it in the list
          </span>
          <IconButton label="Discard draft (#)" onClick={() => actions.discardDraft(target.id)}>
            <Trash2 />
          </IconButton>
          {target.scheduledAt > 0 ? (
            <>
              <Tip label={`Sends ${new Date(target.scheduledAt).toLocaleString()}`}>
                <span className="ml-auto flex items-center gap-1 rounded bg-primary/15 px-1.5 py-0.5 text-xs font-medium text-primary">
                  <Clock className="size-3" /> Scheduled for {formatSnooze(target.scheduledAt)}
                </span>
              </Tip>
              <IconButton label="Cancel scheduled send" onClick={() => actions.cancelSchedule(target.id)}>
                <CalendarX />
              </IconButton>
            </>
          ) : (
            <span className="ml-auto rounded bg-destructive/15 px-1.5 py-0.5 text-xs font-medium text-destructive">Draft</span>
          )}
        </div>
      ) : (
        <div className="app-toolbar flex h-12 shrink-0 items-center gap-2">
          {back}
          <Button size="sm" variant="outline" className="text-primary" onClick={() => actions.compose("reply", target.id)}>
            <Reply /> Reply
          </Button>
          <div role="group" aria-label="Mailbox actions" className="flex items-center gap-0.5 rounded-lg bg-muted/60 px-0.5">
            {inTrash ? (
              <IconButton label={`Restore ${all}from trash`} onClick={() => actions.restore(id)}>
                <Undo2 />
              </IconButton>
            ) : (
              <>
                {inSpam ? null : inInbox ? (
                  <IconButton label={`Archive ${all}(E)`} onClick={() => actions.archive(id)}>
                    <Archive />
                  </IconButton>
                ) : (
                  <IconButton label={`Move ${all}to inbox`} onClick={() => actions.moveToInbox(id)}>
                    <InboxIcon />
                  </IconButton>
                )}
                {snoozed ? (
                  <IconButton label={`Unsnooze ${all}`.trim()} onClick={() => actions.unsnooze(id)}>
                    <AlarmClockOff />
                  </IconButton>
                ) : (
                  !inSpam && (
                    <IconButton label={`Snooze ${all}(B)`} onClick={() => actions.snooze(id)}>
                      <Clock />
                    </IconButton>
                  )
                )}
                <IconButton label={`Delete ${all}(#)`} onClick={() => actions.trash(id)}>
                  <Trash2 />
                </IconButton>
              </>
            )}
          </div>
          <div className="ml-auto flex items-center gap-0.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton label="Labels">
                  <Tag />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-80 w-56 overflow-y-auto">
                <DropdownMenuLabel>Labels</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {userLabels.length === 0 && (
                  <p className="px-2 py-1.5 text-sm text-muted-foreground">No labels yet. Create one in the sidebar.</p>
                )}
                {userLabels.map((l) => (
                  <DropdownMenuCheckboxItem
                    key={l.id}
                    checked={anyHas(l.id)}
                    onCheckedChange={(on) => toggleLabel(l.id, on === true)}
                    onSelect={(e) => e.preventDefault()}
                  >
                    <LabelDot label={l} />
                    <span className="truncate">{l.name}</span>
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton label="More message actions">
                  <MoreVertical />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuItem onSelect={() => actions.compose("replyAll", target.id)}>
                  <ReplyAll /> Reply all <DropdownMenuShortcut>A</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => actions.compose("forward", target.id)}>
                  <Forward /> Forward <DropdownMenuShortcut>F</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => actions.markUnread(id)}>
                  <Mail /> Mark as unread <DropdownMenuShortcut>Shift+U</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={toggleStar}>
                  {starred ? <StarOff /> : <Star />} {starred ? "Remove star" : "Star"} <DropdownMenuShortcut>S</DropdownMenuShortcut>
                </DropdownMenuItem>
                {inSpam ? (
                  <DropdownMenuItem onSelect={() => actions.notSpam(id)}><ShieldCheck /> Not spam</DropdownMenuItem>
                ) : !inTrash && received.length > 0 && (
                  <DropdownMenuItem onSelect={() => actions.spam(id)}><ShieldAlert /> Report spam <DropdownMenuShortcut>!</DropdownMenuShortcut></DropdownMenuItem>
                )}
                {!inTrash && !inSpam && (
                  <DropdownMenuItem onSelect={toggleMute}>
                    {muted ? <Bell /> : <BellOff />} {muted ? `Unmute ${all || "message"}`.trim() : `Mute ${all || "message"}`.trim()}
                    <DropdownMenuShortcut>M</DropdownMenuShortcut>
                  </DropdownMenuItem>
                )}
                {sender && (
                  <DropdownMenuItem onSelect={() => actions.makeRule(sender)}>
                    <ListFilter /> Always do this for this sender…
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => summarize(target.id)}>
                  <Sparkles className={cn(summaryFor && "text-primary")} /> Summarize with AI
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => actions.aiReply(target.id)}>
                  <Sparkles /> Draft a reply with AI
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void print()}>
                  <Printer /> Print or save as PDF
                  <DropdownMenuShortcut>Ctrl+P</DropdownMenuShortcut>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      )}

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-3 px-4 py-3 @lg:px-6">
          <div className="space-y-2">
            <h1 className="text-2xl leading-tight font-semibold tracking-tight wrap-anywhere">
              {subject || "(no subject)"}
            </h1>
            {!single && <p className="text-sm text-muted-foreground">{real.length === 1 ? "1 message" : `${real.length} messages`}</p>}
            {several && (
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <AccountDot account={accountOf(id)} className="size-2" />
                {accountLabel(accountOf(id))}
              </p>
            )}
            {(applied.length > 0 || muted) && (
              <div className="flex flex-wrap items-center gap-1">
                {muted && (
                  <Tip label="Replies skip the inbox. Click to unmute.">
                    <button
                      type="button"
                      onClick={() => actions.unmute(id)}
                      className="flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent"
                    >
                      <BellOff className="size-3" /> Muted
                    </button>
                  </Tip>
                )}
                {applied.map((l) => (
                  <LabelBadge key={l.id} label={l} />
                ))}
              </div>
            )}
          </div>

          <div className={cn(!single && "divide-y rounded-lg border")}>
            {items.map((m, i) => {
              if (folded && i > 0 && i <= folded) {
                return (
                  i === 1 && (
                    <ItemButton
                      key="folded"
                      className="w-full px-3 py-2 text-primary hover:bg-accent"
                      onClick={() => setShowAll(true)}
                    >
                      Show {folded} more messages
                    </ItemButton>
                  )
                );
              }
              return (
                <div key={m.id} data-message-id={m.id}>
                  <MessageCard
                    item={m}
                    single={single}
                    expanded={single || expanded.has(m.id)}
                    onToggle={() => toggle(m.id)}
                    actions={actions}
                    onStar={() => star([m.id], !m.starred)}
                    onSummarize={() => summarize(m.id)}
                    summary={summaryFor === m.id}
                    onCloseSummary={() => setSummaryFor(null)}
                    onPrint={() => void printOne(m.id)}
                  />
                </div>
              );
            })}
          </div>

          {!isDraft && (
            <div className="group/reply space-y-3">
              <div ref={dockRef} data-reply-dock />
              <div className="flex flex-wrap gap-2 group-has-[[data-compose]]/reply:hidden">
                <Button variant="outline" onClick={() => actions.compose("reply", target.id)}>
                  <Reply /> Reply
                </Button>
                <Button variant="outline" onClick={() => actions.compose("replyAll", target.id)}>
                  <ReplyAll /> Reply all
                </Button>
                <Button variant="outline" onClick={() => actions.compose("forward", target.id)}>
                  <Forward /> Forward
                </Button>
              </div>
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

/** One message. In a conversation it can be closed to a single line. */
function MessageCard({ item, single, expanded, onToggle, actions, onStar, onSummarize, summary, onCloseSummary, onPrint }: {
  item: MessageSummary;
  single: boolean;
  expanded: boolean;
  onToggle: () => void;
  actions: MessageActions;
  onStar: () => void;
  onSummarize: () => void;
  summary: boolean;
  onCloseSummary: () => void;
  onPrint: () => void;
}) {
  const { id } = item;
  const prefs = usePrefs();
  const { resolvedTheme } = useTheme();
  const [msg, setMsg] = useState<MessageDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [darkChoice, setDarkChoice] = useState<boolean | null>(null); // for this message only
  const [showImages, setShowImages] = useState(false);
  const [remoteCount, setRemoteCount] = useState(0);
  const [trackers, setTrackers] = useState<string[]>([]);
  const [unsubscribing, setUnsubscribing] = useState(false);
  const [hasQuote, setHasQuote] = useState(false);
  const [showQuote, setShowQuote] = useState(false);
  const [saving, setSaving] = useState<Set<number>>(new Set());
  const [menuOpen, setMenuOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const wanted = expanded && !msg;

  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    setError(null);
    const call = MailService.GetMessage(id);
    call.then((m) => !cancelled && setMsg(m)).catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
      call.cancel?.();
    };
  }, [id, wanted, attempt]);

  /** `reveal` opens the folder it was saved to. */
  async function saveAttachment(index: number, name: string, reveal = false) {
    setSaving((s) => new Set(s).add(index));
    try {
      const path = await MailService.SaveAttachment(id, index);
      if (path && reveal) {
        MailService.ShowSavedFile(path).catch((e) => toast.error(errorMessage(e)));
      } else if (path) {
        toast(`Saved ${name}`, {
          action: {
            label: "Show in folder",
            onClick: () => {
              MailService.ShowSavedFile(path).catch((e) => toast.error(errorMessage(e)));
            },
          },
        });
      }
    } catch (e) {
      notifyError(e, () => saveAttachment(index, name, reveal));
    } finally {
      setSaving((s) => {
        const next = new Set(s);
        next.delete(index);
        return next;
      });
    }
  }

  const draft = isDraftMessage(item);
  const sent = has(item, "SENT");
  // Checked once the message is open; your own mail isn't.
  const { report: security } = useSecurityReport(id, expanded && !!msg && !draft && !sent);
  // Loaded for every checked message: a verdict asked for from Message
  // details counts even when the built-in checks found nothing.
  const securityAI = useCachedSecurityAI(id, !!security && !security.skipped);
  const [aiChecking, setAIChecking] = useState(false);
  // With automatic checks on, a flagged message Claude hasn't seen (say, it
  // arrived while the app was closed, or in spam) is reviewed when opened.
  useEffect(() => {
    if (!prefs.autoAICheck || !isAlarming(security) || securityAI !== null) return;
    let cancelled = false;
    setAIChecking(true);
    askClaudeOnce(id).finally(() => !cancelled && setAIChecking(false));
    return () => {
      cancelled = true;
      setAIChecking(false);
    };
  }, [id, security, securityAI, prefs.autoAICheck]);
  const showBanner =
    !!security && ((isAlarming(security) && securityAI?.verdict !== "safe") || isAIAlarming(securityAI));
  const scam = security?.level === "danger" || securityAI?.verdict === "dangerous";
  // Not for spam or scams: those are only offered to save.
  const spamOrScam = scam || has(item, "SPAM") || !!msg?.labels?.includes("SPAM");
  const thumbnails = useThumbnails(id, msg?.attachments, expanded && !!msg && !spamOrScam);
  const name = msg?.fromName || item.fromName;
  const date = msg?.date || item.date;
  const fromEmail = msg?.fromEmail || item.fromEmail;

  /** Leaves the mailing list the message came from. */
  async function unsubscribe() {
    const u = msg?.unsubscribe;
    if (!msg || !u) return;
    const how = u.oneClick
      ? `Uvro Mail will ask ${name} to stop sending you this mail.`
      : u.mailto
        ? "Uvro Mail will send the list an unsubscribe email for you."
        : "The list's unsubscribe page will open in your browser to finish.";
    const ok = await confirmDialog({ title: `Unsubscribe from ${name}?`, description: how, confirmLabel: "Unsubscribe" });
    if (!ok) return;
    setUnsubscribing(true);
    try {
      const res = await MailService.Unsubscribe(id);
      if (res.method === "website") {
        Browser.OpenURL(res.url);
      } else {
        setMsg((m) => m && { ...m, unsubscribed: true });
        toast(`Unsubscribed from ${name}`, {
          description: "It can take a few days for their mail to stop.",
          action: fromEmail ? { label: "Archive their mail", onClick: () => actions.makeRule(fromEmail) } : undefined,
        });
      }
    } catch (e) {
      notifyError(e, () => void unsubscribe());
    } finally {
      setUnsubscribing(false);
    }
  }

  /** In suspicious mail, links open only after showing where they go. */
  async function openLink(href: string) {
    const { before, host, after } = linkParts(href);
    const ok = await confirmDialog({
      title: "Open this link?",
      description: (
        <>
          This message looks suspicious. The link goes to:
          <span className="mt-2 block rounded-md border bg-muted/40 px-2 py-1.5 font-mono text-xs break-all text-foreground">
            {before}
            <b>{host}</b>
            <span className="text-muted-foreground">{after}</span>
          </span>
          <span className="mt-2 block">Only open it if you trust that site. Never sign in or pay through a link in an email you're unsure of.</span>
        </>
      ),
      confirmLabel: "Open link",
      destructive: true,
    });
    if (ok) Browser.OpenURL(href);
  }

  function copy(text: string, what: string) {
    navigator.clipboard.writeText(text).then(
      () => toast(`Copied ${what}`),
      (e) => notifyError(e),
    );
  }

  /** The right-click menu of the message's header. */
  const menu = (
    <ContextMenuContent className="w-56">
      {draft ? (
        <>
          <ContextMenuItem onSelect={() => actions.editDraft(id)}>
            <PenSquare /> Edit draft
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => actions.discardDraft(id)}>
            <Trash2 /> Discard draft
          </ContextMenuItem>
        </>
      ) : (
        <>
          <ContextMenuItem onSelect={() => actions.compose("reply", id)}>
            <Reply /> Reply
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => actions.compose("replyAll", id)}>
            <ReplyAll /> Reply all
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => actions.compose("forward", id)}>
            <Forward /> Forward
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onStar}>
            {item.starred ? <StarOff /> : <Star />} {item.starred ? "Remove star" : "Star"}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => actions.markUnread(id)}>
            <Mail /> Mark as unread
          </ContextMenuItem>
          {has(item, "TRASH") ? (
            <ContextMenuItem onSelect={() => actions.restore(id)}>
              <Undo2 /> Restore this message
            </ContextMenuItem>
          ) : (
            <ContextMenuItem onSelect={() => actions.trash(id)}>
              <Trash2 /> Delete this message
            </ContextMenuItem>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={onSummarize}>
            <Sparkles /> Summarize with AI
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => actions.aiReply(id)}>
            <Sparkles /> Draft a reply with AI
          </ContextMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      {fromEmail && (
        <ContextMenuItem onSelect={() => copy(fromEmail, "address")}>
          <Copy /> Copy sender's address
        </ContextMenuItem>
      )}
      {fromEmail && !draft && !sent && (
        <ContextMenuItem onSelect={() => actions.makeRule(fromEmail)}>
          <ListFilter /> Always do this for this sender…
        </ContextMenuItem>
      )}
      {!draft && (
        <ContextMenuItem onSelect={onPrint}>
          <Printer /> Print this message
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={() => setDetailsOpen(true)}>
        <Info /> Show details
      </ContextMenuItem>
    </ContextMenuContent>
  );

  const details = <MessageDetailsDialog id={id} open={detailsOpen} onOpenChange={setDetailsOpen} />;

  if (!expanded) {
    return (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <ItemButton
            aria-expanded={false}
            onClick={onToggle}
            className="flex w-full items-center gap-3 px-3 py-2 hover:bg-accent/50 data-[state=open]:bg-accent/50"
          >
            <SenderAvatar size="sm" name={name} email={fromEmail} />
            {item.unread && <span className="size-2 shrink-0 rounded-full bg-primary" role="img" aria-label="Unread" />}
            <span className={cn("max-w-40 shrink-0 truncate", item.unread && "font-semibold")}>
              {draft ? <span className="text-destructive">Draft</span> : sent ? "me" : name}
            </span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.snippet}</span>
            {item.starred && <Star className="size-3.5 shrink-0 fill-yellow-400 text-yellow-400" aria-label="Starred" />}
            <span className="shrink-0 text-xs text-muted-foreground">{formatMailDate(date)}</span>
          </ItemButton>
        </ContextMenuTrigger>
        {menu}
        {details}
      </ContextMenu>
    );
  }

  const inSpam = has(item, "SPAM") || !!msg?.labels?.includes("SPAM");
  const sender = fromEmail.toLowerCase();
  // Never automatic in spam, whoever it claims to be from.
  const allowRemote = showImages || (!inSpam && prefs.imageSenders.includes(sender));
  // The sun/moon button switches one message, wherever dark emails can show.
  const canDarken = resolvedTheme === "dark" || prefs.emailColors === "dark";
  const autoDark = prefs.emailColors === "dark" || (prefs.emailColors === "theme" && resolvedTheme === "dark");
  const dark = canDarken && (darkChoice ?? autoDark);

  const header = (
    <>
      <span className="min-w-0 flex-1 text-sm">
        {/* One line: the address is cut short first, the name only when it has to be. */}
        <Tip label={fromEmail && fromEmail !== name ? `${name} <${fromEmail}>` : name}>
          <span className="flex min-w-0 items-baseline gap-1">
            <span className="max-w-full shrink-0 truncate font-medium">{name}</span>
            {fromEmail && fromEmail !== name && (
              <span className="min-w-0 truncate text-muted-foreground">&lt;{fromEmail}&gt;</span>
            )}
          </span>
        </Tip>
        {msg?.to && <span className="block truncate text-xs text-muted-foreground">To: {msg.to}</span>}
        {msg?.cc && <span className="block truncate text-xs text-muted-foreground">Cc: {msg.cc}</span>}
      </span>
    </>
  );

  return (
    <article className={cn("@container space-y-2.5", !single && "p-3")} aria-label={`Message from ${name}`}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div className="flex items-start gap-2">
            <ContactCardAvatar name={name} email={fromEmail} />
            {single ? (
              <div className="flex min-w-0 flex-1 items-start gap-3">{header}</div>
            ) : (
              <ItemButton aria-expanded onClick={onToggle} className="flex min-w-0 flex-1 items-start gap-3 rounded-md">
                {header}
              </ItemButton>
            )}
            <div className="flex shrink-0 items-center gap-0.5">
              {msg?.unsubscribe &&
                !draft &&
                !sent &&
                !inSpam &&
                !scam &&
                (msg.unsubscribed ? (
                  <span className="mr-1 text-xs text-muted-foreground">Unsubscribed</span>
                ) : (
                  <Tip label="Stop getting this mailing list's emails">
                    <Button
                      size="xs"
                      variant="ghost"
                      className="mr-1 text-muted-foreground"
                      disabled={unsubscribing}
                      onClick={() => void unsubscribe()}
                    >
                      {unsubscribing ? <Loader2 className="animate-spin" /> : <MailMinus />}
                      <span className="hidden @lg:inline">Unsubscribe</span>
                    </Button>
                  </Tip>
                ))}
              {date > 0 && (
                <Tip label={new Date(date).toLocaleString()}>
                  <span className="mr-1 text-xs whitespace-nowrap text-muted-foreground">
                    <span className="@lg:hidden">{formatMailDate(date)}</span>
                    <span className="hidden @lg:inline">{new Date(date).toLocaleString()}</span>
                  </span>
                </Tip>
              )}
              {canDarken && (
                <IconButton label={dark ? "Show in original colors" : "Show in dark colors"} onClick={() => setDarkChoice(!dark)}>
                  {dark ? <Sun /> : <Moon />}
                </IconButton>
              )}
              {single && (
                <IconButton label="Message details" onClick={() => setDetailsOpen(true)}>
                  <Info />
                </IconButton>
              )}
              {!single &&
                (draft ? (
                  <>
                    <IconButton label="Edit draft" onClick={() => actions.editDraft(id)}>
                      <PenSquare />
                    </IconButton>
                    <IconButton label="Discard draft" onClick={() => actions.discardDraft(id)}>
                      <Trash2 />
                    </IconButton>
                  </>
                ) : (
                  <>
                    <IconButton label={item.starred ? "Unstar this message" : "Star this message"} onClick={onStar}>
                      <Star className={cn(item.starred && "fill-yellow-400 text-yellow-400")} />
                    </IconButton>
                    <IconButton label="Reply to this message" onClick={() => actions.compose("reply", id)}>
                      <Reply />
                    </IconButton>
                    <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
                      <DropdownMenuTrigger asChild>
                        <IconButton label="More for this message">
                          <MoreVertical />
                        </IconButton>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52" onCloseAutoFocus={(e) => e.preventDefault()}>
                        <DropdownMenuItem onSelect={() => actions.compose("replyAll", id)}>
                          <ReplyAll /> Reply all
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => actions.compose("forward", id)}>
                          <Forward /> Forward
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={onSummarize}>
                          <Sparkles /> Summarize with AI
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => actions.aiReply(id)}>
                          <Sparkles /> Draft a reply with AI
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => actions.markUnread(id)}>
                          <Mail /> Mark as unread
                        </DropdownMenuItem>
                        {has(item, "TRASH") ? (
                          <DropdownMenuItem onSelect={() => actions.restore(id)}>
                            <Undo2 /> Restore this message
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onSelect={() => actions.trash(id)}>
                            <Trash2 /> Delete this message
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={onPrint}>
                          <Printer /> Print this message
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setDetailsOpen(true)}>
                          <Info /> Show details
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </>
                ))}
            </div>
          </div>
        </ContextMenuTrigger>
        {menu}
      </ContextMenu>
      {details}

      {summary && <SummaryCard id={id} onClose={onCloseSummary} />}

      {error ? (
        <ErrorBox text={error} onRetry={() => setAttempt((n) => n + 1)} />
      ) : !msg ? (
        <Skeleton className="h-40 w-full" />
      ) : (
        <>
          {security && showBanner && (
            <SecurityBanner report={security} ai={securityAI} checking={aiChecking} onDetails={() => setDetailsOpen(true)} />
          )}
          {/* Not offered for mail the checks think is a scam. */}
          {msg.code && security?.level !== "danger" && securityAI?.verdict !== "dangerous" && (
            <div className="flex w-fit max-w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
              <KeyRound className="size-4 shrink-0 text-muted-foreground" />
              <span className="text-muted-foreground">Code</span>
              <span className="min-w-0 font-mono text-base font-semibold tracking-wider select-all">{msg.code}</span>
              <Button size="sm" variant="outline" onClick={() => copy(msg.code, "code")}>
                <Copy /> Copy code
              </Button>
            </div>
          )}
          {msg.invite && <InviteCard invite={msg.invite} canAnswer={!spamOrScam} />}
          {remoteCount > 0 && !allowRemote ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-y bg-muted/25 px-2 py-1 text-xs">
              <div className="flex flex-1 items-center gap-2 text-muted-foreground">
                <ImageOff className="size-3.5 shrink-0" aria-hidden />
                <span>Remote images blocked</span>
              </div>
              <Button size="xs" variant="outline" onClick={() => setShowImages(true)}>
                Show images
              </Button>
              {(trackers.length > 0 || (!inSpam && sender)) && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <IconButton size="icon-xs" label="Image options" className="text-muted-foreground">
                      <MoreVertical />
                    </IconButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-64">
                    {trackers.length > 0 && (
                      <DropdownMenuLabel className="font-normal text-muted-foreground">
                        <TrackerNote trackers={trackers} />
                      </DropdownMenuLabel>
                    )}
                    {!inSpam && sender && (
                      <DropdownMenuItem onSelect={() => setPrefs({ imageSenders: [...new Set([...getPrefs().imageSenders, sender])] })}>
                        Always show images from this sender
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          ) : (
            trackers.length > 0 && (
              <details className="text-xs text-muted-foreground">
                <summary className="w-fit cursor-pointer">
                  <ShieldOff className="mx-1 inline size-3.5" aria-hidden />
                  {trackers.length === 1 ? "1 tracker blocked" : `${trackers.length} trackers blocked`}
                </summary>
                <p className="mt-1 pl-4"><TrackerNote trackers={trackers} /></p>
              </details>
            )
          )}

          {msg.attachments && msg.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {msg.attachments.map((a, i) => {
                const fileName = a.filename || "attachment";
                const preview = !spamOrScam && canPreview(a);
                const thumb = thumbnails.get(i);
                const open = () => (preview ? setPreviewIndex(i) : saveAttachment(i, fileName));
                return (
                <ContextMenu key={i}>
                  <Tip label={preview ? `Open ${fileName} (right-click to save)` : `Save ${fileName}…`}>
                    <ContextMenuTrigger asChild>
                      {thumb ? (
                        <ItemButton
                          onClick={open}
                          className="flex w-40 flex-col overflow-hidden rounded-md border text-left hover:bg-accent"
                        >
                          <img src={thumb} alt="" className="h-24 w-full bg-muted object-cover" draggable={false} />
                          <span className="flex w-full items-center gap-1.5 px-2 py-1 text-xs">
                            <span className="min-w-0 flex-1 truncate">{fileName}</span>
                            <span className="shrink-0 text-muted-foreground">{formatSize(a.size)}</span>
                          </span>
                        </ItemButton>
                      ) : (
                      <ItemButton
                        onClick={open}
                        disabled={saving.has(i)}
                        className="group flex items-center gap-2 rounded-md border px-3 py-2 hover:bg-accent"
                      >
                        <Paperclip className="size-4 text-muted-foreground" />
                        <span className="max-w-56 truncate">{fileName}</span>
                        <span className="text-xs text-muted-foreground">{formatSize(a.size)}</span>
                        {saving.has(i) ? (
                          <Loader2 className="size-4 animate-spin text-muted-foreground" />
                        ) : preview ? (
                          <Eye className="size-4 text-muted-foreground group-hover:text-foreground" />
                        ) : (
                          <Download className="size-4 text-muted-foreground group-hover:text-foreground" />
                        )}
                      </ItemButton>
                      )}
                    </ContextMenuTrigger>
                  </Tip>
                  <ContextMenuContent className="w-56">
                    {preview && (
                      <ContextMenuItem onSelect={() => setPreviewIndex(i)}>
                        <Eye /> Open
                      </ContextMenuItem>
                    )}
                    <ContextMenuItem disabled={saving.has(i)} onSelect={() => saveAttachment(i, a.filename || "attachment")}>
                      <Download /> Save…
                    </ContextMenuItem>
                    <ContextMenuItem disabled={saving.has(i)} onSelect={() => saveAttachment(i, a.filename || "attachment", true)}>
                      <FolderOpen /> Save and show in folder…
                    </ContextMenuItem>
                    {a.filename && (
                      <ContextMenuItem onSelect={() => copy(a.filename, "file name")}>
                        <Copy /> Copy file name
                      </ContextMenuItem>
                    )}
                  </ContextMenuContent>
                </ContextMenu>
                );
              })}
            </div>
          )}
          {msg.attachments && msg.attachments.length > 0 && !spamOrScam && (
            <AttachmentPreviewDialog
              messageId={id}
              attachments={msg.attachments}
              index={previewIndex}
              onIndex={setPreviewIndex}
              onSave={(i) => saveAttachment(i, msg.attachments![i]?.filename || "attachment")}
              thumbnails={thumbnails}
            />
          )}

          <div className={cn(/^\s*<pre\b[^>]*>[^<]*<\/pre>\s*$/i.test(msg.html) && "max-w-[72ch]")}>
            <EmailFrame
              html={msg.html}
              allowRemote={allowRemote}
              dark={dark}
              hideQuote={!single && !showQuote}
              onHasQuote={setHasQuote}
              onRemoteCount={setRemoteCount}
              onTrackers={setTrackers}
              onMailto={actions.mailto}
              onOpenLink={showBanner || scam ? (href) => void openLink(href) : undefined}
            />
          </div>
          {!single && hasQuote && (
            <Button size="sm" variant="ghost" aria-expanded={showQuote} onClick={() => setShowQuote(!showQuote)}>
              {showQuote ? "Hide quoted text" : "Show quoted text"}
            </Button>
          )}
        </>
      )}
    </article>
  );
}

function TrackerNote({ trackers }: { trackers: string[] }) {
  const n = trackers.length;
  return (
    <span className="wrap-anywhere">
      Blocked {n === 1 ? "a tracker" : `${n} trackers`} ({trackers.join(", ")}). Tracking pixels stay blocked when you show images.
    </span>
  );
}
