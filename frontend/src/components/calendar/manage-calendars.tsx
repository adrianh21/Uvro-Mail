import { useEffect, useState } from "react";
import { CalendarMinus, CalendarPlus, Check, Loader2, MoreHorizontal, Pencil, Plus, Rss, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { confirmDialog, promptDialog } from "@/components/app-dialogs";
import { ErrorBox } from "@/components/error-box";
import { Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { refreshEvents } from "@/lib/calendar";
import { errorMessage } from "@/lib/format";
import { notifyError } from "@/lib/notify";
import { accountInError, signInAgain } from "@/lib/reauth";
import { CalendarService } from "../../../bindings/uvromail/internal/mail";
import type { Calendar } from "../../../bindings/uvromail/internal/mail/models";

/** Sign-ins from before calendars could be managed lack the permission. */
const needsAccess = (e: unknown) => errorMessage(e).includes("add and remove calendars");

/** Runs a call that changes the list of calendars, asking to sign in again
 * if the permission is missing. */
async function withCalendarAccess<T>(account: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (e) {
    if (!needsAccess(e)) throw e;
    const again = await signInAgain(
      accountInError(e, account),
      "Allow Uvro Mail to change your calendars?",
      "Adding, removing and subscribing to calendars needs permission to manage your Google calendars, which your current sign-in doesn't include.",
    );
    return again ? run() : undefined;
  }
}

/** Public holiday calendars Google offers, by country. */
const HOLIDAYS: [id: string, country: string][] = [
  ["en.australian#holiday@group.v.calendar.google.com", "Australia"],
  ["en.brazilian#holiday@group.v.calendar.google.com", "Brazil"],
  ["en.canadian#holiday@group.v.calendar.google.com", "Canada"],
  ["en.french#holiday@group.v.calendar.google.com", "France"],
  ["en.german#holiday@group.v.calendar.google.com", "Germany"],
  ["en.indian#holiday@group.v.calendar.google.com", "India"],
  ["en.italian#holiday@group.v.calendar.google.com", "Italy"],
  ["en.japanese#holiday@group.v.calendar.google.com", "Japan"],
  ["en.mexican#holiday@group.v.calendar.google.com", "Mexico"],
  ["en.dutch#holiday@group.v.calendar.google.com", "Netherlands"],
  ["en.uk#holiday@group.v.calendar.google.com", "United Kingdom"],
  ["en.usa#holiday@group.v.calendar.google.com", "United States"],
];

/** The + next to a list of calendars: make one, or subscribe to one. */
export function AddCalendarMenu({ account, where }: {
  /** The account to add to. Not "": signing in again with no key adds an
   * account rather than allowing this one more. */
  account: string;
  /** Names the list, for the button's label. */
  where: string;
}) {
  const [subscribing, setSubscribing] = useState(false);

  async function create() {
    const name = await promptDialog({
      title: "New calendar",
      label: "Name",
      placeholder: "Trips, Family, Gym…",
      confirmLabel: "Create",
    });
    if (!name?.trim()) return;
    try {
      const made = await withCalendarAccess(account, () => CalendarService.CreateCalendar(account, name));
      if (!made) return;
      refreshEvents();
      toast(`Made the calendar ${made.name}`);
    } catch (e) {
      notifyError(e);
    }
  }

  return (
    <>
      <DropdownMenu>
        <Tip label={`Add a calendar to ${where}`}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Add a calendar to ${where}`}
              className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
            >
              <Plus className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem onSelect={() => void create()}>
            <CalendarPlus /> New calendar…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setSubscribing(true)}>
            <Rss /> Subscribe to a calendar…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <SubscribeDialog account={account} open={subscribing} onOpenChange={setSubscribing} />
    </>
  );
}

/** Adds someone's shared calendar, a public one or a country's holidays. */
function SubscribeDialog({ account, open, onOpenChange }: {
  account: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setAddress("");
      setError(null);
    }
  }, [open]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const cal = await withCalendarAccess(account, () => CalendarService.SubscribeCalendar(account, address));
      if (!cal) return;
      refreshEvents();
      toast(`Added ${cal.name}`);
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const holiday = HOLIDAYS.find(([id]) => id === address.trim())?.[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Subscribe to a calendar</DialogTitle>
          <DialogDescription>
            Add a calendar someone shared with you, a public calendar or your country's holidays. You'll see its
            events next to yours, here and in Google Calendar.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={add} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="subscribe-address">Calendar address</Label>
            <Input
              id="subscribe-address"
              autoComplete="off"
              spellCheck={false}
              placeholder="name@example.com or a calendar ID"
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                setError(null);
              }}
              autoFocus
            />
            <p className="text-xs text-muted-foreground">
              A person's email address adds their calendar if they've shared it with you. For any other calendar, paste
              its Calendar ID (in Google Calendar: the calendar's Settings and sharing → Integrate calendar) or its
              calendar.google.com link.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="subscribe-holidays">Or holidays in</Label>
            <Select
              value={holiday ?? ""}
              onValueChange={(v) => {
                setAddress(v);
                setError(null);
              }}
            >
              <SelectTrigger id="subscribe-holidays" className="w-full">
                <SelectValue placeholder="Choose a country" />
              </SelectTrigger>
              <SelectContent>
                {HOLIDAYS.map(([id, country]) => (
                  <SelectItem key={id} value={id}>
                    {country}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {error && <ErrorBox text={error} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || address.trim() === ""}>
              {busy ? <Loader2 className="animate-spin" /> : <Rss />} Subscribe
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Google Calendar's colors, by the names it gives them. */
const COLORS: [color: string, name: string][] = [
  ["#d50000", "Tomato"],
  ["#e67c73", "Flamingo"],
  ["#f4511e", "Tangerine"],
  ["#f6bf26", "Banana"],
  ["#33b679", "Sage"],
  ["#0b8043", "Basil"],
  ["#039be5", "Peacock"],
  ["#3f51b5", "Blueberry"],
  ["#7986cb", "Lavender"],
  ["#8e24aa", "Grape"],
  ["#616161", "Graphite"],
  ["#795548", "Cocoa"],
];

/** The … on a calendar: rename it, color it, and delete it if it's yours or
 * else take it off your list. */
export function CalendarMenu({ calendar }: { calendar: Calendar }) {
  async function rename() {
    const name = await promptDialog({
      title: `Rename ${calendar.name}`,
      description: calendar.owner
        ? "The new name shows for everyone the calendar is shared with."
        : "Only you see this name; the calendar keeps its own for everyone else.",
      label: "Name",
      defaultValue: calendar.name,
      confirmLabel: "Rename",
    });
    if (!name?.trim() || name.trim() === calendar.name) return;
    try {
      const done = await withCalendarAccess(calendar.account, () => CalendarService.RenameCalendar(calendar.id, name));
      if (done) refreshEvents();
    } catch (e) {
      notifyError(e);
    }
  }

  async function recolor(color: string) {
    try {
      const done = await withCalendarAccess(calendar.account, () => CalendarService.SetCalendarColor(calendar.id, color));
      if (done) refreshEvents();
    } catch (e) {
      notifyError(e);
    }
  }

  async function remove() {
    const own = calendar.owner;
    const ok = await confirmDialog(
      own
        ? {
            title: `Delete ${calendar.name}?`,
            description:
              "The calendar and all its events are deleted, in Google Calendar too and for everyone it's shared with. This can't be undone.",
            confirmLabel: "Delete calendar",
            destructive: true,
          }
        : {
            title: `Remove ${calendar.name} from your calendars?`,
            description: "Only your subscription is removed; the calendar itself stays. You can add it again later.",
            confirmLabel: "Remove",
          },
    );
    if (!ok) return;
    try {
      const done = await withCalendarAccess(calendar.account, () =>
        (own ? CalendarService.DeleteCalendar(calendar.id) : CalendarService.UnsubscribeCalendar(calendar.id)).then(() => true),
      );
      if (!done) return;
      refreshEvents();
      toast(own ? `Deleted ${calendar.name}` : `Removed ${calendar.name}`);
    } catch (e) {
      notifyError(e);
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Options for ${calendar.name}`}
          className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
        >
          <MoreHorizontal className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuItem onSelect={() => void rename()}>
          <Pencil /> Rename…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Color</DropdownMenuLabel>
        <div role="group" aria-label="Color" className="grid grid-cols-6 gap-1 px-1.5 pb-1.5">
          {COLORS.map(([color, name]) => {
            const on = calendar.color?.toLowerCase() === color;
            return (
              <DropdownMenuItem
                key={color}
                aria-label={name}
                aria-checked={on}
                role="menuitemradio"
                title={name}
                onSelect={() => void recolor(color)}
                className="flex size-7 items-center justify-center rounded-full p-0 ring-offset-1 ring-offset-popover focus:ring-2 focus:ring-ring"
                style={{ background: color }}
              >
                {on && <Check className="size-4 text-white" />}
              </DropdownMenuItem>
            );
          })}
        </div>
        {!calendar.primary && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant={calendar.owner ? "destructive" : "default"} onSelect={() => void remove()}>
              {calendar.owner ? <Trash2 /> : <CalendarMinus />}
              {calendar.owner ? "Delete calendar…" : "Remove from your calendars…"}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
