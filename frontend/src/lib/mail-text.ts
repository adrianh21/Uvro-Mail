import type { Label } from "../../bindings/uvromail/internal/mail/models";
import { formatAddresses, parseAddresses } from "@/lib/addresses";

const escapeHTML = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text as editor HTML, keeping line breaks. */
export function plainToHTML(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHTML(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** Adds the signature below your own text, above anything quoted. */
export function withSignature(html: string, signature: string) {
  const text = signature.trim();
  if (!text) return html;
  const block = `<p></p><p>-- <br>${escapeHTML(text.replace(/\r\n?/g, "\n")).replace(/\n/g, "<br>")}</p>`;
  const quote = /<p>[^<]*<\/p><blockquote>|<p>-{10} Forwarded message/.exec(html);
  if (!quote) return (html || "<p></p>") + block;
  return (html.slice(0, quote.index) || "<p></p>") + block + html.slice(quote.index);
}

/** Reads a mailto: link. Only addresses, subject and body are used. */
export function parseMailto(href: string) {
  const [address, query = ""] = href.replace(/^mailto:/i, "").split(/\?(.*)/s);
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const fields: Record<string, string[]> = { to: [decode(address)] };
  for (const part of query.split("&")) {
    const [k, v = ""] = part.split(/=(.*)/s);
    (fields[decode(k).toLowerCase()] ??= []).push(decode(v));
  }
  const addresses = (k: string) => formatAddresses(parseAddresses((fields[k] ?? []).join(", ")).contacts);
  const body = (fields.body ?? []).join("\n");
  return {
    to: addresses("to"),
    cc: addresses("cc"),
    bcc: addresses("bcc"),
    subject: (fields.subject?.[0] ?? "").replace(/[\r\n]+/g, " "),
    html: body ? plainToHTML(body) : "",
    text: body,
  };
}

/** Heading for a message's date in the list. */
export function dateGroup(ms: number, now = new Date()): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const d = new Date(ms);
  const days = Math.round((day(now).getTime() - day(d).getTime()) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return "Last 7 days";
  if (days < 30) return "Last 30 days";
  return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

const OPERATOR =
  /(^|\s|\()-?\{?(from|to|cc|bcc|subject|label|has|is|in|before|after|older|newer|older_than|newer_than|filename|larger|smaller|size|category|deliveredto|list|rfc822msgid):\S/i;

/** Whether a query needs Gmail's own search (operators, quotes, OR). */
export const hasOperators = (q: string) => OPERATOR.test(q) || /"[^"]+"/.test(q) || /\sOR\s/.test(q);

/** The plain words of a query, for highlighting. */
export function searchTerms(q: string): string[] {
  return q
    .replace(/\S+:(?:"[^"]*"|\S+)/g, " ")
    .split(/[^\p{L}\p{N}@._-]+/u)
    .filter((w) => w.length > 1 && w !== "OR" && w !== "AND");
}

/** Splits text into pieces, marking those that match a term at a word start. */
export function splitMatches(text: string, terms: string[]): { text: string; hit: boolean }[] {
  if (terms.length === 0 || !text) return [{ text, hit: false }];
  const alt = terms
    .slice()
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alt})`, "giu");
  const out: { text: string; hit: boolean }[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at), hit: false });
  return out;
}

export type LabelNode = { path: string; name: string; depth: number; label?: Label; hasChildren: boolean };

/** User labels as a flat, indented tree ("Work/Clients" sits under "Work"). */
export function labelTree(labels: Label[], collapsed: string[]): LabelNode[] {
  const byPath = new Map<string, Label | undefined>();
  for (const l of labels) {
    const parts = l.name.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join("/");
      if (!byPath.has(parent)) byPath.set(parent, undefined);
    }
    byPath.set(l.name, l);
  }
  const paths = [...byPath.keys()].sort((a, b) => {
    const x = a.split("/");
    const y = b.split("/");
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
      const c = x[i].localeCompare(y[i]) || (x[i] < y[i] ? -1 : x[i] > y[i] ? 1 : 0);
      if (c) return c;
    }
    return x.length - y.length;
  });
  const folded = new Set(collapsed);
  return paths
    .filter((p) => {
      const parts = p.split("/");
      return !parts.some((_, i) => i > 0 && folded.has(parts.slice(0, i).join("/")));
    })
    .map((path) => ({
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
      depth: path.split("/").length - 1,
      label: byPath.get(path),
      hasChildren: paths.some((p) => p.startsWith(path + "/")),
    }));
}
