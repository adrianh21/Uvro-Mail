import * as React from "react"
import { cn } from "cn"
import { Toggle as TogglePrimitive } from "radix-ui"

/** A small on/off pill. */
function Toggle({ className, ...props }: React.ComponentProps<typeof TogglePrimitive.Root>) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(
        "rounded-full border px-2 py-0.5 text-xs text-muted-foreground transition-colors outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-pressed:border-primary aria-pressed:bg-primary/12 aria-pressed:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export { Toggle }
