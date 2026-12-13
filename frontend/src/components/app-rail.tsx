import { CalendarDays, Mail, Users } from "lucide-react";
import { Tip } from "@/components/tip";
import { type AppModule, setAppModule, useAppModule } from "@/lib/app-module";
import { cn } from "@/lib/utils";

const MODULES: { id: AppModule; label: string; keys: string; icon: typeof Mail }[] = [
  { id: "mail", label: "Mail", keys: "Ctrl+1", icon: Mail },
  { id: "calendar", label: "Calendar", keys: "Ctrl+2", icon: CalendarDays },
  { id: "people", label: "People", keys: "Ctrl+3", icon: Users },
];

/** The narrow bar on the far left that switches between Mail, Calendar and People. */
export function AppRail() {
  const current = useAppModule();
  return (
    <nav aria-label="Apps" className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-sidebar-border bg-sidebar-accent/40 py-2">
      {MODULES.map(({ id, label, keys, icon: Icon }) => {
        const on = current === id;
        return (
          <Tip key={id} label={`${label} (${keys})`} side="right">
            <button
              type="button"
              aria-label={label}
              aria-current={on ? "page" : undefined}
              onClick={() => setAppModule(id)}
              className={cn(
                "relative flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                on && "bg-primary/12 text-primary",
              )}
            >
              {on && <span aria-hidden className="absolute top-2 bottom-2 -left-1.5 w-0.75 rounded-full bg-primary" />}
              <Icon className="size-5" />
            </button>
          </Tip>
        );
      })}
    </nav>
  );
}
