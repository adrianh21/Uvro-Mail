import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarDays,
  Cake,
  ChevronRight,
  CloudOff,
  Copy,
  Globe,
  Loader2,
  Mail,
  MapPin,
  MoreHorizontal,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  StickyNote,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { Browser } from "@wailsio/runtime";
import { titleOf } from "@/components/calendar/event-chip";
import { AccountMenu } from "@/components/account-menu";
import { confirmDialog } from "@/components/app-dialogs";
import { ErrorBox } from "@/components/error-box";
import { type ContactDraft, ContactEditor } from "@/components/people/contact-editor";
import { SenderAvatar } from "@/components/sender-avatar";
import { IconButton, Tip } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ItemButton } from "@/components/ui/item-button";
import { appActions, openCalendarEvent, usePersonRequest } from "@/lib/app-module";
import { eventTimes, fmtTime, useUse24h } from "@/lib/calendar";
import { errorMessage, formatFullDate, formatMailDate } from "@/lib/format";
import { notifyError } from "@/lib/notify";
import {
  formatBirthday,
  matchesPerson,
  personLetter,
  personName,
  refreshPeople,
  typeLabel,
  usePeople,
} from "@/lib/people";
import { setPrefs, usePrefs } from "@/lib/prefs";
import { useShortcuts } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { accountLabel, useAccounts } from "@/lib/accounts";
import { AccountDot } from "@/components/account-dot";
import { PeopleService } from "../../../bindings/uvromail/internal/mail";
import type { CalEvent, Person, PersonActivity } from "../../../bindings/uvromail/internal/mail/models";

/** Your Google contacts, beside Mail and Calendar. */
export function PeopleApp({ active }: { active: boolean }) {
  const { people } = usePrefs();
  return people ? <PeopleMain active={active} /> : <ConnectPeople />;
}

/** Shown until Google contacts are connected. */
function ConnectPeople() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function connect() {
    setBusy(true);
    setError(null);
    try {
      await PeopleService.Enable();
      setPrefs({ people: true });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-md space-y-4 text-center">
        <Users className="mx-auto size-10 text-primary" />
        <h1 className="text-xl font-semibold">Your Google contacts, next to your mail</h1>
        <p className="text-sm text-muted-foreground">
          Look people up, add and change contacts, see your recent mail and coming events with someone, and get your contacts
          suggested when you write. Google will ask you to let Uvro Mail see and edit your contacts.
        </p>
        <Button onClick={() => void connect()} disabled={busy}>
          {busy && <Loader2 className="animate-spin" />} Connect Google contacts
        </Button>
        {busy && <p className="text-xs text-muted-foreground">If your browser opens, allow access there and come back.</p>}
        {error && <ErrorBox text={error} className="text-left" />}
        <p className="text-xs text-muted-foreground">
          The People API must be turned on in your Google Cloud project (APIs &amp; Services → Library).
        </p>
      </div>
    </div>
  );
}

const OFFLINE = /can't reach google contacts/i;

