import { useEffect, useState } from "react";
import { System, Window } from "@wailsio/runtime";
import { useTheme } from "next-themes";
import { Copy, Minus, Monitor, Moon, Square, Sun, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/tip";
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
    // A drag-resize fires these by the dozen: one call once it settles is
    // enough, and never two at once.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let again = false;
    const check = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        setMaximised(await Window.IsMaximised());
      } catch {
        /* not running inside the app window */
      } finally {
        busy = false;
        if (again) {
          again = false;
          void check();
        }
      }
    };
    const onResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void check(), 120);
    };
    void check();
    window.addEventListener("resize", onResize);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", onResize);
    };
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
    const stop = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      document.documentElement.removeEventListener("mouseleave", stop);
      clearTimeout(guard);
    };
    const onMove = (ev: MouseEvent) => {
      if (!(ev.buttons & 1)) return stop();
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) >= DRAG_THRESHOLD) {
        stop();
        System.invoke("wails:drag"); // hand over to Windows' native window move
      }
    };
    // A release we never hear about (outside the window, or over a native
    // menu) would leave these listening for the rest of the session.
    const guard = setTimeout(stop, 4000);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    document.documentElement.addEventListener("mouseleave", stop);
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
    <IconButton
      label={label}
      side="bottom"
      tabIndex={-1}
      onClick={onClick}
      className={cn(
        "h-full w-11 rounded-none border-0 text-sidebar-foreground/80",
        danger
          ? "hover:bg-[#c42b1c] hover:text-white dark:hover:bg-[#c42b1c]"
          : "hover:bg-sidebar-accent hover:text-sidebar-foreground dark:hover:bg-sidebar-accent",
      )}
    >
      {children}
    </IconButton>
  );
}

function ThemeMenu() {
  const { theme = "system", setTheme } = useTheme();
  const current = THEMES.find((t) => t.value === theme) ?? THEMES[2];
  const Icon = current.icon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label={`Theme: ${current.label}`}
          side="bottom"
          className="mr-1 text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-foreground dark:hover:bg-sidebar-accent"
        >
          <Icon />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
          {THEMES.map(({ value, label, icon: ItemIcon }) => (
            <DropdownMenuRadioItem key={value} value={value}>
              <ItemIcon /> {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
