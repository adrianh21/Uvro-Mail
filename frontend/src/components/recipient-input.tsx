import { useEffect, useId, useMemo, useRef, useState, type Ref } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatAddress, formatAddresses, isEmail, parseAddresses, unique } from "@/lib/addresses";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Contact } from "../../bindings/uvromail/internal/mail/models";

const SUGGEST_DELAY_MS = 120;

/**
 * Address field: finished addresses become chips, the rest is free text with
 * suggestions. `value` (the chips) is a plain address list; `text` is whatever
 * hasn't become an address yet.
 */
export function RecipientInput({ label, value, text, onValue, onText, exclude, inputRef }: {
  label: string;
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
          <span
            key={c.email}
            title={formatAddress(c)}
            className="flex max-w-full items-center gap-1 rounded-md bg-primary/10 py-0.5 pr-0.5 pl-2 text-sm dark:bg-primary/20"
          >
            <span className="truncate">{c.name || c.email}</span>
            <button
              type="button"
              tabIndex={-1}
              className="rounded p-0.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
              aria-label={`Remove ${c.name || c.email}`}
              onClick={() => remove(i)}
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
        <input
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
          placeholder={chips.length === 0 && label === "To" ? "Name or email address" : undefined}
          className="min-w-32 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground"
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
        <ul
          id={listId}
          role="listbox"
          aria-label={`${label} suggestions`}
          data-recipient-suggestions
          className="absolute top-full left-0 z-50 mt-1 max-h-72 w-full max-w-md overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10"
        >
          {suggestions.map((c, i) => (
            <li
              key={c.email}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              ref={(el) => {
                if (el && i === active) el.scrollIntoView({ block: "nearest" });
              }}
              className={cn("cursor-default rounded-md px-2 py-1 text-sm", i === active && "bg-accent text-accent-foreground")}
              onMouseDown={(e) => e.preventDefault()} // keep focus in the field
              onMouseMove={() => i !== active && setActive(i)}
              onClick={() => {
                add([c]);
                ownRef.current?.focus();
              }}
            >
              {/* The address is always shown: names are chosen by the sender. */}
              {c.name && <div className="truncate font-medium">{c.name}</div>}
              <div className={cn("truncate", c.name && "text-xs text-muted-foreground")}>{c.email}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
