import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** An error shown in place, with an optional Retry. */
export function ErrorBox({ text, onRetry, className }: { text: string; onRetry?: () => void; className?: string }) {
  return (
    <div
      role="alert"
      className={cn("flex items-center gap-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive", className)}
    >
      <span className="min-w-0 flex-1 wrap-anywhere">{text}</span>
      {onRetry && (
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}
