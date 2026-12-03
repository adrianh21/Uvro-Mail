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
  const [choices, setChoices] = useState(snoozeChoices);
  const [custom, setCustom] = useState("");
  useEffect(() => {
    if (!open) return;
    const now = new Date();
    setChoices(snoozeChoices(now));
    setCustom(localInput(at(now, 1, MORNING)));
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
          <DialogTitle>Snooze until…</DialogTitle>
          <DialogDescription>
            Takes {what} out of the inbox and brings it back unread at the time you pick.
          </DialogDescription>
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
            if (customOK) pick(customTime);
          }}
        >
          <Label htmlFor="snooze-custom">Pick a date and time</Label>
          <div className="flex gap-2">
            <Input
              id="snooze-custom"
              type="datetime-local"
              value={custom}
              min={localInput(new Date())}
              onChange={(e) => setCustom(e.target.value)}
              className="flex-1"
            />
            <Button type="submit" disabled={!customOK}>
              Snooze
            </Button>
          </div>
          {custom && !customOK && <p className="text-xs text-destructive">Pick a time in the future.</p>}
        </form>
        <DialogFooter className="text-xs text-muted-foreground sm:justify-start">
          Snoozed mail comes back while Uvro Mail is running, or when it next starts.
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
