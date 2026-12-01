import * as React from "react"
import { cn } from "cn"

function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn("shrink-0 rounded border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground", className)}
      {...props}
    />
  )
}

export { Kbd }
