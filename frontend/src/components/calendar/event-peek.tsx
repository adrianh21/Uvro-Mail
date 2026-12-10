import { useState } from "react";
import { Browser } from "@wailsio/runtime";
import { Bell, CalendarDays, Check, Clock, ExternalLink, HelpCircle, Loader2, MapPin, Pencil, Repeat, Trash2, Users, Video, X } from "lucide-react";
import { titleOf } from "@/components/calendar/event-chip";
import { IconButton } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { reminderText, whenText } from "@/lib/calendar";
import { cn } from "@/lib/utils";
import type { CalEvent, Calendar } from "../../../bindings/uvromail/internal/mail/models";

export const ANSWERS = [
  { value: "accepted", label: "Yes", icon: Check },
  { value: "tentative", label: "Maybe", icon: HelpCircle },
  { value: "declined", label: "No", icon: X },
] as const;

const RESPONSE_NAMES: Record<string, string> = {
  accepted: "Going",
  tentative: "Maybe",
  declined: "Not going",
  needsAction: "Hasn't answered",
};

/** An event's description as plain text: it may be HTML from anyone who invited you. */
export function descriptionText(s: string) {
  if (!/<[a-z][\s\S]*>/i.test(s)) return s.trim();
  const html = s.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n");
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (doc.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

/** Where a call link goes, shown before it's opened. */
function callHost(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.hostname : null;
  } catch {
    return null;
  }
}

/** The card shown next to an event you clicked. */
export function EventPeek({ event, anchor, calendar, color, use24h, onClose, onEdit, onDelete, onRespond }: {
  event: CalEvent | null;
  anchor: DOMRect | null;
  calendar?: Calendar;
  color: string;
  use24h: boolean;
  onClose: () => void;
  onEdit: (e: CalEvent) => void;
  onDelete: (e: CalEvent) => void;
  onRespond: (e: CalEvent, answer: string) => Promise<void>;
}) {
  const [answering, setAnswering] = useState<string | null>(null);
  const e = event;
  const description = e?.description ? descriptionText(e.description) : "";
  const host = e?.meet ? callHost(e.meet) : null;
  const guests = e?.attendees?.filter((a) => !a.resource) ?? [];
  const rooms = e?.attendees?.filter((a) => a.resource) ?? [];
  const going = guests.filter((a) => a.response === "accepted").length;

  return (
    <Popover open={!!e && !!anchor} onOpenChange={(o) => !o && onClose()}>
      {anchor && (
        <PopoverAnchor asChild>
          <div
            aria-hidden
            className="pointer-events-none fixed"
            style={{ left: anchor.left, top: anchor.top, width: anchor.width, height: anchor.height }}
          />
        </PopoverAnchor>
      )}
      {e && (
        <PopoverContent
          side="right"
          align="start"
          collisionPadding={12}
          className="w-96 p-0"
          tabIndex={-1}
          // Focus the card, not its first button (which would pop its tooltip open).
          onOpenAutoFocus={(ev) => {
            ev.preventDefault();
            (ev.currentTarget as HTMLElement | null)?.focus();
          }}
        >
          <div className="flex items-center justify-end gap-0.5 px-2 pt-2">
            {e.canEdit && (
              <IconButton label="Edit" onClick={() => onEdit(e)}>
                <Pencil />
              </IconButton>
            )}
            {calendar?.canWrite && (
              <IconButton label="Delete" onClick={() => onDelete(e)}>
                <Trash2 />
              </IconButton>
            )}
            {e.link && (
              <IconButton label="Open in Google Calendar" onClick={() => Browser.OpenURL(e.link)}>
                <ExternalLink />
              </IconButton>
            )}
            <IconButton label="Close" onClick={onClose}>
              <X />
            </IconButton>
          </div>
          <div className="max-h-[70vh] space-y-3 overflow-y-auto px-4 pb-4">
            <div className="flex gap-3">
              <span aria-hidden className="mt-1.5 size-3.5 shrink-0 rounded" style={{ background: color }} />
              <div className="min-w-0">
                <h2 className={cn("text-lg leading-snug font-medium wrap-break-word", e.myResponse === "declined" && "line-through")}>
                  {titleOf(e)}
                </h2>
                <p className="text-sm text-muted-foreground">{whenText(e, use24h)}</p>
              </div>
            </div>
            {e.recurringEventId && (
              <Row icon={Repeat}>Repeating event</Row>
            )}
            {e.meet && host && (
              <Button className="w-full justify-start" onClick={() => Browser.OpenURL(e.meet)}>
                <Video /> Join video call
                <span className="ml-auto truncate text-xs opacity-80">{host}</span>
              </Button>
            )}
            {e.location && <Row icon={MapPin}>{e.location}</Row>}
            {rooms.length > 0 && <Row icon={MapPin}>{rooms.map((r) => r.name || r.email).join(", ")}</Row>}
            {guests.length > 0 && (
              <Row icon={Users}>
                <div className="space-y-1">
                  <p>
                    {guests.length} {guests.length === 1 ? "guest" : "guests"}
                    <span className="text-muted-foreground"> · {going} going</span>
                  </p>
                  <ul className="space-y-0.5 text-xs">
                    {guests.slice(0, 12).map((a) => (
                      <li key={a.email} className="flex gap-2">
                        <span className="min-w-0 flex-1 truncate">
                          {a.self ? "You" : a.name || a.email}
                          {a.organizer && <span className="text-muted-foreground"> · organizer</span>}
                          {a.optional && <span className="text-muted-foreground"> · optional</span>}
                        </span>
                        <span className="shrink-0 text-muted-foreground">{RESPONSE_NAMES[a.response] ?? ""}</span>
                      </li>
                    ))}
                    {guests.length > 12 && <li className="text-muted-foreground">and {guests.length - 12} more</li>}
                  </ul>
                </div>
              </Row>
            )}
            {e.organizer && guests.length === 0 && e.myResponse && <Row icon={Users}>Organized by {e.organizer}</Row>}
            {description && (
              <p className="max-h-60 overflow-y-auto text-sm wrap-break-word whitespace-pre-wrap">{description}</p>
            )}
            {(e.reminders ?? []).length > 0 && (
              <Row icon={Bell}>{(e.reminders ?? []).map((m) => reminderText(m, e.allDay, use24h)).join(", ")}</Row>
            )}
            {calendar && (
              <Row icon={CalendarDays}>
                <span className="text-muted-foreground">{calendar.name}</span>
              </Row>
            )}
            {e.myResponse && (
              <div className="flex items-center gap-2 border-t pt-3">
                <span className="mr-auto text-sm">Going?</span>
                {ANSWERS.map(({ value, label, icon: Icon }) => (
                  <Button
                    key={value}
                    size="sm"
                    variant={e.myResponse === value ? "default" : "outline"}
                    aria-pressed={e.myResponse === value}
                    disabled={!!answering}
                    onClick={async () => {
                      setAnswering(value);
                      try {
                        await onRespond(e, value);
                      } finally {
                        setAnswering(null);
                      }
                    }}
                  >
                    {answering === value ? <Loader2 className="animate-spin" /> : <Icon />} {label}
                  </Button>
                ))}
              </div>
            )}
          </div>
        </PopoverContent>
      )}
    </Popover>
  );
}

function Row({ icon: Icon, children }: { icon: typeof Clock; children: React.ReactNode }) {
  return (
    <div className="flex gap-3 text-sm">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 wrap-break-word">{children}</div>
    </div>
  );
}
