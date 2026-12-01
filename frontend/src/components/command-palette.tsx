import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { SearchIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export type Command = {
  id: string;
  group: string;
  label: string;
  keywords?: string;
  keys?: string;
  icon?: ReactNode;
  run: () => void;
};

/** Ctrl+K: find any action by typing part of its name. */
export function CommandPalette({ open, onOpenChange, commands }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  commands: Command[];
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();

  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  const found = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const score = (c: Command) => {
      const label = c.label.toLowerCase();
      const all = `${label} ${c.group.toLowerCase()} ${c.keywords?.toLowerCase() ?? ""}`;
      if (!words.every((w) => all.includes(w))) return -1;
      return words.reduce((n, w) => n + (label.startsWith(w) ? 3 : label.includes(` ${w}`) ? 2 : label.includes(w) ? 1 : 0), 0);
    };
    if (words.length === 0) return commands;
    return commands
      .map((c) => ({ c, s: score(c) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.c);
  }, [commands, query]);

  const at = Math.min(active, found.length - 1);

  function run(c: Command | undefined) {
    if (!c) return;
    onOpenChange(false);
    // After the dialog has let go of focus, so commands can move it.
    setTimeout(c.run, 0);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[12vh] flex max-h-[70vh] translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">Type to find an action, then press Enter.</DialogDescription>
        <div className="flex items-center gap-2 border-b px-3">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || found.length === 0) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setActive((at + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(found[at]);
              }
            }}
            placeholder="Type a command or a label…"
            className="h-11 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            role="combobox"
            aria-label="Find a command"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={found.length ? `${listId}-${at}` : undefined}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <ul id={listId} role="listbox" aria-label="Commands" className="min-h-0 flex-1 overflow-y-auto p-1">
          {found.length === 0 && <li className="p-4 text-center text-sm text-muted-foreground">No matching command.</li>}
          {found.map((c, i) => (
            <li
              key={c.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === at}
              ref={(el) => {
                if (el && i === at) el.scrollIntoView({ block: "nearest" });
              }}
              onMouseMove={() => i !== at && setActive(i)}
              onClick={() => run(c)}
              className={cn(
                "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm [&_svg]:size-4 [&_svg]:shrink-0",
                i === at && "bg-accent text-accent-foreground",
              )}
            >
              {c.icon}
              <span className="min-w-0 flex-1 truncate">{c.label}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{c.group}</span>
              {c.keys && (
                <kbd className="shrink-0 rounded border bg-muted px-1.5 py-0.5 font-mono text-[11px]">{c.keys}</kbd>
              )}
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
