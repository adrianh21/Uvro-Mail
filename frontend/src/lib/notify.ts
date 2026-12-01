import { toast } from "sonner";
import { errorMessage } from "@/lib/format";

/** Error toast, with a Retry button when the action can simply run again. */
export function notifyError(e: unknown, retry?: () => void) {
  toast.error(errorMessage(e), {
    duration: 10_000,
    action: retry ? { label: "Retry", onClick: retry } : undefined,
  });
}
