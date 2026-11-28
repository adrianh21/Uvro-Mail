import { useCallback, useEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import {
  AlertCircle,
  Archive,
  FileText,
  Inbox as InboxIcon,
  Loader2,
  LogOut,
  Mail,
  MailOpen,
  Mails,
  PenSquare,
  RefreshCw,
  Search as SearchIcon,
  Send,
  Star,
  StarOff,
  Tag,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { errorMessage, formatMailDate } from "@/lib/format";
import { LabelDot, MessageView, type MessageActions } from "@/components/message-view";
import { ComposeDialog, EMPTY_DRAFT, type ComposeMode } from "@/components/compose-dialog";
import { Logo } from "@/components/logo";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Draft, Label, MessageSummary, SyncStatus } from "../../bindings/uvromail/internal/mail/models";

const PAGE_SIZE = 50;

const SYSTEM_VIEWS = [
  { id: "INBOX", name: "Inbox", icon: InboxIcon },
  { id: "STARRED", name: "Starred", icon: Star },
  { id: "SENT", name: "Sent", icon: Send },
  { id: "DRAFT", name: "Drafts", icon: FileText },
  { id: "ALL", name: "All Mail", icon: Mails },
  { id: "TRASH", name: "Trash", icon: Trash2 },
];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function Inbox({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const [view, setView] = useState("INBOX");
  const [labels, setLabels] = useState<Label[]>([]);
  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [nextPage, setNextPage] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MessageSummary[] | null>(null);
  const [compose, setCompose] = useState<{ mode: ComposeMode; draft: Draft | null }>({ mode: "new", draft: null });

  const viewRef = useRef(view);
  const countRef = useRef(PAGE_SIZE); // rows to keep when reloading after a sync
  const queryRef = useRef("");
  const reloadSeq = useRef(0);
  const anchor = useRef<number | null>(null); // for shift-click ranges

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
    setChecked(new Set());
    anchor.current = null;
    reload();
  }, [view, reload]);

  // Debounced search.
  useEffect(() => {
    const q = query.trim();
    queryRef.current = q;
    setChecked(new Set());
    anchor.current = null;
    if (!q) {
      setResults(null);
      return;
    }
    const timer = setTimeout(() => runSearch(q), 200);
    return () => clearTimeout(timer);
  }, [query, runSearch]);

  const searching = results !== null;
  const list = searching ? results : messages;

  // Drop checks for rows that disappeared (e.g. after a sync).
  useEffect(() => {
    setChecked((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(list.map((m) => m.id));
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [list]);

  // Escape clears the selection (outside text fields and dialogs).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement;
      if (e.key !== "Escape" || t.closest("input, textarea, [contenteditable], [role=dialog], [role=menu]")) return;
      setChecked(new Set());
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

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

  function patch(ids: string[], change: (m: MessageSummary) => Partial<MessageSummary>) {
    const set = new Set(ids);
    const update = (l: MessageSummary[]) => l.map((x) => (set.has(x.id) ? { ...x, ...change(x) } : x));
    setMessages(update);
    setResults((r) => (r ? update(r) : r));
  }

  async function openMessage(m: MessageSummary) {
    if (m.labels?.includes("DRAFT") && !m.labels?.includes("SENT")) {
      try {
        setCompose({ mode: "draft", draft: await MailService.OpenDraft(m.id) });
      } catch (e) {
        toast.error(errorMessage(e));
      }
      return;
    }
    setSelectedId(m.id);
    if (m.unread) {
      patch([m.id], () => ({ unread: false }));
      MailService.SetUnread([m.id], false).catch((e) => {
        patch([m.id], () => ({ unread: true }));
        toast.error(errorMessage(e));
      });
    }
  }

  /** Removes messages from the visible list; opens the next one if needed. */
  function removeFromList(ids: string[]) {
    const gone = new Set(ids);
    if (selectedId && gone.has(selectedId)) {
      const idx = list.findIndex((m) => m.id === selectedId);
      const after = list.slice(idx + 1).find((m) => !gone.has(m.id));
      const before = list.slice(0, idx).reverse().find((m) => !gone.has(m.id));
      const next = ids.length === 1 ? (after ?? before) : undefined;
      if (next) openMessage(next);
      else setSelectedId(null);
    }
    const drop = (l: MessageSummary[]) => l.filter((x) => !gone.has(x.id));
    setMessages(drop);
    setResults((r) => (r ? drop(r) : r));
  }

  /** Runs an action with an optimistic list update and an Undo toast. */
  async function withUndo(opts: {
    ids: string[];
    removeFromView: boolean;
    run: () => Promise<void>;
    undo: () => Promise<void>;
    message: string;
  }) {
    if (opts.removeFromView) removeFromList(opts.ids);
    setChecked(new Set());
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

  const count = (ids: string[], word: string) => (ids.length === 1 ? word : plural(ids.length, "message") + " " + word.toLowerCase());

  const bulk = {
    archive: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: view === "INBOX",
        run: () => MailService.Archive(ids),
        undo: () => MailService.MoveToInbox(ids),
        message: count(ids, "Archived"),
      }),
    moveToInbox: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: false,
        run: () => MailService.MoveToInbox(ids),
        undo: () => MailService.Archive(ids),
        message: count(ids, "Moved to inbox"),
      }),
    trash: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: view !== "TRASH",
        run: () => MailService.Trash(ids),
        undo: () => MailService.Untrash(ids),
        message: count(ids, "Moved to trash"),
      }),
    restore: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: view === "TRASH",
        run: () => MailService.Untrash(ids),
        undo: () => MailService.Trash(ids),
        message: count(ids, "Restored from trash"),
      }),
    setUnread: (ids: string[], unread: boolean) => {
      patch(ids, () => ({ unread }));
      if (unread && selectedId && ids.includes(selectedId)) setSelectedId(null);
      MailService.SetUnread(ids, unread).catch((e) => {
        toast.error(errorMessage(e));
        reload();
      });
    },
    setStarred: (ids: string[], starred: boolean) => {
      patch(ids, () => ({ starred }));
      MailService.SetStarred(ids, starred).catch((e) => {
        toast.error(errorMessage(e));
        reload();
      });
    },
    toggleLabel: (ids: string[], labelId: string, add: boolean) => {
      patch(ids, (m) => ({
        labels: add ? [...new Set([...(m.labels ?? []), labelId])] : (m.labels ?? []).filter((l) => l !== labelId),
      }));
      MailService.ModifyLabels(ids, add ? [labelId] : [], add ? [] : [labelId]).catch((e) => {
        toast.error(errorMessage(e));
        reload();
      });
    },
    discardDrafts: async (ids: string[]) => {
      if (!confirm(`Discard ${plural(ids.length, "draft")}? This can't be undone.`)) return;
      removeFromList(ids);
      setChecked(new Set());
      try {
        await MailService.DiscardDraftMessages(ids);
        toast(`${plural(ids.length, "draft")} discarded`);
      } catch (e) {
        toast.error(errorMessage(e));
        reload();
      }
    },
  };

  const actions: MessageActions = {
    archive: (id) => bulk.archive([id]),
    moveToInbox: (id) => bulk.moveToInbox([id]),
    trash: (id) => bulk.trash([id]),
    restore: (id) => bulk.restore([id]),
    markUnread: (id) => bulk.setUnread([id], true),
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
    updated: (id, change) => patch([id], () => change),
  };

  /** Checkbox / modifier-click selection. */
  function toggleCheck(index: number, e: { shiftKey: boolean }) {
    const id = list[index].id;
    setChecked((prev) => {
      const next = new Set(prev);
      if (e.shiftKey && anchor.current !== null) {
        const [a, b] = [Math.min(anchor.current, index), Math.max(anchor.current, index)];
        const on = !prev.has(id);
        for (let i = a; i <= b; i++) {
          if (on) next.add(list[i].id);
          else next.delete(list[i].id);
        }
      } else if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    anchor.current = index;
  }

  function onRowClick(index: number, e: React.MouseEvent) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || checked.size > 0) {
      toggleCheck(index, e);
      return;
    }
    anchor.current = index;
    openMessage(list[index]);
  }

  function switchView(id: string) {
    setQuery("");
    setView(id);
  }

  const userLabels = labels.filter((l) => l.type === "user");
  const viewName =
    SYSTEM_VIEWS.find((v) => v.id === view)?.name ?? labels.find((l) => l.id === view)?.name ?? view;
  const syncing = sync?.state === "syncing";
  const downloading = syncing && (sync?.phase === "initial" || sync?.phase === "backfill");
  const checkedIds = list.filter((m) => checked.has(m.id)).map((m) => m.id);

  return (
    <div className="flex h-screen bg-background text-foreground">
      {/* Sidebar */}
      <aside className="flex w-56 shrink-0 flex-col border-r bg-sidebar p-3">
        <div className="flex items-center gap-2 px-2 py-2">
          <Logo className="size-7" />
          <span className="font-semibold">Uvro Mail</span>
        </div>
        <Button className="mt-3" onClick={() => setCompose({ mode: "new", draft: { ...EMPTY_DRAFT } })}>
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
      <section className="flex w-[440px] shrink-0 flex-col border-r">
        {checkedIds.length > 0 ? (
          <BulkBar
            ids={checkedIds}
            list={list}
            view={view}
            userLabels={userLabels}
            onSelectAll={(all) => setChecked(all ? new Set(list.map((m) => m.id)) : new Set())}
            bulk={bulk}
          />
        ) : (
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
        )}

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
              {list.map((m, i) => (
                <MessageRow
                  key={m.id}
                  msg={m}
                  selected={m.id === selectedId}
                  checked={checked.has(m.id)}
                  onClick={(e) => onRowClick(i, e)}
                  onCheck={(e) => toggleCheck(i, e)}
                />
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
            {checkedIds.length > 0 ? `${plural(checkedIds.length, "message")} selected` : "Select a message to read"}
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

type Bulk = {
  archive: (ids: string[]) => void;
  moveToInbox: (ids: string[]) => void;
  trash: (ids: string[]) => void;
  restore: (ids: string[]) => void;
  setUnread: (ids: string[], unread: boolean) => void;
  setStarred: (ids: string[], starred: boolean) => void;
  toggleLabel: (ids: string[], labelId: string, add: boolean) => void;
  discardDrafts: (ids: string[]) => void;
};

function BulkBar({ ids, list, view, userLabels, onSelectAll, bulk }: {
  ids: string[];
  list: MessageSummary[];
  view: string;
  userLabels: Label[];
  onSelectAll: (all: boolean) => void;
  bulk: Bulk;
}) {
  const selected = list.filter((m) => ids.includes(m.id));
  const all = ids.length === list.length;
  const anyUnread = selected.some((m) => m.unread);
  const allStarred = selected.every((m) => m.starred);
  const anyInInbox = selected.some((m) => m.labels?.includes("INBOX"));
  const has = (labelId: string) => selected.filter((m) => m.labels?.includes(labelId)).length;

  return (
    <header className="flex h-12 items-center gap-0.5 border-b bg-accent/40 px-2">
      <Checkbox
        className="mx-2"
        checked={all ? true : "indeterminate"}
        onCheckedChange={() => onSelectAll(!all)}
        aria-label={all ? "Deselect all" : "Select all"}
      />
      <span className="mr-auto text-sm font-medium">{ids.length} selected</span>

      {view === "DRAFT" ? (
        <BarButton label="Discard drafts" onClick={() => bulk.discardDrafts(ids)}>
          <Trash2 />
        </BarButton>
      ) : view === "TRASH" ? (
        <BarButton label="Restore from trash" onClick={() => bulk.restore(ids)}>
          <Undo2 />
        </BarButton>
      ) : (
        <>
          {view === "INBOX" || anyInInbox ? (
            <BarButton label="Archive" onClick={() => bulk.archive(ids)}>
              <Archive />
            </BarButton>
          ) : (
            <BarButton label="Move to inbox" onClick={() => bulk.moveToInbox(ids)}>
              <InboxIcon />
            </BarButton>
          )}
          <BarButton label="Delete" onClick={() => bulk.trash(ids)}>
            <Trash2 />
          </BarButton>
        </>
      )}
      {view !== "DRAFT" && (
        <>
          {anyUnread ? (
            <BarButton label="Mark as read" onClick={() => bulk.setUnread(ids, false)}>
              <MailOpen />
            </BarButton>
          ) : (
            <BarButton label="Mark as unread" onClick={() => bulk.setUnread(ids, true)}>
              <Mail />
            </BarButton>
          )}
          <BarButton label={allStarred ? "Remove star" : "Star"} onClick={() => bulk.setStarred(ids, !allStarred)}>
            {allStarred ? <StarOff /> : <Star />}
          </BarButton>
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
            <DropdownMenuContent align="end" className="max-h-80 w-56 overflow-y-auto">
              <DropdownMenuLabel>Label {plural(ids.length, "message")}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {userLabels.length === 0 && (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">No labels yet. Create them in Gmail.</p>
              )}
              {userLabels.map((l) => {
                const n = has(l.id);
                return (
                  <DropdownMenuCheckboxItem
                    key={l.id}
                    // Partially applied labels show a count instead of a check;
                    // clicking applies the label to every selected message.
                    checked={n === ids.length}
                    onCheckedChange={() => bulk.toggleLabel(ids, l.id, n !== ids.length)}
                    onSelect={(e) => e.preventDefault()}
                  >
                    <LabelDot label={l} />
                    <span className="truncate">{l.name}</span>
                    {n > 0 && n < ids.length && (
                      <span className="ml-auto pl-2 text-xs text-muted-foreground" title={`On ${n} of ${ids.length}`}>
                        {n}/{ids.length}
                      </span>
                    )}
                  </DropdownMenuCheckboxItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
      <BarButton label="Clear selection (Esc)" onClick={() => onSelectAll(false)}>
        <X />
      </BarButton>
    </header>
  );
}

function BarButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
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

function MessageRow({ msg, selected, checked, onClick, onCheck }: {
  msg: MessageSummary;
  selected: boolean;
  checked: boolean;
  onClick: (e: React.MouseEvent) => void;
  onCheck: (e: { shiftKey: boolean }) => void;
}) {
  const isDraft = msg.labels?.includes("DRAFT") && !msg.labels?.includes("SENT");
  return (
    <li
      className={cn(
        "group flex items-start gap-2 border-b pl-3 transition-colors hover:bg-accent/50",
        selected && "bg-accent",
        checked && "bg-primary/10 hover:bg-primary/15",
      )}
    >
      <Checkbox
        className={cn("mt-3.5", !checked && "opacity-40 group-hover:opacity-100")}
        checked={checked}
        onClick={(e) => {
          e.preventDefault();
          onCheck(e);
        }}
        aria-label={`Select message from ${msg.fromName}`}
      />
      <button onClick={onClick} className="flex min-w-0 flex-1 flex-col gap-0.5 py-3 pr-4 text-left">
        <div className="flex items-center gap-2">
          {msg.unread && <span className="size-2 shrink-0 rounded-full bg-blue-500" aria-label="Unread" />}
          <span className={cn("flex-1 truncate text-sm", msg.unread ? "font-semibold" : "text-foreground/80")}>
            {isDraft ? <span className="text-destructive">Draft</span> : msg.fromName}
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
