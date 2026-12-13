import { useEffect, useId, useRef, useState } from "react";
import { useTheme } from "next-themes";
import { Loader2, Sparkles, X } from "lucide-react";
import { CheckboxField } from "@/components/checkbox-field";
import { RulesSection } from "@/components/rules";
import { SectionHeading } from "@/components/section-heading";
import { IconButton } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { notifyError } from "@/lib/notify";
import { ACCENTS, type Accent, type EmailColors, getPrefs, setPrefs, UNDO_CHOICES, usePrefs } from "@/lib/prefs";
import type { ReadingPane } from "@/lib/panes";
import { cn } from "@/lib/utils";
import { useAssistant } from "@/lib/ai";
import { checkForUpdates, restartToUpdate, useUpdateStatus } from "@/lib/updates";
import { MailService, PeopleService } from "../../bindings/uvromail/internal/mail";

export function SettingsDialog({ open, onOpenChange, aiConfigured, onAISettings, startAt }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aiConfigured: boolean;
  onAISettings: () => void;
  /** A section to show first (coming back from AI settings). */
  startAt?: "ai";
}) {
  const prefs = usePrefs();
  const assistant = useAssistant();
  const signatureId = useId();
  // Typed here and written to prefs a moment later: setPrefs notifies every
  // usePrefs subscriber, so writing on each keystroke re-renders the inbox.
  const [signature, setSignature] = useState(prefs.signature);
  const signatureRef = useRef(prefs.signature);
  const signatureTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setSignature(prefs.signature);
    signatureRef.current = prefs.signature;
  }, [prefs.signature]);
  const commitSignature = (value: string) => {
    signatureRef.current = value;
    if (getPrefs().signature !== value) setPrefs({ signature: value });
  };
  useEffect(
    () => () => {
      // Closing the dialog with text half-typed must not lose it.
      clearTimeout(signatureTimer.current);
      commitSignature(signatureRef.current);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const { theme = "system", setTheme } = useTheme();
  const aiSection = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open || startAt !== "ai") return;
    // After the dialog has laid out.
    const t = requestAnimationFrame(() => aiSection.current?.scrollIntoView({ block: "start" }));
    return () => cancelAnimationFrame(t);
  }, [open, startAt]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Saved on this computer.</DialogDescription>
        </DialogHeader>
        <div className="-mx-4 min-h-0 flex-1 space-y-6 overflow-y-auto px-4 pb-1">
          <Section title="Appearance">
            <Choice
              label="Theme"
              value={theme}
              onChange={setTheme}
              options={[["light", "Light"], ["dark", "Dark"], ["system", "System"]]}
            />
            <AccentPicker value={prefs.accent} onChange={(accent) => setPrefs({ accent })} />
            <Choice
              label="Reading pane"
              value={prefs.readingPane}
              onChange={(v) => setPrefs({ readingPane: v as ReadingPane })}
              options={[["right", "Right of the list"], ["below", "Below the list"], ["off", "Off (open over the list)"]]}
            />
            <Choice
              label="Message list"
              value={prefs.density}
              onChange={(v) => setPrefs({ density: v as typeof prefs.density })}
              options={[["comfortable", "Comfortable"], ["compact", "Compact"]]}
            />
            <ContactPhotosField />
            <CheckboxField
              label="Group messages into conversations"
              hint="Replies are listed and read together with the message they answer."
              checked={prefs.conversations}
              onChange={(conversations) => setPrefs({ conversations })}
            />
            <div className="space-y-1">
              <Choice
                label="Email colors"
                value={prefs.emailColors}
                onChange={(v) => setPrefs({ emailColors: v as EmailColors })}
                options={[["original", "Original colors"], ["theme", "Match app theme"], ["dark", "Always dark"]]}
              />
              <p className="text-xs text-muted-foreground">
                Dark colors invert the email. You can switch a single message with the sun/moon button.
              </p>
            </div>
          </Section>

          <Section title="Window">
            <CheckboxField
              label="Keep running in the tray when closed"
              hint="Closing the window hides Uvro Mail in the notification area, where it keeps syncing and notifying you about new mail. Click the tray icon to open it again, or choose Quit from its menu to exit."
              checked={prefs.closeToTray}
              onChange={(closeToTray) => setPrefs({ closeToTray })}
            />
          </Section>

          <Section title="Notifications">
            <CheckboxField
              label="Notify me about new inbox mail"
              hint="Shows the sender and subject when Uvro Mail isn't the active window."
              checked={prefs.notifications}
              onChange={(notifications) => setPrefs({ notifications })}
            />
            {prefs.calendar && (
              <CheckboxField
                label="Remind me of calendar events"
                hint="Shows each event's reminders from Google Calendar, even when Calendar isn't open. Clicking one opens the event."
                checked={prefs.calendarReminders}
                onChange={(calendarReminders) => setPrefs({ calendarReminders })}
              />
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                MailService.ShowNotification("Uvro Mail", "Notifications are working.", "").catch((e) => notifyError(e))
              }
            >
              Send a test notification
            </Button>
          </Section>

          {prefs.calendar && (
            <Section title="Calendar">
              <CheckboxField
                label="Show today's agenda in Mail"
                hint="Lists the rest of today's events (or tomorrow's) at the bottom of the Mail sidebar. Click one to open it in Calendar."
                checked={prefs.mailAgenda}
                onChange={(mailAgenda) => setPrefs({ mailAgenda })}
              />
            </Section>
          )}

          <Section title="People">
            <PeopleField />
          </Section>

          <Section title="Writing">
            <Choice
              label="Undo send"
              value={String(prefs.undoSeconds)}
              onChange={(v) => setPrefs({ undoSeconds: Number(v) })}
              options={UNDO_CHOICES.map((n) => [String(n), `${n} seconds`])}
            />
            <div className="space-y-1.5">
              <Label htmlFor={signatureId} className="leading-5 font-normal">
                Signature
              </Label>
              <Textarea
                id={signatureId}
                rows={3}
                value={signature}
                placeholder="Added to new messages, replies and forwards"
                onChange={(e) => {
                  const value = e.target.value;
                  setSignature(value);
                  clearTimeout(signatureTimer.current);
                  signatureTimer.current = setTimeout(() => commitSignature(value), 600);
                }}
                onBlur={(e) => {
                  clearTimeout(signatureTimer.current);
                  commitSignature(e.target.value);
                }}
              />
            </div>
            <CheckboxField
              label="Suggest following up on sent mail"
              hint="Lists mail you sent 3 to 14 days ago that got no answer, at the top of the inbox."
              checked={prefs.nudges}
              onChange={(nudges) => setPrefs({ nudges })}
            />
          </Section>

          <Section title="Saved replies">
            {prefs.templates.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Save text you send often from the compose window (the template button next to Send), then insert it
                with two clicks.
              </p>
            ) : (
              <ul className="divide-y rounded-md border">
                {prefs.templates.map((t) => (
                  <li key={t.id} className="flex items-center gap-2 py-1 pr-1 pl-3">
                    <span className="min-w-0 flex-1 truncate">{t.name}</span>
                    <IconButton
                      label={`Delete the saved reply ${t.name}`}
                      tip="Delete"
                      onClick={() => setPrefs({ templates: prefs.templates.filter((x) => x.id !== t.id) })}
                    >
                      <X />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Section title="Rules">
            <RulesSection open={open} />
          </Section>

          <Section title="Images">
            {prefs.imageSenders.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Remote images are blocked. Senders you choose “Always show” for are listed here.
              </p>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">
                  Remote images always load for these senders, except in spam. Senders can be impersonated.
                </p>
                <ul className="divide-y rounded-md border">
                  {prefs.imageSenders.map((s) => (
                    <li key={s} className="flex items-center gap-2 py-1 pr-1 pl-3">
                      <span className="min-w-0 flex-1 truncate">{s}</span>
                      <IconButton
                        label={`Block images from ${s}`}
                        tip="Block images"
                        onClick={() => setPrefs({ imageSenders: prefs.imageSenders.filter((x) => x !== s) })}
                      >
                        <X />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Section>

          <Section title="Updates">
            <UpdatesSection />
          </Section>

          <Section title="AI" ref={aiSection}>
            <Button variant="outline" size="sm" onClick={onAISettings}>
              <Sparkles /> {aiConfigured ? "AI settings" : "Set up AI features"}
            </Button>
            <CheckboxField
              label="Check suspicious mail with AI automatically"
              hint={
                (aiConfigured ? "" : "Needs AI features set up. ") +
                `When the built-in checks flag a message, ${assistant} reviews it too: new inbox mail as it arrives, anything else when you open it. Its verdict shows in the list and over the message. Each check uses your API key.`
              }
              checked={prefs.autoAICheck}
              onChange={(autoAICheck) => setPrefs({ autoAICheck })}
            />
            {prefs.autoAICheck && (
              <div className="pl-6">
                <CheckboxField
                  label="Also check all new mail from new senders"
                  hint={`${assistant} reviews every new inbox message from someone you haven't had mail from, even if nothing looks wrong. Catches more scams, and uses your API key more.`}
                  checked={prefs.aiCheckNewSenders}
                  onChange={(aiCheckNewSenders) => setPrefs({ aiCheckNewSenders })}
                />
              </div>
            )}
          </Section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function UpdatesSection() {
  const s = useUpdateStatus();
  if (!s) return null;
  if (!s.enabled) {
    return (
      <p className="text-xs text-muted-foreground">
        This is a development build ({s.version}), so it doesn’t update itself. Installed releases check GitHub for
        new versions and download them in the background.
      </p>
    );
  }
  const busy = s.state === "checking" || s.state === "downloading";
  let line: string;
  switch (s.state) {
    case "checking":
      line = "Checking for updates…";
      break;
    case "downloading":
      line = `Downloading version ${s.available}…`;
      break;
    case "ready":
      line = `Version ${s.available} is ready. Restart Uvro Mail to start using it.`;
      break;
    case "restarting":
      line = `Restarting into version ${s.available}…`;
      break;
    case "up-to-date":
      line = "You have the latest version.";
      break;
    case "error":
      line = `Couldn’t update: ${s.error}`;
      break;
    default:
      line = "Updates are checked for in the background and downloaded automatically.";
  }
  return (
    <>
      <div className="space-y-0.5">
        <p>Version {s.version}</p>
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {line}
        </p>
      </div>
      {s.state === "ready" || s.state === "restarting" ? (
        <Button size="sm" disabled={s.state === "restarting"} onClick={() => void restartToUpdate()}>
          {s.state === "restarting" ? (
            <>
              <Loader2 className="animate-spin" /> Restarting…
            </>
          ) : (
            "Restart to update"
          )}
        </Button>
      ) : (
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void checkForUpdates()}>
          {busy && <Loader2 className="animate-spin" />} Check for updates
        </Button>
      )}
    </>
  );
}

function Section({ title, children, ref }: {
  title: string;
  children: React.ReactNode;
  ref?: React.Ref<HTMLElement>;
}) {
  return (
    <section ref={ref} className="space-y-3">
      <SectionHeading>{title}</SectionHeading>
      {children}
    </section>
  );
}

function Choice({ label, value, onChange, options }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [value: string, label: string][];
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <Label htmlFor={id} className="leading-5 font-normal">
        {label}
      </Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([v, l]) => (
            <SelectItem key={v} value={v}>
              {l}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Swatches for the accent picker (the light-theme colors from index.css). */
const ACCENT_SWATCHES: Record<Accent, [color: string, name: string]> = {
  violet: ["oklch(0.53 0.24 283)", "Violet"],
  blue: ["oklch(0.53 0.2 258)", "Blue"],
  teal: ["oklch(0.53 0.1 195)", "Teal"],
  green: ["oklch(0.52 0.14 150)", "Green"],
  orange: ["oklch(0.56 0.18 42)", "Orange"],
  rose: ["oklch(0.54 0.21 12)", "Rose"],
};

/** Turning contact photos on may need Google's OK to read your contacts. */
function ContactPhotosField() {
  const { contactPhotos } = usePrefs();
  const [busy, setBusy] = useState(false);

  async function change(on: boolean) {
    if (!on) {
      setPrefs({ contactPhotos: false });
      return;
    }
    setBusy(true);
    try {
      await MailService.EnableContactPhotos();
      setPrefs({ contactPhotos: true });
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <CheckboxField
      label={
        <>
          Show contact photos
          {busy && <Loader2 className="ml-1.5 inline size-3.5 animate-spin text-muted-foreground" />}
        </>
      }
      hint={
        busy
          ? "Loading… If your browser opens, allow access there and come back."
          : "Photos of people in your Google contacts and people you've emailed, instead of initials. The first time, Google asks you to let Uvro Mail read your contacts. Photos come from Google, never from the sender."
      }
      checked={contactPhotos}
      disabled={busy}
      onChange={change}
    />
  );
}

/** Connecting Google contacts may need Google's OK to see and edit them. */
function PeopleField() {
  const { people } = usePrefs();
  const [busy, setBusy] = useState(false);

  async function change(on: boolean) {
    if (!on) {
      setPrefs({ people: false });
      return;
    }
    setBusy(true);
    try {
      await PeopleService.Enable();
      setPrefs({ people: true });
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <CheckboxField
      label={
        <>
          Use my Google contacts
          {busy && <Loader2 className="ml-1.5 inline size-3.5 animate-spin text-muted-foreground" />}
        </>
      }
      hint={
        busy
          ? "Loading… If your browser opens, allow access there and come back."
          : "Your contacts in People, on contact cards and as suggestions when you write. The first time, Google asks you to let Uvro Mail see and edit your contacts. Turning this off forgets the copy on this computer; your Google contacts stay as they are."
      }
      checked={people}
      disabled={busy}
      onChange={change}
    />
  );
}

function AccentPicker({ value, onChange }: { value: Accent; onChange: (a: Accent) => void }) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <span id={id} className="text-sm leading-5">
        Accent color
      </span>
      <div role="radiogroup" aria-labelledby={id} className="flex gap-1.5">
        {ACCENTS.map((a) => {
          const [color, name] = ACCENT_SWATCHES[a];
          const on = value === a;
          return (
            <button
              key={a}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={name}
              title={name}
              onClick={() => onChange(a)}
              className={cn(
                "size-6 rounded-full ring-offset-2 ring-offset-background outline-none focus-visible:ring-2 focus-visible:ring-ring",
                on && "ring-2 ring-foreground/60",
              )}
              style={{ background: color }}
            />
          );
        })}
      </div>
    </div>
  );
}
