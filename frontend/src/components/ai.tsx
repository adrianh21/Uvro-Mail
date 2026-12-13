import { useEffect, useMemo, useState } from "react";
import type { Editor } from "@tiptap/react";
import { ArrowLeft, Check, KeyRound, Loader2, PenLine, RefreshCw, Sparkles, Wand2, X } from "lucide-react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { ItemButton } from "@/components/ui/item-button";
import { CheckboxField } from "@/components/checkbox-field";
import { ErrorBox } from "@/components/error-box";
import { IconButton, Tip } from "@/components/tip";
import { cn } from "@/lib/utils";
import { errorMessage, formatMailDate } from "@/lib/format";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { AIModel, AIStatus, Draft, MessageSummary, Summary, TriageItem } from "../../bindings/uvromail/internal/mail/models";
import { PROVIDER_HELP, useAssistant } from "@/lib/ai";

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export function AISettingsDialog({ open, onOpenChange, status, onStatus, onBack }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: AIStatus | null;
  onStatus: (s: AIStatus) => void;
  /** Goes back to Settings, when it was opened from there. */
  onBack?: () => void;
}) {
  const [key, setKey] = useState("");
  const [baseURL, setBaseURL] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [listed, setListed] = useState<{ provider: string; models: AIModel[] } | null>(null);
  const [listing, setListing] = useState(false);

  const providerID = status?.provider ?? "anthropic";
  const providers = status?.providers ?? [];
  const provider = providers.find((p) => p.id === providerID);
  const compatible = providerID === "compatible";
  const help = PROVIDER_HELP[providerID] ?? PROVIDER_HELP.anthropic;
  const configured = !!status?.configured;
  const models = providerID === "anthropic" ? (status?.models ?? []) : listed?.provider === providerID ? listed.models : [];
  const current = models.find((m) => m.id === status?.model);

  async function refresh() {
    const s = await MailService.GetAIStatus();
    onStatus(s);
    return s;
  }

  useEffect(() => {
    if (open) {
      setKey("");
      setError(null);
      setModelError(null);
      setListed(null);
    }
  }, [open]);

  useEffect(() => {
    setBaseURL(provider?.baseURL ?? "");
  }, [open, providerID, provider?.baseURL]);

  // Other providers' models come from the provider, for the saved key.
  useEffect(() => {
    if (!open || providerID === "anthropic" || !configured) return;
    let cancelled = false;
    setListing(true);
    setModelError(null);
    MailService.ListAIModels(providerID)
      .then((ms) => !cancelled && setListed({ provider: providerID, models: ms ?? [] }))
      .catch((e) => !cancelled && setModelError(errorMessage(e)))
      .finally(() => !cancelled && setListing(false));
    return () => {
      cancelled = true;
    };
  }, [open, providerID, configured]);

  async function chooseProvider(id: string) {
    if (id === providerID) return;
    setError(null);
    setModelError(null);
    setKey("");
    try {
      await MailService.SetAIProvider(id);
      const s = await refresh();
      if (s.configured) toast(`AI features now use ${providers.find((p) => p.id === id)?.name ?? id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function chooseModel(id: string) {
    if (id === status?.model) return;
    setSwitching(true);
    setModelError(null);
    try {
      await MailService.SetAIModel(id);
      await refresh();
      toast(`AI features now use ${models.find((m) => m.id === id)?.name ?? id}`);
    } catch (err) {
      setModelError(errorMessage(err));
    } finally {
      setSwitching(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await MailService.SetAIKey(providerID, key, compatible ? baseURL : "");
      const s = await refresh();
      setKey("");
      setListed(null);
      toast(`AI features are on, using ${s.assistant}`);
      if (providerID === "anthropic") onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    try {
      await MailService.ClearAIKey(providerID);
      await refresh();
      setListed(null);
      toast(compatible ? "Server removed. AI features are off." : "API key removed. AI features are off.");
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  const sentTo = compatible ? "the server" : (provider?.name ?? "the provider");
  const canSave = compatible ? baseURL.trim() !== "" : key.trim() !== "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {onBack ? (
              <IconButton label="Back to Settings" onClick={onBack} className="-my-1 -ml-1.5">
                <ArrowLeft />
              </IconButton>
            ) : (
              <Sparkles className="size-4" />
            )}
            AI features
          </DialogTitle>
          <DialogDescription>
            Summaries, reply drafts, inbox triage, AI search and scam checks use the AI provider you choose, with your
            own API key. Usage is billed to that key.
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="ai-provider">Provider</Label>
          <Select value={providerID} onValueChange={chooseProvider}>
            <SelectTrigger id="ai-provider" className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {providers.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  <span className="flex items-center gap-2">
                    {p.name}
                    {p.configured && <Check className="size-3.5 text-muted-foreground" aria-label="set up" />}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
          <p>
            <span className="font-medium text-foreground">What is sent to {sentTo}:</span> only when you use a feature.
            Summaries and reply drafts send that one email. Triage sends the sender, subject and preview of your 50
            newest inbox messages. AI search sends your question, then the sender, subject and preview of matching
            messages.
          </p>
          <p>
            Results are saved on this computer so the same email isn't sent twice. AI never sends, archives or deletes
            anything without you clicking to confirm.
          </p>
        </div>

        {configured && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="ai-model">Model</Label>
              <div className="flex min-w-0 items-center gap-2">
                {(switching || listing) && (
                  <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" />
                )}
                <Select value={status?.model || undefined} onValueChange={chooseModel} disabled={switching || models.length === 0}>
                  <SelectTrigger id="ai-model" className="w-64">
                    <SelectValue placeholder={listing ? "Loading models…" : "Choose a model"}>
                      {current?.name ?? status?.model}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="max-h-80">
                    {models.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {current?.description && <p className="text-xs text-muted-foreground">{current.description}</p>}
            {modelError && <ErrorBox text={modelError} />}
          </div>
        )}

        <form onSubmit={save} className="space-y-2">
          {compatible && (
            <>
              <Label htmlFor="ai-url">Server address</Label>
              <Input
                id="ai-url"
                autoComplete="off"
                spellCheck={false}
                placeholder="http://localhost:11434/v1"
                value={baseURL}
                onChange={(e) => setBaseURL(e.target.value)}
              />
            </>
          )}
          <Label htmlFor="ai-key">
            {compatible ? "API key" : configured ? "Replace API key" : `${provider?.name ?? "Anthropic"} API key`}
          </Label>
          <div className="flex gap-2">
            <Input
              id="ai-key"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={!compatible && configured ? "A key is saved" : help.placeholder}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <Button type="submit" disabled={busy || !canSave}>
              {busy ? <Loader2 className="animate-spin" /> : <KeyRound />}
              {busy ? "Checking…" : compatible ? "Connect" : "Save"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {help.where} {compatible ? "A key, if you give one, is" : "It's"} stored in Windows Credential Manager.
          </p>
          {!configured && provider && !error && (
            <p className="text-xs text-muted-foreground">
              AI features are off until {compatible ? "a server is connected" : "a key is saved"} for {provider.name}.
            </p>
          )}
          {error && <ErrorBox text={error} />}
        </form>

        {configured && (
          <DialogFooter>
            <Button variant="outline" onClick={remove}>
              {compatible ? "Disconnect and turn off AI" : "Remove key and turn off AI"}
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
          <IconButton label="Summarize again" disabled={loading} onClick={() => load(true)}>
            <RefreshCw className={cn(loading && "animate-spin")} />
          </IconButton>
          <IconButton label="Hide summary" onClick={onClose}>
            <X />
          </IconButton>
        </div>
      </div>
      {loading && !summary ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Summarizing…
        </p>
      ) : error ? (
        <p className="flex items-center gap-3 text-destructive">
          <span className="flex-1">{error}</span>
          <Button variant="outline" size="sm" onClick={() => load(true)} disabled={loading}>
            Retry
          </Button>
        </p>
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
  const assistant = useAssistant();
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
            {assistant} writes a draft that opens in the editor. Nothing is sent until you review it and click Send.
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
          <CheckboxField label="Reply to everyone" checked={replyAll} onChange={setReplyAll} />
          {error && <ErrorBox text={error} />}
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
  needs_reply: { label: "Needs reply", className: "bg-red-500/15 text-red-700 dark:text-red-300" },
  important: { label: "Important", className: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  fyi: { label: "FYI", className: "bg-sky-500/15 text-sky-700 dark:text-sky-300" },
  newsletter: { label: "Newsletter", className: "bg-violet-500/15 text-violet-700 dark:text-violet-300" },
  promotion: { label: "Promotion", className: "bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300" },
  notification: { label: "Notification", className: "bg-zinc-500/20 text-zinc-700 dark:text-zinc-300" },
};

const CATEGORY_ORDER = ["needs_reply", "important", "fyi", "notification", "newsletter", "promotion"];

const ACTION_LABEL: Record<string, string> = {
  archive: "Archive",
  star: "Star",
  mark_read: "Mark read",
};

export type TriagePlan = { archive: MessageSummary[]; star: MessageSummary[]; markRead: MessageSummary[] };

export function TriageDialog({ open, onOpenChange, onApply, onOpenMessage }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApply: (plan: TriagePlan) => void;
  onOpenMessage: (id: string) => void;
}) {
  const assistant = useAssistant();
  const [items, setItems] = useState<TriageItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [attempt, setAttempt] = useState(0);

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
  }, [open, attempt]);

  const groups = useMemo(() => {
    const by = new Map<string, TriageItem[]>();
    for (const it of items ?? []) by.set(it.category, [...(by.get(it.category) ?? []), it]);
    return CATEGORY_ORDER.filter((c) => by.has(c)).map((c) => ({ category: c, items: by.get(c)! }));
  }, [items]);

  const actionable = (items ?? []).filter((i) => i.action !== "none");
  const selected = actionable.filter((i) => chosen.has(i.message.id));

  function apply() {
    const pick = (a: string) => selected.filter((i) => i.action === a).map((i) => i.message);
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
            {assistant} sorted your 50 newest inbox messages. Tick the suggestions you want, then apply them.
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-6 min-h-0 flex-1 overflow-y-auto px-6">
          {error ? (
            <ErrorBox text={error} onRetry={() => setAttempt((n) => n + 1)} />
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
                        <ItemButton
                          className="min-w-0 flex-1 rounded-sm"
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
                        </ItemButton>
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
  return <Badge className={cn("h-auto rounded border-0 px-1.5", info.className)}>{info.label}</Badge>;
}

/* ------------------------------------------------------------------ */
/* Writing help in the compose window                                  */
/* ------------------------------------------------------------------ */

type RewriteAction = "proofread" | "shorter" | "formal" | "friendly";

const REWRITES: { action: RewriteAction; label: string }[] = [
  { action: "proofread", label: "Fix spelling & grammar" },
  { action: "shorter", label: "Make shorter" },
  { action: "formal", label: "More formal" },
  { action: "friendly", label: "More friendly" },
];

/** Where the quoted part of a reply or forward starts (top-level node offset). */
/** A "-- " line starts the signature, as in plain-text email. */
function isSignature(node: Editor["state"]["doc"]) {
  return node.type.name === "paragraph" && node.firstChild?.text?.trim() === "--";
}

function quoteStart(ed: Editor): number {
  let cut = ed.state.doc.content.size;
  let found = false;
  ed.state.doc.forEach((node, offset) => {
    if (found) return;
    const text = node.textContent.trim();
    if (
      node.type.name === "blockquote" ||
      text.startsWith("---------- Forwarded message") ||
      isSignature(node) ||
      /^On .+ wrote:$/.test(text)
    ) {
      cut = offset;
      found = true;
    }
  });
  return cut;
}

function escapeHTML(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Plain text (blank line between paragraphs) as editor HTML. */
function textToHTML(text: string, inline: boolean) {
  const paras = text.split(/\n{2,}/).map((p) => escapeHTML(p).replace(/\n/g, "<br>"));
  return inline && paras.length === 1 ? paras[0] : paras.map((p) => `<p>${p}</p>`).join("");
}

/**
 * The AI menu and prompt panel of the compose window. Results only change the
 * text in the editor (undo with Ctrl+Z); nothing is sent automatically.
 */
export function ComposeAssist({ editor, to, subject, onSubject, aiReady, onNeedAI, panel, setPanel }: {
  editor: () => Editor | null;
  to: string;
  subject: string;
  onSubject: (subject: string) => void;
  aiReady: boolean;
  onNeedAI: () => void;
  panel: "write" | "rewrite" | null;
  setPanel: (p: "write" | "rewrite" | null) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => setPrompt(""), [panel]);

  /** The text an action works on: the selection, else your own text above any quote. */
  function target(ed: Editor) {
    const { from, to: end, empty } = ed.state.selection;
    const size = ed.state.doc.content.size;
    const cut = quoteStart(ed);
    if (!empty) {
      return { from, to: end, selection: true, text: ed.state.doc.textBetween(from, end, "\n\n", "\n"), cut };
    }
    return { from: 0, to: cut, selection: false, text: ed.state.doc.textBetween(0, cut, "\n\n", "\n"), cut, size };
  }

  async function run(action: "write" | "rewrite" | RewriteAction, instructions = "") {
    if (!aiReady) {
      onNeedAI();
      return;
    }
    const ed = editor();
    if (!ed || ed.isDestroyed) return;
    const t = target(ed);
    const size = ed.state.doc.content.size;
    const context = ed.state.doc.textBetween(t.cut, size, "\n\n", "\n");
    if (action !== "write" && !t.text.trim()) {
      toast.error("Write or select some text first.");
      return;
    }
    setBusy(true);
    ed.setEditable(false); // keep positions valid while the AI works
    try {
      const res = await MailService.ComposeAI({
        action,
        instructions,
        to,
        subject,
        text: action === "write" ? "" : t.text,
        context,
      });
      if (ed.isDestroyed) return;
      ed.setEditable(true);
      // "write" fills your empty area, or goes at the cursor / over the selection.
      let range = { from: t.from, to: t.to };
      if (action === "write" && !t.selection && t.text.trim() !== "") {
        const pos = ed.state.selection.from;
        range = { from: pos, to: pos };
      }
      const inline = t.selection && ed.state.doc.resolve(range.from).sameParent(ed.state.doc.resolve(range.to));
      let html = textToHTML(res.text, inline);
      // Keep a blank line between your text and the quoted message.
      if (!t.selection && range.to === t.cut && t.cut < size) html += "<p></p>";
      ed.chain().focus().insertContentAt(range, html).run();
      if (action === "write" && res.subject && !subject.trim()) onSubject(res.subject);
      setPanel(null);
      toast(action === "write" ? "Draft written" : "Text rewritten", { description: "Press Ctrl+Z to undo" });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      if (!ed.isDestroyed) ed.setEditable(true);
      setBusy(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <Tip label="Write or improve with AI">
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" disabled={busy} aria-label="AI writing help">
              {busy ? <Loader2 className="animate-spin" /> : <Sparkles />} AI
            </Button>
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent
          align="start"
          className="w-60"
          // Don't refocus the AI button (its tooltip would then catch the next Esc).
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          <DropdownMenuItem onSelect={() => (aiReady ? setPanel("write") : onNeedAI())}>
            <PenLine /> Write with AI…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
            Rewrite the selection (or all your text)
          </DropdownMenuLabel>
          {REWRITES.map((r) => (
            <DropdownMenuItem key={r.action} onSelect={() => run(r.action)}>
              <Wand2 /> {r.label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => (aiReady ? setPanel("rewrite") : onNeedAI())}>
            <Wand2 /> Custom rewrite…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {panel && (
        <form
          className="order-first basis-full space-y-2 rounded-md border border-primary/30 bg-primary/5 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (prompt.trim()) run(panel, prompt);
          }}
        >
          <div className="flex items-center gap-2 text-sm font-medium">
            <Sparkles className="size-4" />
            {panel === "write" ? "Write with AI" : "Rewrite with AI"}
            <IconButton label="Close" className="ml-auto" onClick={() => setPanel(null)}>
              <X />
            </IconButton>
          </div>
          <Textarea
            autoFocus
            rows={2}
            value={prompt}
            disabled={busy}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                // Enter (or Ctrl+Enter) runs the prompt instead of sending the email.
                e.preventDefault();
                e.stopPropagation();
                if (prompt.trim()) run(panel, prompt);
              }
            }}
            placeholder={
              panel === "write"
                ? "What should the email say? e.g. “Ask Sam to move Thursday's call to 3pm.”"
                : "How should the text change? e.g. “Make it sound more confident.”"
            }
          />
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {panel === "write"
                ? "Fills in your message (or inserts at the cursor). Enter to run, Shift+Enter for a new line."
                : "Applies to the selection, or all your text above any quoted message."}
            </span>
            <Button type="submit" size="sm" className="ml-auto" disabled={busy || !prompt.trim()}>
              {busy ? <Loader2 className="animate-spin" /> : <Sparkles />}
              {busy ? "Working…" : panel === "write" ? "Write" : "Rewrite"}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
