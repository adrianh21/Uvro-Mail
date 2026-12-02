import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { Editor } from "@tiptap/react";
import { ChevronDown, ChevronUp, Loader2, Maximize2, Minimize2, Paperclip, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RichEditor, editorPlainText } from "@/components/rich-editor";
import { RecipientInput } from "@/components/recipient-input";
import { ComposeAssist } from "@/components/ai";
import { confirmDialog } from "@/components/app-dialogs";
import { cn } from "@/lib/utils";
import { formatAddresses, parseAddresses, unique } from "@/lib/addresses";
import { errorMessage } from "@/lib/format";
import { getPrefs, setComposing } from "@/lib/prefs";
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

const RECIPIENT_FIELDS = ["to", "cc", "bcc"] as const;
type RecipientField = (typeof RECIPIENT_FIELDS)[number];
const FIELD_NAMES: Record<RecipientField, string> = { to: "To", cc: "Cc", bcc: "Bcc" };
const NO_TEXT: Record<RecipientField, string> = { to: "", cc: "", bcc: "" };

/** Draft as edited in the window: attachments are always an array. */
export type EditDraft = Omit<Draft, "attachments"> & { attachments: DraftAttachment[] };

export type ComposeHandle = {
  /** Closes the window, saving its draft. Resolves to false if it stayed open. */
  close: () => Promise<boolean>;
  /** Brings the window back up and focuses it. */
  show: () => void;
  /** The Gmail draft being edited ("" if not saved yet). */
  draftId: () => string;
};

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

