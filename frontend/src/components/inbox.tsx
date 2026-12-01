import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertCircle,
  Archive,
  ChevronsUpDown,
  FileText,
  Inbox as InboxIcon,
  Keyboard,
  Loader2,
  LogOut,
  Mail,
  MailOpen,
  Mails,
  PanelLeft,
  PenSquare,
  RefreshCw,
  Search as SearchIcon,
  Send,
  Sparkles,
  Star,
  StarOff,
  Tag,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { errorMessage, formatMailDate, initials } from "@/lib/format";
import { notifyError } from "@/lib/notify";
import { LIST, SIDEBAR, usePanes } from "@/lib/panes";
import { useShortcuts, type ShortcutMap } from "@/lib/shortcuts";
import { LabelDot, MessageView, type MessageActions, type MessageViewHandle } from "@/components/message-view";
import {
  ComposeDialog,
  EMPTY_DRAFT,
  type ComposeHandle,
  type ComposeMode,
  type EditDraft,
} from "@/components/compose-dialog";
import { PaneResizer } from "@/components/pane-resizer";
import { ShortcutsDialog } from "@/components/shortcuts-dialog";
import { confirmDialog } from "@/components/app-dialogs";
import { AIReplyDialog, AISettingsDialog, TriageDialog, type TriagePlan } from "@/components/ai";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type {
  AIStatus,
  Draft,
  Label,
  MessageSummary,
  SearchResult,
  SendResult,
  SyncStatus,
} from "../../bindings/uvromail/internal/mail/models";

const PAGE_SIZE = 50;

// How long a message must stay open before it counts as read, when you got
// there with the keyboard or because the previous message was removed.
const READ_DELAY_MS = 1000;

const SYSTEM_VIEWS = [
  { id: "INBOX", name: "Inbox", icon: InboxIcon },
  { id: "STARRED", name: "Starred", icon: Star },
  { id: "SENT", name: "Sent", icon: Send },
  { id: "DRAFT", name: "Drafts", icon: FileText },
  { id: "ALL", name: "All Mail", icon: Mails },
  { id: "TRASH", name: "Trash", icon: Trash2 },
];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const isDraft = (m: MessageSummary) => !!m.labels?.includes("DRAFT") && !m.labels?.includes("SENT");

