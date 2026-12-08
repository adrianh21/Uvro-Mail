import { useEffect, useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { descriptionText } from "@/components/calendar/event-peek";
import { CheckboxField } from "@/components/checkbox-field";
import { ErrorBox } from "@/components/error-box";
import { RecipientInput } from "@/components/recipient-input";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { parseAddresses } from "@/lib/addresses";
import {
  addDays,
  ALL_DAY_REMINDERS,
  dateKey,
  localTimeZone,
  parseDateKey,
  type Repeat,
  reminderText,
  repeatLabel,
  repeatOf,
  repeatRules,
  type Scope,
  TIMED_REMINDERS,
  toRFC3339,
} from "@/lib/calendar";
import { errorMessage } from "@/lib/format";
import { CalendarService } from "../../../bindings/uvromail/internal/mail";
import type { CalEvent, Calendar } from "../../../bindings/uvromail/internal/mail/models";

/** What the editor opens with. */
export type EventDraft = {
  /** The event changed, or null for a new one. */
  event: CalEvent | null;
  /** Which events of a series a change to an occurrence is for. */
  scope: Scope;
  calendarId: string;
  allDay: boolean;
  start: Date;
  /** For all-day events, the last day (not the day after). */
  end: Date;
  /** The series' rules, when editing a whole series. */
  recurrence: string[] | null;
};

const pad = (n: number) => String(n).padStart(2, "0");
const timeKey = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
function combine(date: string, time: string) {
  const d = parseDateKey(date);
  const [h, m] = time.split(":").map(Number);
  d.setHours(h || 0, m || 0, 0, 0);
  return d;
}

/** Creating or changing an event. */
export function EventEditor({ draft, calendars, use24h, onClose, onSaved }: {
  draft: EventDraft | null;
  calendars: Calendar[];
  use24h: boolean;
  onClose: () => void;
  onSaved: (e: CalEvent) => void;
}) {
  const id = useId();
  const writable = calendars.filter((c) => c.canWrite);
  const [title, setTitle] = useState("");
  const [calendarId, setCalendarId] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [startDate, setStartDate] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endDate, setEndDate] = useState("");
  const [endTime, setEndTime] = useState("");
  const [repeat, setRepeat] = useState<Repeat>("none");
  const [location, setLocation] = useState("");
  const [meet, setMeet] = useState(false);
  const [guests, setGuests] = useState("");
  const [guestText, setGuestText] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionTouched, setDescriptionTouched] = useState(false);
  const [notify, setNotify] = useState(true);
  // "default", "none", minutes before, or "custom" (several, left as they are).
  const [reminder, setReminder] = useState("default");
  const [reminderTouched, setReminderTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fill in the fields whenever the editor opens.
  useEffect(() => {
    if (!draft) return;
    const e = draft.event;
    setTitle(e?.title ?? "");
    setCalendarId(draft.calendarId);
    setAllDay(draft.allDay);
    setStartDate(dateKey(draft.start));
    setStartTime(timeKey(draft.start));
    setEndDate(dateKey(draft.end));
    setEndTime(timeKey(draft.end));
    setRepeat(repeatOf(draft.recurrence, draft.start));
    setLocation(e?.location ?? "");
    setMeet(!!e?.meet);
    setGuests(
      (e?.attendees ?? [])
        .filter((a) => !a.self && !a.resource && !a.organizer)
        .map((a) => a.email)
        .join(", "),
    );
    setGuestText("");
    setDescription(e?.description ? descriptionText(e.description) : "");
    setDescriptionTouched(false);
    setNotify(true);
    setReminder(
      !e || e.reminderDefault
        ? "default"
        : (e.reminders ?? []).length === 0
          ? "none"
          : (e.reminders ?? []).length === 1
            ? String(e.reminders![0])
            : "custom",
    );
    setReminderTouched(false);
    setError(null);
  }, [draft]);

  const isNew = !draft?.event;
  const scope = draft?.scope ?? "one";
  const canRepeat = isNew || scope !== "one" || !draft?.event?.recurringEventId;
  const calendar = calendars.find((c) => c.id === calendarId);
  const guestList = parseAddresses([guests, guestText].filter(Boolean).join(", ")).contacts.map((c) => c.email);
  const startDay = startDate ? parseDateKey(startDate) : new Date();

  // Moving the start keeps the length.
  function moveStart(date: string, time: string) {
    if (startDate && endDate) {
      const span = allDay
        ? parseDateKey(endDate).getTime() - parseDateKey(startDate).getTime()
        : combine(endDate, endTime).getTime() - combine(startDate, startTime).getTime();
      const next = allDay ? parseDateKey(date) : combine(date, time);
      const end = new Date(next.getTime() + Math.max(span, 0));
      setEndDate(dateKey(end));
      if (!allDay) setEndTime(timeKey(end));
    }
    setStartDate(date);
    setStartTime(time);
  }

  async function save() {
    if (!draft) return;
    setError(null);
    const start = allDay ? startDate : toRFC3339(combine(startDate, startTime));
    const end = allDay ? dateKey(addDays(parseDateKey(endDate), 1)) : toRFC3339(combine(endDate, endTime));
    const rules = canRepeat ? repeatRules(repeat, startDay) : null;
    const reminders = !reminderTouched || reminder === "custom"
      ? null
      : reminder === "default"
        ? { default: true, minutes: [] }
        : { default: false, minutes: reminder === "none" ? [] : [Number(reminder)] };
    setSaving(true);
    try {
      const saved = await CalendarService.SaveEvent({
        calendarId,
        id: draft.event?.id ?? "",
        title,
        allDay,
        start,
        end,
        timeZone: localTimeZone(),
        location,
        description: isNew || descriptionTouched ? description : null,
        attendees: guestList,
        meet,
        // A series keeps its rules unless they were changed here.
        recurrence: isNew ? rules : rules && repeatOf(draft.recurrence, draft.start) !== repeat ? rules : null,
        reminders,
        scope,
        notify: notify && guestList.length > 0,
      });
      onSaved(saved);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const repeatChoices: Repeat[] = ["none", "daily", "weekdays", "weekly", "monthly", "yearly"];
  if (repeat === "custom") repeatChoices.push("custom");

  const reminderMinutes = allDay ? ALL_DAY_REMINDERS : TIMED_REMINDERS;
  const reminderChoices = ["default", "none", ...reminderMinutes.map(String)];
  if (!reminderChoices.includes(reminder)) reminderChoices.push(reminder);
  const defaults = calendar?.defaultReminders ?? [];
  const reminderName = (r: string) =>
    r === "default"
      ? `Calendar's default (${defaults.length ? defaults.map((m) => reminderText(m, allDay, use24h).toLowerCase()).join(", ") : "none"})`
      : r === "none"
        ? "No reminder"
        : r === "custom"
          ? draft?.event?.reminders?.map((m) => reminderText(m, allDay, use24h)).join(", ") ?? "Several"
          : reminderText(Number(r), allDay, use24h);

  return (
    <Dialog open={!!draft} onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-4 sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {isNew
              ? "New event"
              : scope === "all"
                ? "Edit all events in the series"
                : scope === "following"
                  ? "Edit this and the following events"
                  : "Edit event"}
          </DialogTitle>
          <DialogDescription className="sr-only">The event's details</DialogDescription>
        </DialogHeader>
        <form
          className="-mx-6 min-h-0 flex-1 space-y-3 overflow-y-auto px-6 pb-1"
          onSubmit={(ev) => {
            ev.preventDefault();
            void save();
          }}
        >
          <Input
            autoFocus
            aria-label="Title"
            placeholder="Add a title"
            className="h-10 text-base"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          {isNew && writable.length > 1 && (
            <Field label="Calendar" htmlFor={`${id}-cal`}>
              <Select value={calendarId} onValueChange={setCalendarId}>
                <SelectTrigger id={`${id}-cal`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {writable.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      <span aria-hidden className="size-2.5 rounded-full" style={{ background: c.color }} />
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          <CheckboxField
            label="All day"
            checked={allDay}
            onChange={(on) => {
              setAllDay(on);
              // Reminders mean other times for all-day events.
              if (reminder !== "default" && reminder !== "none" && reminder !== "custom") {
                setReminder("default");
              }
            }}
          />
          <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-2">
            <Label htmlFor={`${id}-sd`} className="text-muted-foreground">Starts</Label>
            <Input id={`${id}-sd`} type="date" value={startDate} required onChange={(e) => moveStart(e.target.value, startTime)} />
            {allDay ? (
              <span />
            ) : (
              <Input aria-label="Start time" type="time" step={300} value={startTime} required className="w-32" onChange={(e) => moveStart(startDate, e.target.value)} />
            )}
            <Label htmlFor={`${id}-ed`} className="text-muted-foreground">Ends</Label>
            <Input id={`${id}-ed`} type="date" value={endDate} required min={startDate} onChange={(e) => setEndDate(e.target.value)} />
            {allDay ? (
              <span />
            ) : (
              <Input aria-label="End time" type="time" step={300} value={endTime} required className="w-32" onChange={(e) => setEndTime(e.target.value)} />
            )}
          </div>
          {canRepeat && (
            <Field label="Repeat" htmlFor={`${id}-rep`}>
              <Select value={repeat} onValueChange={(v) => setRepeat(v as Repeat)}>
                <SelectTrigger id={`${id}-rep`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {repeatChoices.map((r) => (
                    <SelectItem key={r} value={r}>
                      {repeatLabel(r, startDay)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          <Field label="Reminder" htmlFor={`${id}-rem`}>
            <Select
              value={reminder}
              onValueChange={(v) => {
                setReminder(v);
                setReminderTouched(true);
              }}
            >
              <SelectTrigger id={`${id}-rem`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {reminderChoices.map((r) => (
                  <SelectItem key={r} value={r}>
                    {reminderName(r)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Location" htmlFor={`${id}-loc`}>
            <Input id={`${id}-loc`} value={location} placeholder="Add a place or address" onChange={(e) => setLocation(e.target.value)} />
          </Field>
          {!draft?.event?.meet && <CheckboxField label="Add a Google Meet video call" checked={meet} onChange={setMeet} />}
          <div className="space-y-1.5">
            <Label className="text-muted-foreground">Guests</Label>
            <div className="rounded-md border px-2 py-0.5">
              <RecipientInput
                label="Guests"
                placeholder="Invite people by name or email"
                value={guests}
                text={guestText}
                onValue={setGuests}
                onText={setGuestText}
                exclude=""
              />
            </div>
          </div>
          <Field label="Description" htmlFor={`${id}-desc`}>
            <Textarea
              id={`${id}-desc`}
              rows={4}
              value={description}
              placeholder="Add a description"
              onChange={(e) => {
                setDescription(e.target.value);
                setDescriptionTouched(true);
              }}
            />
          </Field>
          {guestList.length > 0 && (
            <CheckboxField
              label={isNew ? "Email the invitation to the guests" : "Email the guests about the changes"}
              checked={notify}
              onChange={setNotify}
            />
          )}
          {error && <ErrorBox text={error} />}
          <button type="submit" hidden />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={saving || !calendarId}>
            {saving && <Loader2 className="animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  );
}
