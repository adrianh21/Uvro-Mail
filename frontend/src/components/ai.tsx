import { useEffect, useMemo, useState } from "react";
import { KeyRound, Loader2, RefreshCw, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { errorMessage, formatMailDate } from "@/lib/format";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { AIStatus, Draft, Summary, TriageItem } from "../../bindings/uvromail/internal/mail/models";

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export function AISettingsDialog({ open, onOpenChange, status, onStatus }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: AIStatus | null;
  onStatus: (s: AIStatus) => void;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setKey("");
      setError(null);
    }
  }, [open]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await MailService.SetAIKey(key);
      onStatus(await MailService.GetAIStatus());
      toast("AI features are on");
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    try {
      await MailService.ClearAIKey();
      onStatus(await MailService.GetAIStatus());
      toast("API key removed. AI features are off.");
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4" /> AI features
          </DialogTitle>
          <DialogDescription>
            Summaries, reply drafts, inbox triage and AI search use Claude ({status?.model || "Claude"}) with your own
            Anthropic API key. Usage is billed to that key.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
          <p>
            <span className="font-medium text-foreground">What is sent to Anthropic:</span> only when you use a feature.
            Summaries and reply drafts send that one email. Triage sends the sender, subject and preview of your 50 newest
            inbox messages. AI search sends your question, then the sender, subject and preview of matching messages.
          </p>
          <p>Results are saved on this computer so the same email isn't sent twice. AI never sends, archives or deletes anything without you clicking to confirm.</p>
        </div>

        <form onSubmit={save} className="space-y-2">
          <Label htmlFor="ai-key">{status?.configured ? "Replace API key" : "Anthropic API key"}</Label>
          <div className="flex gap-2">
            <Input
              id="ai-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={status?.configured ? "A key is saved" : "sk-ant-…"}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <Button type="submit" disabled={busy || key.trim() === ""}>
              {busy ? <Loader2 className="animate-spin" /> : <KeyRound />}
              {busy ? "Checking…" : "Save"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Create a key in the Claude Console under API keys. It's stored in Windows Credential Manager.
          </p>
          {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
        </form>

        {status?.configured && (
          <DialogFooter>
            <Button variant="outline" onClick={remove}>
              Remove key and turn off AI
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Summary                                                             */
/* ------------------------------------------------------------------ */

export function SummaryCard({ id, onClose }: { id: string; onClose: () => void }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  function load(refresh: boolean) {
    setLoading(true);
    setError(null);
    const call = MailService.Summarize(id, refresh);
    call
      .then(setSummary)
      .catch((e) => setError(errorMessage(e)))
      .finally(() => setLoading(false));
    return call;
  }

  useEffect(() => {
    setSummary(null);
    const call = load(false);
    return () => {
      call.cancel?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const points = summary?.keyPoints ?? [];
  const actions = summary?.actionItems ?? [];

  return (
    <section aria-label="AI summary" className="rounded-lg border border-primary/30 bg-primary/5 p-4 text-sm">
      <div className="mb-2 flex items-center gap-2">
        <Sparkles className="size-4 text-primary" />
        <h2 className="font-medium">Summary</h2>
        <div className="ml-auto flex gap-0.5">
          <Button variant="ghost" size="icon-sm" aria-label="Summarize again" disabled={loading} onClick={() => load(true)}>
            <RefreshCw className={cn(loading && "animate-spin")} />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label="Hide summary" onClick={onClose}>
            <X />
          </Button>
        </div>
      </div>
      {loading && !summary ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Summarizing…
        </p>
      ) : error ? (
        <p className="text-destructive">{error}</p>
      ) : summary ? (
        <div className="space-y-2">
          <p>{summary.summary}</p>
          {points.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-foreground/90">
              {points.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          )}
          {actions.length > 0 && (
            <div>
              <p className="text-xs font-medium text-muted-foreground uppercase">To do</p>
              <ul className="list-disc space-y-0.5 pl-5">
                {actions.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            </div>
          )}
          {summary.truncated && (
            <p className="text-xs text-muted-foreground">This email is very long; only the first part was summarized.</p>
          )}
        </div>
      ) : null}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Reply drafts                                                        */
/* ------------------------------------------------------------------ */

export function AIReplyDialog({ messageId, onClose, onDraft }: {
  messageId: string | null;
  onClose: () => void;
  onDraft: (draft: Draft, replyAll: boolean) => void;
}) {
  const [instructions, setInstructions] = useState("");
  const [replyAll, setReplyAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (messageId) {
      setInstructions("");
      setReplyAll(false);
      setError(null);
    }
  }, [messageId]);

  async function generate(e?: React.FormEvent) {
    e?.preventDefault();
    if (!messageId) return;
    setBusy(true);
    setError(null);
    try {
      const draft = await MailService.AIReplyDraft(messageId, replyAll, instructions);
      onDraft(draft, replyAll);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={messageId !== null} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4" /> Draft a reply with AI
          </DialogTitle>
          <DialogDescription>
            Claude writes a draft that opens in the editor. Nothing is sent until you review it and click Send.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={generate} className="space-y-3">
          <Textarea
            autoFocus
            rows={4}
            placeholder="What should the reply say? e.g. “Yes to Friday, ask if 7pm works.” Leave empty for a suggested reply."
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) generate();
            }}
          />
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={replyAll} onCheckedChange={(v) => setReplyAll(v === true)} />
            Reply to everyone
          </label>
          {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <Sparkles />}
              {busy ? "Writing…" : "Write draft"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* Triage                                                              */
/* ------------------------------------------------------------------ */

export const CATEGORY_INFO: Record<string, { label: string; className: string }> = {
  needs_reply: { label: "Needs reply", className: "bg-red-500/15 text-red-300" },
  important: { label: "Important", className: "bg-amber-500/15 text-amber-300" },
  fyi: { label: "FYI", className: "bg-sky-500/15 text-sky-300" },
  newsletter: { label: "Newsletter", className: "bg-violet-500/15 text-violet-300" },
  promotion: { label: "Promotion", className: "bg-fuchsia-500/15 text-fuchsia-300" },
  notification: { label: "Notification", className: "bg-zinc-500/20 text-zinc-300" },
};

const CATEGORY_ORDER = ["needs_reply", "important", "fyi", "notification", "newsletter", "promotion"];

const ACTION_LABEL: Record<string, string> = {
  archive: "Archive",
  star: "Star",
  mark_read: "Mark read",
};

export type TriagePlan = { archive: string[]; star: string[]; markRead: string[] };

export function TriageDialog({ open, onOpenChange, onApply, onOpenMessage }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApply: (plan: TriagePlan) => void;
  onOpenMessage: (id: string) => void;
}) {
  const [items, setItems] = useState<TriageItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    setItems(null);
    setError(null);
    const call = MailService.Triage();
    call
      .then((got) => {
        const list = got ?? [];
        setItems(list);
        // Suggested actions start selected; the user confirms by applying.
        setChosen(new Set(list.filter((i) => i.action !== "none").map((i) => i.message.id)));
      })
      .catch((e) => setError(errorMessage(e)));
    return () => {
      call.cancel?.();
    };
  }, [open]);

  const groups = useMemo(() => {
    const by = new Map<string, TriageItem[]>();
    for (const it of items ?? []) by.set(it.category, [...(by.get(it.category) ?? []), it]);
    return CATEGORY_ORDER.filter((c) => by.has(c)).map((c) => ({ category: c, items: by.get(c)! }));
  }, [items]);

  const actionable = (items ?? []).filter((i) => i.action !== "none");
  const selected = actionable.filter((i) => chosen.has(i.message.id));

  function apply() {
    const pick = (a: string) => selected.filter((i) => i.action === a).map((i) => i.message.id);
    onApply({ archive: pick("archive"), star: pick("star"), markRead: pick("mark_read") });
    onOpenChange(false);
  }

  function toggle(id: string) {
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4" /> Triage inbox
          </DialogTitle>
          <DialogDescription>
            Claude sorted your 50 newest inbox messages. Tick the suggestions you want, then apply them.
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-6 min-h-0 flex-1 overflow-y-auto px-6">
          {error ? (
            <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>
          ) : items === null ? (
            <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Sorting your inbox…
            </p>
          ) : items.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Nothing in your inbox to triage.</p>
          ) : (
            <div className="space-y-4">
              {groups.map(({ category, items: group }) => (
                <section key={category}>
                  <h3 className="mb-1 flex items-center gap-2 text-sm font-medium">
                    <CategoryBadge category={category} />
                    <span className="text-muted-foreground">{group.length}</span>
                  </h3>
                  <ul className="divide-y rounded-md border">
                    {group.map((it) => (
                      <li key={it.message.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                        {it.action !== "none" ? (
                          <Checkbox
                            checked={chosen.has(it.message.id)}
                            onCheckedChange={() => toggle(it.message.id)}
                            aria-label={`${ACTION_LABEL[it.action]}: ${it.message.subject}`}
                          />
                        ) : (
                          <span className="size-4 shrink-0" />
                        )}
                        <button
                          className="min-w-0 flex-1 text-left"
                          onClick={() => {
                            onOpenMessage(it.message.id);
                            onOpenChange(false);
                          }}
                        >
                          <div className="flex items-center gap-2">
                            <span className={cn("truncate", it.message.unread && "font-semibold")}>
                              {it.message.fromName}
                            </span>
                            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                              {formatMailDate(it.message.date)}
                            </span>
                          </div>
                          <div className="truncate text-foreground/80">{it.message.subject || "(no subject)"}</div>
                          <div className="truncate text-xs text-muted-foreground">{it.reason}</div>
                        </button>
                        {it.action !== "none" && (
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs">{ACTION_LABEL[it.action]}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="items-center">
          {actionable.length > 0 && (
            <span className="mr-auto text-xs text-muted-foreground">
              {selected.length} of {actionable.length} suggestions selected
            </span>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button onClick={apply} disabled={selected.length === 0}>
            Apply {selected.length > 0 ? selected.length : ""} {selected.length === 1 ? "action" : "actions"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CategoryBadge({ category }: { category: string }) {
  const info = CATEGORY_INFO[category] ?? { label: category, className: "bg-muted" };
  return <span className={cn("rounded px-1.5 py-0.5 text-xs font-medium", info.className)}>{info.label}</span>;
}
