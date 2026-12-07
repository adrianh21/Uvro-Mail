import { useEffect, useId, useMemo, useRef, useState, type Ref } from "react";
import { Copy, Pencil, X } from "lucide-react";
import { toast } from "sonner";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Input } from "@/components/ui/input";
import { Listbox, ListboxOption } from "@/components/ui/listbox";
import { Chip } from "@/components/chip";
import { Tip } from "@/components/tip";
import { cn } from "@/lib/utils";
import { notifyError } from "@/lib/notify";
import { formatAddress, formatAddresses, isEmail, parseAddresses, unique } from "@/lib/addresses";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Contact } from "../../bindings/uvromail/internal/mail/models";

const SUGGEST_DELAY_MS = 120;

/**
 * Address field: finished addresses become chips, the rest is free text with
 * suggestions. `value` (the chips) is a plain address list; `text` is whatever
 * hasn't become an address yet.
 */
export function RecipientInput({ label, value, text, onValue, onText, exclude, inputRef, placeholder }: {
  label: string;
  /** Shown while there are no addresses (the "To" field has its own). */
  placeholder?: string;
  value: string;
  text: string;
  onValue: (value: string) => void;
  onText: (text: string) => void;
  /** Addresses already used in the other fields: not suggested again. */
  exclude: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const chips = useMemo(() => parseAddresses(value).contacts, [value]);
  const [suggestions, setSuggestions] = useState<Contact[]>([]);
  const [active, setActive] = useState(-1);
  const [touched, setTouched] = useState(false); // left the field with unfinished text
  const listId = useId();
  const ownRef = useRef<HTMLInputElement | null>(null);
  const seq = useRef(0);
  const focused = useRef(false);
  const open = suggestions.length > 0;

  function close() {
    seq.current++; // drop any lookup still running
    setSuggestions([]);
    setActive(-1);
  }

  useEffect(() => {
    const q = text.trim();
    const n = ++seq.current;
    if (!q) {
      setSuggestions([]);
      setActive(-1);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const found = (await MailService.SearchContacts(q)) ?? [];
        if (n !== seq.current || !focused.current) return;
        const used = new Set(
          [...parseAddresses(exclude).contacts, ...parseAddresses(value).contacts].map((c) => c.email.toLowerCase()),
        );
        const fresh = found.filter((c) => !used.has(c.email.toLowerCase()));
        setSuggestions(fresh);
        // Enter takes the first suggestion, unless you've typed a whole address.
        setActive(fresh.length > 0 && !isEmail(q) ? 0 : -1);
      } catch {
        /* suggestions are optional */
      }
    }, SUGGEST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, value, exclude]);

  function add(list: Contact[], rest = "") {
    if (list.length > 0) onValue(formatAddresses(unique([...chips, ...list])));
    onText(rest);
    setTouched(false);
    close();
  }

  /** Turns finished addresses in the text into chips. */
  function commit(source = text) {
    const { contacts, rest } = parseAddresses(source);
    if (contacts.length > 0) add(contacts, rest);
    return contacts.length > 0;
  }

  function remove(index: number) {
    onValue(formatAddresses(chips.filter((_, i) => i !== index)));
    ownRef.current?.focus();
  }

  /** Turns a chip back into text, to fix a typo in it. */
  function edit(index: number) {
    const address = formatAddress(chips[index]);
    onValue(formatAddresses(chips.filter((_, i) => i !== index)));
    onText(text.trim() ? `${address}, ${text}` : address);
    setTimeout(() => {
      const el = ownRef.current;
      el?.focus();
      el?.setSelectionRange(address.length, address.length);
    });
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp":
        if (!open) return;
        e.preventDefault();
        setActive((a) => {
          const n = suggestions.length;
          return e.key === "ArrowDown" ? (a + 1) % n : (a <= 0 ? n : a) - 1;
        });
        return;
      case "Enter":
        e.preventDefault();
        if (open && active >= 0) add([suggestions[active]]);
        else if (!commit() && text.trim()) setTouched(true);
        return;
      case "Tab":
        if (e.shiftKey) return;
        if (open && active >= 0) {
          e.preventDefault();
          add([suggestions[active]]);
        }
        return; // otherwise leaving the field commits
      case ",":
      case ";":
      case " ":
        // Finishes a complete address; otherwise it's part of a name.
        if (commit()) e.preventDefault();
        return;
      case "Escape":
        if (open) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
        return;
      case "Backspace":
        if (text === "" && chips.length > 0) {
          e.preventDefault();
          remove(chips.length - 1);
        }
    }
  }

  const invalid = touched && text.trim() !== "";
  return (
    <div className="relative min-w-0 flex-1">
      <div
        className={cn(
          "flex max-h-28 min-h-8 w-full flex-wrap items-center gap-1 overflow-y-auto rounded-lg border border-input px-1.5 py-1 transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30",
          invalid && "border-destructive",
        )}
        onMouseDown={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          ownRef.current?.focus();
        }}
      >
        {chips.map((c, i) => (
          <ContextMenu key={c.email}>
            <ContextMenuTrigger asChild>
              <Chip
                name={c.name || c.email}
                onRemove={() => remove(i)}
                removeTabIndex={-1}
                className="bg-primary/10 data-[state=open]:bg-primary/20 dark:bg-primary/20 dark:data-[state=open]:bg-primary/30"
              >
                <Tip label={formatAddress(c)}>
                  <span className="truncate">{c.name || c.email}</span>
                </Tip>
              </Chip>
            </ContextMenuTrigger>
            <ContextMenuContent className="w-48" onCloseAutoFocus={(e) => e.preventDefault()}>
              <ContextMenuItem
                onSelect={() =>
                  navigator.clipboard.writeText(c.email).then(() => toast("Copied address"), (e) => notifyError(e))
                }
              >
                <Copy /> Copy address
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => edit(i)}>
                <Pencil /> Edit
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => remove(i)}>
                <X /> Remove
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        ))}
        <Input
          variant="plain"
          ref={(el) => {
            ownRef.current = el;
            if (typeof inputRef === "function") inputRef(el);
            else if (inputRef) inputRef.current = el;
          }}
          value={text}
          onChange={(e) => {
            setTouched(false);
            onText(e.target.value);
          }}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData("text");
            if (!/[,;\n@]/.test(pasted)) return;
            if (commit(text + pasted)) e.preventDefault();
          }}
          onFocus={() => (focused.current = true)}
          onBlur={() => {
            focused.current = false;
            commit();
            setTouched(parseAddresses(text).rest !== "");
            close();
          }}
          placeholder={chips.length === 0 ? (placeholder ?? (label === "To" ? "Name or email address" : undefined)) : undefined}
          className="min-w-32 flex-1 px-1"
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${listId}-error` : undefined}
        />
      </div>
      {invalid && (
        <p id={`${listId}-error`} className="pt-1 text-xs text-destructive">
          “{text.trim()}” isn't a complete email address.
        </p>
      )}
      {open && (
        <Listbox
          id={listId}
          aria-label={`${label} suggestions`}
          data-recipient-suggestions
          className="absolute top-full left-0 z-50 mt-1 max-h-72 w-full max-w-md rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10"
        >
          {suggestions.map((c, i) => (
            <ListboxOption
              key={c.email}
              id={`${listId}-${i}`}
              active={i === active}
              onActivate={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()} // keep focus in the field
              onClick={() => {
                add([c]);
                ownRef.current?.focus();
              }}
            >
              {/* The address is always shown: names are chosen by the sender. */}
              {c.name && <div className="truncate font-medium">{c.name}</div>}
              <div className={cn("truncate", c.name && "text-xs text-muted-foreground")}>{c.email}</div>
            </ListboxOption>
          ))}
        </Listbox>
      )}
    </div>
  );
}
