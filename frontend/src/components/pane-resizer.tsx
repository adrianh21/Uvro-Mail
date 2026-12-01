import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

const KEY_STEP = 16;

/** Draggable edge between two panes. Arrow keys resize; double-click resets. */
export function PaneResizer({ label, value, min, max, initial, onChange }: {
  label: string;
  value: number;
  min: number;
  max: number;
  initial: number;
  onChange: (width: number) => void;
}) {
  const start = useRef<{ x: number; value: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  function stop() {
    start.current = null;
    setDragging(false);
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      className={cn(
        // Zero layout width: an 8px grab area straddling the border between panes.
        "relative z-20 -mx-1 w-2 shrink-0 cursor-col-resize touch-none outline-none",
        "after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:transition-colors",
        "hover:after:bg-primary/50 focus-visible:after:bg-primary",
        dragging && "after:bg-primary",
      )}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        // Captured, so the email iframe can't swallow the drag.
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, value };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (start.current) onChange(start.current.value + e.clientX - start.current.x);
      }}
      onPointerUp={stop}
      onLostPointerCapture={stop}
      onDoubleClick={() => onChange(initial)}
      onKeyDown={(e) => {
        const step = e.key === "ArrowLeft" ? -KEY_STEP : e.key === "ArrowRight" ? KEY_STEP : 0;
        if (!step) return;
        e.preventDefault();
        onChange(value + step);
      }}
    />
  );
}
