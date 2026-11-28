import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { Loader2, Paperclip, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RichEditor, editorPlainText } from "@/components/rich-editor";
import { ComposeAssist } from "@/components/ai";
import { confirmDialog } from "@/components/app-dialogs";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/format";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Draft, DraftAttachment } from "../../bindings/uvromail/internal/mail/models";

export type ComposeMode = "new" | "reply" | "replyAll" | "forward" | "draft";

const TITLES: Record<ComposeMode, string> = {
  new: "New message",
  reply: "Reply",
  replyAll: "Reply all",
  forward: "Forward",
  draft: "Draft",
};

/** Gmail's limit for the total size of attachments. */
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const AUTOSAVE_DELAY_MS = 2500;

/** Draft as edited in the dialog: attachments are always an array. */
type EditDraft = Omit<Draft, "attachments"> & { attachments: DraftAttachment[] };

export const EMPTY_DRAFT: EditDraft = {
  draftId: "",
  to: "",
  cc: "",
  bcc: "",
  subject: "",
  html: "",
  text: "",
  attachments: [],
  threadId: "",
  inReplyTo: "",
  references: "",
};

type SaveState = "idle" | "saving" | "saved" | "error";

export function attachmentSize(a: DraftAttachment) {
  // Decoded size of standard base64.
  const pad = a.data.endsWith("==") ? 2 : a.data.endsWith("=") ? 1 : 0;
  return Math.floor((a.data.length * 3) / 4) - pad;
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFile(file: File): Promise<DraftAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve({ filename: file.name, contentType: file.type, data: url.slice(url.indexOf(",") + 1) });
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function ComposeDialog({ mode, draft, onClose, aiReady, onNeedAI }: {
  mode: ComposeMode;
  draft: Draft | null; // null = closed
  onClose: () => void;
  aiReady: boolean;
  onNeedAI: () => void;
}) {
  const [aiPanel, setAIPanel] = useState<"write" | "rewrite" | null>(null);
  const [d, setD] = useState<EditDraft>(EMPTY_DRAFT);
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [dragging, setDragging] = useState(false);
  const [session, setSession] = useState(0); // remounts the editor per draft

  const editorRef = useRef<Editor | null>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dRef = useRef(d); // latest fields, for saves that run after a delay
  const draftIdRef = useRef("");
  const version = useRef(0); // bumped on every edit
  const savedVersion = useRef(0);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    dRef.current = d;
  }, [d]);

  // Load a new draft into the dialog.
  useEffect(() => {
    if (!draft) return;
    const initial = { ...EMPTY_DRAFT, ...draft, attachments: draft.attachments ?? [] };
    setD(initial);
    dRef.current = initial;
    draftIdRef.current = initial.draftId;
    version.current = 0;
    savedVersion.current = 0;
    setShowCcBcc(Boolean(initial.cc || initial.bcc));
    setError(null);
    setSending(false);
    setAIPanel(null);
    setSaveState(initial.draftId ? "saved" : "idle");
    setSession((s) => s + 1);
    // Fallback for when Radix skips its open auto-focus (e.g. reopening
    // while the previous close animation is still running).
    const focusTimer = setTimeout(focusInitial, 0);
    return () => {
      clearTimeout(timer.current);
      clearTimeout(focusTimer);
    };
    // mode is set together with draft by the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  /** Replies start typing above the quote; everything else starts at To. */
  function focusInitial() {
    if (mode === "reply" || mode === "replyAll") {
      // Synchronous (Tiptap's focus command defers to an animation frame).
      const ed = editorRef.current;
      if (ed && !ed.isDestroyed) {
        ed.commands.setTextSelection(1);
        ed.view.focus();
      }
    } else {
      toRef.current?.focus();
    }
  }

  /** The draft as it should be sent or saved right now. */
  function snapshot(): EditDraft {
    const editor = editorRef.current;
    const empty = !editor || editor.isEmpty;
    return {
      ...dRef.current,
      draftId: draftIdRef.current,
      html: empty ? "" : editor!.getHTML(),
      text: empty ? "" : editorPlainText(editor!),
    };
  }

  function isBlank(s: EditDraft) {
    return !s.to.trim() && !s.cc.trim() && !s.bcc.trim() && !s.subject.trim() && !s.text.trim() && s.attachments.length === 0;
  }

  /** Saves to Gmail drafts. Saves are queued so they never overlap. */
  function save(): Promise<void> {
    clearTimeout(timer.current);
    const run = async () => {
      if (version.current === savedVersion.current) return;
      const target = version.current;
      const s = snapshot();
      if (isBlank(s) && !s.draftId) return;
      setSaveState("saving");
      try {
        draftIdRef.current = await MailService.SaveDraft(s);
        savedVersion.current = target;
        setSaveState("saved");
      } catch (e) {
        setSaveState("error");
        throw e;
      }
    };
    const next = saveChain.current.catch(() => {}).then(run);
    saveChain.current = next;
    return next;
  }

  function changed() {
    version.current++;
    if (saveState === "saved") setSaveState("idle");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => save().catch(() => {}), AUTOSAVE_DELAY_MS);
  }

  const set = (field: "to" | "cc" | "bcc" | "subject") => (e: React.ChangeEvent<HTMLInputElement>) => {
    setD((prev) => ({ ...prev, [field]: e.target.value }));
    changed();
  };

  async function addFiles(files: FileList | File[]) {
    try {
      const added = await Promise.all(Array.from(files).map(readFile));
      setD((prev) => {
        const attachments = [...prev.attachments, ...added];
        const total = attachments.reduce((n, a) => n + attachmentSize(a), 0);
        if (total > MAX_ATTACHMENT_BYTES) {
          toast.error(`Attachments would be ${formatSize(total)}; Gmail's limit is 25 MB.`);
          return prev;
        }
        return { ...prev, attachments };
      });
      changed();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  function removeAttachment(index: number) {
    setD((prev) => ({ ...prev, attachments: prev.attachments.filter((_, i) => i !== index) }));
    changed();
  }

  async function send() {
    const s = snapshot();
    if (!s.to.trim() && !s.cc.trim() && !s.bcc.trim()) {
      setError("Add at least one recipient.");
      return;
    }
    if (
      !s.subject.trim() &&
      !(await confirmDialog({
        title: "Send without a subject?",
        description: "The subject line is empty.",
        confirmLabel: "Send anyway",
      }))
    ) {
      return;
    }
    clearTimeout(timer.current);
    setSending(true);
    setError(null);
    try {
      await saveChain.current.catch(() => {}); // a running save may create the draft id
      await MailService.Send({ ...s, draftId: draftIdRef.current });
      toast.success("Message sent");
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setSending(false);
    }
  }

  /** Closing keeps the work as a Gmail draft (with a Discard option). */
  async function close() {
    if (sending) return;
    clearTimeout(timer.current);
    const s = snapshot();
    if (isBlank(s) && !draftIdRef.current) {
      onClose();
      return;
    }
    try {
      await save();
    } catch (e) {
      const discard = await confirmDialog({
        title: "Couldn't save the draft",
        description: `${errorMessage(e)}. Close anyway and lose your changes?`,
        confirmLabel: "Close without saving",
        cancelLabel: "Keep editing",
        destructive: true,
      });
      if (!discard) return;
      onClose();
      return;
    }
    const id = draftIdRef.current;
    onClose();
    if (id) {
      toast("Saved to Drafts", {
        action: {
          label: "Discard",
          onClick: () => {
            MailService.DiscardDraft(id).catch((e) => toast.error(errorMessage(e)));
          },
        },
      });
    }
  }

  async function discard() {
    clearTimeout(timer.current);
    await saveChain.current.catch(() => {});
    const id = draftIdRef.current;
    onClose();
    if (id) {
      MailService.DiscardDraft(id)
        .then(() => toast("Draft discarded"))
        .catch((e) => toast.error(errorMessage(e)));
    }
  }

  const totalSize = d.attachments.reduce((n, a) => n + attachmentSize(a), 0);

  return (
    <Dialog open={draft !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent
        className={cn("flex max-h-[92vh] flex-col gap-3 sm:max-w-3xl", dragging && "ring-2 ring-primary")}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          focusInitial();
        }}
        onEscapeKeyDown={(e) => {
          // Esc closes the AI prompt first, then the window.
          if (aiPanel) {
            e.preventDefault();
            setAIPanel(null);
          }
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
            e.preventDefault();
            send();
          }
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setDragging(true);
          }
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          if (e.dataTransfer.files.length > 0) {
            e.preventDefault();
            addFiles(e.dataTransfer.files);
          }
          setDragging(false);
        }}
      >
        <DialogHeader className="flex-row items-center gap-3">
          <DialogTitle>{TITLES[mode]}</DialogTitle>
          <DialogDescription className="text-xs">
            {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Draft saved" : saveState === "error" ? "Couldn't save draft" : ""}
          </DialogDescription>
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

        {session > 0 && (
          <RichEditor
            key={session}
            initialHTML={draft?.html ?? ""}
            onChange={changed}
            onReady={(e) => {
              editorRef.current = e;
              setTimeout(focusInitial, 0);
            }}
            className="min-h-72 flex-1"
          />
        )}

        {d.attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {d.attachments.map((a, i) => (
              <span key={i} className="flex items-center gap-2 rounded-md border px-2 py-1 text-sm">
                <Paperclip className="size-3.5 text-muted-foreground" />
                <span className="max-w-48 truncate">{a.filename}</span>
                <span className="text-xs text-muted-foreground">{formatSize(attachmentSize(a))}</span>
                <button
                  className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={() => removeAttachment(i)}
                  aria-label={`Remove ${a.filename}`}
                >
                  <X className="size-3.5" />
                </button>
              </span>
            ))}
          </div>
        )}

        {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={send} disabled={sending}>
            {sending ? <Loader2 className="animate-spin" /> : <Send />}
            Send
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" onClick={() => fileRef.current?.click()} aria-label="Attach files">
                <Paperclip />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Attach files (or drop them here)</TooltipContent>
          </Tooltip>
          <ComposeAssist
            editor={() => editorRef.current}
            to={[d.to, d.cc].filter(Boolean).join(", ")}
            subject={d.subject}
            onSubject={(subject) => {
              setD((prev) => ({ ...prev, subject }));
              changed();
            }}
            aiReady={aiReady}
            onNeedAI={onNeedAI}
            panel={aiPanel}
            setPanel={setAIPanel}
          />
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <span className="text-xs text-muted-foreground">
            {d.attachments.length > 0 && `${formatSize(totalSize)} of 25 MB · `}Ctrl+Enter to send
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="ml-auto" onClick={discard} aria-label="Discard draft">
                <Trash2 />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Discard draft</TooltipContent>
          </Tooltip>
        </div>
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
