import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Events } from "@wailsio/runtime";
import {
  Archive,
  ArrowLeft,
  Download,
  Forward,
  ImageOff,
  Inbox as InboxIcon,
  Loader2,
  Mail,
  Moon,
  Paperclip,
  PenSquare,
  Reply,
  ReplyAll,
  Sparkles,
  ShieldAlert,
  ShieldCheck,
  Star,
  Sun,
  Tag,
  Trash2,
  Undo2,
} from "lucide-react";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { EmailFrame } from "@/components/email-frame";
import { SummaryCard } from "@/components/ai";
import type { ComposeMode } from "@/components/compose-dialog";
import { cn } from "@/lib/utils";
import { errorMessage, initials } from "@/lib/format";
import { notifyError } from "@/lib/notify";
import { getPrefs, setPrefs, usePrefs } from "@/lib/prefs";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Label, MessageDetail } from "../../bindings/uvromail/internal/mail/models";

export type MessageActions = {
  archive: (id: string) => void;
  moveToInbox: (id: string) => void;
  trash: (id: string) => void;
  restore: (id: string) => void;
  markUnread: (id: string) => void;
  spam: (id: string) => void;
  notSpam: (id: string) => void;
  mailto: (href: string) => void;
  compose: (mode: ComposeMode, id: string) => void;
  /** Opens the AI reply dialog (or AI settings when no key is saved). */
  aiReply: (id: string) => void;
  /** Returns false (and opens AI settings) when AI isn't set up. */
  requireAI: () => boolean;
  editDraft: (id: string) => void;
  discardDraft: (id: string) => void;
  /** Called after star/label changes succeed so the list can update. */
  updated: (id: string, change: { starred?: boolean }) => void;
};

