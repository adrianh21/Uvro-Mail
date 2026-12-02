import { useEffect, useState } from "react";
import { Check, Copy, Download, Loader2, Lock, LockOpen, ShieldAlert, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorBox } from "@/components/error-box";
import { SectionHeading } from "@/components/section-heading";
import { AISecurityCheck, SecurityFindings } from "@/components/security";
import { useSecurityReport } from "@/lib/security";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/format";
import { notifyError } from "@/lib/notify";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { AuthCheck, Header, MessageInfo } from "../../bindings/uvromail/internal/mail/models";

/** Headers shown in the summary at the top, in this order. */
const SUMMARY: [name: string, label: string][] = [
  ["From", "From"],
  ["Reply-To", "Reply to"],
  ["To", "To"],
  ["Cc", "Cc"],
  ["Bcc", "Bcc"],
  ["Date", "Date"],
  ["Subject", "Subject"],
];

const AUTH_NAMES: Record<string, string> = { spf: "SPF", dkim: "DKIM", dmarc: "DMARC" };

function formatBytes(n: number) {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function first(headers: Header[], name: string) {
  return headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
}

/** The technical details of one message: Gmail's checks and every header. */
export function MessageDetailsDialog({ id, open, onOpenChange }: {
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [info, setInfo] = useState<MessageInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const { report: security, error: securityError } = useSecurityReport(id, open);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    const call = MailService.GetMessageInfo(id);
    call.then((i) => !cancelled && setInfo(i)).catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
      call.cancel?.();
    };
  }, [id, open, attempt]);

  const headers = info?.headers ?? [];

  function copyHeaders() {
    const text = headers.map((h) => `${h.name}: ${h.value}`).join("\n");
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      (e) => notifyError(e),
    );
  }

  async function saveOriginal() {
    setSaving(true);
    try {
      const path = await MailService.SaveOriginal(id);
      if (path) {
        toast("Saved the original message", {
          action: {
            label: "Show in folder",
            onClick: () => {
              MailService.ShowSavedFile(path).catch((e) => toast.error(errorMessage(e)));
            },
          },
        });
      }
    } catch (e) {
      notifyError(e, saveOriginal);
    } finally {
      setSaving(false);
    }
  }

  const messageId = first(headers, "Message-ID");
  const rows: [string, React.ReactNode][] = [];
  for (const [name, label] of SUMMARY) {
    const v = first(headers, name);
    if (v) rows.push([label, v]);
  }
  if (info?.mailedBy) rows.push(["Mailed by", info.mailedBy]);
  if (info?.signedBy?.length) rows.push(["Signed by", info.signedBy.join(", ")]);
  if (info?.encrypted != null) {
    rows.push([
      "Encryption",
      <span className="inline-flex items-center gap-1.5">
        {info.encrypted ? (
          <>
            <Lock className="size-3.5 text-muted-foreground" /> Standard encryption (TLS)
          </>
        ) : (
          <>
            <LockOpen className="size-3.5 text-destructive" /> Not encrypted on its way to Gmail
          </>
        )}
      </span>,
    ]);
  }
  if (info?.auth?.length) {
    rows.push([
      "Checks",
      <span className="flex flex-wrap gap-1">
        {info.auth.map((c, i) => (
          <AuthBadge key={i} check={c} />
        ))}
      </span>,
    ]);
  }
  if (messageId) rows.push(["Message ID", <span className="font-mono text-xs">{messageId}</span>]);
  if (info) rows.push(["Size", formatBytes(info.size)]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Message details</DialogTitle>
          <DialogDescription>Security checks, headers and what Gmail verified when the message arrived.</DialogDescription>
        </DialogHeader>
        {error ? (
          <ErrorBox text={error} onRetry={() => setAttempt((n) => n + 1)} />
        ) : !info ? (
          <div className="space-y-2">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-5 w-1/2" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : (
          <div className="-mx-4 min-h-0 flex-1 space-y-5 overflow-y-auto px-4 pb-1">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              {rows.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 wrap-anywhere select-text">{value}</dd>
                </div>
              ))}
            </dl>

            <section className="space-y-2">
              <SectionHeading>Security</SectionHeading>
              {security ? (
                <SecurityFindings report={security} />
              ) : securityError ? (
                <p className="text-sm text-muted-foreground">Couldn’t check this message: {errorMessage(securityError)}</p>
              ) : (
                <Skeleton className="h-16 w-full" />
              )}
              {security && !security.skipped && <AISecurityCheck id={id} />}
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <SectionHeading>All headers ({headers.length})</SectionHeading>
                <Button variant="ghost" size="sm" onClick={copyHeaders}>
                  {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              <div className="rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed select-text">
                {headers.map((h, i) => (
                  <div key={i} className="wrap-anywhere">
                    <span className="font-semibold">{h.name}:</span> {h.value}
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" disabled={saving} onClick={saveOriginal}>
            {saving ? <Loader2 className="animate-spin" /> : <Download />} Download original (.eml)
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AuthBadge({ check }: { check: AuthCheck }) {
  const pass = check.result === "pass";
  const bad = ["fail", "softfail", "permerror", "temperror"].includes(check.result);
  const name = AUTH_NAMES[check.method] ?? check.method.toUpperCase();
  const Icon = pass ? ShieldCheck : ShieldAlert;
  return (
    <span
      title={check.domain ? `${name} ${check.result} for ${check.domain}` : `${name} ${check.result}`}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
        pass && "border-green-600/30 bg-green-600/10 text-green-700 dark:text-green-400",
        bad && "border-destructive/30 bg-destructive/10 text-destructive",
        !pass && !bad && "text-muted-foreground",
      )}
    >
      <Icon className="size-3" />
      {name} {check.result}
      {check.domain && <span className="opacity-75">· {check.domain}</span>}
    </span>
  );
}
