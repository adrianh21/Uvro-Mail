import { useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** Morning snoozes come back at this hour. */
const MORNING = 8;
/** "Later today" means this evening. */
const EVENING = 18;

function at(base: Date, days: number, hour: number) {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d;
}

/** Gmail-style choices for when snoozed mail comes back. */
export function snoozeChoices(now = new Date()): { label: string; when: Date }[] {
  const out: { label: string; when: Date }[] = [];
  if (now.getHours() < EVENING - 1) out.push({ label: "Later today", when: at(now, 0, EVENING) });
  out.push({ label: "Tomorrow", when: at(now, 1, MORNING) });
  const day = now.getDay(); // 0 is Sunday
  if (day >= 1 && day <= 5) out.push({ label: "This weekend", when: at(now, 6 - day, MORNING) });
  out.push({ label: "Next week", when: at(now, ((8 - day) % 7) || 7, MORNING) });
  return out;
}

/** Gmail-style choices for when a scheduled message goes out. */
export function sendLaterChoices(now = new Date()): { label: string; when: Date }[] {
  const out: { label: string; when: Date }[] = [];
  out.push({ label: "Tomorrow morning", when: at(now, 1, MORNING) });
  out.push({ label: "Tomorrow afternoon", when: at(now, 1, 13) });
  const day = now.getDay();
  // Not when "tomorrow morning" already is Monday morning.
  if (day !== 0) out.push({ label: "Monday morning", when: at(now, ((8 - day) % 7) || 7, MORNING) });
  return out;
}

/** "Tue 8:00 AM", or "Tue, Dec 1, 8:00 AM" beyond a week. */
export function formatSnooze(ms: number, now = new Date()) {
  const d = new Date(ms);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return time;
  if (ms - now.getTime() < 6 * 24 * 3600 * 1000)
    return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${time}`;
  return `${d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}, ${time}`;
}

/** Value for a datetime-local input, in local time. */
function localInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Asks when to bring `count` conversations or messages back. */
export function SnoozeDialog({ open, what, onPick, onClose }: {
  open: boolean;
  /** What's being snoozed, e.g. "this conversation". */
  what: string;
  onPick: (until: number) => void;
  onClose: () => void;
}) {
  return (
    <WhenDialog
      open={open}
      title="Snooze until…"
      description={`Takes ${what} out of the inbox and brings it back unread at the time you pick.`}
      footer="Snoozed mail comes back while Uvro Mail is running, or when it next starts."
      confirmLabel="Snooze"
      choices={snoozeChoices}
      onPick={onPick}
      onClose={onClose}
    />
  );
}

/** Asks when to send a message. */
export function SendLaterDialog({ open, onPick, onClose }: {
  open: boolean;
  onPick: (at: number) => void;
  onClose: () => void;
}) {
  return (
    <WhenDialog
      open={open}
      title="Schedule send"
      description="The message waits in Drafts and goes out at the time you pick."
      footer="Scheduled mail is sent while Uvro Mail is running (it can keep running in the tray), or as soon as it next starts."
      confirmLabel="Schedule"
      choices={sendLaterChoices}
      onPick={onPick}
      onClose={onClose}
    />
  );
}

/** Picks a time: a few choices, or any date and time. */
function WhenDialog({ open, title, description, footer, confirmLabel, choices: choicesFor, onPick, onClose }: {
  open: boolean;
  title: string;
  description: string;
  footer: string;
  confirmLabel: string;
  choices: (now?: Date) => { label: string; when: Date }[];
  onPick: (ms: number) => void;
  onClose: () => void;
}) {
  const [choices, setChoices] = useState(() => choicesFor());
  const [custom, setCustom] = useState("");
  useEffect(() => {
    if (!open) return;
    const now = new Date();
    setChoices(choicesFor(now));
    setCustom(localInput(at(now, 1, MORNING)));
    // The choices are fixed for each dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const customTime = custom ? new Date(custom).getTime() : NaN;
  const customOK = Number.isFinite(customTime) && customTime > Date.now();
  const pick = (ms: number) => {
    onPick(ms);
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1">
          {choices.map((c) => (
            <Button
              key={c.label}
              variant="ghost"
              className="justify-between font-normal"
              onClick={() => pick(c.when.getTime())}
            >
              <span className="flex items-center gap-2">
                <Clock className="text-muted-foreground" /> {c.label}
              </span>
              <span className="text-muted-foreground">{formatSnooze(c.when.getTime())}</span>
            </Button>
          ))}
        </div>
        <form
          className="grid gap-2 border-t pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            // The button only re-checks on render, so the time can have
            // passed while the dialog sat open.
            const when = custom ? new Date(custom).getTime() : NaN;
            if (Number.isFinite(when) && when > Date.now()) pick(when);
          }}
        >
          <Label htmlFor="when-custom">Pick a date and time</Label>
          <div className="flex gap-2">
            <Input
              id="when-custom"
              type="datetime-local"
              value={custom}
              min={localInput(new Date())}
              onChange={(e) => setCustom(e.target.value)}
              className="flex-1"
            />
            <Button type="submit" disabled={!customOK}>
              {confirmLabel}
            </Button>
          </div>
          {custom && !customOK && <p className="text-xs text-destructive">Pick a time in the future.</p>}
        </form>
        <DialogFooter className="text-xs text-muted-foreground sm:justify-start">
          {footer}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
