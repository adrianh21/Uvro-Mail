import { useEffect, useState, type RefObject } from "react";

const STORAGE_KEY = "uvro-panes";

export const RAIL_WIDTH = 56;
export const SIDEBAR = { min: 180, max: 320, initial: 208 };
export const LIST = { min: 300, max: 640, initial: 360 };
/** The list's height when the reading pane is below it. */
export const LIST_HEIGHT = { min: 200, max: 900, initial: 400 };
const READER_MIN = 400;
const READER_PREFERRED = 620;
const READER_MIN_HEIGHT = 240;

/** Where the reading pane goes: beside the list, below it, or over it. */
export type ReadingPane = "right" | "below" | "off";

type Saved = { sidebar: number; list: number; listHeight: number; collapsed: boolean };

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

function load(): Saved {
  let saved: Partial<Saved> = {};
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") ?? {};
  } catch {
    /* unreadable: use the defaults */
  }
  const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  return {
    sidebar: clamp(num(saved.sidebar, SIDEBAR.initial), SIDEBAR.min, SIDEBAR.max),
    list: clamp(num(saved.list, LIST.initial), LIST.min, LIST.max),
    listHeight: clamp(num(saved.listHeight, LIST_HEIGHT.initial), LIST_HEIGHT.min, LIST_HEIGHT.max),
    collapsed: saved.collapsed === true,
  };
}

/**
 * Pane sizes, remembered between launches. The list gives way to keep the
 * reading pane usable; when there isn't room for both (or the reading pane is
 * turned off), `single` is true and only one of them is shown.
 */
export function usePanes(ref: RefObject<HTMLElement | null>, position: ReadingPane = "right") {
  const [saved, setSaved] = useState(load);
  const [total, setTotal] = useState(() => window.innerWidth);
  const [height, setHeight] = useState(() => window.innerHeight);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      setTotal(el.clientWidth);
      setHeight(el.clientHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      /* not remembered, still works */
    }
  }, [saved]);

  const sidebarWidth = saved.collapsed ? RAIL_WIDTH : saved.sidebar;
  const room = total - sidebarWidth;
  const below = position === "below";
  const single =
    position === "off" ||
    (below ? height < LIST_HEIGHT.min + READER_MIN_HEIGHT : room < LIST.min + READER_MIN);
  // Leave room for the reader before honoring the saved list width. At narrow
  // sizes, keep both panes visible down to their existing minimum widths.
  const listMax = clamp(room - READER_PREFERRED, LIST.min, LIST.max);
  const listHeightMax = clamp(height - READER_MIN_HEIGHT, LIST_HEIGHT.min, LIST_HEIGHT.max);

  return {
    collapsed: saved.collapsed,
    single,
    /** The reading pane is below the list (and both show). */
    below: below && !single,
    sidebarWidth,
    /** The sidebar's width when expanded. */
    expandedWidth: saved.sidebar,
    listWidth: Math.min(saved.list, listMax),
    listMax,
    listHeight: Math.min(saved.listHeight, listHeightMax),
    listHeightMax,
    setListHeight: (h: number) =>
      setSaved((s) => ({ ...s, listHeight: clamp(h, LIST_HEIGHT.min, listHeightMax) })),
    toggleSidebar: () => setSaved((s) => ({ ...s, collapsed: !s.collapsed })),
    setSidebar: (w: number) => setSaved((s) => ({ ...s, sidebar: clamp(w, SIDEBAR.min, SIDEBAR.max) })),
    setList: (w: number) => setSaved((s) => ({ ...s, list: clamp(w, LIST.min, listMax) })),
  };
}
