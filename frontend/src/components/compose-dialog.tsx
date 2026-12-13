import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/react";
import {
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  Loader2,
  Maximize2,
  Minimize2,
  Paperclip,
  PictureInPicture2,
  PanelBottomClose,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useAccounts } from "@/lib/accounts";
import { ItemButton } from "@/components/ui/item-button";
import { Chip } from "@/components/chip";
import { ErrorBox } from "@/components/error-box";
import { IconButton, Tip } from "@/components/tip";
import { RichEditor, editorPlainText } from "@/components/rich-editor";
import { RecipientInput } from "@/components/recipient-input";
import { ComposeAssist } from "@/components/ai";
import { confirmDialog, promptDialog } from "@/components/app-dialogs";
import { formatSnooze, SendLaterDialog } from "@/components/snooze";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { formatAddresses, parseAddresses, unique } from "@/lib/addresses";
import { errorMessage, formatFullDate } from "@/lib/format";
import { getPrefs, setComposing, setPrefs, usePrefs } from "@/lib/prefs";
import { notifyError } from "@/lib/notify";
import { useReplyDock } from "@/lib/reply-dock";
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

/** Gmail's limit for the size of the whole message, attachments included. */
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** What that leaves for the files themselves, once base64 has added a third. */
const MAX_FILE_BYTES = MAX_ATTACHMENT_BYTES * 0.72;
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
  account: "", // the first account
  draftId: "",
  to: "",
  cc: "",
  bcc: "",
  subject: "",
  html: "",
  text: "",
  attachments: [],
  attachmentsUnchanged: false,
  threadId: "",
  inReplyTo: "",
  references: "",
  scheduledAt: 0,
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

/**
 * The compose window. It floats over the app, which stays usable behind it.
 * A reply or forward from the conversation open in the reading pane is
 * written in place, at the bottom of that conversation, until popped out.
 */
