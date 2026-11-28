import { useEffect, useState } from "react";
import { System, Window } from "@wailsio/runtime";
import { useTheme } from "next-themes";
import { Check, Copy, Minus, Monitor, Moon, Square, Sun, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";

// Pixels the pointer must travel with the button held before a press on the
// title bar becomes a window drag. Below that it's a click, so double-clicks
// reach us instead of being swallowed by Windows' move loop.
const DRAG_THRESHOLD = 4;

const THEMES = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
] as const;

/**
 * The app's own title bar (the window is frameless). Drag it to move the
 * window; double-click to maximise or restore.
 */
export function TitleBar() {
  const [maximised, setMaximised] = useState(false);

  useEffect(() => {
    const check = () => {
      Window.IsMaximised()
        .then(setMaximised)
        .catch(() => {});
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  async function toggleMaximise() {
    try {
      await Window.ToggleMaximise();
    } catch {
      /* not running inside the app window */
    }
  }

  function onMouseDown(e: React.MouseEvent) {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault(); // no text selection while dragging
    if (e.detail >= 2) {
      toggleMaximise();
      return;
    }
    const startX = e.clientX;
    const startY = e.clientY;
    const onMove = (ev: MouseEvent) => {
      if (!(ev.buttons & 1)) return stop();
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) >= DRAG_THRESHOLD) {
        stop();
        System.invoke("wails:drag"); // hand over to Windows' native window move
      }
    };
    const stop = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", stop);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", stop);
  }

  return (
    <header
      className="flex h-9 shrink-0 select-none items-center border-b bg-sidebar text-sidebar-foreground"
      onMouseDown={onMouseDown}
    >
      <div className="flex items-center gap-2 pl-3">
        <Logo className="size-4" />
        <span className="text-xs font-medium">Uvro Mail</span>
      </div>

      <div className="ml-auto flex h-full items-center">
        <ThemeMenu />
        <WindowButton label="Minimize" onClick={() => Window.Minimise().catch(() => {})}>
          <Minus className="size-4" />
        </WindowButton>
        <WindowButton label={maximised ? "Restore" : "Maximize"} onClick={toggleMaximise}>
          {maximised ? <Copy className="size-3.5 -scale-x-100" /> : <Square className="size-3.5" />}
        </WindowButton>
        <WindowButton label="Close" danger onClick={() => Window.Close().catch(() => {})}>
          <X className="size-4" />
        </WindowButton>
      </div>
    </header>
  );
}

function WindowButton({ label, danger, onClick, children }: {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      tabIndex={-1}
      onClick={onClick}
      className={cn(
        "flex h-full w-11 items-center justify-center text-sidebar-foreground/80 transition-colors",
        danger ? "hover:bg-[#c42b1c] hover:text-white" : "hover:bg-sidebar-accent hover:text-sidebar-foreground",
      )}
    >
      {children}
    </button>
  );
}

function ThemeMenu() {
  const { theme = "system", setTheme } = useTheme();
  const current = THEMES.find((t) => t.value === theme) ?? THEMES[2];
  const Icon = current.icon;
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Theme: ${current.label}`}
              className="mr-1 flex size-7 items-center justify-center rounded-md text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
            >
              <Icon className="size-4" />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Theme: {current.label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {THEMES.map(({ value, label, icon: ItemIcon }) => (
          <DropdownMenuItem key={value} onSelect={() => setTheme(value)}>
            <ItemIcon /> {label}
            {theme === value && <Check className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
