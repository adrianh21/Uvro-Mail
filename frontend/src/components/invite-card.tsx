import { useEffect, useState } from "react";
import { AlertTriangle, CalendarDays, CalendarX2, Loader2, MapPin, Repeat, UserRound } from "lucide-react";
import { ANSWERS } from "@/components/calendar/event-peek";
import { Button } from "@/components/ui/button";
import { openCalendarEvent, setAppModule } from "@/lib/app-module";
import { isOfflineError, refreshEvents, useUse24h, whenText } from "@/lib/calendar";
import { errorMessage } from "@/lib/format";
import { notifyError } from "@/lib/notify";
import { usePrefs } from "@/lib/prefs";
import { cn } from "@/lib/utils";
import { CalendarService } from "../../bindings/uvromail/internal/mail";
import type { CalEvent, Invite, InviteMatch } from "../../bindings/uvromail/internal/mail/models";

const REPLY_TEXT: Record<string, string> = {
  accepted: "accepted",
  tentative: "might go",
  declined: "declined",
};

/**
 * A meeting invitation in a message: when and where, and Yes / Maybe / No
 * answered on its event in Google Calendar.
 */
export function InviteCard({ invite, canAnswer }: {
  invite: Invite;
  /** Off for spam and for mail the checks think is a scam. */
  canAnswer: boolean;
}) {
  const prefs = usePrefs();
  const use24h = useUse24h(prefs.calendar);
  const lookUp = prefs.calendar && canAnswer && (invite.method === "REQUEST" || invite.method === "PUBLISH");
  const [match, setMatch] = useState<InviteMatch | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [answering, setAnswering] = useState<string | null>(null);

  useEffect(() => {
    setMatch(null);
    setError(null);
    if (!lookUp) return;
    let cancelled = false;
    CalendarService.FindInvite(invite)
      .then((m) => !cancelled && setMatch(m))
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
    // The same invitation: its UID and occurrence.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookUp, invite.uid, invite.recurrenceId]);

  const event = match?.event ?? null;
  const cancelled = invite.method === "CANCEL";
  const title = event?.title || invite.title || "(No title)";
  const when = event ?? (invite.start ? ({ start: invite.start, end: invite.end, allDay: invite.allDay } as CalEvent) : null);
  const location = event?.location || invite.location;
  const series = invite.repeats && !invite.recurrenceId;

  async function answer(value: string) {
    if (!event) return;
    setAnswering(value);
    try {
      const saved = await CalendarService.Respond(event.calendarId, event.id, value, false);
      setMatch((m) => (m ? { ...m, event: saved } : m));
      refreshEvents();
    } catch (e) {
      notifyError(e);
    } finally {
      setAnswering(null);
    }
  }

  return (
    <section
      aria-label="Meeting invitation"
      className={cn(
        "flex max-w-xl flex-col gap-2 rounded-md border bg-muted/40 px-3 py-2.5 text-sm",
        cancelled && "border-destructive/40",
      )}
    >
      <div className="flex items-start gap-2.5">
        {cancelled ? (
          <CalendarX2 className="mt-0.5 size-4 shrink-0 text-destructive" />
        ) : (
          <CalendarDays className="mt-0.5 size-4 shrink-0 text-primary" />
        )}
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className={cn("font-medium wrap-break-word", (cancelled || event?.myResponse === "declined") && "line-through")}>
              {title}
            </span>
            {cancelled && <span className="text-xs font-medium text-destructive">Canceled</span>}
          </p>
          {when && <p className="text-muted-foreground">{whenText(when, use24h)}</p>}
          {location && (
            <p className="flex items-center gap-1.5 text-muted-foreground">
              <MapPin className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">{location}</span>
            </p>
          )}
          {invite.repeats && (
            <p className="flex items-center gap-1.5 text-muted-foreground">
              <Repeat className="size-3.5 shrink-0" />
              {invite.recurrenceId ? "One event of a repeating series" : "Repeating event"}
            </p>
          )}
          {invite.method === "REPLY" && invite.replyFrom && (
            <p className="flex items-center gap-1.5">
              <UserRound className="size-3.5 shrink-0 text-muted-foreground" />
              {invite.replyFrom} {REPLY_TEXT[invite.reply] ?? "answered"}
            </p>
          )}
          {invite.method !== "REPLY" && invite.organizer && (
            <p className="flex items-center gap-1.5 text-muted-foreground">
              <UserRound className="size-3.5 shrink-0" />
              Organized by {invite.organizer}
            </p>
          )}
          {!!match?.conflicts?.length && !cancelled && (
            <p className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="size-3.5 shrink-0" />
              <span className="min-w-0">Overlaps {match.conflicts!.join(", ")}</span>
            </p>
          )}
        </div>
      </div>

      {lookUp && answerRow()}
      {!prefs.calendar && canAnswer && invite.method === "REQUEST" && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2">
          <span className="mr-auto text-muted-foreground">Connect Google Calendar to answer here.</span>
          <Button size="sm" variant="outline" onClick={() => setAppModule("calendar")}>
            Open Calendar
          </Button>
        </div>
      )}
    </section>
  );

  function answerRow() {
    if (error) {
      return (
        <p className="border-t pt-2 text-muted-foreground">
          {isOfflineError(error) ? "Can't reach Google Calendar to answer right now." : error}
        </p>
      );
    }
    if (!match) {
      return (
        <p className="flex items-center gap-2 border-t pt-2 text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Looking in your calendar…
        </p>
      );
    }
    if (!event) {
      return <p className="border-t pt-2 text-muted-foreground">This invitation isn't in your Google Calendar.</p>;
    }
    const open = (
      <Button
        size="sm"
        variant="ghost"
        onClick={() => openCalendarEvent({ calendarId: event.calendarId, eventId: event.id, start: event.start })}
      >
        Open in Calendar
      </Button>
    );
    if (!event.myResponse) {
      return (
        <div className="flex items-center gap-2 border-t pt-2">
          <span className="mr-auto text-muted-foreground">In your calendar</span>
          {open}
        </div>
      );
    }
    return (
      <div className="flex flex-wrap items-center gap-2 border-t pt-2">
        <span className="mr-auto">
          Going?
          {series && <span className="ml-1.5 text-xs text-muted-foreground">(every event in the series)</span>}
        </span>
        {ANSWERS.map(({ value, label, icon: Icon }) => (
          <Button
            key={value}
            size="sm"
            variant={event.myResponse === value ? "default" : "outline"}
            aria-pressed={event.myResponse === value}
            disabled={!!answering}
            onClick={() => answer(value)}
          >
            {answering === value ? <Loader2 className="animate-spin" /> : <Icon />} {label}
          </Button>
        ))}
        {open}
      </div>
    );
  }
}
