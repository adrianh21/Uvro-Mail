import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type Side = React.ComponentProps<typeof TooltipContent>["side"];

/** Shows a tooltip for its child. Use this instead of the title attribute. */
export function Tip({ label, side, className, children }: {
  /** Nothing is shown when empty. */
  label: React.ReactNode;
  side?: Side;
  className?: string;
  children: React.ReactElement;
}) {
  if (!label) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} className={className}>
        <span className="min-w-0 wrap-anywhere">{label}</span>
      </TooltipContent>
    </Tooltip>
  );
}

/** An icon-only button with a tooltip. */
export function IconButton({ label, tip = label, side, variant = "ghost", size = "icon-sm", ...props }: {
  /** Read by screen readers, and the tooltip unless `tip` is given. */
  label: string;
  tip?: React.ReactNode;
  side?: Side;
} & Omit<React.ComponentProps<typeof Button>, "aria-label" | "title">) {
  return (
    <Tip label={tip} side={side}>
      <Button type="button" variant={variant} size={size} aria-label={label} {...props} />
    </Tip>
  );
}
