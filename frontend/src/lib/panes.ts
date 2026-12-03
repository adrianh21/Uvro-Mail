import { useEffect, useState, type RefObject } from "react";

const STORAGE_KEY = "uvro-panes";

export const RAIL_WIDTH = 56;
export const SIDEBAR = { min: 180, max: 320, initial: 208 };
export const LIST = { min: 300, max: 640, initial: 360 };
const READER_MIN = 400;

type Saved = { sidebar: number; list: number; collapsed: boolean };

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
    collapsed: saved.collapsed === true,
  };
}

/**
 * Pane sizes, remembered between launches. The list gives way to keep the
 * reading pane usable; when there isn't room for both, `single` is true and
 * only one of them is shown.
 */
export function usePanes(ref: RefObject<HTMLElement | null>) {
  const [saved, setSaved] = useState(load);
  const [total, setTotal] = useState(() => window.innerWidth);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setTotal(el.clientWidth);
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
  const single = room < LIST.min + READER_MIN;
  const listMax = clamp(room - READER_MIN, LIST.min, LIST.max);

  return {
    collapsed: saved.collapsed,
    single,
    sidebarWidth,
    /** The sidebar's width when expanded. */
    expandedWidth: saved.sidebar,
    listWidth: Math.min(saved.list, listMax),
    listMax,
    toggleSidebar: () => setSaved((s) => ({ ...s, collapsed: !s.collapsed })),
    setSidebar: (w: number) => setSaved((s) => ({ ...s, sidebar: clamp(w, SIDEBAR.min, SIDEBAR.max) })),
    setList: (w: number) => setSaved((s) => ({ ...s, list: clamp(w, LIST.min, listMax) })),
  };
}
