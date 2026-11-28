import { useCallback, useEffect, useState } from "react";
import { Archive, Inbox as InboxIcon, Loader2, LogOut, Mail, RefreshCw, Send, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { errorMessage, formatMailDate } from "@/lib/format";
import { MessageView } from "@/components/message-view";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { MessageSummary } from "../../bindings/uvromail/internal/mail/models";

const NAV = [
  { label: "Inbox", icon: InboxIcon, active: true },
  { label: "Starred", icon: Star },
  { label: "Sent", icon: Send },
  { label: "Archive", icon: Archive },
];

export function Inbox({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [nextPage, setNextPage] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const page = await MailService.ListInbox("");
      setMessages(page.messages ?? []);
      setNextPage(page.nextPageToken);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  async function loadMore() {
    if (!nextPage) return;
    setLoadingMore(true);
    try {
      const page = await MailService.ListInbox(nextPage);
      setMessages((m) => [...m, ...(page.messages ?? [])]);
      setNextPage(page.nextPageToken);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoadingMore(false);
    }
  }

  useEffect(() => {
    refresh();
  }, [refresh]);

  function openMessage(m: MessageSummary) {
    setSelectedId(m.id);
    if (m.unread) {
      // Optimistic: update the list now, roll back if Gmail rejects it.
      setMessages((list) => list.map((x) => (x.id === m.id ? { ...x, unread: false } : x)));
      MailService.MarkRead(m.id).catch((e) => {
        setMessages((list) => list.map((x) => (x.id === m.id ? { ...x, unread: true } : x)));
        setError(errorMessage(e));
      });
    }
  }

  return (
    <div className="flex h-screen bg-background text-foreground">
      {/* Sidebar */}
      <aside className="flex w-56 shrink-0 flex-col border-r bg-sidebar p-3">
        <div className="flex items-center gap-2 px-2 py-2">
          <div className="flex size-7 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Mail className="size-4" />
          </div>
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
              <TooltipContent>Sign out</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </aside>

      {/* Message list */}
      <section className="flex w-[420px] shrink-0 flex-col border-r">
        <header className="flex h-12 items-center justify-between border-b px-4">
          <h2 className="font-semibold">Inbox</h2>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" onClick={refresh} disabled={loading} aria-label="Refresh">
                <RefreshCw className={cn(loading && "animate-spin")} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Refresh</TooltipContent>
          </Tooltip>
        </header>

        {error && <p className="m-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

        <ScrollArea className="min-h-0 flex-1">
          {loading && messages.length === 0 ? (
            <ListSkeleton />
          ) : messages.length === 0 && !error ? (
            <p className="p-8 text-center text-sm text-muted-foreground">Inbox zero. Nice.</p>
          ) : (
            <ul>
              {messages.map((m) => (
                <MessageRow key={m.id} msg={m} selected={m.id === selectedId} onSelect={() => openMessage(m)} />
              ))}
            </ul>
          )}
          {nextPage && !loading && (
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
