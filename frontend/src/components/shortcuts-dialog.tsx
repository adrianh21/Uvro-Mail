import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SHORTCUT_HELP } from "@/lib/shortcuts";

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>
            Actions apply to the selected messages, or to the open message when nothing is selected.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 sm:grid-cols-3">
          {SHORTCUT_HELP.map(({ group, items }) => (
            <section key={group} className="space-y-2">
              <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{group}</h3>
              <dl className="space-y-1.5 text-sm">
                {items.map(([keys, description]) => (
                  <div key={keys} className="flex items-baseline justify-between gap-3">
                    <dt className="text-foreground/80">{description}</dt>
                    <dd className="shrink-0">
                      <Keys keys={keys} />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Renders "Shift + j / k" as key caps, keeping the separators as text. */
function Keys({ keys }: { keys: string }) {
  const parts = keys.split(/( \/ | \+ | then )/);
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      {parts.map((p, i) =>
        /^( \/ | \+ | then )$/.test(p) ? (
          <span key={i}>{p.trim()}</span>
        ) : (
          <kbd key={i} className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
            {p}
          </kbd>
        ),
      )}
    </span>
  );
}
