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

/** Claude's saved verdict on a message: undefined until loaded, null if
 * there's none. It never asks Claude, but picks up a verdict from a check
 * that finishes later (automatic, or from Message details). */
export function useCachedSecurityAI(id: string, enabled: boolean) {
  const [ai, setAI] = useState<AISecurity | null | undefined>(undefined);
  useEffect(() => {
    setAI(undefined);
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

// Messages Claude has been asked about automatically this session, so a
// failure (say, no API key) isn't retried every time the message opens.
const asked = new Set<string>();

/** Asks Claude about a message once per session; failures are ignored. */
export function askClaudeOnce(id: string): Promise<unknown> {
  if (asked.has(id)) return Promise.resolve();
  asked.add(id);
  return MailService.CheckSecurityAI(id, false).catch(() => {});
}

/** Whether Claude's verdict calls for a banner. */
export const isAIAlarming = (ai: AISecurity | null | undefined) =>
  ai?.verdict === "suspicious" || ai?.verdict === "dangerous";

/** Whether a report should put a banner over the message. */
export const isAlarming = (r: SecurityReport | null) => r?.level === "warning" || r?.level === "danger";
