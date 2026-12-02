import * as React from "react"
import { cn } from "cn"

/**
 * A clickable block of content, such as a list row or a card. For ordinary
 * buttons use Button.
 */
function ItemButton({ className, type = "button", ...props }: React.ComponentProps<"button">) {
  return (
    <button
      data-slot="item-button"
      type={type}
      className={cn(
        "text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:opacity-60",
        className
      )}
      {...props}
    />
  )
}

export { ItemButton }
