import { useCallback, useEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import {
  AlertCircle,
  Inbox as InboxIcon,
  Loader2,
  LogOut,
  Mails,
  PenSquare,
  RefreshCw,
  Search as SearchIcon,
  Send,
  Star,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { errorMessage, formatMailDate } from "@/lib/format";
import { LabelDot, MessageView, type MessageActions } from "@/components/message-view";
import { ComposeDialog, type ComposeMode } from "@/components/compose-dialog";
import { Logo } from "@/components/logo";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Draft, Label, MessageSummary, SyncStatus } from "../../bindings/uvromail/internal/mail/models";

const PAGE_SIZE = 50;

const SYSTEM_VIEWS = [
  { id: "INBOX", name: "Inbox", icon: InboxIcon },
  { id: "STARRED", name: "Starred", icon: Star },
  { id: "SENT", name: "Sent", icon: Send },
  { id: "ALL", name: "All Mail", icon: Mails },
  { id: "TRASH", name: "Trash", icon: Trash2 },
];

const NEW_DRAFT: Draft = { to: "", cc: "", bcc: "", subject: "", body: "", inReplyTo: "" };

export function Inbox({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const [view, setView] = useState("INBOX");
  const [labels, setLabels] = useState<Label[]>([]);
  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [nextPage, setNextPage] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MessageSummary[] | null>(null);
  const [compose, setCompose] = useState<{ mode: ComposeMode; draft: Draft | null }>({ mode: "new", draft: null });

  const viewRef = useRef(view);
  const countRef = useRef(PAGE_SIZE); // rows to keep when reloading after a sync
  const queryRef = useRef("");
  const reloadSeq = useRef(0);

  useEffect(() => {
    countRef.current = Math.max(PAGE_SIZE, messages.length);
  }, [messages.length]);

  const reload = useCallback(async () => {
    const seq = ++reloadSeq.current;
    try {
      const page = await MailService.ListMessages(viewRef.current, "", countRef.current);
      if (seq !== reloadSeq.current) return; // a newer reload won
      setMessages(page.messages ?? []);
      setNextPage(page.nextPageToken);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      if (seq === reloadSeq.current) setLoaded(true);
    }
  }, []);

  const loadLabels = useCallback(() => {
    MailService.ListLabels()
      .then((l) => setLabels(l ?? []))
      .catch(() => {});
  }, []);

  const runSearch = useCallback(async (q: string) => {
    try {
      const found = await MailService.Search(q);
      if (queryRef.current === q) setResults(found ?? []);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  // Live updates from the sync engine (and from our own actions).
  useEffect(() => {
    loadLabels();
    MailService.GetSyncStatus().then(setSync);
    const offChanged = Events.On("mail:changed", () => {
      reload();
      loadLabels();
      if (queryRef.current) runSearch(queryRef.current);
    });
    const offStatus = Events.On("sync:status", (ev) => setSync(ev.data));
    return () => {
      offChanged();
      offStatus();
    };
  }, [reload, loadLabels, runSearch]);

  // Switching views.
  useEffect(() => {
    viewRef.current = view;
    countRef.current = PAGE_SIZE;
    setMessages([]);
    setNextPage("");
    setLoaded(false);
    setSelectedId(null);
    reload();
  }, [view, reload]);

  // Debounced search.
  useEffect(() => {
    const q = query.trim();
    queryRef.current = q;
    if (!q) {
      setResults(null);
      return;
    }
    const timer = setTimeout(() => runSearch(q), 200);
    return () => clearTimeout(timer);
  }, [query, runSearch]);

  async function loadMore() {
    if (!nextPage) return;
    setLoadingMore(true);
    try {
      const page = await MailService.ListMessages(view, nextPage, PAGE_SIZE);
      setMessages((m) => [...m, ...(page.messages ?? [])]);
      setNextPage(page.nextPageToken);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  }

  const searching = results !== null;
  const list = searching ? results : messages;

  function patch(id: string, change: Partial<MessageSummary>) {
    const update = (l: MessageSummary[]) => l.map((x) => (x.id === id ? { ...x, ...change } : x));
    setMessages(update);
    setResults((r) => (r ? update(r) : r));
  }

  function openMessage(m: MessageSummary) {
    setSelectedId(m.id);
    if (m.unread) {
      patch(m.id, { unread: false });
      MailService.SetUnread([m.id], false).catch((e) => {
        patch(m.id, { unread: true });
        toast.error(errorMessage(e));
      });
    }
  }

  /** Removes a message from the visible list and opens the next one. */
  function removeAndAdvance(id: string) {
    const idx = list.findIndex((m) => m.id === id);
    const next = idx >= 0 ? (list[idx + 1] ?? list[idx - 1]) : undefined;
    const drop = (l: MessageSummary[]) => l.filter((x) => x.id !== id);
    setMessages(drop);
    setResults((r) => (r ? drop(r) : r));
    if (selectedId === id) {
      if (next) openMessage(next);
      else setSelectedId(null);
    }
  }

  /** Runs an action with an optimistic list update and an Undo toast. */
  async function withUndo(opts: {
    id: string;
    removeFromView: boolean;
    run: () => Promise<void>;
    undo: () => Promise<void>;
    message: string;
  }) {
    if (opts.removeFromView) removeAndAdvance(opts.id);
    try {
      await opts.run();
      toast(opts.message, {
        action: {
          label: "Undo",
          onClick: () => {
            opts.undo().catch((e) => toast.error(errorMessage(e)));
          },
        },
      });
    } catch (e) {
      toast.error(errorMessage(e));
      reload();
    }
  }

  const actions: MessageActions = {
    archive: (id) =>
      withUndo({
        id,
        removeFromView: view === "INBOX",
        run: () => MailService.Archive([id]),
        undo: () => MailService.MoveToInbox([id]),
        message: "Archived",
      }),
    moveToInbox: (id) =>
      withUndo({
        id,
        removeFromView: false,
        run: () => MailService.MoveToInbox([id]),
        undo: () => MailService.Archive([id]),
        message: "Moved to inbox",
      }),
    trash: (id) =>
      withUndo({
        id,
        removeFromView: view !== "TRASH",
        run: () => MailService.Trash([id]),
        undo: () => MailService.Untrash([id]),
        message: "Moved to trash",
      }),
    restore: (id) =>
      withUndo({
        id,
        removeFromView: view === "TRASH",
        run: () => MailService.Untrash([id]),
        undo: () => MailService.Trash([id]),
        message: "Restored from trash",
      }),
    markUnread: (id) => {
      patch(id, { unread: true });
      setSelectedId(null);
      MailService.SetUnread([id], true).catch((e) => {
        patch(id, { unread: false });
        toast.error(errorMessage(e));
      });
    },
    compose: async (mode, id) => {
      try {
        const draft =
          mode === "forward"
            ? await MailService.ForwardDraft(id)
            : await MailService.ReplyDraft(id, mode === "replyAll");
        setCompose({ mode, draft });
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },
    updated: (id, change) => patch(id, change),
  };

  function switchView(id: string) {
    setQuery("");
    setView(id);
  }

  const userLabels = labels.filter((l) => l.type === "user");
  const viewName =
    SYSTEM_VIEWS.find((v) => v.id === view)?.name ?? labels.find((l) => l.id === view)?.name ?? view;
  const syncing = sync?.state === "syncing";
  const downloading = syncing && (sync?.phase === "initial" || sync?.phase === "backfill");

  return (
    <div className="flex h-screen bg-background text-foreground">
      {/* Sidebar */}
      <aside className="flex w-56 shrink-0 flex-col border-r bg-sidebar p-3">
        <div className="flex items-center gap-2 px-2 py-2">
          <Logo className="size-7" />
          <span className="font-semibold">Uvro Mail</span>
        </div>
        <Button className="mt-3" onClick={() => setCompose({ mode: "new", draft: NEW_DRAFT })}>
          <PenSquare /> Compose
        </Button>
        <ScrollArea className="mt-3 min-h-0 flex-1">
          <nav className="space-y-0.5">
            {SYSTEM_VIEWS.map(({ id, name, icon: Icon }) => (
              <NavItem key={id} active={view === id && !searching} onClick={() => switchView(id)}>
                <Icon className="size-4" />
                {name}
              </NavItem>
            ))}
          </nav>
          {userLabels.length > 0 && (
            <>
              <p className="mt-4 px-2 pb-1 text-xs font-medium text-muted-foreground">Labels</p>
              <nav className="space-y-0.5">
                {userLabels.map((l) => (
                  <NavItem key={l.id} active={view === l.id && !searching} onClick={() => switchView(l.id)}>
                    <LabelDot label={l} />
                    <span className="truncate">{l.name}</span>
                  </NavItem>
                ))}
              </nav>
            </>
          )}
        </ScrollArea>
        <div className="space-y-2 pt-2">
          <Separator />
          <div className="flex items-center gap-2 px-1">
            <span className="flex-1 truncate text-xs text-muted-foreground" title={email}>
              {email}
            </span>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" onClick={onSignOut} aria-label="Sign out">
                  <LogOut />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Sign out (clears the local mail cache)</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </aside>

      {/* Message list */}
      <section className="flex w-[420px] shrink-0 flex-col border-r">
        <header className="flex h-12 items-center gap-2 border-b px-4">
          <h2 className="truncate font-semibold">{searching ? "Search" : viewName}</h2>
          <SyncIndicator sync={sync} />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                onClick={() => MailService.SyncNow()}
                disabled={syncing}
                aria-label="Sync now"
              >
                <RefreshCw className={cn(syncing && "animate-spin")} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {sync?.lastSync ? `Last synced ${new Date(sync.lastSync).toLocaleTimeString()}` : "Sync now"}
            </TooltipContent>
          </Tooltip>
        </header>

        <div className="relative border-b p-2">
          <SearchIcon className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            placeholder="Search mail"
            className="pl-8"
            aria-label="Search mail"
          />
        </div>

        {error && <p className="m-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

        <ScrollArea className="min-h-0 flex-1">
          {!loaded && !searching ? (
            <ListSkeleton />
          ) : list.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">
              {searching
                ? "No messages match."
                : downloading
                  ? `Downloading your mail… ${sync?.total ? `${sync.done} of ${sync.total}` : ""}`
                  : view === "INBOX"
                    ? "Inbox zero. Nice."
                    : "Nothing here."}
            </p>
          ) : (
            <ul>
              {list.map((m) => (
                <MessageRow key={m.id} msg={m} selected={m.id === selectedId} onSelect={() => openMessage(m)} />
              ))}
            </ul>
          )}
          {!searching && nextPage && loaded && (
            <div className="p-3">
              <Button variant="outline" className="w-full" onClick={loadMore} disabled={loadingMore}>
                {loadingMore && <Loader2 className="animate-spin" />}
                Load more
              </Button>
            </div>
          )}
        </ScrollArea>
      </section>

      {/* Reading pane */}
      <main className="flex min-w-0 flex-1 flex-col">
        {selectedId ? (
          <MessageView id={selectedId} userLabels={userLabels} actions={actions} />
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Select a message to read
          </div>
        )}
      </main>

      <ComposeDialog
        mode={compose.mode}
        draft={compose.draft}
        onClose={() => setCompose((c) => ({ ...c, draft: null }))}
      />
    </div>
  );
}

function NavItem({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-sm transition-colors",
        active ? "bg-sidebar-accent font-medium" : "text-muted-foreground hover:bg-sidebar-accent/50",
      )}
    >
      {children}
    </button>
  );
}

function SyncIndicator({ sync }: { sync: SyncStatus | null }) {
  if (sync?.state === "syncing") {
    return (
      <span className="shrink-0 text-xs text-muted-foreground">
        {sync.total > 0 ? `Syncing ${sync.done}/${sync.total}` : "Syncing…"}
      </span>
    );
  }
  if (sync?.state === "error") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="flex shrink-0 items-center gap-1 text-xs text-destructive">
            <AlertCircle className="size-3.5" /> Sync failed
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-80">{sync.error}</TooltipContent>
      </Tooltip>
    );
  }
  return null;
}

function MessageRow({ msg, selected, onSelect }: { msg: MessageSummary; selected: boolean; onSelect: () => void }) {
  return (
    <li>
      <button
        onClick={onSelect}
        className={cn(
          "flex w-full flex-col gap-0.5 border-b px-4 py-3 text-left transition-colors hover:bg-accent/50",
          selected && "bg-accent",
        )}
      >
        <div className="flex items-center gap-2">
          {msg.unread && <span className="size-2 shrink-0 rounded-full bg-blue-500" aria-label="Unread" />}
          <span className={cn("flex-1 truncate text-sm", msg.unread ? "font-semibold" : "text-foreground/80")}>
            {msg.fromName}
          </span>
          {msg.starred && <Star className="size-3.5 fill-yellow-400 text-yellow-400" />}
          <span className="shrink-0 text-xs text-muted-foreground">{formatMailDate(msg.date)}</span>
        </div>
        <div className={cn("truncate text-sm", msg.unread ? "font-medium" : "text-foreground/80")}>
          {msg.subject || "(no subject)"}
        </div>
        <div className="line-clamp-2 text-xs text-muted-foreground">{msg.snippet}</div>
      </button>
    </li>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-4 p-4">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-full" />
        </div>
      ))}
    </div>
  );
}
