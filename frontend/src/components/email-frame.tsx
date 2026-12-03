import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import { Browser } from "@wailsio/runtime";
import { cn } from "@/lib/utils";
import { trackerOf } from "@/lib/trackers";

/**
 * Renders untrusted email HTML safely:
 *  1. DOMPurify strips scripts, event handlers, forms, iframes, etc.
 *  2. The result is shown in a sandboxed iframe WITHOUT allow-scripts, so even
 *     anything DOMPurify missed cannot execute.
 *  3. A Content-Security-Policy inside the frame blocks all network loads
 *     (tracking pixels, remote CSS/fonts) unless remote images are allowed.
 *     Images that look like tracking pixels are removed even then.
 *  4. Link clicks are intercepted and opened in the system browser. Where a
 *     link really goes is shown in a tooltip while it's hovered or focused.
 *
 * allow-same-origin is set (without allow-scripts) only so the parent can
 * measure the content height and intercept clicks.
 */

const REMOTE_URL = /^(https?:)?\/\//i;

export function sanitize(html: string, allowRemote: boolean) {
  let remoteCount = 0;
  const trackers = new Set<string>();

  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node instanceof Element) {
      if (node.tagName === "IMG") {
        const src = node.getAttribute("src") ?? "";
        const tracker = REMOTE_URL.test(src.trim())
          ? trackerOf(src, node.getAttribute("width"), node.getAttribute("height"), node.getAttribute("style"))
          : null;
        if (tracker) {
          trackers.add(tracker);
          node.removeAttribute("src");
          node.removeAttribute("srcset");
          return;
        }
      }
      // Count (and, when blocked, neutralize) remote images.
      for (const attr of ["src", "background", "srcset"]) {
        const v = node.getAttribute(attr);
        if (v && REMOTE_URL.test(v.trim())) {
          remoteCount++;
          if (!allowRemote) node.removeAttribute(attr);
        }
      }
      const style = node.getAttribute("style");
      if (style && /url\(\s*['"]?(https?:)?\/\//i.test(style)) {
        remoteCount++;
      }
      if (node.tagName === "A") {
        node.setAttribute("rel", "noopener noreferrer");
      }
    }
  });

  try {
    const clean = DOMPurify.sanitize(html, {
      WHOLE_DOCUMENT: true,
      FORBID_TAGS: ["form", "input", "button", "textarea", "select", "iframe", "object", "embed", "base", "meta", "link"],
      FORBID_ATTR: ["ping"],
    });
    // Remote url(...) references inside <style> blocks (blocked by the CSP).
    const styleBlocks = clean.match(/<style[\s\S]*?<\/style>/gi) ?? [];
    for (const block of styleBlocks) {
      remoteCount += (block.match(/url\(\s*['"]?(https?:)?\/\//gi) ?? []).length;
    }
    return { clean, remoteCount, trackers: [...trackers].sort() };
  } finally {
    DOMPurify.removeHook("afterSanitizeAttributes");
  }
}

// The frame itself is inverted in dark mode; pictures are turned back.
const DARK_STYLE =
  `<style>img,video,svg,[background],[style*="url("]{filter:invert(1) hue-rotate(180deg)!important}` +
  `[background] img,[style*="url("] img,svg svg{filter:none!important}</style>`;

/**
 * The quoted message at the end of a reply, with its "… wrote:" line. Quotes
 * with text after them (answers in between) and forwarded messages are left.
 */
function trailingQuote(d: Document): HTMLElement[] {
  const found = [...d.body.querySelectorAll<HTMLElement>(".gmail_quote, .yahoo_quoted, blockquote")];
  const outer = found.filter((el) => !found.some((o) => o !== el && o.contains(el)));
  const quote = outer[outer.length - 1];
  if (!quote || /forwarded message/i.test((quote.textContent ?? "").slice(0, 200))) return [];
  const intro = quote.previousElementSibling as HTMLElement | null;
  const attributed = !!intro && /wrote:\s*$/.test(intro.textContent ?? "") && !intro.querySelector("blockquote");
  // A plain blockquote may be part of what they wrote.
  if (quote.matches("blockquote:not([type=cite]):not(.gmail_quote)") && !attributed) return [];
  const start = attributed ? intro : quote;
  const range = d.createRange();
  range.selectNodeContents(d.body);
  range.setStartAfter(quote);
  if (range.toString().trim() !== "") return [];
  range.selectNodeContents(d.body);
  range.setEndBefore(start);
  if (range.toString().trim() === "") return []; // nothing else to read
  return attributed ? [intro, quote] : [quote];
}

export function buildDocument(clean: string, allowRemote: boolean, dark: boolean) {
  const imgSrc = allowRemote ? "data: https: http:" : "data:";
  const csp =
    `default-src 'none'; script-src 'none'; img-src ${imgSrc}; ` +
    `style-src 'unsafe-inline'${allowRemote ? " https:" : ""}; font-src data:${allowRemote ? " https:" : ""}; media-src data:`;
  // DOMPurify with WHOLE_DOCUMENT returns <html>…</html>; inject our head bits first.
  const head =
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style>html{padding:0}body{padding:16px}html,body{margin:0;background:#fff;color:#1f1f1f;` +
    `font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}` +
    `img{max-width:100%;height:auto}table{max-width:100%}` +
    // Wide emails scroll sideways; match the app's slim scrollbars.
    `::-webkit-scrollbar{width:12px;height:12px}::-webkit-scrollbar-track{background:transparent}` +
    `::-webkit-scrollbar-thumb{background:rgba(0,0,0,.2);border:3px solid transparent;border-radius:9999px;background-clip:content-box}` +
    `::-webkit-scrollbar-thumb:hover{background-color:rgba(0,0,0,.35)}</style>` +
    (dark ? DARK_STYLE : "");
  return `<!doctype html><html><head>${head}</head>${clean.replace(/^<html[^>]*>|<\/html>$/gi, "")}</html>`;
}

export function EmailFrame({ html, allowRemote, dark, hideQuote, onHasQuote, onRemoteCount, onTrackers, onMailto, onOpenLink }: {
  html: string;
  allowRemote: boolean;
  /** Show the email inverted, for the dark theme. */
  dark: boolean;
  /** Leave out the quoted message at the end. */
  hideQuote?: boolean;
  onHasQuote?: (has: boolean) => void;
  onRemoteCount?: (n: number) => void;
  /** The tracking services whose pixels were removed. */
  onTrackers?: (names: string[]) => void;
  /** A mailto: link was clicked. */
  onMailto: (href: string) => void;
  /** A web link was clicked; opens it in the browser when not given. */
  onOpenLink?: (href: string) => void;
}) {
  const mailto = useRef(onMailto);
  mailto.current = onMailto;
  const openLink = useRef(onOpenLink);
  openLink.current = onOpenLink;
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(200);
  const [link, setLink] = useState<{ href: string; rect: LinkRect } | null>(null);

  const { doc, remoteCount, trackers } = useMemo(() => {
    const { clean, remoteCount, trackers } = sanitize(html, allowRemote);
    return { doc: buildDocument(clean, allowRemote, dark), remoteCount, trackers };
  }, [html, allowRemote, dark]);

  const quote = useRef<HTMLElement[]>([]);
  const hide = useRef(hideQuote);
  hide.current = hideQuote;
  const showQuote = () =>
    quote.current.forEach((el) => {
      if (hide.current) el.style.setProperty("display", "none", "important");
      else el.style.removeProperty("display");
    });
  useEffect(showQuote, [hideQuote]);

  useEffect(() => onRemoteCount?.(remoteCount), [remoteCount, onRemoteCount]);
  const trackerKey = trackers.join("|");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => onTrackers?.(trackers), [trackerKey, onTrackers]);

  useEffect(() => {
    const iframe = ref.current;
    if (!iframe) return;
    let observer: ResizeObserver | undefined;
    // The link tooltip: the link it's for, and the pause before showing it.
    let current: Element | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hideLink = () => {
      current = null;
      clearTimeout(timer);
      setLink(null);
    };

    const onLoad = () => {
      const d = iframe.contentDocument;
      if (!d) return;
      // Emails sized to the viewport would grow with the frame forever.
      for (const el of [d.documentElement, d.body]) {
        el.style.setProperty("height", "auto", "important");
        el.style.setProperty("min-height", "0", "important");
      }
      quote.current = trailingQuote(d);
      onHasQuote?.(quote.current.length > 0);
      showQuote();
      // Measure the content, not scrollHeight (which never drops below the
      // frame's own height), so the frame also shrinks when the pane widens.
      const measure = () => {
        const root = d.documentElement;
        const content = Math.max(root.getBoundingClientRect().height, d.body.scrollHeight);
        const scrollbar = root.scrollWidth > root.clientWidth ? 12 : 0;
        const border = iframe.offsetHeight - iframe.clientHeight;
        setHeight(Math.max(Math.ceil(content) + scrollbar + border, 80));
      };
      measure();
      observer = new ResizeObserver(measure);
      observer.observe(d.body);

      // Keystrokes inside the frame never reach the app window; re-dispatch
      // them on the iframe element so keyboard shortcuts keep working.
      d.addEventListener("keydown", (e) => {
        const copy = new KeyboardEvent("keydown", {
          key: e.key,
          code: e.code,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          repeat: e.repeat,
          bubbles: true,
          cancelable: true,
        });
        if (!iframe.dispatchEvent(copy)) e.preventDefault();
      });

      // Show where a link goes in a tooltip by the line of the link that's
      // hovered (or the first, when focused with the keyboard).
      const showLink = (e: Event) => {
        const a = (e.target as Element | null)?.closest?.("a[href]") ?? null;
        const href = a?.getAttribute("href")?.trim() ?? "";
        if (!a || !/^(https?|mailto):/i.test(href)) return hideLink();
        if (a === current) return;
        current = a;
        clearTimeout(timer);
        const rects = [...a.getClientRects()];
        const { clientX: x, clientY: y } = e as MouseEvent;
        const line =
          (e.type === "mouseover" && rects.find((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) ||
          rects[0];
        if (!line) return;
        const f = iframe.getBoundingClientRect();
        const dx = f.left + iframe.clientLeft;
        const dy = f.top + iframe.clientTop;
        const rect = { left: line.left + dx, right: line.right + dx, top: line.top + dy, bottom: line.bottom + dy };
        // A short pause, like other tooltips, so sweeping across links is calm.
        timer = setTimeout(() => setLink({ href, rect }), e.type === "focusin" ? 0 : 250);
      };
      d.addEventListener("mouseover", showLink);
      d.addEventListener("focusin", showLink);
      d.addEventListener("focusout", hideLink);
      d.documentElement.addEventListener("mouseleave", hideLink);
      d.addEventListener("scroll", hideLink, true);

      d.addEventListener("click", (e) => {
        const a = (e.target as Element | null)?.closest?.("a[href]");
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute("href") ?? "";
        if (/^mailto:/i.test(href)) mailto.current(href);
        else if (/^https?:/i.test(href)) (openLink.current ?? Browser.OpenURL)(href);
      });
    };

    iframe.addEventListener("load", onLoad);
    // The app's own scrolling moves the email away from the pointer.
    window.addEventListener("scroll", hideLink, true);
    return () => {
      iframe.removeEventListener("load", onLoad);
      window.removeEventListener("scroll", hideLink, true);
      observer?.disconnect();
      hideLink();
    };
  }, [doc]);

  return (
    <>
    <iframe
      ref={ref}
      aria-label="Email content" // not title, which the browser shows on hover
      sandbox="allow-same-origin"
      srcDoc={doc}
      style={{ height }}
      className={cn("w-full rounded-lg border bg-white", dark && "invert-[.9] hue-rotate-180")}
    />
    {link && createPortal(<LinkTip key={link.href + link.rect.top + link.rect.left} {...link} />, document.body)}
    </>
  );
}

/** Splits a link for display: the site in bold, the rest muted. */
export function linkParts(href: string): { before: string; host: string; after: string } {
  if (/^mailto:/i.test(href)) {
    const address = decodeURIComponent(href.slice(7).split("?")[0] || "");
    return { before: "Email ", host: address || "(no address)", after: "" };
  }
  try {
    const u = new URL(href);
    // URL gives the real (punycode) host, so look-alike letters show as xn--…
    const start = href.toLowerCase().indexOf(u.host.toLowerCase());
    const after = start >= 0 ? href.slice(start + u.host.length) : u.pathname + u.search + u.hash;
    return { before: `${u.protocol}//${u.username ? `${u.username}@` : ""}`, host: u.host, after: after === "/" ? "" : after };
  } catch {
    return { before: "", host: "", after: href };
  }
}

type LinkRect = { left: number; right: number; top: number; bottom: number };

const GAP = 6; // between the link and the tooltip
const MARGIN = 8; // from the window's edges

/** The tooltip with a link's address: below the link, or above it when
 * there's no room, kept inside the window. */
function LinkTip({ href, rect }: { href: string; rect: LinkRect }) {
  const { before, host, after } = linkParts(href);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // offset sizes ignore the zoom-in animation's scaling.
    const { offsetWidth: width, offsetHeight: height } = el;
    let top = rect.bottom + GAP;
    if (top + height > window.innerHeight - MARGIN) top = Math.max(rect.top - GAP - height, MARGIN);
    const left = Math.min(Math.max(rect.left, MARGIN), window.innerWidth - width - MARGIN);
    setPos({ left: Math.max(left, MARGIN), top });
  }, [rect]);
  return (
    <div
      ref={ref}
      role="tooltip"
      style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, visibility: pos ? "visible" : "hidden" }}
      className="pointer-events-none fixed z-50 w-max max-w-[min(28rem,calc(100vw-1rem))] rounded-md border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md animate-in fade-in-0 zoom-in-95"
    >
      <span className="line-clamp-3 break-all">
        <span className="opacity-70">{before}</span>
        <span className="font-semibold">{host}</span>
        <span className="opacity-70">{after}</span>
      </span>
    </div>
  );
}
