import { useEffect, useState } from "react";
import { ImageOff, Paperclip, Star } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { EmailFrame } from "@/components/email-frame";
import { errorMessage, initials } from "@/lib/format";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { MessageDetail } from "../../bindings/uvromail/internal/mail/models";

// Parsed messages are cached for the session so re-opening is instant.
const cache = new Map<string, MessageDetail>();

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MessageView({ id }: { id: string }) {
  const [msg, setMsg] = useState<MessageDetail | null>(cache.get(id) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [allowRemote, setAllowRemote] = useState(false);
  const [remoteCount, setRemoteCount] = useState(0);

  useEffect(() => {
    setAllowRemote(false);
    setRemoteCount(0);
    setError(null);
    const cached = cache.get(id);
    setMsg(cached ?? null);
    if (cached) return;

    let cancelled = false;
    const call = MailService.GetMessage(id);
    call
      .then((m) => {
        cache.set(id, m);
        if (!cancelled) setMsg(m);
      })
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
      call.cancel?.();
    };
  }, [id]);

  if (error) {
    return <p className="m-6 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>;
  }
  if (!msg) {
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-7 w-2/3" />
        <div className="flex items-center gap-3">
          <Skeleton className="size-8 rounded-full" />
          <Skeleton className="h-4 w-48" />
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="space-y-4 p-6">
        <div className="flex items-start gap-2">
          <h1 className="flex-1 text-xl font-semibold">{msg.subject || "(no subject)"}</h1>
          {msg.starred && <Star className="mt-1 size-4 fill-yellow-400 text-yellow-400" />}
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
          <span className="shrink-0 text-xs text-muted-foreground">{new Date(msg.date).toLocaleString()}</span>
        </div>

        {remoteCount > 0 && !allowRemote && (
          <div className="flex items-center gap-3 rounded-md border bg-muted/40 px-3 py-2 text-sm">
            <ImageOff className="size-4 text-muted-foreground" />
            <span className="flex-1 text-muted-foreground">Remote images are blocked to prevent tracking.</span>
            <Button size="sm" variant="outline" onClick={() => setAllowRemote(true)}>
              Show images
            </Button>
          </div>
        )}

        <EmailFrame html={msg.html} allowRemote={allowRemote} onRemoteCount={setRemoteCount} />

        {msg.attachments && msg.attachments.length > 0 && (
          <>
            <Separator />
            <div className="flex flex-wrap gap-2">
              {msg.attachments.map((a, i) => (
                <div key={i} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                  <Paperclip className="size-4 text-muted-foreground" />
                  <span className="max-w-56 truncate">{a.filename || "attachment"}</span>
                  <span className="text-xs text-muted-foreground">{formatSize(a.size)}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </ScrollArea>
  );
}