export function Inbox({ email, onSignOut }: { email: string; onSignOut: () => void }) {
  const [view, setView] = useState("INBOX");
  const [labels, setLabels] = useState<Label[]>([]);
  const [messages, setMessages] = useState<MessageSummary[]>([]);
  const [nextPage, setNextPage] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<ListError | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MessageSummary[] | null>(null);
  const [compose, setCompose] = useState<{ mode: ComposeMode; draft: Draft | null }>({ mode: "new", draft: null });
  const [helpOpen, setHelpOpen] = useState(false);
  const [ai, setAI] = useState<AIStatus | null>(null);
  const [aiSettingsOpen, setAISettingsOpen] = useState(false);
  const [aiReplyFor, setAIReplyFor] = useState<string | null>(null);
  const [triageOpen, setTriageOpen] = useState(false);
  const [aiMode, setAIMode] = useState(false); // search box asks Claude instead of keyword search
  const [aiResults, setAIResults] = useState<SearchResult[] | null>(null);
  const [aiSearching, setAISearching] = useState(false);

  const viewRef = useRef(view);
  const countRef = useRef(PAGE_SIZE); // rows to keep when reloading after a sync
  const queryRef = useRef("");
  const reloadSeq = useRef(0);
  const anchor = useRef<number | null>(null); // for shift-click ranges
  const loadingMoreRef = useRef(false);
  const lastUndo = useRef<{ run: () => void; toastId: string | number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const viewHandle = useRef<MessageViewHandle | null>(null);
  // The open message, readable before React re-renders (fast key repeat).
  const cursor = useRef<string | null>(null);
  cursor.current = selectedId;
  const composeHandle = useRef<ComposeHandle>(null);
  const composeOpen = useRef(false);
  composeOpen.current = compose.draft !== null;
  const outgoing = useRef(new Map<string, Outgoing>()); // messages that can still be undone
  const readTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(readTimer.current), []);
  const layoutRef = useRef<HTMLDivElement>(null);
  const panes = usePanes(layoutRef);

  useEffect(() => {
    countRef.current = Math.max(PAGE_SIZE, messages.length);
  }, [messages.length]);

  const reload = useCallback(async () => {
    const seq = ++reloadSeq.current;
    try {
      const page = await MailService.ListMessages(viewRef.current, "", countRef.current);
      if (seq !== reloadSeq.current) return; // a newer reload won
      setMessages(page.messages ?? []);
      setNextPage(page.nextPageToken);
      setError(null);
    } catch (e) {
      if (seq === reloadSeq.current) setError({ text: errorMessage(e), retry: "reload" });
    } finally {
      if (seq === reloadSeq.current) setLoaded(true);
    }
  }, []);

  const loadLabels = useCallback(() => {
    MailService.ListLabels()
      .then((l) => setLabels(l ?? []))
      .catch(() => {});
  }, []);

  const runSearch = useCallback(async (q: string) => {
    try {
      const found = await MailService.Search(q);
      if (queryRef.current !== q) return;
      setResults(found ?? []);
      setError(null);
    } catch (e) {
      if (queryRef.current === q) setError({ text: errorMessage(e), retry: "search" });
    }
  }, []);

  // Live updates from the sync engine (and from our own actions).
  useEffect(() => {
    MailService.GetAIStatus()
      .then(setAI)
      .catch(() => {});
    loadLabels();
    MailService.GetSyncStatus().then(setSync);
    const offChanged = Events.On("mail:changed", () => {
      reload();
      loadLabels();
      if (queryRef.current) runSearch(queryRef.current);
    });
    const offStatus = Events.On("sync:status", (ev) => setSync(ev.data));
    const offSent = Events.On("send:done", (ev) => onSendDone(ev.data));
    return () => {
      offSent();
      offChanged();
      offStatus();
    };
    // onSendDone only touches refs, setters and toasts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, loadLabels, runSearch]);

  // Switching views.
  useEffect(() => {
    viewRef.current = view;
    countRef.current = PAGE_SIZE;
    setMessages([]);
    setNextPage("");
    setLoaded(false);
    setSelectedId(null);
    setChecked(new Set());
    anchor.current = null;
    scrollRef.current?.scrollTo({ top: 0 });
    reload();
  }, [view, reload]);

  // Debounced search.
  useEffect(() => {
    const q = query.trim();
    queryRef.current = q;
    setChecked(new Set());
    anchor.current = null;
    if (!q) {
      setError((e) => (e?.retry === "search" ? null : e));
      setResults(null);
      setAIResults(null);
      return;
    }
    if (aiMode) return; // AI search runs on Enter, not on every keystroke
    const timer = setTimeout(() => runSearch(q), 200);
    return () => clearTimeout(timer);
  }, [query, runSearch, aiMode]);

  const searching = results !== null || aiResults !== null;
  const aiList = useMemo(() => aiResults?.map((r) => r.message) ?? null, [aiResults]);
  const list = aiList ?? results ?? messages;
  // For actions that run later (Undo, Retry, timers) and need the current rows.
  const listRef = useRef(list);
  listRef.current = list;
  const aiNotes = useMemo(() => new Map((aiResults ?? []).map((r) => [r.message.id, r.reason])), [aiResults]);

  // Drop checks for rows that disappeared (e.g. after a sync).
  useEffect(() => {
    setChecked((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(list.map((m) => m.id));
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [list]);

  async function loadMore() {
    if (!nextPage || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const forView = view;
    const seq = reloadSeq.current;
    try {
      const page = await MailService.ListMessages(forView, nextPage, PAGE_SIZE);
      // Drop the page if the view changed or a reload replaced the list meanwhile.
      if (viewRef.current !== forView || reloadSeq.current !== seq) return;
      setMessages((m) => {
        const have = new Set(m.map((x) => x.id));
        return [...m, ...(page.messages ?? []).filter((x) => !have.has(x.id))];
      });
      setNextPage(page.nextPageToken);
      setError(null);
    } catch (e) {
      if (viewRef.current === forView) setError({ text: errorMessage(e), retry: "more" });
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }

  // Only the rows on screen are rendered; more pages load as you near the end.
  const virtualizer = useVirtualizer({
    count: list.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 84,
    overscan: 10,
    getItemKey: (i) => list[i].id,
  });
  const virtualRows = virtualizer.getVirtualItems();
  const lastVisible = virtualRows.length ? virtualRows[virtualRows.length - 1].index : -1;
  useEffect(() => {
    if (!searching && loaded && nextPage && lastVisible >= list.length - 15) loadMore();
    // loadMore reads the latest state itself; re-run only when these change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastVisible, list.length, nextPage, loaded, searching]);

  function patch(ids: string[], change: (m: MessageSummary) => Partial<MessageSummary>) {
    const set = new Set(ids);
    const update = (l: MessageSummary[]) => l.map((x) => (set.has(x.id) ? { ...x, ...change(x) } : x));
    setMessages(update);
    setResults((r) => (r ? update(r) : r));
    setAIResults((r) =>
      r ? r.map((x) => (set.has(x.message.id) ? { ...x, message: { ...x.message, ...change(x.message) } } : x)) : r,
    );
  }

  /** Opens a message in the reading pane (drafts too, read-only). */
  function openMessage(m: MessageSummary) {
    select(m);
  }

  /** Opens a draft in the editor. */
  async function editDraft(id: string) {
    setSelectedId(id);
    try {
      setCompose({ mode: "draft", draft: await MailService.OpenDraft(id) });
    } catch (e) {
      notifyError(e, () => editDraft(id));
    }
  }

  /**
   * Shows a message in the reading pane (drafts are shown read-only).
   * "soon" marks it read only if it's still open after READ_DELAY_MS, so
   * skimming with the keyboard doesn't mark everything on the way.
   */
  function select(m: MessageSummary, markRead: "now" | "soon" | "never" = "now") {
    clearTimeout(readTimer.current);
    cursor.current = m.id;
    setSelectedId(m.id);
    if (!m.unread || markRead === "never") return;
    if (markRead === "now") markOpened(m.id);
    else {
      readTimer.current = setTimeout(() => {
        if (cursor.current === m.id) markOpened(m.id);
      }, READ_DELAY_MS);
    }
  }

  function markOpened(id: string) {
    patch([id], () => ({ unread: false }));
    MailService.SetUnread([id], false).catch((e) => {
      patch([id], () => ({ unread: true }));
      notifyError(e);
    });
  }

  /** Removes messages from the visible list; opens the next one if needed. */
  function removeFromList(ids: string[]) {
    const gone = new Set(ids);
    const open = cursor.current;
    if (open && gone.has(open)) {
      const rows = listRef.current;
      const idx = rows.findIndex((m) => m.id === open);
      const after = rows.slice(idx + 1).find((m) => !gone.has(m.id));
      const before = rows.slice(0, Math.max(0, idx)).reverse().find((m) => !gone.has(m.id));
      const next = ids.length === 1 && idx >= 0 ? (after ?? before) : undefined;
      if (next) select(next, "soon");
      else setSelectedId(null);
    }
    const drop = (l: MessageSummary[]) => l.filter((x) => !gone.has(x.id));
    setMessages(drop);
    setResults((r) => (r ? drop(r) : r));
    setAIResults((r) => (r ? r.filter((x) => !gone.has(x.message.id)) : r));
  }

  /** Shows a toast with an Undo button (also bound to Z). */
  function offerUndo(message: string, run: (() => Promise<unknown>) | null) {
    if (!run) {
      lastUndo.current = null; // Z must not reach back past this action
      toast(message);
      return;
    }
    const attempt = () => run().catch((e) => notifyError(e, attempt));
    const entry = {
      run: () => {
        if (lastUndo.current === entry) lastUndo.current = null;
        attempt();
      },
      toastId: "" as string | number,
    };
    entry.toastId = toast(message, {
      description: "Press Z to undo",
      action: { label: "Undo", onClick: entry.run },
    });
    lastUndo.current = entry;
  }

  /**
   * Runs an action with an optimistic list update and an Undo toast. `undo`
   * gets the messages' labels from before the action, so it can put back
   * exactly what changed.
   */
  async function withUndo(opts: {
    ids: string[];
    removeFromView: boolean;
    run: () => Promise<void>;
    undo: (had: (label: string) => string[]) => (() => Promise<unknown>) | null;
    message: string;
  }) {
    const before = labelsOf(opts.ids);
    if (opts.removeFromView) removeFromList(opts.ids);
    setChecked(new Set());
    try {
      const labels = await before;
      await opts.run();
      offerUndo(
        opts.message,
        opts.undo((label) => opts.ids.filter((id) => labels[id]?.includes(label))),
      );
    } catch (e) {
      notifyError(e, () => withUndo(opts));
      reload();
    }
  }

  /** Current labels of messages: from the cache, else from the loaded rows. */
  async function labelsOf(ids: string[]) {
    const rows = new Map(listRef.current.map((m) => [m.id, m.labels ?? []]));
    const cached = (await MailService.GetMessageLabels(ids)) ?? {};
    return Object.fromEntries(ids.map((id) => [id, cached[id] ?? rows.get(id) ?? []]));
  }

  const without = (ids: string[], drop: string[]) => ids.filter((id) => !drop.includes(id));
  const count = (ids: string[], word: string) => (ids.length === 1 ? word : plural(ids.length, "message") + " " + word.toLowerCase());

  const bulk = {
    archive: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: view === "INBOX",
        run: () => MailService.Archive(ids),
        undo: (had) => {
          const back = had("INBOX");
          return back.length ? () => MailService.MoveToInbox(back) : null;
        },
        message: count(ids, "Archived"),
      }),
    moveToInbox: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: false,
        run: () => MailService.MoveToInbox(ids),
        undo: (had) => {
          const back = without(ids, had("INBOX"));
          return back.length ? () => MailService.Archive(back) : null;
        },
        message: count(ids, "Moved to inbox"),
      }),
    trash: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: view !== "TRASH",
        run: () => MailService.Trash(ids),
        undo: (had) => {
          const back = without(ids, had("TRASH"));
          const inbox = without(had("INBOX"), had("TRASH"));
          if (!back.length) return null;
          return async () => {
            await MailService.Untrash(back);
            // Gmail doesn't promise to bring the inbox label back.
            if (inbox.length) await MailService.MoveToInbox(inbox);
          };
        },
        message: count(ids, "Moved to trash"),
      }),
    restore: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: view === "TRASH",
        run: () => MailService.Untrash(ids),
        undo: (had) => {
          const back = had("TRASH");
          return back.length ? () => MailService.Trash(back) : null;
        },
        message: count(ids, "Restored from trash"),
      }),
    setUnread: (ids: string[], unread: boolean) => {
      patch(ids, () => ({ unread }));
      if (unread && selectedId && ids.includes(selectedId)) setSelectedId(null);
      MailService.SetUnread(ids, unread).catch((e) => {
        notifyError(e, () => bulk.setUnread(ids, unread));
        reload();
      });
    },
    setStarred: (ids: string[], starred: boolean) => {
      patch(ids, () => ({ starred }));
      MailService.SetStarred(ids, starred).catch((e) => {
        notifyError(e, () => bulk.setStarred(ids, starred));
        reload();
      });
    },
    toggleLabel: (ids: string[], labelId: string, add: boolean) => {
      patch(ids, (m) => ({
        labels: add ? [...new Set([...(m.labels ?? []), labelId])] : (m.labels ?? []).filter((l) => l !== labelId),
      }));
      MailService.ModifyLabels(ids, add ? [labelId] : [], add ? [] : [labelId]).catch((e) => {
        notifyError(e, () => bulk.toggleLabel(ids, labelId, add));
        reload();
      });
    },
    discardDrafts: async (ids: string[]) => {
      const ok = await confirmDialog({
        title: ids.length === 1 ? "Discard this draft?" : `Discard ${plural(ids.length, "draft")}?`,
        description: `${ids.length === 1 ? "It" : "They"}'ll be deleted from Gmail. This can't be undone.`,
        confirmLabel: "Discard",
        destructive: true,
      });
      if (!ok) return;
      removeFromList(ids);
      setChecked(new Set());
      try {
        await MailService.DiscardDraftMessages(ids);
        toast(`${plural(ids.length, "draft")} discarded`);
      } catch (e) {
        notifyError(e);
        reload();
      }
    },
  };

  /** Opens a message in the editor, first putting away one that's being written. */
  async function reopen(draft: EditDraft, mode: ComposeMode) {
    if (composeOpen.current && !(await composeHandle.current?.close())) {
      toast("Your message is kept", {
        description: "Open it when you're done with this one. It's also in Drafts.",
        duration: Infinity,
        action: { label: "Open", onClick: () => reopen(draft, mode) },
      });
      return;
    }
    setCompose({ mode, draft });
  }

  /** Shows a queued message's toast: Undo, or send without waiting. */
  function onQueued(id: string, draft: EditDraft, mode: ComposeMode) {
    const undo = async () => {
      if (lastUndo.current === entry) lastUndo.current = null;
      try {
        await MailService.CancelSend(id);
      } catch (e) {
        notifyError(e);
        return;
      }
      outgoing.current.delete(id);
      toast.dismiss(entry.toastId);
      reopen(draft, mode);
    };
    const entry: Outgoing = { run: undo, toastId: "", draft, mode };
    entry.toastId = toast("Sending message…", {
      description: "Press Z to undo",
      duration: Infinity, // replaced when it's sent
      action: {
        label: "Undo",
        onClick: (e) => {
          e.preventDefault(); // stays until we know it was cancelled
          undo();
        },
      },
      cancel: {
        label: "Send now",
        onClick: () => {
          MailService.SendQueuedNow(id).catch((e) => notifyError(e));
        },
      },
    });
    outgoing.current.set(id, entry);
    lastUndo.current = entry;
  }

  function onSendDone({ id, error }: SendResult) {
    const sent = outgoing.current.get(id);
    if (!sent) return;
    outgoing.current.delete(id);
    if (lastUndo.current === sent) lastUndo.current = null;
    toast.dismiss(sent.toastId);
    if (!error) {
      toast.success("Message sent");
      return;
    }
    toast.error("Message not sent", {
      description: `${error}. It's still in Drafts.`,
      duration: Infinity,
      action: { label: "Open", onClick: () => reopen(sent.draft, sent.mode) },
    });
  }

  /** True when AI is set up; otherwise opens AI settings. */
  function requireAI() {
    if (ai?.configured) return true;
    setAISettingsOpen(true);
    return false;
  }

  async function runAISearch() {
    const q = query.trim();
    if (!q || !requireAI()) return;
    setAISearching(true);
    setError(null);
    try {
      const found = await MailService.AISearch(q);
      if (queryRef.current === q) {
        setAIResults(found ?? []);
        setResults(null);
        scrollRef.current?.scrollTo({ top: 0 });
      }
    } catch (e) {
      notifyError(e, () => queryRef.current === q && runAISearch());
    } finally {
      setAISearching(false);
    }
  }

  function toggleAIMode() {
    if (!aiMode && !requireAI()) return;
    setAIMode(!aiMode);
    setAIResults(null);
    searchRef.current?.focus();
  }

  /** Applies triage suggestions as one step, so a single Undo reverses all of it. */
  async function applyTriage(plan: TriagePlan) {
    const idsOf = (l: MessageSummary[]) => l.map((m) => m.id);
    const [archive, star, read] = [idsOf(plan.archive), idsOf(plan.star), idsOf(plan.markRead)];
    const all = [...archive, ...star, ...read];
    if (all.length === 0) return;
    let labels: Record<string, string[]>;
    try {
      labels = await labelsOf(all);
    } catch (e) {
      notifyError(e, () => applyTriage(plan));
      return;
    }
    const had = (ids: string[], label: string) => ids.filter((id) => labels[id]?.includes(label));
    const unarchive = had(archive, "INBOX");
    const unstar = without(star, had(star, "STARRED"));
    const unread = had(read, "UNREAD");

    if (archive.length && view === "INBOX") removeFromList(archive);
    patch(star, () => ({ starred: true }));
    patch(read, () => ({ unread: false }));
    setChecked(new Set());

    // Each step stands alone: if one fails, the others still apply and only
    // what actually happened is undone.
    const steps = [
      { ids: archive, run: () => MailService.Archive(archive), undoIds: unarchive, undo: () => MailService.MoveToInbox(unarchive), part: "archive" },
      { ids: star, run: () => MailService.SetStarred(star, true), undoIds: unstar, undo: () => MailService.SetStarred(unstar, false), part: "star" },
      { ids: read, run: () => MailService.SetUnread(read, false), undoIds: unread, undo: () => MailService.SetUnread(unread, true), part: "markRead" },
    ] as const;
    let applied = 0;
    const undo: (() => Promise<unknown>)[] = [];
    const failed: TriagePlan = { archive: [], star: [], markRead: [] };
    let firstError: unknown = null;
    for (const s of steps) {
      if (s.ids.length === 0) continue;
      try {
        await s.run();
        applied += s.ids.length;
        if (s.undoIds.length) undo.push(s.undo);
      } catch (e) {
        firstError ??= e;
        failed[s.part] = plan[s.part];
      }
    }
    if (applied > 0) {
      offerUndo(
        `Applied ${plural(applied, "suggestion")}`,
        undo.length ? () => Promise.all(undo.map((u) => u())) : null,
      );
    }
    if (firstError !== null) {
      notifyError(firstError, () => applyTriage(failed));
      reload();
    }
  }

  function openById(id: string) {
    const m = list.find((x) => x.id === id);
    if (m) {
      openMessage(m);
      const i = list.indexOf(m);
      setTimeout(() => virtualizer.scrollToIndex(i, { align: "auto" }), 0);
    } else {
      setSelectedId(id);
    }
  }

  const actions: MessageActions = {
    requireAI,
    editDraft: (id) => editDraft(id),
    discardDraft: (id) => bulk.discardDrafts([id]),
    aiReply: (id) => {
      if (requireAI()) setAIReplyFor(id);
    },
    archive: (id) => bulk.archive([id]),
    moveToInbox: (id) => bulk.moveToInbox([id]),
    trash: (id) => bulk.trash([id]),
    restore: (id) => bulk.restore([id]),
    markUnread: (id) => bulk.setUnread([id], true),
    compose: async (mode, id) => {
      try {
        const draft =
          mode === "forward"
            ? await MailService.ForwardDraft(id)
            : await MailService.ReplyDraft(id, mode === "replyAll");
        setCompose({ mode, draft });
      } catch (e) {
        notifyError(e, () => actions.compose(mode, id));
      }
    },
    updated: (id, change) => patch([id], () => change),
  };

  /** Checkbox / modifier-click selection. */
  function toggleCheck(index: number, e: { shiftKey: boolean }) {
    const id = list[index].id;
    setChecked((prev) => {
      const next = new Set(prev);
      if (e.shiftKey && anchor.current !== null) {
        const [a, b] = [Math.min(anchor.current, index), Math.max(anchor.current, index)];
        const on = !prev.has(id);
        for (let i = a; i <= b; i++) {
          if (on) next.add(list[i].id);
          else next.delete(list[i].id);
        }
      } else if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
    anchor.current = index;
  }

  function onRowClick(index: number, e: React.MouseEvent) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || checked.size > 0) {
      toggleCheck(index, e);
      return;
    }
    anchor.current = index;
    openMessage(list[index]);
  }

  function switchView(id: string) {
    setQuery("");
    setView(id);
  }

  // Not enough room for both panes: the open message covers the list.
  const readerOnly = panes.single && selectedId !== null;

  function retryList() {
    const retry = error?.retry;
    setError(null);
    if (retry === "more") loadMore();
    else if (retry === "search" && queryRef.current) runSearch(queryRef.current);
    else reload();
  }

  const userLabels = labels.filter((l) => l.type === "user");
  const viewName =
    SYSTEM_VIEWS.find((v) => v.id === view)?.name ?? labels.find((l) => l.id === view)?.name ?? view;
  const syncing = sync?.state === "syncing";
  const downloading = syncing && (sync?.phase === "initial" || sync?.phase === "backfill");
  const checkedIds = list.filter((m) => checked.has(m.id)).map((m) => m.id);

  const newCompose = () => setCompose({ mode: "new", draft: { ...EMPTY_DRAFT } });

  /** Moves the cursor (the open message) up or down; `extend` also checks rows. */
  function move(delta: number, extend = false) {
    if (list.length === 0) return;
    const cur = list.findIndex((m) => m.id === cursor.current);
    const next = cur < 0 ? 0 : Math.min(list.length - 1, Math.max(0, cur + delta));
    if (extend) {
      setChecked((prev) => {
        const s = new Set(prev);
        if (cur >= 0) s.add(list[cur].id);
        s.add(list[next].id);
        return s;
      });
    }
    anchor.current = next;
    if (next !== cur) select(list[next], extend ? "never" : "soon");
    virtualizer.scrollToIndex(next, { align: "auto" });
  }

  /** Selected messages, or the open one when nothing is checked. */
  const targets = () => (checkedIds.length > 0 ? checkedIds : selectedId ? [selectedId] : []);
  const onTargets = (fn: (ids: string[], msgs: MessageSummary[]) => boolean | void) => () => {
    const ids = targets();
    if (ids.length === 0) return false;
    return fn(ids, list.filter((m) => ids.includes(m.id)));
  };
  const onOpen = (fn: (id: string) => void) => () => {
    if (!selectedId) return false;
    fn(selectedId);
  };
  const remove = onTargets((ids) => {
    if (view === "DRAFT") bulk.discardDrafts(ids);
    else if (view === "TRASH") return false; // no permanent delete
    else bulk.trash(ids);
  });

  const shortcuts: ShortcutMap = {
    j: () => move(1),
    ArrowDown: () => move(1),
    k: () => move(-1),
    ArrowUp: () => move(-1),
    "shift+j": () => move(1, true),
    "shift+ArrowDown": () => move(1, true),
    "shift+k": () => move(-1, true),
    "shift+ArrowUp": () => move(-1, true),
    Enter: () => {
      const m = list.find((x) => x.id === selectedId);
      if (!m || !isDraft(m)) return false;
      editDraft(m.id);
    },
    x: () => {
      const i = list.findIndex((m) => m.id === selectedId);
      if (i < 0) return false;
      toggleCheck(i, { shiftKey: false });
    },
    "ctrl+a": () => {
      if (list.length === 0) return false;
      setChecked(new Set(list.map((m) => m.id)));
    },
    Escape: () => {
      if (checked.size > 0) setChecked(new Set());
      else if (panes.single && selectedId) setSelectedId(null);
      else return false;
    },
    "ctrl+b": panes.toggleSidebar,
    "/": () => {
      const focus = () => {
        searchRef.current?.focus();
        searchRef.current?.select();
      };
      if (readerOnly) {
        setSelectedId(null); // the search box is behind the message
        setTimeout(focus, 0);
      } else focus();
    },
    c: newCompose,
    r: onOpen((id) => actions.compose("reply", id)),
    a: onOpen((id) => actions.compose("replyAll", id)),
    f: onOpen((id) => actions.compose("forward", id)),
    e: onTargets((ids, msgs) => {
      if (view === "TRASH" || view === "DRAFT") return false;
      if (view !== "INBOX" && !msgs.some((m) => m.labels?.includes("INBOX"))) return false;
      bulk.archive(ids);
    }),
    "#": remove,
    Delete: remove,
    s: onTargets((ids, msgs) => {
      if (view === "DRAFT") return false;
      const h = viewHandle.current;
      if (checkedIds.length === 0 && h && h.id === selectedId) h.toggleStar();
      else bulk.setStarred(ids, !msgs.every((m) => m.starred));
    }),
    "shift+s": () => {
      const h = viewHandle.current;
      if (!h || h.id !== selectedId) return false;
      h.summarize();
    },
    "shift+r": onOpen((id) => actions.aiReply(id)),
    "shift+i": onTargets((ids) => bulk.setUnread(ids, false)),
    "shift+u": onTargets((ids) => bulk.setUnread(ids, true)),
    z: () => {
      const u = lastUndo.current;
      if (!u) return false;
      if (!("draft" in u)) toast.dismiss(u.toastId); // a send's toast goes once it's cancelled
      u.run();
    },
    "?": () => setHelpOpen(true),
    "g i": () => switchView("INBOX"),
    "g s": () => switchView("STARRED"),
    "g t": () => switchView("SENT"),
    "g d": () => switchView("DRAFT"),
    "g a": () => switchView("ALL"),
  };
  useShortcuts(shortcuts, compose.draft === null && !helpOpen);

  return (
    <div ref={layoutRef} className="flex h-full overflow-hidden bg-background text-foreground">
      {/* Sidebar */}
      <aside
        className={cn("flex shrink-0 flex-col border-r bg-sidebar", panes.collapsed ? "items-center px-2 py-3" : "p-3")}
        style={{ width: panes.sidebarWidth }}
      >
        <div className={cn("flex w-full items-center gap-2", panes.collapsed && "flex-col")}>
          {panes.collapsed ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button size="icon" onClick={newCompose} aria-label="Compose">
                  <PenSquare />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">Compose</TooltipContent>
            </Tooltip>
          ) : (
            <Button className="min-w-0 flex-1" onClick={newCompose}>
              <PenSquare /> Compose
            </Button>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={panes.toggleSidebar}
                aria-label={panes.collapsed ? "Expand sidebar" : "Collapse sidebar"}
                aria-expanded={!panes.collapsed}
                className="aria-expanded:bg-transparent hover:bg-sidebar-accent"
              >
                <PanelLeft />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">{panes.collapsed ? "Expand sidebar" : "Collapse sidebar"} (Ctrl+B)</TooltipContent>
          </Tooltip>
        </div>
        <ScrollArea className="mt-3 min-h-0 w-full flex-1">
          <nav className="space-y-0.5" aria-label="Mailboxes">
            {SYSTEM_VIEWS.map(({ id, name, icon: Icon }) => (
              <NavItem
                key={id}
                name={name}
                icon={<Icon className="size-4 shrink-0" />}
                collapsed={panes.collapsed}
                active={view === id && !searching}
                onClick={() => switchView(id)}
              />
            ))}
          </nav>
          {userLabels.length > 0 && (
            <>
              {panes.collapsed ? (
                <div className="mx-2 my-3 border-t" />
              ) : (
                <p className="mt-4 px-2 pb-1 text-xs font-medium text-muted-foreground">Labels</p>
              )}
              <nav className="space-y-0.5" aria-label="Labels">
                {userLabels.map((l) => (
                  <NavItem
                    key={l.id}
                    name={l.name}
                    icon={panes.collapsed ? <LabelInitial label={l} /> : <LabelDot label={l} />}
                    collapsed={panes.collapsed}
                    active={view === l.id && !searching}
                    onClick={() => switchView(l.id)}
                  />
                ))}
              </nav>
            </>
          )}
        </ScrollArea>
        <div className="w-full border-t pt-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                aria-label={`Account: ${email}`}
                className={cn(
                  "flex w-full items-center gap-2 rounded-md p-1 text-left outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-sidebar-accent",
                  panes.collapsed && "justify-center",
                )}
              >
                <Avatar size="sm">
                  <AvatarFallback>{initials(email)[0]}</AvatarFallback>
                </Avatar>
                {!panes.collapsed && (
                  <>
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={email}>
                      {email}
                    </span>
                    <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
                  </>
                )}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-56">
              <DropdownMenuLabel className="truncate text-xs font-normal text-muted-foreground">{email}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setAISettingsOpen(true)}>
                <Sparkles className={cn(ai?.configured && "text-primary")} />
                {ai?.configured ? "AI settings" : "Set up AI features"}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setHelpOpen(true)}>
                <Keyboard /> Keyboard shortcuts
                <kbd className="ml-auto font-mono text-xs text-muted-foreground">?</kbd>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onSignOut}>
                <LogOut /> Sign out…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>

      {!panes.collapsed && (
        <PaneResizer
          label="Resize sidebar"
          value={panes.sidebarWidth}
          min={SIDEBAR.min}
          max={SIDEBAR.max}
          initial={SIDEBAR.initial}
          onChange={panes.setSidebar}
        />
      )}

      <div className="relative flex min-w-0 flex-1">
        {/* Message list (kept mounted behind the message, so it keeps its scroll position) */}
        <section
          aria-label="Messages"
          inert={readerOnly}
          className={cn("flex min-w-0 flex-col", panes.single ? "flex-1" : "shrink-0 border-r")}
          style={panes.single ? undefined : { width: panes.listWidth }}
        >
          {checkedIds.length > 0 ? (
            <BulkBar
              ids={checkedIds}
              list={list}
              view={view}
              userLabels={userLabels}
              onSelectAll={(all) => setChecked(all ? new Set(list.map((m) => m.id)) : new Set())}
              bulk={bulk}
            />
          ) : (
            <header className="flex h-12 items-center gap-2 border-b px-4">
              <h2 className="truncate font-semibold">{aiResults ? "AI search" : searching ? "Search" : viewName}</h2>
              <SyncIndicator sync={sync} />
              {view === "INBOX" && !searching && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="ml-auto"
                  onClick={() => requireAI() && setTriageOpen(true)}
                >
                  <Sparkles /> Triage
                </Button>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className={cn(!(view === "INBOX" && !searching) && "ml-auto")}
                    onClick={() => MailService.SyncNow()}
                    disabled={syncing}
                    aria-label="Sync now"
                  >
                    <RefreshCw className={cn(syncing && "animate-spin")} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {sync?.lastSync ? `Last synced ${new Date(sync.lastSync).toLocaleTimeString()}` : "Sync now"}
                </TooltipContent>
              </Tooltip>
            </header>
          )}

          <div className="relative border-b p-2">
            {aiMode ? (
              <Sparkles className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-primary" />
            ) : (
              <SearchIcon className="pointer-events-none absolute left-4 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            )}
            <Input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  if (query) setQuery("");
                  else e.currentTarget.blur();
                } else if (e.key === "Enter" && aiMode) {
                  e.preventDefault();
                  runAISearch();
                } else if (e.key === "Enter" || e.key === "ArrowDown") {
                  // Jump from the search box into the results.
                  e.preventDefault();
                  e.currentTarget.blur();
                  if (list.length > 0) move(1);
                }
              }}
              placeholder={aiMode ? "Ask about your mail, then press Enter" : "Search mail  ( / )"}
              className={cn("pr-9 pl-8", aiMode && "border-primary")}
              aria-label={aiMode ? "Ask AI about your mail" : "Search mail"}
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="absolute top-1/2 right-3 size-7 -translate-y-1/2"
                  onClick={toggleAIMode}
                  aria-label={aiMode ? "Switch to keyword search" : "Ask AI instead"}
                  aria-pressed={aiMode}
                >
                  {aiSearching ? <Loader2 className="animate-spin" /> : <Sparkles className={cn(aiMode && "fill-primary/25 text-primary")} />}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{aiMode ? "Switch to keyword search" : "Ask AI: search in plain language"}</TooltipContent>
            </Tooltip>
          </div>

          {error && (
            <div role="alert" className="m-3 flex items-center gap-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <span className="min-w-0 flex-1 wrap-anywhere">{error.text}</span>
              <Button size="sm" variant="outline" onClick={retryList}>
                Retry
              </Button>
            </div>
          )}

          <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
            {!loaded && !searching ? (
              <ListSkeleton />
            ) : list.length === 0 ? (
              <p className="p-8 text-center text-sm text-muted-foreground">
                {aiResults
                  ? "Claude didn't find any matching messages."
                  : searching
                  ? "No messages match."
                  : downloading
                    ? `Downloading your mail… ${sync?.total ? `${sync.done} of ${sync.total}` : ""}`
                    : view === "INBOX"
                      ? "Inbox zero. Nice."
                      : "Nothing here."}
              </p>
            ) : (
              <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
                {virtualRows.map((row) => {
                  const m = list[row.index];
                  return (
                    <MessageRow
                      key={row.key}
                      index={row.index}
                      measureRef={virtualizer.measureElement}
                      top={row.start}
                      msg={m}
                      note={aiNotes.get(m.id)}
                      selected={m.id === selectedId}
                      checked={checked.has(m.id)}
                      onClick={(e) => onRowClick(row.index, e)}
                      onDoubleClick={isDraft(m) ? () => editDraft(m.id) : undefined}
                      onCheck={(e) => toggleCheck(row.index, e)}
                    />
                  );
                })}
              </ul>
            )}
            {loadingMore && (
              <div className="flex items-center justify-center gap-2 p-3 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Loading more…
              </div>
            )}
          </div>
        </section>

        {!panes.single && (
          <PaneResizer
            label="Resize message list"
            value={panes.listWidth}
            min={LIST.min}
            max={panes.listMax}
            initial={LIST.initial}
            onChange={panes.setList}
          />
        )}

        {/* Reading pane */}
        <main
          className={cn(
            "flex min-w-0 flex-1 flex-col bg-background",
            panes.single && (readerOnly ? "absolute inset-0 z-10" : "hidden"),
          )}
        >
          {selectedId ? (
            <MessageView
              id={selectedId}
              userLabels={userLabels}
              actions={actions}
              handle={viewHandle}
              onBack={panes.single ? () => setSelectedId(null) : undefined}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
              {checkedIds.length > 0 ? `${plural(checkedIds.length, "message")} selected` : "Select a message to read"}
            </div>
          )}
        </main>
      </div>

      <ComposeDialog
        ref={composeHandle}
        onQueued={onQueued}
        mode={compose.mode}
        draft={compose.draft}
        onClose={() => setCompose((c) => ({ ...c, draft: null }))}
        aiReady={!!ai?.configured}
        onNeedAI={() => setAISettingsOpen(true)}
      />
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <AISettingsDialog open={aiSettingsOpen} onOpenChange={setAISettingsOpen} status={ai} onStatus={setAI} />
      <AIReplyDialog
        messageId={aiReplyFor}
        onClose={() => setAIReplyFor(null)}
        onDraft={(draft, all) => {
          setAIReplyFor(null);
          setCompose({ mode: all ? "replyAll" : "reply", draft });
        }}
      />
      <TriageDialog open={triageOpen} onOpenChange={setTriageOpen} onApply={applyTriage} onOpenMessage={openById} />
    </div>
  );
}

