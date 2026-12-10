import { accountColor } from "@/lib/accounts";
import { cn } from "@/lib/utils";

/** The color that marks an account's mail: a square, so it isn't taken for the unread dot. */
export function AccountDot({ account, className }: { account: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("size-2.5 shrink-0 rounded-[3px]", className)}
      style={{ background: accountColor(account) }}
    />
  );
}
