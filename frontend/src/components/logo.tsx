import { cn } from "@/lib/utils";

/** Uvro Mail app mark (from assets/brand/svg/uvro-small.svg — thicker stroke reads better small). */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={cn("size-8 shrink-0", className)} aria-hidden="true">
      <rect width="64" height="64" rx="14" fill="#6B4EFF" />
      <path
        d="M47 18L32 30L17 18V31A15 15 0 0 0 47 31Z"
        transform="translate(32 32) scale(1.16) translate(-32 -32)"
        fill="none"
        stroke="#fff"
        strokeWidth="8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
