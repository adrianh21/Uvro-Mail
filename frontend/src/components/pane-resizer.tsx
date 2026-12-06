import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

const KEY_STEP = 16;

/**
 * Draggable edge between two panes. Arrow keys resize; double-click resets.
 * `horizontal` is the edge between a pane and the one below it.
 */
export function PaneResizer({ label, value, min, max, initial, onChange, horizontal }: {
  label: string;
  horizontal?: boolean;
  value: number;
  min: number;
  max: number;
  initial: number;
  onChange: (width: number) => void;
}) {
  const start = useRef<{ at: number; value: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  function stop() {
    start.current = null;
    setDragging(false);
  }

  return (
    <div
      role="separator"
      aria-orientation={horizontal ? "horizontal" : "vertical"}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={cn(
        // Zero layout size: an 8px grab area straddling the border between panes.
        "relative z-20 shrink-0 touch-none outline-none after:absolute after:transition-colors",
        horizontal
          ? "-my-1 h-2 cursor-row-resize after:inset-x-0 after:top-1/2 after:h-0.5 after:-translate-y-1/2"
          : "-mx-1 w-2 cursor-col-resize after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2",
        "hover:after:bg-primary/50 focus-visible:after:bg-primary",
        dragging && "after:bg-primary",
      )}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        // Captured, so the email iframe can't swallow the drag.
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { at: horizontal ? e.clientY : e.clientX, value };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (start.current) onChange(start.current.value + (horizontal ? e.clientY : e.clientX) - start.current.at);
      }}
      onPointerUp={stop}
      onLostPointerCapture={stop}
      onDoubleClick={() => onChange(initial)}
      onKeyDown={(e) => {
        const [less, more] = horizontal ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
        const step = e.key === less ? -KEY_STEP : e.key === more ? KEY_STEP : 0;
        if (!step) return;
        e.preventDefault();
        onChange(value + step);
      }}
    />
  );
}
