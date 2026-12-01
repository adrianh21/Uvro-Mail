import type { Contact } from "../../bindings/uvromail/internal/mail/models";

const EMAIL = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;

export const isEmail = (s: string) => EMAIL.test(s);

/** Splits on commas, semicolons and newlines outside quotes and <…>. */
function split(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let angle = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && quoted && i + 1 < text.length) {
      cur += c + text[++i];
      continue;
    }
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === "<") angle = true;
    else if (!quoted && c === ">") angle = false;
    if (c === "\n" || (!quoted && !angle && (c === "," || c === ";"))) {
      out.push(cur);
      cur = "";
      quoted = angle = false;
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Reads `Name <a@b.c>`, `"Last, First" <a@b.c>` or a bare address. */
export function parseAddress(text: string): Contact | null {
  const s = text.trim();
  if (isEmail(s)) return { name: "", email: s };
  const m = /^(.*?)\s*<\s*([^<>\s]+)\s*>$/s.exec(s);
  if (!m || !isEmail(m[2])) return null;
  let name = m[1].trim();
  if (/^".*"$/s.test(name)) name = name.slice(1, -1).replace(/\\(.)/g, "$1");
  return { name, email: m[2] };
}

/** Parses an address list; text that isn't an address comes back in `rest`. */
export function parseAddresses(text: string): { contacts: Contact[]; rest: string } {
  const contacts: Contact[] = [];
  const bad: string[] = [];
  for (const part of split(text)) {
    const c = parseAddress(part);
    if (c) contacts.push(c);
    else bad.push(part);
  }
  return { contacts: unique(contacts), rest: bad.join(", ") };
}

export function unique(list: Contact[]): Contact[] {
  const seen = new Set<string>();
  return list.filter((c) => {
    const key = c.email.toLowerCase();
    return seen.has(key) ? false : (seen.add(key), true);
  });
}

export function formatAddress({ name, email }: Contact): string {
  const clean = name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return clean ? `"${clean.replace(/[\\"]/g, "\\$&")}" <${email}>` : email;
}

export const formatAddresses = (list: Contact[]) => list.map(formatAddress).join(", ");
