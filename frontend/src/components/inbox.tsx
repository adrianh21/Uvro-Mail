import { useCallback, useEffect, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import {
  AlertCircle,
  Archive,
  Inbox as InboxIcon,
  Loader2,
  LogOut,
  RefreshCw,
  Search as SearchIcon,
  Send,
  Star,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { errorMessage, formatMailDate } from "@/lib/format";
import { MessageView } from "@/components/message-view";
import { Logo } from "@/components/logo";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { MessageSummary, SyncStatus } from "../../bindings/uvromail/internal/mail/models";

const NAV = [
  { label: "Inbox", icon: InboxIcon, active: true },
  { label: "Starred", icon: Star },
  { label: "Sent", icon: Send },
  { label: "Archive", icon: Archive },
];

const PAGE_SIZE = 50;

export function Inbox({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [nextPage, setNextPage] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MessageSummary[] | null>(null);

  // How many rows to keep when the list is reloaded after a sync.
  const countRef = useRef(PAGE_SIZE);
  const queryRef = useRef("");
  const reloadSeq = useRef(0);

  useEffect(() => {
    countRef.current = Math.max(PAGE_SIZE, messages.length);
  }, [messages.length]);

  const reload = useCallback(async () => {
    const seq = ++reloadSeq.current;
    try {
      const page = await MailService.ListInbox("", countRef.current);
      if (seq !== reloadSeq.current) return; // a newer reload won
      setMessages(page.messages ?? []);
      setNextPage(page.nextPageToken);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoaded(true);
    }
  }, []);

  const runSearch = useCallback(async (q: string) => {
    try {
      const found = await MailService.Search(q);
      if (queryRef.current === q) setResults(found ?? []);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);

  // Initial load from the local cache, then live updates from the sync engine.
  useEffect(() => {
    reload();
    MailService.GetSyncStatus().then(setSync);
    const offChanged = Events.On("mail:changed", () => {
      reload();
      if (queryRef.current) runSearch(queryRef.current);
    });
    const offStatus = Events.On("sync:status", (ev) => setSync(ev.data));
    return () => {
      offChanged();
      offStatus();
    };
  }, [reload, runSearch]);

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
      const page = await MailService.ListInbox(nextPage, PAGE_SIZE);
      setMessages((m) => [...m, ...(page.messages ?? [])]);
      setNextPage(page.nextPageToken);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  }

  function setUnread(id: string, unread: boolean) {
    const update = (list: MessageSummary[]) => list.map((x) => (x.id === id ? { ...x, unread } : x));
    setMessages(update);
    setResults((r) => (r ? update(r) : r));
  }

  function openMessage(m: MessageSummary) {
    setSelectedId(m.id);
    if (m.unread) {
      // Optimistic: update the list now, roll back if Gmail rejects it.
      setUnread(m.id, false);
      MailService.MarkRead(m.id).catch((e) => {
        setUnread(m.id, true);
        setError(errorMessage(e));
      });
    }
  }

  const searching = results !== null;
  const list = searching ? results : messages;
  const syncing = sync?.state === "syncing";
  const initialSync = syncing && sync?.phase === "initial";

  return (
    <div className="flex h-screen bg-background text-foreground">
      {/* Sidebar */}
      <aside className="flex w-56 shrink-0 flex-col border-r bg-sidebar p-3">
        <div className="flex items-center gap-2 px-2 py-2">
          <Logo className="size-7" />
          <span className="font-semibold">Uvro Mail</span>
        </div>
        <nav className="mt-4 space-y-0.5">
          {NAV.map(({ label, icon: Icon, active }) => (
            <button
              key={label}
              disabled={!active}
              className={cn(
                "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-sm",
                active ? "bg-sidebar-accent font-medium" : "text-muted-foreground opacity-60",
              )}
            >
              <Icon className="size-4" />
              {label}
            </button>
          ))}
        </nav>
        <div className="mt-auto space-y-2">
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
          <h2 className="font-semibold">{searching ? "Search" : "Inbox"}</h2>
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
          {!loaded ? (
            <ListSkeleton />
          ) : list.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">
              {searching
                ? "No messages match."
                : initialSync
                  ? `Downloading your mail… ${sync?.total ? `${sync.done} of ${sync.total}` : ""}`
                  : "Inbox zero. Nice."}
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
          <MessageView id={selectedId} />
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Select a message to read
          </div>
        )}
      </main>
    </div>
  );
}

function SyncIndicator({ sync }: { sync: SyncStatus | null }) {
  if (sync?.state === "syncing") {
    return (
      <span className="text-xs text-muted-foreground">
        {sync.total > 0 ? `Syncing ${sync.done}/${sync.total}` : "Syncing…"}
      </span>
    );
  }
  if (sync?.state === "error") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="flex items-center gap-1 text-xs text-destructive">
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
