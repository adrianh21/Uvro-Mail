import { useEffect, useState } from "react";
import { CircleCheck, Info, Loader2, RefreshCw, ShieldAlert, ShieldCheck, ShieldX, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconButton, Tip } from "@/components/tip";
import { cn } from "@/lib/utils";
import { noteAIStatus, useAssistant } from "@/lib/ai";
import { errorMessage } from "@/lib/format";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { AISecurity, SecurityFinding, SecurityReport } from "../../bindings/uvromail/internal/mail/models";

const SEVERITY_ICON = { danger: ShieldX, warning: ShieldAlert, info: Info } as const;

const SEVERITY_COLOR: Record<string, string> = {
  danger: "text-destructive",
  warning: "text-amber-600 dark:text-amber-400",
  info: "text-muted-foreground",
};

/** The mark on a list row the checks (or Claude) flagged. */
export function SecurityMark({ level }: { level: string }) {
  if (level !== "danger" && level !== "warning") return null;
  const danger = level === "danger";
  const label = danger ? "May be a scam" : "Be careful with this message";
  const Icon = danger ? ShieldX : ShieldAlert;
  return (
    <Tip label={label}>
      <Icon className={cn("size-3.5 shrink-0", SEVERITY_COLOR[level])} role="img" aria-label={label} />
    </Tip>
  );
}

/** The warning shown over a message the checks found suspicious, with
 * Claude's verdict when it has given one. */
export function SecurityBanner({ report, ai, checking, onDetails }: {
  report: SecurityReport;
  ai?: AISecurity | null;
  /** Claude is reviewing the message right now. */
  checking?: boolean;
  onDetails: () => void;
}) {
  const assistant = useAssistant();
  const danger = ai ? ai.verdict === "dangerous" : report.level === "danger";
  const shown = (report.findings ?? []).filter((f) => f.severity !== "info");
  return (
    <div
      role="alert"
      className={cn(
        "flex items-start gap-3 rounded-md border px-3 py-2 text-sm",
        danger
          ? "border-destructive/40 bg-destructive/10"
          : "border-amber-500/40 bg-amber-500/10",
      )}
    >
      {danger ? (
        <ShieldX className="mt-0.5 size-4 shrink-0 text-destructive" />
      ) : (
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
      )}
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-medium">{danger ? "This message may be a scam" : "Be careful with this message"}</p>
        {checking && !ai && (
          <p className="flex items-center gap-1.5 text-muted-foreground" aria-live="polite">
            <Loader2 className="size-3.5 shrink-0 animate-spin" /> {assistant} is reviewing this message…
          </p>
        )}
        {ai?.summary && (
          <p className="flex items-start gap-1.5 text-muted-foreground">
            <Sparkles className="mt-0.5 size-3.5 shrink-0" aria-label={`${assistant} says`} />
            <span className="select-text">{ai.summary}</span>
          </p>
        )}
        <ul className="text-muted-foreground">
          {shown.slice(0, ai?.summary ? 2 : 3).map((f, i) => (
            <li key={i}>{f.title}</li>
          ))}
          {shown.length > (ai?.summary ? 2 : 3) && <li>and {shown.length - (ai?.summary ? 2 : 3)} more</li>}
        </ul>
      </div>
      <Button size="sm" variant="outline" className="shrink-0" onClick={onDetails}>
        Details
      </Button>
    </div>
  );
}

/** Everything the checks found, for Message details. */
export function SecurityFindings({ report }: { report: SecurityReport }) {
  if (report.skipped) {
    return <p className="text-sm text-muted-foreground">{report.skipped} It isn’t checked.</p>;
  }
  if (!report.findings?.length && !report.passed?.length) {
    return <p className="text-sm text-muted-foreground">Nothing to check in this message.</p>;
  }
  return (
    <ul className="space-y-2 text-sm">
      {(report.findings ?? []).map((f, i) => (
        <FindingRow key={i} finding={f} />
      ))}
      {(report.passed ?? []).map((p, i) => (
        <li key={`p${i}`} className="flex items-start gap-2">
          <CircleCheck className="mt-0.5 size-4 shrink-0 text-green-600 dark:text-green-400" />
          <span className="text-muted-foreground">{p}</span>
        </li>
      ))}
    </ul>
  );
}

