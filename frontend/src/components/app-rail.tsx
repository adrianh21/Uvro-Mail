import { Tip } from "@/components/tip";
import { APP_MODULES, setAppModule, useAppModule } from "@/lib/app-module";
import { MODULE_BRANDS } from "@/lib/module-branding";
import { cn } from "@/lib/utils";

/** The narrow bar on the far left that switches between Mail, Calendar and People. */
export function AppRail() {
  const current = useAppModule();
  return (
    <nav aria-label="Apps" className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-sidebar-border bg-rail py-2">
      {APP_MODULES.map((id) => {
        const { label, shortcut, icon } = MODULE_BRANDS[id];
        const on = current === id;
        return (
          <Tip key={id} label={`${label} (${shortcut})`} side="right">
            <button
              type="button"
              aria-label={label}
              aria-current={on ? "page" : undefined}
              onClick={() => setAppModule(id)}
              className={cn(
                "relative flex size-9 items-center justify-center rounded-lg transition-colors outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring",
                on && "bg-primary/12",
              )}
            >
              {on && <span aria-hidden className="absolute top-2 bottom-2 -left-1.5 w-0.75 rounded-full bg-primary" />}
              <img src={icon} alt="" draggable={false} className="size-5" />
            </button>
          </Tip>
        );
      })}
    </nav>
  );
}
