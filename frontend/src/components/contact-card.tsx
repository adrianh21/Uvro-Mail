import { useState } from "react";
import { Copy, Mail, Phone, UserPlus, UserRound } from "lucide-react";
import { toast } from "sonner";
import { SenderAvatar } from "@/components/sender-avatar";
import { IconButton } from "@/components/tip";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { appActions, openPerson } from "@/lib/app-module";
import { personName, usePeople } from "@/lib/people";
import { usePrefs } from "@/lib/prefs";

/**
 * A sender's picture that opens their contact card: who they are in your
 * contacts (with People on), and buttons to write to them or save them.
 */
export function ContactCardAvatar({ name, email, className }: { name: string; email: string; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!email) return <SenderAvatar name={name} email={email} className={className} />;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Contact card for ${name || email}`}
          // Inside a message's header, which folds the message when clicked.
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          className="shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <SenderAvatar name={name} email={email} className={className} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0" onClick={(e) => e.stopPropagation()}>
        {open && <ContactCard name={name} email={email} onDone={() => setOpen(false)} />}
      </PopoverContent>
    </Popover>
  );
}

function ContactCard({ name, email, onDone }: { name: string; email: string; onDone: () => void }) {
  const { people } = usePrefs();
  const { byEmail } = usePeople();
  const p = byEmail.get(email.toLowerCase());
  const mine = p && !p.other ? p : null;
  // The name you gave them wins over the one they send with.
  const shown = mine ? personName(mine) : name || email;
  const role = mine ? [mine.jobTitle, mine.company].filter(Boolean).join(" · ") : "";
  const phone = mine?.phones?.[0];

  const copy = () =>
    navigator.clipboard.writeText(email).then(
      () => toast("Copied the address"),
      () => toast.error("Couldn't copy the address"),
    );

  return (
    <div className="space-y-3 p-4">
      <div className="flex items-center gap-3">
        <SenderAvatar size="lg" name={shown} email={email} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{shown}</p>
          <p className="truncate text-sm text-muted-foreground select-text">{email}</p>
          {role && <p className="truncate text-xs text-muted-foreground">{role}</p>}
        </div>
      </div>
      {phone && (
        <p className="flex items-center gap-2 text-sm">
          <Phone className="size-4 text-muted-foreground" aria-hidden />
          <span className="select-text">{phone.value}</span>
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          onClick={() => {
            onDone();
            appActions.writeTo({ name: mine?.name || name, email });
          }}
        >
          <Mail /> Write
        </Button>
        {people &&
          (mine ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onDone();
                openPerson({ resourceName: mine.resourceName });
              }}
            >
              <UserRound /> Open in People
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onDone();
                openPerson({ email, name, edit: true });
              }}
            >
              <UserPlus /> Add to contacts
            </Button>
          ))}
        <IconButton label="Copy address" variant="ghost" size="icon-sm" className="ml-auto" onClick={() => void copy()}>
          <Copy />
        </IconButton>
      </div>
    </div>
  );
}