function FindingRow({ finding }: { finding: SecurityFinding }) {
  const Icon = SEVERITY_ICON[finding.severity as keyof typeof SEVERITY_ICON] ?? Info;
  return (
    <li className="flex items-start gap-2">
      <Icon className={cn("mt-0.5 size-4 shrink-0", SEVERITY_COLOR[finding.severity])} />
      <span className="min-w-0">
        <span className="font-medium">{finding.title}</span>
        <span className="block text-muted-foreground wrap-anywhere select-text">{finding.detail}</span>
      </span>
    </li>
  );
}

const VERDICT: Record<string, { label: string; className: string; Icon: typeof ShieldX }> = {
  safe: { label: "Looks safe", className: "border-green-600/30 bg-green-600/10", Icon: ShieldCheck },
  suspicious: { label: "Suspicious", className: "border-amber-500/40 bg-amber-500/10", Icon: ShieldAlert },
  dangerous: { label: "Likely a scam", className: "border-destructive/40 bg-destructive/10", Icon: ShieldX },
};

const VERDICT_ICON_COLOR: Record<string, string> = {
  safe: "text-green-600 dark:text-green-400",
  suspicious: SEVERITY_COLOR.warning,
  dangerous: SEVERITY_COLOR.danger,
};

/** Claude's second opinion on a message, asked for with a button. */
export function AISecurityCheck({ id }: { id: string }) {
  const assistant = useAssistant();
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [result, setResult] = useState<AISecurity | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    MailService.GetAIStatus().then(
      (s) => {
        noteAIStatus(s);
        if (!cancelled) setConfigured(s.configured);
      },
      () => !cancelled && setConfigured(false),
    );
    MailService.CachedSecurityAI(id).then((r) => !cancelled && r && setResult(r), () => {});
    return () => {
      cancelled = true;
    };
  }, [id]);

  async function check(refresh: boolean) {
    setBusy(true);
    setError(null);
    try {
      setResult(await MailService.CheckSecurityAI(id, refresh));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (configured === null) return null;
  if (!configured && !result) {
    return (
      <p className="text-xs text-muted-foreground">
        Set up AI features (Settings → AI) to have AI review this message for scams.
      </p>
    );
  }
  if (busy) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" aria-live="polite">
        <Loader2 className="size-4 animate-spin" /> {assistant} is reading the message…
      </p>
    );
  }
  if (!result) {
    return (
      <div className="space-y-1.5">
        <Button variant="outline" size="sm" onClick={() => check(false)}>
          <Sparkles /> Check with AI
        </Button>
        {error ? (
          <p className="text-xs text-destructive">{error}</p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Sends this email to {assistant} for a second opinion on whether it’s a scam.
          </p>
        )}
      </div>
    );
  }
  const v = VERDICT[result.verdict] ?? VERDICT.suspicious;
  return (
    <div className={cn("space-y-2 rounded-md border p-3 text-sm", v.className)}>
      <div className="flex items-start gap-2">
        <v.Icon className={cn("mt-0.5 size-4 shrink-0", VERDICT_ICON_COLOR[result.verdict])} />
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {assistant}: {v.label}
          </p>
          <p className="text-muted-foreground select-text">{result.summary}</p>
        </div>
        <IconButton label="Check again with AI" onClick={() => check(true)}>
          <RefreshCw />
        </IconButton>
      </div>
      {(result.reasons ?? []).length > 0 && (
        <ul className="space-y-1 pl-6">
          {(result.reasons ?? []).map((r, i) => {
            const Icon = SEVERITY_ICON[r.severity as keyof typeof SEVERITY_ICON] ?? Info;
            return (
              <li key={i} className="flex items-start gap-2">
                <Icon className={cn("mt-0.5 size-3.5 shrink-0", SEVERITY_COLOR[r.severity])} />
                <span className="select-text">{r.text}</span>
              </li>
            );
          })}
        </ul>
      )}
      {result.advice && (
        <p className="pl-6 select-text">
          <span className="font-medium">What to do: </span>
          {result.advice}
        </p>
      )}
      {result.raised && (
        <p className="pl-6 text-xs text-muted-foreground">
          {assistant} thought this looked safe, but the automatic checks above found a serious problem, so it’s shown as suspicious.
        </p>
      )}
      {result.truncated && (
        <p className="pl-6 text-xs text-muted-foreground">The email was too long to send in full.</p>
      )}
      {error && <p className="pl-6 text-xs text-destructive">{error}</p>}
      <p className="pl-6 text-xs text-muted-foreground">AI can be wrong. Nothing is moved or deleted.</p>
    </div>
  );
}
