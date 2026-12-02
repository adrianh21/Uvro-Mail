import * as React from "react"
import { cn } from "cn"

/**
 * Options picked from a text field: the field keeps focus and points at the
 * active option with aria-activedescendant.
 */
function Listbox({ className, ...props }: React.ComponentProps<"ul">) {
  return <ul data-slot="listbox" role="listbox" className={cn("overflow-y-auto p-1", className)} {...props} />
}

function ListboxOption({
  className,
  active,
  onActivate,
  ...props
}: React.ComponentProps<"li"> & { active: boolean; onActivate: () => void }) {
  const ref = React.useRef<HTMLLIElement>(null)
  React.useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest" })
  })
  return (
    <li
      ref={ref}
      data-slot="listbox-option"
      role="option"
      aria-selected={active}
      onMouseMove={() => !active && onActivate()}
      className={cn("cursor-default rounded-md px-2 py-1 text-sm", active && "bg-accent text-accent-foreground", className)}
      {...props}
    />
  )
}

export { Listbox, ListboxOption }