/** Lets keyboard shortcuts act on the open message through its own state. */
export type MessageViewHandle = { id: string; toggleStar: () => void; summarize: () => void };

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MessageView({ id, userLabels, actions, handle, onBack }: {
  id: string;
  userLabels: Label[];
  actions: MessageActions;
  handle?: RefObject<MessageViewHandle | null>;
  /** Set when the message covers the list: shows a Back button. */
  onBack?: () => void;
}) {
  const [msg, setMsg] = useState<MessageDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prefs = usePrefs();
  const { resolvedTheme } = useTheme();
  const [darkChoice, setDarkChoice] = useState<boolean | null>(null); // for this message only
  const dark = resolvedTheme === "dark" && (darkChoice ?? prefs.darkEmails);
  const [showImages, setShowImages] = useState(false);
  const [remoteCount, setRemoteCount] = useState(0);
  const [showSummary, setShowSummary] = useState(false);
  const [saving, setSaving] = useState<Set<number>>(new Set());
  const [attempt, setAttempt] = useState(0); // bumped by Retry
  const pending = useRef(0); // our own star/label changes still being saved
  if (handle) handle.current = null; // set again below once the message has loaded

  useEffect(() => {
    setShowSummary(false);
    setSaving(new Set());
    setDarkChoice(null);
    setShowImages(false);
    setRemoteCount(0);
    setError(null);
    setMsg(null);
    let cancelled = false;
    const call = MailService.GetMessage(id);
    call.then((m) => !cancelled && setMsg(m)).catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
      call.cancel?.();
    };
  }, [id, attempt]);

  // Keep the labels, star and toolbar current when the message changes
  // elsewhere: bulk actions, undo, or a sync from another device.
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++seq.current;
    if (pending.current > 0) return; // refreshed when those finish
    try {
      const labels = (await MailService.GetMessageLabels([id]))?.[id];
      if (!labels || n !== seq.current || pending.current > 0) return;
      setMsg((m) => (m && m.id === id ? { ...m, labels, starred: labels.includes("STARRED") } : m));
    } catch {
      /* keep what's shown; the next change tries again */
    }
  }, [id]);
  useEffect(() => {
    const off = Events.On("mail:changed", () => void refresh());
    return () => {
      seq.current++;
      off();
    };
  }, [refresh]);

  const back = onBack && (
    <ToolButton label="Back to list (Esc)" onClick={onBack}>
      <ArrowLeft />
    </ToolButton>
  );

  if (error) {
    return (
      <div className="space-y-3 p-4">
        {back}
        <div role="alert" className="flex items-center gap-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <span className="flex-1">{error}</span>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
            Retry
          </Button>
        </div>
      </div>
    );
  }
  if (!msg) {
    return (
      <div className="space-y-4 p-4">
        {back}
        <Skeleton className="h-7 w-2/3" />
        <div className="flex items-center gap-3">
          <Skeleton className="size-8 rounded-full" />
          <Skeleton className="h-4 w-48" />
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const labels = msg.labels ?? [];
  const inInbox = labels.includes("INBOX");
  const inTrash = labels.includes("TRASH");
  const inSpam = labels.includes("SPAM");
  const sender = msg.fromEmail.toLowerCase();
  // Never automatic in spam, whoever it claims to be from.
  const allowRemote = showImages || (!inSpam && prefs.imageSenders.includes(sender));
  const isDraft = labels.includes("DRAFT") && !labels.includes("SENT");

  async function toggleStar() {
    if (!msg) return;
    const { id } = msg;
    const starred = !msg.starred;
    const show = (on: boolean) => setMsg((m) => (m?.id === id ? { ...m, starred: on } : m));
    show(starred);
    pending.current++;
    try {
      await MailService.SetStarred([id], starred);
      actions.updated(id, { starred });
    } catch (e) {
      show(!starred);
      notifyError(e);
    } finally {
      pending.current--;
      refresh();
    }
  }

  async function toggleLabel(labelId: string, on: boolean) {
    if (!msg) return;
    const { id } = msg;
    const show = (add: boolean) =>
      setMsg((m) => {
        if (m?.id !== id) return m;
        const rest = (m.labels ?? []).filter((l) => l !== labelId);
        return { ...m, labels: add ? [...rest, labelId] : rest };
      });
    show(on);
    pending.current++;
    try {
      await MailService.ModifyLabels([id], on ? [labelId] : [], on ? [] : [labelId]);
    } catch (e) {
      show(!on);
      notifyError(e);
    } finally {
      pending.current--;
      refresh();
    }
  }

  async function saveAttachment(index: number, name: string) {
    if (!msg) return;
    setSaving((s) => new Set(s).add(index));
    try {
      const path = await MailService.SaveAttachment(msg.id, index);
      if (path) {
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
      notifyError(e, () => saveAttachment(index, name));
    } finally {
      setSaving((s) => {
        const next = new Set(s);
        next.delete(index);
        return next;
      });
    }
  }

  function summarize() {
    if (actions.requireAI()) setShowSummary(true);
  }

  if (handle) handle.current = { id: msg.id, toggleStar, summarize };

  const applied = userLabels.filter((l) => labels.includes(l.id));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Toolbar */}
      {isDraft ? (
        <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
          {back}
          <Button size="sm" onClick={() => actions.editDraft(msg.id)}>
            <PenSquare /> Edit draft
          </Button>
          <span className="hidden truncate text-xs text-muted-foreground xl:inline">
            or press Enter, or double-click it in the list
          </span>
          <ToolButton label="Discard draft" onClick={() => actions.discardDraft(msg.id)}>
            <Trash2 />
          </ToolButton>
          <span className="ml-auto rounded bg-destructive/15 px-1.5 py-0.5 text-xs font-medium text-destructive">Draft</span>
        </div>
      ) : (
      <div className="flex h-12 shrink-0 items-center gap-0.5 border-b px-3">
        {back}
        <ToolButton label="Reply (R)" onClick={() => actions.compose("reply", msg.id)}>
          <Reply />
        </ToolButton>
        <ToolButton label="Reply all (A)" onClick={() => actions.compose("replyAll", msg.id)}>
          <ReplyAll />
        </ToolButton>
        <ToolButton label="Forward (F)" onClick={() => actions.compose("forward", msg.id)}>
          <Forward />
        </ToolButton>
        <Separator orientation="vertical" className="mx-1 h-5! self-center!" />
        <ToolButton label="Summarize with AI (Shift+S)" onClick={summarize}>
          <Sparkles className={cn(showSummary && "text-primary")} />
        </ToolButton>
        <ToolButton label="Draft a reply with AI (Shift+R)" onClick={() => actions.aiReply(msg.id)}>
          <span className="relative">
            <Reply />
            <Sparkles className="absolute -top-1.5 -right-1.5 size-2.5!" />
          </span>
        </ToolButton>
        <Separator orientation="vertical" className="mx-1 h-5! self-center!" />
        {inTrash ? (
          <ToolButton label="Restore from trash" onClick={() => actions.restore(msg.id)}>
            <Undo2 />
          </ToolButton>
        ) : (
          <>
            {inSpam ? null : inInbox ? (
              <ToolButton label="Archive (E)" onClick={() => actions.archive(msg.id)}>
                <Archive />
              </ToolButton>
            ) : (
              <ToolButton label="Move to inbox" onClick={() => actions.moveToInbox(msg.id)}>
                <InboxIcon />
              </ToolButton>
            )}
            <ToolButton label="Delete (#)" onClick={() => actions.trash(msg.id)}>
              <Trash2 />
            </ToolButton>
            {inSpam ? (
              <ToolButton label="Not spam" onClick={() => actions.notSpam(msg.id)}>
                <ShieldCheck />
              </ToolButton>
            ) : (
              !labels.includes("SENT") && (
                <ToolButton label="Report spam (!)" onClick={() => actions.spam(msg.id)}>
                  <ShieldAlert />
                </ToolButton>
              )
            )}
          </>
        )}
        <ToolButton label="Mark as unread (Shift+U)" onClick={() => actions.markUnread(msg.id)}>
          <Mail />
        </ToolButton>
        <ToolButton label={msg.starred ? "Unstar (S)" : "Star (S)"} onClick={toggleStar}>
          <Star className={cn(msg.starred && "fill-yellow-400 text-yellow-400")} />
        </ToolButton>
        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Labels">
                  <Tag />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Labels</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="start" className="max-h-80 w-56 overflow-y-auto">
            <DropdownMenuLabel>Labels</DropdownMenuLabel>
            <DropdownMenuSeparator />
            {userLabels.length === 0 && (
              <p className="px-2 py-1.5 text-sm text-muted-foreground">No labels yet. Create one in the sidebar.</p>
            )}
            {userLabels.map((l) => (
              <DropdownMenuCheckboxItem
                key={l.id}
                checked={labels.includes(l.id)}
                onCheckedChange={(on) => toggleLabel(l.id, on === true)}
                onSelect={(e) => e.preventDefault()}
              >
                <LabelDot label={l} />
                <span className="truncate">{l.name}</span>
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      )}

      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 p-4">
          <div className="space-y-2">
            <h1 className="text-xl font-semibold wrap-anywhere">{msg.subject || "(no subject)"}</h1>
            {applied.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {applied.map((l) => (
                  <span
                    key={l.id}
                    className="rounded px-1.5 py-0.5 text-xs"
                    style={{
                      background: l.background || "var(--muted)",
                      color: l.textColor || "var(--muted-foreground)",
                    }}
                  >
                    {l.name}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-start gap-3">
            <Avatar>
              <AvatarFallback>{initials(msg.fromName)}</AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1 text-sm">
              <div>
                <span className="font-medium">{msg.fromName}</span>{" "}
                <span className="text-muted-foreground">&lt;{msg.fromEmail}&gt;</span>
              </div>
              {msg.to && <div className="truncate text-xs text-muted-foreground">To: {msg.to}</div>}
              {msg.cc && <div className="truncate text-xs text-muted-foreground">Cc: {msg.cc}</div>}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <span className="text-xs text-muted-foreground">{new Date(msg.date).toLocaleString()}</span>
              {resolvedTheme === "dark" && (
                <ToolButton
                  label={dark ? "Show in original colors" : "Show in dark colors"}
                  onClick={() => setDarkChoice(!dark)}
                >
                  {dark ? <Sun /> : <Moon />}
                </ToolButton>
              )}
            </div>
          </div>

          {showSummary && <SummaryCard id={msg.id} onClose={() => setShowSummary(false)} />}

          {remoteCount > 0 && !allowRemote && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
              <ImageOff className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-40 flex-1 text-muted-foreground">Remote images are blocked to prevent tracking.</span>
              <Button size="sm" variant="outline" onClick={() => setShowImages(true)}>
                Show images
              </Button>
              {!inSpam && sender && (
                <Button
                  size="sm"
                  variant="ghost"
                  title={`Always show images from ${sender}`}
                  onClick={() => setPrefs({ imageSenders: [...new Set([...getPrefs().imageSenders, sender])] })}
                >
                  Always from this sender
                </Button>
              )}
            </div>
          )}

          {msg.attachments && msg.attachments.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {msg.attachments.map((a, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => saveAttachment(i, a.filename || "attachment")}
                    disabled={saving.has(i)}
                    title={`Save ${a.filename || "attachment"}…`}
                    className="group flex items-center gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors hover:bg-accent disabled:opacity-60"
                  >
                    <Paperclip className="size-4 text-muted-foreground" />
                    <span className="max-w-56 truncate">{a.filename || "attachment"}</span>
                    <span className="text-xs text-muted-foreground">{formatSize(a.size)}</span>
                    {saving.has(i) ? (
                      <Loader2 className="size-4 animate-spin text-muted-foreground" />
                    ) : (
                      <Download className="size-4 text-muted-foreground group-hover:text-foreground" />
                    )}
                  </button>
                ))}
              </div>
          )}

          <EmailFrame
            html={msg.html}
            allowRemote={allowRemote}
            dark={dark}
            onRemoteCount={setRemoteCount}
            onMailto={actions.mailto}
          />
        </div>
      </ScrollArea>
    </div>
  );
}

export function LabelDot({ label }: { label: Label }) {
  return (
    <span
      className="size-2.5 shrink-0 rounded-full border border-foreground/20"
      style={{ background: label.background || "transparent" }}
      aria-hidden="true"
    />
  );
}

function ToolButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" onClick={onClick} aria-label={label}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