/** A message in its undo window. */
type Outgoing = { run: () => void; toastId: string | number; draft: EditDraft; mode: ComposeMode };

/** A failed load, and what its Retry button should do. */
type ListError = { text: string; retry: "reload" | "search" | "more" };

type Bulk = {
  archive: (ids: string[]) => void;
  moveToInbox: (ids: string[]) => void;
  trash: (ids: string[]) => void;
  restore: (ids: string[]) => void;
  setUnread: (ids: string[], unread: boolean) => void;
  setStarred: (ids: string[], starred: boolean) => void;
  toggleLabel: (ids: string[], labelId: string, add: boolean) => void;
  discardDrafts: (ids: string[]) => void;
};

function BulkBar({ ids, list, view, userLabels, onSelectAll, bulk }: {
  ids: string[];
  list: MessageSummary[];
  view: string;
  userLabels: Label[];
  onSelectAll: (all: boolean) => void;
  bulk: Bulk;
}) {
  const selected = list.filter((m) => ids.includes(m.id));
  const all = ids.length === list.length;
  const anyUnread = selected.some((m) => m.unread);
  const allStarred = selected.every((m) => m.starred);
  const anyInInbox = selected.some((m) => m.labels?.includes("INBOX"));
  const has = (labelId: string) => selected.filter((m) => m.labels?.includes(labelId)).length;

  return (
    <header className="flex h-12 items-center gap-0.5 border-b bg-accent/40 px-2">
      <Checkbox
        className="mx-2"
        checked={all ? true : "indeterminate"}
        onCheckedChange={() => onSelectAll(!all)}
        aria-label={all ? "Deselect all" : "Select all"}
      />
      <span className="mr-auto min-w-0 truncate text-sm font-medium">{ids.length} selected</span>

      {view === "DRAFT" ? (
        <BarButton label="Discard drafts" onClick={() => bulk.discardDrafts(ids)}>
          <Trash2 />
        </BarButton>
      ) : view === "TRASH" ? (
        <BarButton label="Restore from trash" onClick={() => bulk.restore(ids)}>
          <Undo2 />
        </BarButton>
      ) : (
        <>
          {view === "INBOX" || anyInInbox ? (
            <BarButton label="Archive" onClick={() => bulk.archive(ids)}>
              <Archive />
            </BarButton>
          ) : (
            <BarButton label="Move to inbox" onClick={() => bulk.moveToInbox(ids)}>
              <InboxIcon />
            </BarButton>
          )}
          <BarButton label="Delete" onClick={() => bulk.trash(ids)}>
            <Trash2 />
          </BarButton>
        </>
      )}
      {view !== "DRAFT" && (
        <>
          {anyUnread ? (
            <BarButton label="Mark as read" onClick={() => bulk.setUnread(ids, false)}>
              <MailOpen />
            </BarButton>
          ) : (
            <BarButton label="Mark as unread" onClick={() => bulk.setUnread(ids, true)}>
              <Mail />
            </BarButton>
          )}
          <BarButton label={allStarred ? "Remove star" : "Star"} onClick={() => bulk.setStarred(ids, !allStarred)}>
            {allStarred ? <StarOff /> : <Star />}
          </BarButton>
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="Labels">
                    <Tag />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Labels</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="max-h-80 w-56 overflow-y-auto">
              <DropdownMenuLabel>Label {plural(ids.length, "message")}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {userLabels.length === 0 && (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">No labels yet. Create them in Gmail.</p>
              )}
              {userLabels.map((l) => {
                const n = has(l.id);
                return (
                  <DropdownMenuCheckboxItem
                    key={l.id}
                    // Partially applied labels show a count instead of a check;
                    // clicking applies the label to every selected message.
                    checked={n === ids.length}
                    onCheckedChange={() => bulk.toggleLabel(ids, l.id, n !== ids.length)}
                    onSelect={(e) => e.preventDefault()}
                  >
                    <LabelDot label={l} />
                    <span className="truncate">{l.name}</span>
                    {n > 0 && n < ids.length && (
                      <span className="ml-auto pl-2 text-xs text-muted-foreground" title={`On ${n} of ${ids.length}`}>
                        {n}/{ids.length}
                      </span>
                    )}
                  </DropdownMenuCheckboxItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
      <BarButton label="Clear selection (Esc)" onClick={() => onSelectAll(false)}>
        <X />
      </BarButton>
    </header>
  );
}

function BarButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" onClick={onClick} aria-label={label}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function NavItem({ name, icon, active, collapsed, onClick }: {
  name: string;
  icon: React.ReactNode;
  active: boolean;
  collapsed: boolean;
  onClick: () => void;
}) {
  const button = (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-label={collapsed ? name : undefined}
      className={cn(
        "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        active
          ? "bg-primary/12 font-medium text-foreground [&_svg]:text-primary"
          : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
        collapsed && "h-8 justify-center px-0",
      )}
    >
      {icon}
      {!collapsed && <span className="truncate">{name}</span>}
    </button>
  );
  if (!collapsed) return button;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="right">{name}</TooltipContent>
    </Tooltip>
  );
}

/** Stands in for a label's name while the sidebar is collapsed. */
function LabelInitial({ label }: { label: Label }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-5 items-center justify-center rounded border border-foreground/10 text-[11px] font-medium"
      style={{ background: label.background || "var(--muted)", color: label.textColor || "var(--foreground)" }}
    >
      {label.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function SyncIndicator({ sync }: { sync: SyncStatus | null }) {
  if (sync?.state === "syncing") {
    return (
      <span className="min-w-0 truncate text-xs text-muted-foreground">
        {sync.total > 0 ? `Syncing ${sync.done}/${sync.total}` : "Syncing…"}
      </span>
    );
  }
  if (sync?.state === "error") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="flex shrink-0 items-center gap-1 text-xs text-destructive">
            <AlertCircle className="size-3.5" /> Sync failed
          </span>
        </TooltipTrigger>
        <TooltipContent className="max-w-80">{sync.error}</TooltipContent>
      </Tooltip>
    );
  }
  return null;
}

function MessageRow({ index, measureRef, top, msg, note, selected, checked, onClick, onDoubleClick, onCheck }: {
  index: number;
  measureRef: (el: HTMLElement | null) => void;
  top: number;
  msg: MessageSummary;
  note?: string;
  selected: boolean;
  checked: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  onCheck: (e: { shiftKey: boolean }) => void;
}) {
  const draft = isDraft(msg);
  return (
    <li
      ref={measureRef}
      data-index={index}
      style={{ transform: `translateY(${top}px)` }}
      aria-current={selected || undefined}
      className={cn(
        "group absolute top-0 left-0 flex w-full items-start gap-2 border-b pl-3 transition-colors hover:bg-accent/50",
        selected && "bg-primary/10 shadow-[inset_3px_0_0_var(--primary)] hover:bg-primary/15 dark:bg-primary/20 dark:hover:bg-primary/25",
        checked && "bg-primary/15 hover:bg-primary/20 dark:bg-primary/25 dark:hover:bg-primary/30",
      )}
    >
      <Checkbox
        className={cn("mt-3.5", !checked && "opacity-40 group-hover:opacity-100")}
        checked={checked}
        onClick={(e) => {
          e.preventDefault();
          onCheck(e);
        }}
        aria-label={`Select message from ${msg.fromName}`}
      />
      <button
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        title={onDoubleClick ? "Double-click to edit" : undefined}
        className="flex min-w-0 flex-1 flex-col gap-0.5 py-3 pr-4 text-left"
      >
        <div className="flex items-center gap-2">
          {msg.unread && <span className="size-2 shrink-0 rounded-full bg-primary" role="img" aria-label="Unread" />}
          <span className={cn("flex-1 truncate text-sm", msg.unread ? "font-semibold" : "text-foreground/80")}>
            {draft ? <span className="text-destructive">Draft</span> : msg.fromName}
          </span>
          {msg.starred && <Star className="size-3.5 fill-yellow-400 text-yellow-400" />}
          <span className="shrink-0 text-xs text-muted-foreground">{formatMailDate(msg.date)}</span>
        </div>
        <div className={cn("truncate text-sm", msg.unread ? "font-medium" : "text-foreground/80")}>
          {msg.subject || "(no subject)"}
        </div>
        <div className="line-clamp-2 text-xs text-muted-foreground">{msg.snippet}</div>
        {note && (
          <div className="mt-0.5 flex items-start gap-1 text-xs text-primary">
            <Sparkles className="mt-0.5 size-3 shrink-0" />
            <span>{note}</span>
          </div>
        )}
      </button>
    </li>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-4 p-4">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-3 w-full" />
        </div>
      ))}
    </div>
  );
}
