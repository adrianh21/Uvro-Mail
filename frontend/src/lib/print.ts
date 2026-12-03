import { buildDocument, sanitize } from "@/components/email-frame";
import type { MessageDetail } from "../../bindings/uvromail/internal/mail/models";

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * Prints one or more messages (Windows' print dialog also saves as PDF).
 * Messages are sanitized as for reading and printed from a frame that can't
 * run scripts; remote images load only if `allowRemote`.
 */
export function printMessages(subject: string, messages: MessageDetail[], allowRemote: boolean) {
  const parts = messages.map((m) => {
    const { clean } = sanitize(m.html, allowRemote);
    const body = clean.replace(/^[\s\S]*?<body[^>]*>|<\/body>[\s\S]*$/gi, "");
    const line = (k: string, v: string) => (v ? `<div><b>${k}:</b> ${esc(v)}</div>` : "");
    const from = m.fromName && m.fromName !== m.fromEmail ? `${m.fromName} <${m.fromEmail}>` : m.fromEmail;
    const attachments = (m.attachments ?? []).map((a) => a.filename || "attachment").join(", ");
    return (
      `<section class="uvro-msg"><div class="uvro-head">` +
      line("From", from) +
      line("Date", m.date ? new Date(m.date).toLocaleString() : "") +
      line("To", m.to) +
      line("Cc", m.cc) +
      line("Attachments", attachments) +
      `</div>${body}</section>`
    );
  });
  const head =
    `<style>@page{margin:16mm}body{padding:0!important}h1.uvro-subject{font-size:20px;margin:0 0 12px}` +
    `.uvro-head{font-size:12px;color:#444;border-bottom:1px solid #ccc;padding-bottom:8px;margin-bottom:12px}` +
    `.uvro-msg+.uvro-msg{border-top:2px solid #999;margin-top:24px;padding-top:12px;break-before:auto}</style>`;
  const html = `<html><head><title>${esc(subject || "(no subject)")}</title>${head}</head><body><h1 class="uvro-subject">${esc(subject || "(no subject)")}</h1>${parts.join("")}</body></html>`;
  const doc = buildDocument(html, allowRemote, false);

  const frame = document.createElement("iframe");
  // Same origin so the app can call print(); no allow-scripts, so nothing in
  // the email runs.
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  frame.srcdoc = doc;
  frame.onload = () => {
    const w = frame.contentWindow;
    if (!w) return frame.remove();
    w.addEventListener("afterprint", () => setTimeout(() => frame.remove(), 0));
    w.focus();
    w.print();
    // Some engines don't fire afterprint; never leave the frame behind.
    setTimeout(() => frame.remove(), 60_000);
  };
  document.body.appendChild(frame);
}
