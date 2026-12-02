import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A removable item, such as a recipient or an attachment. */
export function Chip({ name, onRemove, removeTabIndex, className, children, ...props }: {
  name: string;
  onRemove: () => void;
  removeTabIndex?: number;
} & React.ComponentProps<"span">) {
  return (
    <span className={cn("flex max-w-full items-center gap-1 rounded-md py-0.5 pr-0.5 pl-2 text-sm", className)} {...props}>
      {children}
      <Button
        type="button"
        variant="ghost"
        size="icon-2xs"
        tabIndex={removeTabIndex}
        className="text-muted-foreground"
        aria-label={`Remove ${name}`}
        onClick={onRemove}
      >
        <X />
      </Button>
    </span>
  );
}
