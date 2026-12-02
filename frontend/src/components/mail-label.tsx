import { Badge } from "@/components/ui/badge";
import { Tip } from "@/components/tip";
import { cn } from "@/lib/utils";
import type { Label } from "../../bindings/uvromail/internal/mail/models";

const colors = (label: Label, text = "var(--muted-foreground)") => ({
  background: label.background || "var(--muted)",
  color: label.textColor || text,
});

/**
 * Label colors to choose from. Gmail only accepts colors from its own
 * palette, so these pairs are taken from it.
 */
export const LABEL_COLORS = [
  { name: "Red", background: "#fb4c2f", text: "#ffffff" },
  { name: "Orange", background: "#ffad47", text: "#ffffff" },
  { name: "Yellow", background: "#fad165", text: "#000000" },
  { name: "Green", background: "#16a766", text: "#ffffff" },
  { name: "Teal", background: "#43d692", text: "#ffffff" },
  { name: "Blue", background: "#4a86e8", text: "#ffffff" },
  { name: "Purple", background: "#a479e2", text: "#ffffff" },
  { name: "Pink", background: "#f691b3", text: "#ffffff" },
  { name: "Gray", background: "#666666", text: "#ffffff" },
  { name: "Light red", background: "#f6c5be", text: "#ac2b16" },
  { name: "Light orange", background: "#ffe6c7", text: "#cf8933" },
  { name: "Light yellow", background: "#fef1d1", text: "#aa8831" },
  { name: "Light green", background: "#b9e4d0", text: "#0b804b" },
  { name: "Light teal", background: "#c6f3de", text: "#2a9c68" },
  { name: "Light blue", background: "#c9daf8", text: "#285bac" },
  { name: "Light purple", background: "#e4d7f5", text: "#653e9b" },
  { name: "Light pink", background: "#fcdee8", text: "#b65775" },
  { name: "Light gray", background: "#efefef", text: "#434343" },
];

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
