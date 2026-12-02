import { useEffect, useState } from "react";
import { Events } from "@wailsio/runtime";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { AISecurity, SecurityReport } from "../../bindings/uvromail/internal/mail/models";

// One check per message per session: the banner and Message details share it.
const reports = new Map<string, Promise<SecurityReport>>();

function load(id: string) {
  let p = reports.get(id);
  if (!p) {
    p = MailService.CheckSecurity(id);
    // A failure (say, offline) is tried again next time.
    p.catch(() => reports.delete(id));
    reports.set(id, p);
  }
  return p;
}

/** The local security checks for a message, once enabled. */
export function useSecurityReport(id: string, enabled: boolean) {
  const [report, setReport] = useState<SecurityReport | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setError(null);
    load(id).then(
      (r) => !cancelled && setReport(r),
      (e) => !cancelled && setError(e),
    );
    return () => {
      cancelled = true;
    };
  }, [id, enabled]);
  return { report, error };
}

/** Claude's saved verdict on a message, if it has one. It never asks
 * Claude, but picks up a verdict from an automatic check that finishes later. */
export function useCachedSecurityAI(id: string, enabled: boolean) {
  const [ai, setAI] = useState<AISecurity | null>(null);
  useEffect(() => {
    setAI(null);
    if (!enabled) return;
    let cancelled = false;
    const load = () => MailService.CachedSecurityAI(id).then((r) => !cancelled && setAI(r), () => {});
    load();
    const off = Events.On("mail:changed", load);
    return () => {
      cancelled = true;
      off();
    };
  }, [id, enabled]);
  return ai;
}

/** Whether a report should put a banner over the message. */
export const isAlarming = (r: SecurityReport | null) => r?.level === "warning" || r?.level === "danger";
