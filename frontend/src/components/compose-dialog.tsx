import { useEffect, useRef, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/format";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Draft } from "../../bindings/uvromail/internal/mail/models";

export type ComposeMode = "new" | "reply" | "replyAll" | "forward";

const TITLES: Record<ComposeMode, string> = {
  new: "New message",
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
};

const EMPTY: Draft = { to: "", cc: "", bcc: "", subject: "", body: "", inReplyTo: "" };

export function ComposeDialog({ mode, draft, onClose }: {
  mode: ComposeMode;
  draft: Draft | null; // null = closed
  onClose: () => void;
}) {
  const [d, setD] = useState<Draft>(EMPTY);
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const toRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!draft) return;
    setD({ ...EMPTY, ...draft });
    setShowCcBcc(Boolean(draft.cc || draft.bcc));
    setError(null);
    setSending(false);
  }, [draft]);

  // Replaces Radix's default "focus the first input" when the dialog opens:
  // replies start typing above the quote; new mail and forwards start at To.
  function focusInitialField(e: Event) {
    e.preventDefault();
    if (draft?.to && bodyRef.current) {
      bodyRef.current.focus();
      bodyRef.current.setSelectionRange(0, 0);
      bodyRef.current.scrollTop = 0;
    } else {
      toRef.current?.focus();
    }
  }

  const set = (field: keyof Draft) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setD((prev) => ({ ...prev, [field]: e.target.value }));

  async function send() {
    if (!d.to.trim() && !d.cc.trim() && !d.bcc.trim()) {
      setError("Add at least one recipient.");
      return;
    }
    if (!d.subject.trim() && !confirm("Send without a subject?")) return;
    setSending(true);
    setError(null);
    try {
      await MailService.Send(d);
      toast.success("Message sent");
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setSending(false);
    }
  }

  const dirty = draft !== null && (d.body !== draft.body || d.to !== draft.to || d.subject !== draft.subject);

  return (
    <Dialog
      open={draft !== null}
      onOpenChange={(open) => {
        if (!open && !sending && (!dirty || confirm("Discard this message?"))) onClose();
      }}
    >
      <DialogContent
        className="flex max-h-[90vh] flex-col gap-3 sm:max-w-2xl"
        onOpenAutoFocus={focusInitialField}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            send();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{TITLES[mode]}</DialogTitle>
        </DialogHeader>

        <div className="space-y-2">
          <Field label="To">
            <Input ref={toRef} value={d.to} onChange={set("to")} placeholder="name@example.com, …" />
            {!showCcBcc && (
              <Button variant="ghost" size="sm" onClick={() => setShowCcBcc(true)}>
                Cc/Bcc
              </Button>
            )}
          </Field>
          {showCcBcc && (
            <>
              <Field label="Cc">
                <Input value={d.cc} onChange={set("cc")} />
              </Field>
              <Field label="Bcc">
                <Input value={d.bcc} onChange={set("bcc")} />
              </Field>
            </>
          )}
          <Field label="Subject">
            <Input value={d.subject} onChange={set("subject")} />
          </Field>
        </div>

        <Textarea
          ref={bodyRef}
          value={d.body}
          onChange={set("body")}
          className="min-h-72 flex-1 resize-none font-mono text-sm"
          aria-label="Message"
        />

        {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

        <DialogFooter className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">Ctrl+Enter to send · plain text</span>
          <Button onClick={send} disabled={sending}>
            {sending ? <Loader2 className="animate-spin" /> : <Send />}
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-14 shrink-0 text-sm text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
