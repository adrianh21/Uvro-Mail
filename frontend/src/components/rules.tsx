import { useEffect, useId, useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { CheckboxField } from "@/components/checkbox-field";
import { ErrorBox } from "@/components/error-box";
import { LabelDot } from "@/components/mail-label";
import { IconButton } from "@/components/tip";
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
import { Label as FieldLabel } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { errorMessage } from "@/lib/format";
import { notifyError } from "@/lib/notify";
import { accountInError, signInAgain } from "@/lib/reauth";
import { accountLabel, useAccounts } from "@/lib/accounts";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Label, Rule } from "../../bindings/uvromail/internal/mail/models";

const NO_LABEL = "-";

/** Sign-ins from before rules existed can't manage filters. */
const needsAccess = (e: unknown) => errorMessage(e).includes("manage your Gmail filters");

/** Runs a rules call, asking to sign in again if the permission is missing. */
export async function withRulesAccess<T>(account: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (e) {
    if (!needsAccess(e)) throw e;
    const again = await signInAgain(
      accountInError(e, account),
      "Allow Uvro Mail to manage filters?",
      "Rules are Gmail filters, so they work on the web and your phone too. Your current sign-in doesn't include permission to manage them.",
    );
    return again ? run() : undefined;
  }
}

/** Makes a Gmail filter for mail from one sender (or everyone at a domain). */
export function RuleDialog({ from, account, userLabels, onClose }: {
  /** The sender's address; null when closed. */
  from: string | null;
  /** The account the rule is for: the message's. */
  account: string;
  userLabels: Label[];
  onClose: () => void;
}) {
  const open = from !== null;
  const labels = userLabels.filter((l) => l.account === account);
  const [address, setAddress] = useState("");
  const [archive, setArchive] = useState(false);
  const [markRead, setMarkRead] = useState(false);
  const [star, setStar] = useState(false);
  const [label, setLabel] = useState(NO_LABEL);
  const [neverSpam, setNeverSpam] = useState(false);
  const [trash, setTrash] = useState(false);
  const [existing, setExisting] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fromId = useId();
  const labelId = useId();

  useEffect(() => {
    if (!open) return;
    setAddress(from ?? "");
    setArchive(false);
    setMarkRead(false);
    setStar(false);
    setLabel(NO_LABEL);
    setNeverSpam(false);
    setTrash(false);
    setExisting(true);
    setError(null);
    setSaving(false);
  }, [open, from]);

  const domain = from?.includes("@") ? from.slice(from.indexOf("@") + 1) : "";
  const any = archive || markRead || star || label !== NO_LABEL || neverSpam || trash;

  async function create() {
    setSaving(true);
    setError(null);
    const rule: Rule = {
      account,
      id: "",
      from: address.trim(),
      query: "",
      labelIds: label === NO_LABEL ? [] : [label],
      archive,
      markRead,
      star,
      neverSpam,
      trash,
      forward: "",
    };
    try {
      const done = await withRulesAccess(account, () => MailService.CreateRule(rule, existing).then(() => true));
      if (!done) {
        setSaving(false);
        return;
      }
      toast(`Rule created for mail from ${rule.from}`, {
        description: existing ? "Applied to the matching mail here too." : undefined,
      });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Always do this…</DialogTitle>
          <DialogDescription>
            Creates a Gmail filter, so it also works in Gmail on the web and on your phone.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (any && address.trim() && !saving) void create();
          }}
        >
          <div className="space-y-1.5">
            <FieldLabel htmlFor={fromId} className="font-normal">
              For mail from
            </FieldLabel>
            <Input id={fromId} value={address} onChange={(e) => setAddress(e.target.value)} autoComplete="off" />
            {domain && (
              <div className="flex gap-2 text-xs">
                <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setAddress(from!)}>
                  Just this address
                </Button>
                <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setAddress(`@${domain}`)}>
                  Anyone at {domain}
                </Button>
              </div>
            )}
          </div>
          <div className="space-y-2.5">
            <CheckboxField label="Skip the inbox (archive it)" checked={archive} onChange={setArchive} />
            <CheckboxField label="Mark as read" checked={markRead} onChange={setMarkRead} />
            <CheckboxField label="Star it" checked={star} onChange={setStar} />
            <div className="flex items-center justify-between gap-4">
              <FieldLabel htmlFor={labelId} className="font-normal">
                Apply the label
              </FieldLabel>
              <Select value={label} onValueChange={setLabel}>
                <SelectTrigger id={labelId} className="max-w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_LABEL}>No label</SelectItem>
                  {labels.map((l) => (
                    <SelectItem key={l.id} value={l.id}>
                      <LabelDot label={l} /> {l.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <CheckboxField label="Never send it to spam" checked={neverSpam} onChange={setNeverSpam} />
            <CheckboxField
              label="Delete it"
              hint="Moves it to the trash, where Gmail deletes it after 30 days."
              checked={trash}
              onChange={setTrash}
            />
          </div>
          <div className="border-t pt-3">
            <CheckboxField
              label="Also apply to matching mail already here"
              checked={existing}
              onChange={setExisting}
            />
          </div>
          {error && <ErrorBox text={error} />}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!any || !address.trim() || saving}>
              {saving && <Loader2 className="animate-spin" />} Create rule
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What a rule does, in words. */
export function describeRule(r: Rule, labels: Label[]) {
  const did: string[] = [];
  if (r.archive) did.push("skip the inbox");
  if (r.markRead) did.push("mark as read");
  if (r.star) did.push("star");
  for (const id of r.labelIds ?? []) did.push(`label “${labels.find((l) => l.id === id)?.name ?? id}”`);
  if (r.neverSpam) did.push("never spam");
  if (r.trash) did.push("delete");
  if (r.forward) did.push(`forward to ${r.forward}`);
  return did.join(", ") || "nothing the app can show";
}

/** Settings: your Gmail filters, with a way to delete them. */
export function RulesSection({ open }: { open: boolean }) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [labels, setLabels] = useState<Label[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The account whose sign-in can't manage filters, "" when none.
  const [needsSignIn, setNeedsSignIn] = useState<string | null>(null);
  const several = useAccounts().length > 1;

  async function load() {
    setError(null);
    try {
      const [r, l] = await Promise.all([MailService.ListRules(), MailService.ListLabels()]);
      setRules(r ?? []);
      setLabels(l ?? []);
      setNeedsSignIn(null);
    } catch (e) {
      if (needsAccess(e)) setNeedsSignIn(accountInError(e));
      else setError(errorMessage(e));
    }
  }

  useEffect(() => {
    if (open) void load();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  async function remove(r: Rule) {
    setRules((l) => l && l.filter((x) => x.id !== r.id));
    try {
      await MailService.DeleteRule(r.id);
    } catch (e) {
      notifyError(e);
      void load();
    }
  }

  if (needsSignIn !== null) {
    return (
      <div className="space-y-2">
        <p className="text-xs text-muted-foreground">
          Rules are your Gmail filters. Showing them needs permission{" "}
          {needsSignIn && several ? `your sign-in to ${accountLabel(needsSignIn)}` : "your current sign-in"} doesn't include.
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            if (await signInAgain(needsSignIn, "Allow Uvro Mail to manage filters?", "Rules are Gmail filters.")) void load();
          }}
        >
          Sign in again
        </Button>
      </div>
    );
  }
  if (error) return <ErrorBox text={error} onRetry={() => void load()} />;
  if (!rules) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" /> Loading rules…
      </p>
    );
  }
  if (rules.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No rules yet. Right-click a message and choose “Always do this for this sender…” to make one.
      </p>
    );
  }
  return (
    <>
      <p className="text-xs text-muted-foreground">
        These are your Gmail filters. Deleting one doesn't move mail it already sorted.
      </p>
      <ul className="divide-y rounded-md border">
        {rules.map((r) => (
          <li key={r.id} className="flex items-center gap-2 py-1.5 pr-1 pl-3">
            <span className="min-w-0 flex-1">
              <span className="block truncate">{[r.from && `From ${r.from}`, r.query].filter(Boolean).join(" · ")}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {several && `${accountLabel(r.account)} · `}
                {describeRule(r, labels)}
              </span>
            </span>
            <IconButton label={`Delete the rule for ${r.from || r.query}`} tip="Delete rule" onClick={() => void remove(r)}>
              <Trash2 />
            </IconButton>
          </li>
        ))}
      </ul>
    </>
  );
}