function PeopleMain({ active }: { active: boolean }) {
  const { list, byEmail, error } = usePeople();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [showOthers, setShowOthers] = useState(false);
  const [editing, setEditing] = useState<ContactDraft | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [request, requestDone] = usePersonRequest();

  async function refresh() {
    setRefreshing(true);
    await refreshPeople();
    setRefreshing(false);
  }

  // Fresh from Google each time People is opened (Go skips it if it just was).
  useEffect(() => {
    if (active) void refresh();
  }, [active]);

  const words = useMemo(() => query.toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const found = useMemo(() => (list ?? []).filter((p) => matchesPerson(p, words)), [list, words]);
  const mine = found.filter((p) => !p.other);
  const others = found.filter((p) => p.other);
  const othersShown = showOthers || words.length > 0;
  // What the arrow keys move through, in order.
  const shown = othersShown ? [...mine, ...others] : mine;
  const person = (words.length ? shown : list ?? []).find((p) => p.resourceName === selected) ?? null;

  // Show the first one when nobody is picked. (One just saved may not be in
  // the list yet, so someone missing from it isn't replaced.)
  useEffect(() => {
    if (list && !selected) setSelected(mine[0]?.resourceName ?? null);
  }, [list, selected]);

  // Someone asked for from Mail.
  useEffect(() => {
    if (!request || !list) return;
    const p = request.resourceName
      ? list.find((x) => x.resourceName === request.resourceName)
      : byEmail.get(request.email?.toLowerCase() ?? "");
    setQuery("");
    if (p) {
      setSelected(p.resourceName);
      if (p.other) setShowOthers(true);
    }
    if (request.edit) {
      // Google may have no name for someone you've emailed; their mail did.
      if (p) edit(p.name || !request.name ? p : { ...p, name: request.name });
      else setEditing({ resourceName: "", name: request.name ?? "", emails: [{ value: request.email ?? "", type: "home" }] });
    }
    requestDone();
  }, [request, list]);

  function move(by: number) {
    if (shown.length === 0) return;
    const i = shown.findIndex((p) => p.resourceName === selected);
    const next = shown[Math.max(0, Math.min(shown.length - 1, i < 0 ? 0 : i + by))];
    setSelected(next.resourceName);
  }

  // The one shown is kept in view in the list (once it's there).
  useEffect(() => {
    const p = (list ?? []).find((x) => x.resourceName === selected);
    if (p) document.getElementById(rowId(p))?.scrollIntoView({ block: "nearest" });
  }, [selected, list, othersShown]);

  const newContact = () => setEditing({ resourceName: "" });
  const edit = (p: Person) => setEditing(p.other ? { ...p, resourceName: "" } : p);

  async function remove(p: Person) {
    const ok = await confirmDialog({
      title: `Delete ${personName(p)}?`,
      description: "They're deleted from your Google contacts. Your mail with them stays.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok) return;
    try {
      await PeopleService.DeleteContact(p.resourceName);
      // The next one down takes their place.
      const i = shown.findIndex((x) => x.resourceName === p.resourceName);
      setSelected((shown[i + 1] ?? shown[i - 1])?.resourceName ?? null);
      toast(`Deleted ${personName(p)}`);
    } catch (e) {
      notifyError(e);
    }
  }

  useShortcuts(
    {
      c: newContact,
      j: () => move(1),
      k: () => move(-1),
      e: () => {
        if (person) edit(person);
      },
      "/": () => searchRef.current?.focus(),
      "ctrl+,": () => appActions.openSettings(),
    },
    active && !editing,
  );

  const offline = !!error && OFFLINE.test(error);

  return (
    <div className="flex h-full overflow-hidden bg-background text-foreground">
      <aside className="flex w-80 shrink-0 flex-col border-r border-sidebar-border bg-sidebar">
        <div className="space-y-2 border-b p-3">
          <Button className="w-full" onClick={newContact}>
            <Plus /> New contact
          </Button>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              type="search"
              aria-label="Search people"
              aria-controls="people-list"
              placeholder="Search people"
              className="pl-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  move(e.key === "ArrowDown" ? 1 : -1);
                } else if (e.key === "Escape" && query) {
                  e.preventDefault();
                  setQuery("");
                }
              }}
            />
          </div>
        </div>
        <div id="people-list" className="min-h-0 flex-1 overflow-y-auto px-3 py-2" aria-label="People">
          {list === null ? (
            <p className="flex items-center gap-2 p-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Loading your contacts…
            </p>
          ) : (
            <>
              {mine.length === 0 && (
                <p className="p-2 text-sm text-muted-foreground">
                  {words.length ? "None of your contacts match." : "You have no contacts yet."}
                </p>
              )}
              <PeopleList list={mine} selected={selected} onPick={setSelected} letters={words.length === 0} />
              {others.length > 0 && (
                <section className="mt-3" aria-label="People you've emailed">
                  <button
                    type="button"
                    aria-expanded={othersShown}
                    disabled={words.length > 0}
                    onClick={() => setShowOthers((s) => !s)}
                    className="flex w-full items-center gap-1 rounded px-1 py-1 text-xs font-medium text-muted-foreground hover:text-foreground disabled:hover:text-muted-foreground"
                  >
                    <ChevronRight className={cn("size-3.5 transition-transform", othersShown && "rotate-90")} />
                    <span className="flex-1 text-left">People you've emailed</span>
                    <span className="font-normal">{others.length}</span>
                  </button>
                  {othersShown && <PeopleList list={others} selected={selected} onPick={setSelected} letters={false} />}
                </section>
              )}
            </>
          )}
        </div>
        <div className="mx-3 border-t border-sidebar-border py-2">
          <AccountMenu />
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="app-toolbar flex h-12 shrink-0 items-center gap-1">
          <h1 className="app-heading min-w-0 truncate">People</h1>
          {list && (
            <span className="ml-1 text-sm text-muted-foreground">
              {words.length ? `${shown.length} found` : `${mine.length} contact${mine.length === 1 ? "" : "s"}`}
            </span>
          )}
          {refreshing && <Loader2 className="ml-1 size-4 shrink-0 animate-spin text-muted-foreground" aria-label="Loading" />}
          {offline && !refreshing && (
            <Tip label="Google Contacts can't be reached. These are the contacts saved on this computer.">
              <span className="ml-2 flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
                <CloudOff className="size-3.5" /> Offline
              </span>
            </Tip>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <IconButton label="Refresh" onClick={() => void refresh()} disabled={refreshing}>
              <RefreshCw />
            </IconButton>
          </div>
        </header>
        {error && !offline && <ErrorBox text={error} onRetry={() => void refresh()} className="m-2" />}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {person ? (
            <PersonDetail key={person.resourceName} person={person} onEdit={() => edit(person)} onDelete={() => void remove(person)} />
          ) : (
            list && (
              <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
                {words.length
                  ? shown.length ? "Pick a search result to see their details." : "No people match this search."
                  : list.length ? "Pick someone to see their details." : "Add your first contact with New contact."}
              </div>
            )
          )}
        </div>
      </main>

      <ContactEditor
        draft={editing}
        onClose={() => setEditing(null)}
        onSaved={(p) => {
          setEditing(null);
          setQuery("");
          setSelected(p.resourceName);
          toast(editing?.resourceName ? `Saved ${personName(p)}` : `Added ${personName(p)} to your contacts`);
        }}
      />
    </div>
  );
}

const rowId = (p: Person) => `person-${p.resourceName.replace(/[^\w-]/g, "_")}`;

/** People as rows, under their first letters. */
function PeopleList({
  list,
  selected,
  onPick,
  letters,
}: {
  list: Person[];
  selected: string | null;
  onPick: (resourceName: string) => void;
  letters: boolean;
}) {
  let last = "";
  return (
    <ul className="space-y-px">
      {list.map((p) => {
        const letter = personLetter(p);
        const heading = letters && letter !== last;
        last = letter;
        const on = p.resourceName === selected;
        const title = personName(p);
        const sub = [p.emails?.[0]?.value, p.company, p.phones?.[0]?.value].find((v) => v && v !== title);
        return (
          <li key={p.resourceName} style={{ contentVisibility: "auto", containIntrinsicSize: "auto 44px" }}>
            {heading && <div className="px-2 pt-2 pb-1 text-xs font-semibold text-muted-foreground">{letter}</div>}
            <ItemButton
              id={rowId(p)}
              aria-current={on ? "true" : undefined}
              onClick={() => onPick(p.resourceName)}
              className={cn(
                "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-sidebar-accent",
                on && "app-nav-active",
              )}
            >
              <SenderAvatar size="sm" name={title} email={p.emails?.[0]?.value ?? ""} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{title}</span>
                {sub && <span className="block truncate text-xs text-muted-foreground">{sub}</span>}
              </span>
            </ItemButton>
          </li>
        );
      })}
    </ul>
  );
}

function copy(text: string, what: string) {
  navigator.clipboard.writeText(text).then(
    () => toast(`Copied the ${what}`),
    () => toast.error(`Couldn't copy the ${what}`),
  );
}

/** Everything about one person, and what you have to do with them. */
function PersonDetail({ person: p, onEdit, onDelete }: { person: Person; onEdit: () => void; onDelete: () => void }) {
  const name = personName(p);
  const first = p.emails?.[0]?.value ?? "";
  const role = [p.jobTitle, p.company].filter(Boolean).join(" · ");
  const write = (email: string) => appActions.writeTo({ name: p.name, email });
  const several = useAccounts().length > 1;
  return (
    <div className="max-w-2xl space-y-5 px-4 py-5 sm:px-6">
      <div className="flex items-center gap-4">
        <SenderAvatar size="lg" name={name} email={first} className="size-16 text-xl" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-xl font-semibold">{name}</h2>
          {role && <p className="truncate text-sm text-muted-foreground">{role}</p>}
          {p.other && <p className="text-xs text-muted-foreground">You've emailed them. They aren't in your contacts.</p>}
          {several && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <AccountDot account={p.account} className="size-2" />
              {p.other ? "Emailed from" : "In the contacts of"} {accountLabel(p.account)}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {first && (
          <Button size="sm" onClick={() => write(first)}>
            <Mail /> Write
          </Button>
        )}
        {p.other ? (
          <Button size="sm" variant="outline" onClick={onEdit}>
            <UserPlus /> Add to contacts
          </Button>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={onEdit}>
              <Pencil /> Edit
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton size="icon-sm" label="Contact actions" className="text-muted-foreground">
                  <MoreHorizontal />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-36">
                <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                  <Trash2 /> Delete contact
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </div>

      <dl className="space-y-3">
        {p.emails?.map((e) => (
          <DetailRow key={`e:${e.value}`} icon={Mail} label={typeLabel(e.type) || "Email"}>
            <button type="button" className="truncate text-primary hover:underline" onClick={() => write(e.value)}>
              {e.value}
            </button>
            <CopyButton text={e.value} what="address" />
          </DetailRow>
        ))}
        {p.phones?.map((ph) => (
          <DetailRow key={`p:${ph.value}`} icon={Phone} label={typeLabel(ph.type) || "Phone"}>
            <span className="truncate select-text">{ph.value}</span>
            <CopyButton text={ph.value} what="number" />
          </DetailRow>
        ))}
        {p.addresses?.map((a) => (
          <DetailRow key={`a:${a.value}`} icon={MapPin} label={typeLabel(a.type) || "Address"}>
            <span className="whitespace-pre-line select-text">{a.value}</span>
            <CopyButton text={a.value} what="address" />
          </DetailRow>
        ))}
        {p.websites?.map((w) => (
          <DetailRow key={`w:${w.value}`} icon={Globe} label={typeLabel(w.type) || "Website"}>
            {/^https?:\/\//i.test(w.value) ? (
              <button type="button" className="truncate text-primary hover:underline" onClick={() => Browser.OpenURL(w.value)}>
                {w.value}
              </button>
            ) : (
              <span className="truncate">{w.value}</span>
            )}
          </DetailRow>
        ))}
        {p.birthday && (
          <DetailRow icon={Cake} label="Birthday">
            <span>{formatBirthday(p.birthday)}</span>
          </DetailRow>
        )}
        {p.notes && (
          <DetailRow icon={StickyNote} label="Notes">
            <span className="whitespace-pre-line select-text">{p.notes}</span>
          </DetailRow>
        )}
      </dl>

      <Activity emails={(p.emails ?? []).map((e) => e.value)} />
    </div>
  );
}

function DetailRow({ icon: Icon, label, children }: { icon: typeof Mail; label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 text-sm">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <dt className="w-20 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="group flex min-w-0 flex-1 items-center gap-1">{children}</dd>
    </div>
  );
}

function CopyButton({ text, what }: { text: string; what: string }) {
  return (
    <IconButton
      label={`Copy ${what}`}
      size="icon-xs"
      className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      onClick={() => copy(text, what)}
    >
      <Copy />
    </IconButton>
  );
}

/** Recent mail and coming events with someone. */
function Activity({ emails }: { emails: string[] }) {
  const { calendar } = usePrefs();
  const use24h = useUse24h(calendar);
  const [data, setData] = useState<PersonActivity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = emails.join(",");
  useEffect(() => {
    if (emails.length === 0) return;
    let live = true;
    setData(null);
    setError(null);
    PeopleService.Activity(emails)
      .then((a) => live && setData(a))
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [key, calendar]);

  if (emails.length === 0) return null;
  if (error) return <ErrorBox text={error} />;
  if (!data) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Looking for your mail with them…
      </p>
    );
  }
  const events = data.events ?? [];
  const messages = data.messages ?? [];
  return (
    <>
      {calendar && events.length > 0 && (
        <section aria-label="Coming events" className="space-y-1">
          <h3 className="text-sm font-semibold">Coming events</h3>
          {events.map((e) => (
            <EventRow key={`${e.calendarId}:${e.id}`} event={e} use24h={use24h} />
          ))}
        </section>
      )}
      <section aria-label="Recent mail" className="space-y-1">
        <h3 className="text-sm font-semibold">Recent mail</h3>
        {messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">No mail with them on this computer.</p>
        ) : (
          messages.map((m) => (
            <ItemButton
              key={m.id}
              onClick={() => appActions.openMessage(m.id)}
              className="flex w-full items-baseline gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
            >
              <span className="w-32 shrink-0 truncate font-medium">{m.fromName || m.fromEmail}</span>
              <span className="min-w-0 flex-1 truncate">
                {m.subject || "(no subject)"}
                <span className="text-muted-foreground"> — {m.snippet}</span>
              </span>
              <Tip label={formatFullDate(m.date)}>
                <span className="shrink-0 text-xs text-muted-foreground">{formatMailDate(m.date)}</span>
              </Tip>
            </ItemButton>
          ))
        )}
      </section>
    </>
  );
}

function EventRow({ event: e, use24h }: { event: CalEvent; use24h: boolean }) {
  const { start } = eventTimes(e);
  const day = start.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  return (
    <ItemButton
      onClick={() => openCalendarEvent({ calendarId: e.calendarId, eventId: e.id, start: e.start })}
      className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
    >
      <CalendarDays className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{titleOf(e)}</span>
      <span className="shrink-0 text-xs text-muted-foreground">
        {day}
        {!e.allDay && `, ${fmtTime(start, use24h)}`}
      </span>
    </ItemButton>
  );
}
