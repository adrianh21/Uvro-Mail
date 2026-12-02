import { Badge } from "@/components/ui/badge";
import { Tip } from "@/components/tip";
import { cn } from "@/lib/utils";
import type { Label } from "../../bindings/uvromail/internal/mail/models";

const colors = (label: Label, text = "var(--muted-foreground)") => ({
  background: label.background || "var(--muted)",
  color: label.textColor || text,
});

/** A Gmail label by name, in its own colors. */
export function LabelBadge({ label, short, className }: {
  label: Label;
  /** Only the last part of a nested name; the tooltip has the rest. */
  short?: boolean;
  className?: string;
}) {
  return (
    <Tip label={short && label.name}>
      <Badge className={cn("h-auto rounded border-0 px-1.5 py-0.5 font-normal", className)} style={colors(label)}>
        <span className="truncate">{short ? label.name.slice(label.name.lastIndexOf("/") + 1) : label.name}</span>
      </Badge>
    </Tip>
  );
}

export function LabelDot({ label }: { label: Label }) {
  return (
    <span
      className="size-2.5 shrink-0 rounded-full border border-foreground/20"
      style={{ background: label.background || "transparent" }}
      aria-hidden="true"
    />
  );
}

/** Stands in for a label's name while the sidebar is collapsed. */
export function LabelInitial({ label }: { label: Label }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-5 items-center justify-center rounded border border-foreground/10 text-[11px] font-medium"
      style={colors(label, "var(--foreground)")}
    >
      {label.name.slice(0, 1).toUpperCase()}
    </span>
  );
}
