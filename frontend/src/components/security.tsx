import { CircleCheck, Info, ShieldAlert, ShieldX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SecurityFinding, SecurityReport } from "../../bindings/uvromail/internal/mail/models";

const SEVERITY_ICON = { danger: ShieldX, warning: ShieldAlert, info: Info } as const;

const SEVERITY_COLOR: Record<string, string> = {
  danger: "text-destructive",
  warning: "text-amber-600 dark:text-amber-400",
  info: "text-muted-foreground",
};

/** The warning shown over a message the checks found suspicious. */
export function SecurityBanner({ report, onDetails }: { report: SecurityReport; onDetails: () => void }) {
  const danger = report.level === "danger";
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
        <ul className="text-muted-foreground">
          {shown.slice(0, 3).map((f, i) => (
            <li key={i}>{f.title}</li>
          ))}
          {shown.length > 3 && <li>and {shown.length - 3} more</li>}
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
