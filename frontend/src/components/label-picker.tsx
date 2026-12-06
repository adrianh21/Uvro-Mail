import { Check } from "lucide-react";
import { LabelDot } from "@/components/mail-label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Label } from "../../bindings/uvromail/internal/mail/models";

/** "1 message", "4 messages". */
function howMany(count: number) {
  return count === 1 ? "1 message" : count + " messages";
}

/**
 * Applies labels to the messages a shortcut was pressed on. Opened by L
 * (toggles each label) and by V (applies one and leaves the inbox).
 */
export function LabelPicker({ open, mode, labels, count, isApplied, onToggle, onMove, onClose }: {
  open: boolean;
  mode: "label" | "move";
  labels: Label[];
  /** How many messages it acts on. */
  count: number;
  /** Whether every message it acts on already has this label. */
  isApplied: (labelId: string) => boolean;
  onToggle: (labelId: string, on: boolean) => void;
  onMove: (labelId: string) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{mode === "label" ? "Label" : "Move to"}</DialogTitle>
          <DialogDescription>
            {mode === "label"
              ? howMany(count)
              : "Takes the mail out of the inbox and puts it under the label."}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-80 space-y-0.5 overflow-y-auto">
          {labels.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">No labels yet. Make one from the sidebar first.</p>
          )}
          {labels.map((l) => {
            const on = isApplied(l.id);
            return (
              <button
                key={l.id}
                type="button"
                aria-pressed={mode === "label" ? on : undefined}
                onClick={() => (mode === "label" ? onToggle(l.id, !on) : onMove(l.id))}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
              >
                <LabelDot label={l} />
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                {mode === "label" && on && <Check className="size-4 shrink-0" aria-hidden />}
              </button>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