export function ComposeWindow({ mode, draft, anchor, onClose, onQueued, aiReady, onNeedAI, ref }: {
  mode: ComposeMode;
  draft: Draft | null; // null = closed
  /** The open row this reply or forward was started from, if any. */
  anchor?: string | null;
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
  const [sendLaterOpen, setSendLaterOpen] = useState(false);
  /** When the draft was scheduled to go out before it was opened, else 0. */
  const [wasScheduled, setWasScheduled] = useState(0);
  const [poppedOut, setPoppedOut] = useState(false);
  const prefs = usePrefs();
  // With several accounts, a From picker; changing it moves the draft there.
  const senders = useAccounts().filter((a) => a.signedIn);
  const initialText = useRef(""); // body text before any edits (e.g. a signature)
  const open = draft !== null;

  // In place while its conversation is open; the window moves (rather than
  // re-rendering) between there and the app, so nothing typed is lost.
  const dock = useReplyDock();
  const canDock = !!anchor && dock?.rowId === anchor && mode !== "new" && mode !== "draft";
  const docked = canDock && !poppedOut;
  const [host] = useState(() => document.createElement("div"));
  useLayoutEffect(() => {
    const target = docked && dock ? dock.el : document.body;
    if (host.parentElement !== target) target.appendChild(host);
  }, [docked, dock, host]);
  useEffect(() => () => host.remove(), [host]);

  useEffect(() => {
    setComposing(open && !docked);
    return () => setComposing(false);
  }, [open, docked]);

  const editorRef = useRef<Editor | null>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const dRef = useRef(d); // latest fields, for saves that run after a delay
  const draftIdRef = useRef("");
  const version = useRef(0); // bumped on every edit
  const savedVersion = useRef(0);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // `sending` only updates on the next render, so two quick Ctrl+Enter presses
  // would both get past a state check. This one is set synchronously.
  const sendingRef = useRef(false);
  // Set when the attachments change, cleared once a save has stored them.
  const attachmentsDirty = useRef(false);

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
    sendingRef.current = false;
    attachmentsDirty.current = false;
    setShowCcBcc(Boolean(initial.cc || initial.bcc || unfinished.cc || unfinished.bcc));
    setError(null);
    setSending(false);
    setAIPanel(null);
    setMinimized(false);
    setPoppedOut(false);
    setSaveState(initial.draftId ? "saved" : "idle");
    setWasScheduled(draft.scheduledAt ?? 0);
    setSendLaterOpen(false);
    setSession((s) => s + 1);
    const focusTimer = setTimeout(() => {
      focusInitial();
      reveal();
    }, 0);
    return () => {
      clearTimeout(timer.current);
      clearTimeout(focusTimer);
    };
    // mode is set together with draft by the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  /** Scrolls a reply written in place into view. */
  function reveal() {
    if (host.parentElement && host.parentElement !== document.body) host.scrollIntoView({ block: "nearest" });
  }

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
      attachmentsUnchanged: !attachmentsDirty.current,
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
        // Only if nothing changed meanwhile: an edit made during the save may
        // have added files this one did not store.
        if (version.current === target) attachmentsDirty.current = false;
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

  function setField(field: RecipientField | "subject" | "account", value: string) {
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
    const list = Array.from(files);
    if (list.length === 0) return;
    // Checked against the file sizes before anything is read, so a 25 MB
    // drop is turned down instead of being held in memory as base64 first.
    let total = dRef.current.attachments.reduce((n, a) => n + attachmentSize(a), 0);
    const added: DraftAttachment[] = [];
    const rejected: string[] = [];
    try {
      for (const file of list) {
        if (total + file.size > MAX_FILE_BYTES) {
          rejected.push(file.name);
          continue;
        }
        added.push(await readFile(file));
        total += file.size;
      }
    } catch (e) {
      toast.error(errorMessage(e));
      return;
    }
    if (rejected.length > 0) {
      toast.error(`${rejected.join(", ")} would take the attachments over Gmail's 25 MB limit.`);
    }
    if (added.length === 0) return;
    attachmentsDirty.current = true;
    dRef.current = { ...dRef.current, attachments: [...dRef.current.attachments, ...added] };
    setD((prev) => ({ ...prev, attachments: [...prev.attachments, ...added] }));
    changed();
  }

  function removeAttachment(index: number) {
    attachmentsDirty.current = true;
    dRef.current = { ...dRef.current, attachments: dRef.current.attachments.filter((_, i) => i !== index) };
    setD((prev) => ({ ...prev, attachments: prev.attachments.filter((_, i) => i !== index) }));
    changed();
  }

  /** Checks the message can go; returns it, or null (with the reason shown). */
  async function ready(verb: string): Promise<EditDraft | null> {
    for (const field of RECIPIENT_FIELDS) {
      const { rest } = parseAddresses(typedRef.current[field]);
      if (rest) {
        if (field !== "to") setShowCcBcc(true);
        setError(`“${rest}” in ${FIELD_NAMES[field]} isn't a complete email address.`);
        return null;
      }
    }
    const s = snapshot();
    if (!s.to.trim() && !s.cc.trim() && !s.bcc.trim()) {
      setError("Add at least one recipient.");
      return null;
    }
    if (
      !s.subject.trim() &&
      !(await confirmDialog({
        title: `${verb} without a subject?`,
        description: "The subject line is empty.",
        confirmLabel: `${verb} anyway`,
      }))
    ) {
      return null;
    }
    return s;
  }

  async function send() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    const s = await ready("Send");
    if (!s) {
      sendingRef.current = false;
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
      sendingRef.current = false;
    }
  }

  /** Saves the message to Drafts and sends it at `at` (unix ms). */
  async function scheduleSend(at: number) {
    if (sendingRef.current) return;
    sendingRef.current = true;
    const s = await ready("Schedule");
    if (!s) {
      sendingRef.current = false;
      return;
    }
    clearTimeout(timer.current);
    setSending(true);
    setError(null);
    try {
      await saveChain.current.catch(() => {});
      const message = { ...s, draftId: draftIdRef.current };
      const messageId = await MailService.ScheduleSend(message, at);
      onClose();
      toast(`Scheduled for ${formatSnooze(at)}`, {
        description: "It's in Scheduled until then.",
        action: {
          label: "Undo",
          onClick: () => {
            MailService.CancelSchedule([messageId])
              .then(() => toast("Not scheduled anymore", { description: "The message is in Drafts." }))
              .catch((e) => notifyError(e));
          },
        },
      });
    } catch (e) {
      setError(errorMessage(e));
      setSending(false);
      sendingRef.current = false;
    }
  }

  /** Inserts a saved reply where the cursor is. */
  function insertTemplate(html: string) {
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed) return;
    ed.chain().focus().insertContent(html).run();
    changed();
  }

  /** Saves what's written (without the quoted message) as a saved reply. */
  async function saveTemplate() {
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed) return;
    const html = withoutQuote(ed.getHTML());
    if (!new DOMParser().parseFromString(html, "text/html").body.textContent?.trim()) {
      toast("Write something first", { description: "Saved replies keep the text of the message, without the quote." });
      return;
    }
    const name = await promptDialog({
      title: "Save as a saved reply",
      description: "Insert it into any message later. Manage saved replies in Settings.",
      label: "Name",
      defaultValue: dRef.current.subject.replace(/^(re|fwd?):\s*/i, ""),
      confirmLabel: "Save",
    });
    if (!name?.trim()) return;
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    setPrefs({ templates: [...getPrefs().templates, { id, name: name.trim(), html }] });
    toast(`Saved “${name.trim()}”`);
  }

  /** Closing keeps the work as a Gmail draft (with a Discard option). */
  async function close(): Promise<boolean> {
    if (sendingRef.current) return false;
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
      setTimeout(() => {
        focusInitial();
        reveal();
      }, 0);
    },
    draftId: () => draftIdRef.current,
  }));

  async function discard() {
    if (sendingRef.current) return;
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
  const inline = docked && !minimized;
  const status =
    saveState === "saving" ? "Saving…" : saveState === "saved" ? "Draft saved" : saveState === "error" ? "Couldn't save draft" : "";
  return createPortal(
    <section
      data-compose
      aria-label={`Compose: ${TITLES[mode]}`}
      tabIndex={-1}
      className={cn(
        "flex flex-col bg-popover text-popover-foreground outline-none",
        inline
          ? "scroll-mb-4 rounded-xl border shadow-sm"
          : "fixed right-4 bottom-0 z-30 rounded-t-xl shadow-2xl ring-1 ring-foreground/15",
        !inline &&
          (minimized
            ? "w-80 max-w-[calc(100vw-2rem)]"
            : expanded
              ? "top-12 bottom-4 left-4 mx-auto w-auto max-w-5xl rounded-b-xl"
              : "h-[min(38rem,calc(100vh-3.5rem))] w-[min(36rem,calc(100vw-2rem))]"),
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
      <header className="flex h-10 shrink-0 items-center gap-0.5 rounded-t-xl border-b border-sidebar-border bg-sidebar pr-1 pl-4">
        {inline ? (
          <div className="flex h-full min-w-0 flex-1 items-center gap-3">
            <span className="truncate text-sm font-medium">{TITLES[mode]}</span>
          </div>
        ) : (
          <ItemButton
            className="flex h-full min-w-0 flex-1 items-center gap-3"
            aria-expanded={!minimized}
            onClick={() => setMinimized(!minimized)}
          >
            <span className="truncate text-sm font-medium">{(minimized && d.subject) || TITLES[mode]}</span>
            {minimized && <span className="shrink-0 text-xs text-muted-foreground" aria-live="polite">{status}</span>}
          </ItemButton>
        )}
        {inline ? (
          <IconButton label="Pop out into a window" onClick={() => setPoppedOut(true)}>
            <PictureInPicture2 />
          </IconButton>
        ) : (
          <>
            {canDock && !minimized && (
              <IconButton
                label="Put back in the conversation"
                onClick={() => {
                  setPoppedOut(false);
                  setExpanded(false);
                  setTimeout(reveal, 0);
                }}
              >
                <PanelBottomClose />
              </IconButton>
            )}
            <IconButton label={minimized ? "Restore" : "Minimize"} onClick={() => setMinimized(!minimized)}>
              {minimized ? <ChevronUp /> : <ChevronDown />}
            </IconButton>
            {!minimized && (
              <IconButton label={expanded ? "Smaller window" : "Larger window"} onClick={() => setExpanded(!expanded)}>
                {expanded ? <Minimize2 /> : <Maximize2 />}
              </IconButton>
            )}
          </>
        )}
        <IconButton label="Save and close (Esc)" onClick={() => void close()}>
          <X />
        </IconButton>
      </header>

      {/* Kept mounted while minimized, so nothing typed is lost. */}
      <div className={cn("flex min-h-0 flex-1 flex-col gap-3 p-4", minimized && "hidden")}>
        <div className="space-y-2">
          {senders.length > 1 && (
            <Field label="From">
              <Select value={d.account || senders[0].key} onValueChange={(v) => setField("account", v)}>
                <SelectTrigger aria-label="From" className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {senders.map((a) => (
                    <SelectItem key={a.key} value={a.key}>
                      {a.name ? `${a.name} <${a.email}>` : a.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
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
          {/* A reply in place keeps the conversation's subject; pop out to change it. */}
          {!(inline && (mode === "reply" || mode === "replyAll")) && (
            <Field label="Subject">
              <Input value={d.subject} onChange={(e) => setField("subject", e.target.value)} aria-label="Subject" />
            </Field>
          )}
        </div>

        {session > 0 && (
          <RichEditor
            key={session}
            initialHTML={draft.html}
            editable={!sending}
            onChange={changed}
            onReady={(e) => {
              editorRef.current = e;
              initialText.current = draft.draftId ? "" : editorPlainText(e).trim();
              setTimeout(focusInitial, 0);
            }}
            className={cn("flex-1", inline ? "min-h-40" : "min-h-32")}
          />
        )}

        {d.attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {d.attachments.map((a, i) => (
              <Chip key={i} name={a.filename} onRemove={() => removeAttachment(i)} className="gap-2 border py-1 pr-1">
                <Paperclip className="size-3.5 text-muted-foreground" />
                <span className="max-w-48 truncate">{a.filename}</span>
                <span className="text-xs text-muted-foreground">{formatSize(attachmentSize(a))}</span>
              </Chip>
            ))}
          </div>
        )}

        {wasScheduled > 0 && (
          <p className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
            <Clock className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1">
              This was scheduled for {formatFullDate(wasScheduled)}. Editing cancelled that: send it now or schedule it
              again.
            </span>
          </p>
        )}

        {error && <ErrorBox text={error} />}

        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t pt-3">
          <div className="flex">
            <Button onClick={send} disabled={sending} className="rounded-r-none">
              {sending ? <Loader2 className="animate-spin" /> : <Send />}
              Send
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  disabled={sending}
                  size="icon"
                  className="rounded-l-none border-l border-primary-foreground/25"
                  aria-label="More send options"
                >
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" side="top" className="min-w-44">
                <DropdownMenuItem onSelect={() => setSendLaterOpen(true)}>
                  <Clock /> Schedule send…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <span
            role="status"
            className={cn("text-xs empty:hidden", saveState === "error" ? "text-destructive" : "text-muted-foreground")}
          >
            {status}
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton size="icon" label="Saved replies">
                <FileText />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="max-h-80 w-64 overflow-y-auto">
              <DropdownMenuLabel>Saved replies</DropdownMenuLabel>
              {prefs.templates.length === 0 && (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">None yet. Write one, then save it here.</p>
              )}
              {prefs.templates.map((t) => (
                <DropdownMenuItem key={t.id} onSelect={() => insertTemplate(t.html)}>
                  <FileText /> <span className="truncate">{t.name}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void saveTemplate()}>
                <BookmarkPlus /> Save this as a saved reply…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <IconButton
            size="icon"
            label="Attach files"
            tip="Attach files (or drop them here)"
            onClick={() => fileRef.current?.click()}
          >
            <Paperclip />
          </IconButton>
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
            {d.attachments.length > 0 && (
              <>
                <Tip label="Gmail's 25 MB limit covers the whole message, so about 18 MB of files fit once they are encoded.">
                  <span className="underline decoration-dotted underline-offset-2">
                    {formatSize(totalSize)} of 25 MB
                  </span>
                </Tip>
                {" · "}
              </>
            )}
            Ctrl+Enter to send
          </span>
          <IconButton size="icon" className="ml-auto" label="Discard draft" onClick={discard}>
            <Trash2 />
          </IconButton>
        </div>
      </div>
      <SendLaterDialog open={sendLaterOpen} onPick={(at) => void scheduleSend(at)} onClose={() => setSendLaterOpen(false)} />
    </section>,
    host,
  );
}

/** A reply's own text: the quoted message (and its "… wrote:" line) left out. */
function withoutQuote(html: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const q of doc.body.querySelectorAll("blockquote")) {
    const intro = q.previousElementSibling;
    if (intro && /wrote:\s*$|forwarded message/i.test(intro.textContent ?? "")) intro.remove();
    q.remove();
  }
  // Drop trailing empty paragraphs.
  let last = doc.body.lastElementChild;
  while (last && last.tagName === "P" && !last.textContent?.trim() && !last.querySelector("img")) {
    last.remove();
    last = doc.body.lastElementChild;
  }
  return doc.body.innerHTML;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <span className="w-14 shrink-0 pt-1.5 text-sm text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