/** The compose window. It floats over the app, which stays usable behind it. */
export function ComposeWindow({ mode, draft, onClose, onQueued, aiReady, onNeedAI, ref }: {
  mode: ComposeMode;
  draft: Draft | null; // null = closed
  onClose: () => void;
  /** The message is on its way, and can be undone for a few seconds. */
  onQueued: (id: string, sent: EditDraft, mode: ComposeMode) => void;
  ref?: Ref<ComposeHandle>;
  aiReady: boolean;
  onNeedAI: () => void;
}) {
  const [aiPanel, setAIPanel] = useState<"write" | "rewrite" | null>(null);
  const [d, setD] = useState<EditDraft>(EMPTY_DRAFT);
  const [typed, setTyped] = useState(NO_TEXT); // recipients not finished yet
  const typedRef = useRef(typed);
  const [showCcBcc, setShowCcBcc] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [dragging, setDragging] = useState(false);
  const [session, setSession] = useState(0); // remounts the editor per draft
  const [minimized, setMinimized] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const initialText = useRef(""); // body text before any edits (e.g. a signature)
  const open = draft !== null;

  useEffect(() => {
    setComposing(open);
    return () => setComposing(false);
  }, [open]);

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

  // Load a new draft into the window.
  useEffect(() => {
    if (!draft) return;
    const initial = { ...EMPTY_DRAFT, ...draft, attachments: draft.attachments ?? [] };
    const unfinished = { ...NO_TEXT };
    for (const field of RECIPIENT_FIELDS) {
      const { contacts, rest } = parseAddresses(initial[field]);
      initial[field] = formatAddresses(contacts);
      unfinished[field] = rest;
    }
    setTyped(unfinished);
    typedRef.current = unfinished;
    setD(initial);
    dRef.current = initial;
    draftIdRef.current = initial.draftId;
    version.current = 0;
    savedVersion.current = 0;
    setShowCcBcc(Boolean(initial.cc || initial.bcc || unfinished.cc || unfinished.bcc));
    setError(null);
    setSending(false);
    setAIPanel(null);
    setMinimized(false);
    setSaveState(initial.draftId ? "saved" : "idle");
    setSession((s) => s + 1);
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

  /** Recipients including complete addresses still being typed. */
  function recipients() {
    const out = { to: "", cc: "", bcc: "" };
    for (const field of RECIPIENT_FIELDS) {
      const chips = parseAddresses(dRef.current[field]).contacts;
      out[field] = formatAddresses(unique([...chips, ...parseAddresses(typedRef.current[field]).contacts]));
    }
    return out;
  }

  /** The draft as it should be sent or saved right now. */
  function snapshot(): EditDraft {
    const editor = editorRef.current;
    const empty = !editor || editor.isEmpty;
    return {
      ...dRef.current,
      ...recipients(),
      draftId: draftIdRef.current,
      html: empty ? "" : editor!.getHTML(),
      text: empty ? "" : editorPlainText(editor!),
    };
  }

  /** Whether you wrote anything (a signature alone doesn't count). */
  function hasText(s: EditDraft) {
    const text = s.text.trim();
    return text !== "" && text !== initialText.current;
  }

  function isBlank(s: EditDraft) {
    return !s.to.trim() && !s.cc.trim() && !s.bcc.trim() && !s.subject.trim() && !hasText(s) && s.attachments.length === 0;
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

  function setField(field: RecipientField | "subject", value: string) {
    dRef.current = { ...dRef.current, [field]: value }; // sending may follow before the next render
    setD((prev) => ({ ...prev, [field]: value }));
    changed();
  }

  function setTypedText(field: RecipientField, value: string) {
    typedRef.current = { ...typedRef.current, [field]: value };
    setTyped(typedRef.current);
    changed();
  }

  const recipientProps = (field: RecipientField) => ({
    label: FIELD_NAMES[field],
    value: d[field],
    text: typed[field],
    onValue: (v: string) => setField(field, v),
    onText: (t: string) => setTypedText(field, t),
    exclude: RECIPIENT_FIELDS.filter((x) => x !== field && d[x]).map((x) => d[x]).join(", "),
  });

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
    if (sending) return;
    for (const field of RECIPIENT_FIELDS) {
      const { rest } = parseAddresses(typedRef.current[field]);
      if (rest) {
        if (field !== "to") setShowCcBcc(true);
        setError(`“${rest}” in ${FIELD_NAMES[field]} isn't a complete email address.`);
        return;
      }
    }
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
      // Keep an up-to-date copy in Drafts until it's really sent.
      await save();
      const message = { ...s, draftId: draftIdRef.current };
      const queued = await MailService.QueueSend(message, getPrefs().undoSeconds);
      onClose();
      onQueued(queued.id, { ...message, draftId: queued.draftId }, mode);
    } catch (e) {
      setError(errorMessage(e));
      setSending(false);
    }
  }

  /** Closing keeps the work as a Gmail draft (with a Discard option). */
  async function close(): Promise<boolean> {
    if (sending) return false;
    clearTimeout(timer.current);
    const s = snapshot();
    if (isBlank(s) && !draftIdRef.current) {
      onClose();
      return true;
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
      if (!discard) return false;
      onClose();
      return true;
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
    return true;
  }

  useImperativeHandle(ref, () => ({
    close,
    show: () => {
      setMinimized(false);
      setTimeout(focusInitial, 0);
    },
    draftId: () => draftIdRef.current,
  }));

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

  /** Ctrl+Enter sends and Esc closes. Returns whether the key was used. */
  function windowKey(e: React.KeyboardEvent<HTMLElement>) {
    // Not for menus and dialogs opened from here.
    if (!e.currentTarget.contains(e.target as Node)) return false;
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      send();
      return true;
    }
    if (e.key === "Escape") {
      // Esc closes suggestions or the AI prompt first, then the window.
      if (document.querySelector("[data-recipient-suggestions]")) return false;
      e.preventDefault();
      if (aiPanel) setAIPanel(null);
      else close();
      return true;
    }
    return false;
  }

  if (!open) return null;
  const status =
    saveState === "saving" ? "Saving…" : saveState === "saved" ? "Draft saved" : saveState === "error" ? "Couldn't save draft" : "";
  return (
    <section
      data-compose
      aria-label={`Compose: ${TITLES[mode]}`}
      tabIndex={-1}
      className={cn(
        "fixed right-4 bottom-0 z-30 flex flex-col rounded-t-xl bg-popover text-popover-foreground shadow-2xl ring-1 ring-foreground/15 outline-none",
        minimized
          ? "w-80 max-w-[calc(100vw-2rem)]"
          : expanded
            ? "top-12 bottom-4 left-4 mx-auto w-auto max-w-5xl rounded-b-xl"
            : "h-[min(38rem,calc(100vh-3.5rem))] w-[min(36rem,calc(100vw-2rem))]",
        dragging && "ring-2 ring-primary",
      )}
      onKeyDownCapture={(e) => {
        // The editor marks every Enter and Esc as used, even when it does
        // nothing with them, so take these two before it sees them.
        if ((e.target as Element).closest?.(".ProseMirror") && windowKey(e)) e.stopPropagation();
      }}
      onKeyDown={(e) => {
        // Not keys already used.
        if (!e.defaultPrevented) windowKey(e);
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
      <header className="flex h-10 shrink-0 items-center gap-0.5 rounded-t-xl bg-muted pr-1 pl-4">
        <button
          type="button"
          className="flex h-full min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:underline"
          aria-expanded={!minimized}
          onClick={() => setMinimized(!minimized)}
        >
          <span className="truncate text-sm font-medium">{(minimized && d.subject) || TITLES[mode]}</span>
          <span className="shrink-0 text-xs text-muted-foreground" aria-live="polite">
            {status}
          </span>
        </button>
        <HeaderButton label={minimized ? "Restore" : "Minimize"} onClick={() => setMinimized(!minimized)}>
          {minimized ? <ChevronUp /> : <ChevronDown />}
        </HeaderButton>
        {!minimized && (
          <HeaderButton label={expanded ? "Smaller window" : "Larger window"} onClick={() => setExpanded(!expanded)}>
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </HeaderButton>
        )}
        <HeaderButton label="Save and close (Esc)" onClick={() => void close()}>
          <X />
        </HeaderButton>
      </header>

      {/* Kept mounted while minimized, so nothing typed is lost. */}
      <div className={cn("flex min-h-0 flex-1 flex-col gap-3 p-4", minimized && "hidden")}>
        <div className="space-y-2">
          <Field label="To">
            <RecipientInput key={`to-${session}`} inputRef={toRef} {...recipientProps("to")} />
            {!showCcBcc && (
              <Button variant="ghost" size="sm" onClick={() => setShowCcBcc(true)}>
                Cc/Bcc
              </Button>
            )}
          </Field>
          {showCcBcc && (
            <>
              <Field label="Cc">
                <RecipientInput key={`cc-${session}`} {...recipientProps("cc")} />
              </Field>
              <Field label="Bcc">
                <RecipientInput key={`bcc-${session}`} {...recipientProps("bcc")} />
              </Field>
            </>
          )}
          <Field label="Subject">
            <Input value={d.subject} onChange={(e) => setField("subject", e.target.value)} aria-label="Subject" />
          </Field>
        </div>

        {session > 0 && (
          <RichEditor
            key={session}
            initialHTML={draft.html}
            onChange={changed}
            onReady={(e) => {
              editorRef.current = e;
              initialText.current = draft.draftId ? "" : editorPlainText(e).trim();
              setTimeout(focusInitial, 0);
            }}
            className="min-h-32 flex-1"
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
      </div>
    </section>
  );
}

function HeaderButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Button type="button" variant="ghost" size="icon-sm" onClick={onClick} aria-label={label} title={label}>
      {children}
    </Button>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span className="w-14 shrink-0 pt-1.5 text-sm text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
