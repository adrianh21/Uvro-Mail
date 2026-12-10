import { useEffect, useId, useState } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { ErrorBox } from "@/components/error-box";
import { IconButton } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/format";
import { useAccounts } from "@/lib/accounts";
import { EMAIL_TYPES, MONTHS, PHONE_TYPES, typeLabel } from "@/lib/people";
import { PeopleService } from "../../../bindings/uvromail/internal/mail";
import type { Labeled, Person, PersonInput } from "../../../bindings/uvromail/internal/mail/models";

/** What the editor starts from: a contact, or the start of a new one. */
export type ContactDraft = Partial<Person> & { resourceName: string };

type Row = { value: string; type: string };

const rows = (list: Labeled[] | null | undefined, fallback: string): Row[] =>
  list?.length ? list.map((l) => ({ value: l.value, type: l.type.toLowerCase() })) : [{ value: "", type: fallback }];

/** Splits "--03-09" or "1990-03-09" into its parts ("" when unknown). */
function birthdayParts(b: string | undefined) {
  const m = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(b ?? "");
  return m ? { year: m[1] === "-" ? "" : m[1], month: String(Number(m[2])), day: String(Number(m[3])) } : { year: "", month: "", day: "" };
}

/** Adds or changes one of your Google contacts. */
export function ContactEditor({
  draft,
  onClose,
  onSaved,
}: {
  draft: ContactDraft | null;
  onClose: () => void;
  onSaved: (p: Person) => void;
}) {
  const id = useId();
  const [given, setGiven] = useState("");
  const [family, setFamily] = useState("");
  const [emails, setEmails] = useState<Row[]>([]);
  const [phones, setPhones] = useState<Row[]>([]);
  const [company, setCompany] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [bday, setBday] = useState({ year: "", month: "", day: "" });
  const [notes, setNotes] = useState("");
  // Where a new contact goes, with several accounts.
  const accounts = useAccounts().filter((a) => a.signedIn);
  const [account, setAccount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!draft) return;
    // A name with no parts (only "Pat Lee" from someone you've emailed) is split.
    let g = draft.givenName ?? "";
    let f = draft.familyName ?? "";
    if (!g && !f && draft.name) [g, f] = [draft.name.split(" ")[0], draft.name.split(" ").slice(1).join(" ")];
    setGiven(g);
    setFamily(f);
    setEmails(rows(draft.emails, "home"));
    setPhones(rows(draft.phones, "mobile"));
    setCompany(draft.company ?? "");
    setJobTitle(draft.jobTitle ?? "");
    setBday(birthdayParts(draft.birthday));
    setNotes(draft.notes ?? "");
    setAccount(draft.account ?? "");
    setError(null);
  }, [draft]);

  const isNew = !draft?.resourceName;

  async function save() {
    let birthday = "";
    if (bday.month || bday.day || bday.year) {
      const day = Number(bday.day);
      if (!bday.month || !(day >= 1 && day <= 31) || (bday.year && !/^\d{4}$/.test(bday.year))) {
        setError("Give the birthday a month and a day (and the year, if you know it).");
        return;
      }
      const mm = bday.month.padStart(2, "0");
      const dd = String(day).padStart(2, "0");
      birthday = `${bday.year || "-"}-${mm}-${dd}`;
    }
    const input: PersonInput = {
      account,
      resourceName: draft?.resourceName ?? "",
      givenName: given,
      familyName: family,
      emails: emails.filter((e) => e.value.trim()),
      phones: phones.filter((p) => p.value.trim()),
      company,
      jobTitle,
      birthday,
      notes,
    };
    setBusy(true);
    setError(null);
    try {
      onSaved(await PeopleService.SaveContact(input));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={!!draft} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{isNew ? "New contact" : "Edit contact"}</DialogTitle>
          <DialogDescription>
            {isNew && accounts.length > 1 ? "Saved to the Google contacts of:" : "Saved to your Google contacts."}
          </DialogDescription>
        </DialogHeader>
        <form
          id={`${id}-form`}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {isNew && accounts.length > 1 && (
            <Select value={account || accounts[0].key} onValueChange={setAccount}>
              <SelectTrigger aria-label="Account" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((a) => (
                  <SelectItem key={a.key} value={a.key}>
                    {a.email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field id={`${id}-given`} label="First name">
              <Input id={`${id}-given`} value={given} onChange={(e) => setGiven(e.target.value)} autoFocus />
            </Field>
            <Field id={`${id}-family`} label="Last name">
              <Input id={`${id}-family`} value={family} onChange={(e) => setFamily(e.target.value)} />
            </Field>
          </div>
          <RowList
            label="Email"
            kinds={EMAIL_TYPES}
            rows={emails}
            onChange={setEmails}
            inputType="email"
            addLabel="Add an email address"
          />
          <RowList label="Phone" kinds={PHONE_TYPES} rows={phones} onChange={setPhones} inputType="tel" addLabel="Add a phone number" />
          <div className="grid grid-cols-2 gap-3">
            <Field id={`${id}-company`} label="Company">
              <Input id={`${id}-company`} value={company} onChange={(e) => setCompany(e.target.value)} />
            </Field>
            <Field id={`${id}-title`} label="Job title">
              <Input id={`${id}-title`} value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} />
            </Field>
          </div>
          <fieldset className="space-y-1.5">
            <legend className="mb-1.5 text-sm font-medium">Birthday</legend>
            <div className="flex gap-2">
              <Select value={bday.month || "none"} onValueChange={(v) => setBday((b) => ({ ...b, month: v === "none" ? "" : v }))}>
                <SelectTrigger aria-label="Birthday month" className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Month</SelectItem>
                  {MONTHS.map((m, i) => (
                    <SelectItem key={m} value={String(i + 1)}>
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                aria-label="Birthday day"
                placeholder="Day"
                inputMode="numeric"
                className="w-20"
                value={bday.day}
                onChange={(e) => setBday((b) => ({ ...b, day: e.target.value.replace(/\D/g, "").slice(0, 2) }))}
              />
              <Input
                aria-label="Birthday year (optional)"
                placeholder="Year (optional)"
                inputMode="numeric"
                className="w-36"
                value={bday.year}
                onChange={(e) => setBday((b) => ({ ...b, year: e.target.value.replace(/\D/g, "").slice(0, 4) }))}
              />
            </div>
          </fieldset>
          <Field id={`${id}-notes`} label="Notes">
            <Textarea id={`${id}-notes`} value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} />
          </Field>
          {error && <ErrorBox text={error} />}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={`${id}-form`} disabled={busy}>
            {busy && <Loader2 className="animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

/** Email addresses or phone numbers, each with its kind. */
function RowList({
  label,
  kinds,
  rows,
  onChange,
  inputType,
  addLabel,
}: {
  label: string;
  kinds: string[];
  rows: Row[];
  onChange: (rows: Row[]) => void;
  inputType: string;
  addLabel: string;
}) {
  const set = (i: number, r: Partial<Row>) => onChange(rows.map((x, j) => (j === i ? { ...x, ...r } : x)));
  return (
    <fieldset className="space-y-1.5">
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      {rows.map((r, i) => (
        <div key={i} className="flex gap-2">
          <Input
            type={inputType}
            aria-label={`${label} ${i + 1}`}
            value={r.value}
            onChange={(e) => set(i, { value: e.target.value })}
            className="min-w-0 flex-1"
          />
          <Select value={kinds.includes(r.type) ? r.type : r.type || "other"} onValueChange={(v) => set(i, { type: v })}>
            <SelectTrigger aria-label={`Kind of ${label.toLowerCase()} ${i + 1}`} className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(kinds.includes(r.type) || !r.type ? kinds : [r.type, ...kinds]).map((k) => (
                <SelectItem key={k} value={k}>
                  {typeLabel(k)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <IconButton
            label={`Remove ${label.toLowerCase()} ${i + 1}`}
            tip="Remove"
            onClick={() => onChange(rows.length > 1 ? rows.filter((_, j) => j !== i) : [{ value: "", type: r.type }])}
          >
            <X />
          </IconButton>
        </div>
      ))}
      <Button type="button" variant="ghost" size="sm" onClick={() => onChange([...rows, { value: "", type: kinds[0] }])}>
        <Plus /> {addLabel}
      </Button>
    </fieldset>
  );
}
