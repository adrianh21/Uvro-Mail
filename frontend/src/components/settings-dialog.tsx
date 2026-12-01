import { useTheme } from "next-themes";
import { Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { notifyError } from "@/lib/notify";
import { setPrefs, UNDO_CHOICES, usePrefs } from "@/lib/prefs";
import { MailService } from "../../bindings/uvromail/internal/mail";

export function SettingsDialog({ open, onOpenChange, aiConfigured, onAISettings }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  aiConfigured: boolean;
  onAISettings: () => void;
}) {
  const prefs = usePrefs();
  const { theme = "system", setTheme } = useTheme();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Saved on this computer.</DialogDescription>
        </DialogHeader>
        <div className="-mx-4 min-h-0 flex-1 space-y-6 overflow-y-auto px-4 pb-1">
          <Section title="Appearance">
            <Row label="Theme">
              <Choice
                label="Theme"
                value={theme}
                onChange={setTheme}
                options={[["light", "Light"], ["dark", "Dark"], ["system", "System"]]}
              />
            </Row>
            <Row label="Message list">
              <Choice
                label="Message list density"
                value={prefs.density}
                onChange={(v) => setPrefs({ density: v as typeof prefs.density })}
                options={[["comfortable", "Comfortable"], ["compact", "Compact"]]}
              />
            </Row>
            <Check
              label="Group messages into conversations"
              hint="Replies are listed and read together with the message they answer."
              checked={prefs.conversations}
              onChange={(conversations) => setPrefs({ conversations })}
            />
            <Check
              label="Dark emails in the dark theme"
              hint="Inverts email colors. You can switch it for a single message with the sun/moon button."
              checked={prefs.darkEmails}
              onChange={(darkEmails) => setPrefs({ darkEmails })}
            />
          </Section>

          <Section title="Notifications">
            <Check
              label="Notify me about new inbox mail"
              hint="Shows the sender and subject when Uvro Mail isn't the active window."
              checked={prefs.notifications}
              onChange={(notifications) => setPrefs({ notifications })}
            />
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

          <Section title="Writing">
            <Row label="Undo send">
              <Choice
                label="Undo send time"
                value={String(prefs.undoSeconds)}
                onChange={(v) => setPrefs({ undoSeconds: Number(v) })}
                options={UNDO_CHOICES.map((n) => [String(n), `${n} seconds`])}
              />
            </Row>
            <label className="block space-y-1.5">
              <span>Signature</span>
              <Textarea
                rows={3}
                value={prefs.signature}
                placeholder="Added to new messages, replies and forwards"
                onChange={(e) => setPrefs({ signature: e.target.value })}
              />
            </label>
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
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Block images from ${s}`}
                        onClick={() => setPrefs({ imageSenders: prefs.imageSenders.filter((x) => x !== s) })}
                      >
                        <X />
                      </Button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Section>

          <Section title="AI">
            <Button variant="outline" size="sm" onClick={onAISettings}>
              <Sparkles /> {aiConfigured ? "AI settings" : "Set up AI features"}
            </Button>
          </Section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span>{label}</span>
      {children}
    </div>
  );
}

function Choice({ label, value, onChange, options }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [value: string, label: string][];
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="h-8 rounded-lg border border-input bg-popover px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
}

function Check({ label, hint, checked, onChange }: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2">
      <Checkbox className="mt-0.5" checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <span>
        {label}
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  );
}
