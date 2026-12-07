import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "@/components/tip";
import { addMonths, sameDay, viewRange } from "@/lib/calendar";
import { cn } from "@/lib/utils";

/** A small month to jump to a day; the days shown on the right are marked. */
export function MiniMonth({ anchor, weekStart, shown, onPick }: {
  anchor: Date;
  weekStart: number;
  /** The days the main view shows. */
  shown: Date[];
  onPick: (d: Date) => void;
}) {
  const [month, setMonth] = useState(() => new Date(anchor.getFullYear(), anchor.getMonth(), 1));
  // Follow the main view when it moves to another month.
  useEffect(() => {
    setMonth(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
  }, [anchor]);

  const { days } = viewRange("month", month, weekStart);
  const today = new Date();
  const first = shown[0];
  const last = shown[shown.length - 1];

  return (
    <div className="select-none">
      <div className="mb-1 flex items-center">
        <span className="flex-1 pl-1 text-sm font-medium">
          {month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}
        </span>
        <IconButton label="Previous month" size="icon" className="size-7" onClick={() => setMonth(addMonths(month, -1))}>
          <ChevronLeft />
        </IconButton>
        <IconButton label="Next month" size="icon" className="size-7" onClick={() => setMonth(addMonths(month, 1))}>
          <ChevronRight />
        </IconButton>
      </div>
      <div className="grid grid-cols-7 text-center text-[11px]">
        {days.slice(0, 7).map((d) => (
          <span key={d.getTime()} className="py-1 text-muted-foreground">
            {d.toLocaleDateString(undefined, { weekday: "narrow" })}
          </span>
        ))}
        {days.map((d) => {
          const inView = d >= first && d <= last;
          const isToday = sameDay(d, today);
          return (
            <button
              key={d.getTime()}
              type="button"
              onClick={() => onPick(d)}
              aria-label={d.toLocaleDateString(undefined, { dateStyle: "full" })}
              aria-current={isToday ? "date" : undefined}
              className={cn(
                "mx-auto flex size-7 items-center justify-center rounded-full tabular-nums hover:bg-sidebar-accent",
                d.getMonth() !== month.getMonth() && "text-muted-foreground/70",
                inView && "bg-primary/15 text-foreground",
                isToday && "bg-primary font-medium text-primary-foreground hover:bg-primary/90",
              )}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}
