import { useCallback, useEffect, useState } from "react";
import { Events } from "@wailsio/runtime";
import { ChevronDown, Reply, X } from "lucide-react";
import { IconButton, Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { ItemButton } from "@/components/ui/item-button";
import { cn } from "@/lib/utils";
import { formatFullDate } from "@/lib/format";
import { notifyError } from "@/lib/notify";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { MessageSummary } from "../../bindings/uvromail/internal/mail/models";

const DAY = 24 * 3600 * 1000;

/** "Sent 4 days ago". */
function sentAgo(ms: number, now = Date.now()) {
  const days = Math.max(1, Math.floor((now - ms) / DAY));
  return `Sent ${days === 1 ? "yesterday" : `${days} days ago`}`;
}

/**
 * Gmail-style follow-up nudges at the top of the inbox: mail you sent a few
 * days ago that got no answer.
 */
export function NudgeBar({ onOpen, onFollowUp }: {
  onOpen: (id: string) => void;
  /** Writes a follow-up (a reply to everyone on it). */
  onFollowUp: (id: string) => void;
}) {
  const [nudges, setNudges] = useState<MessageSummary[]>([]);
  const [open, setOpen] = useState(false);

  const load = useCallback(() => {
    MailService.ListNudges()
      .then((n) => setNudges(n ?? []))
      .catch(() => {}); // only a suggestion
  }, []);

  useEffect(() => {
    load();
    return Events.On("mail:changed", load);
  }, [load]);

  if (nudges.length === 0) return null;

  async function dismiss(id: string) {
    setNudges((l) => l.filter((m) => m.id !== id));
    try {
      await MailService.DismissNudge(id);
    } catch (e) {
      notifyError(e);
      load();
    }
  }

  const n = nudges.length;
  return (
    <div className="border-b bg-primary/5">
      <ItemButton
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-primary/10"
      >
        <Reply className="size-4 shrink-0 text-primary" />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">Follow up?</span>{" "}
          <span className="text-muted-foreground">
            {n === 1 ? "1 email you sent hasn't had a reply" : `${n} emails you sent haven't had a reply`}
          </span>
        </span>
        <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </ItemButton>
      {open && (
        <ul className="pb-1">
          {nudges.map((m) => (
            <li key={m.id} className="group flex items-center gap-1 pr-2 pl-4 hover:bg-primary/10">
              <ItemButton onClick={() => onOpen(m.id)} className="min-w-0 flex-1 py-1.5 text-left">
                <span className="block truncate text-sm">{m.subject || "(no subject)"}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {m.to ? `To ${m.to} · ` : ""}
                  <Tip label={formatFullDate(m.date)}>
                    <span>{sentAgo(m.date)}</span>
                  </Tip>
                </span>
              </ItemButton>
              <Button size="xs" variant="outline" onClick={() => onFollowUp(m.id)}>
                <Reply /> Follow up
              </Button>
              <IconButton size="icon-xs" label={`Don't suggest following up on ${m.subject || "this"}`} tip="Dismiss" onClick={() => void dismiss(m.id)}>
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
