import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Events } from "@wailsio/runtime";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertCircle,
  Archive,
  FileText,
  Inbox as InboxIcon,
  Keyboard,
  Loader2,
  LogOut,
  Mail,
  MailOpen,
  Mails,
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
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { errorMessage, formatMailDate } from "@/lib/format";
import { useShortcuts, type ShortcutMap } from "@/lib/shortcuts";
import { LabelDot, MessageView, type MessageActions, type MessageViewHandle } from "@/components/message-view";
import { ComposeDialog, EMPTY_DRAFT, type ComposeMode } from "@/components/compose-dialog";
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
  SyncStatus,
} from "../../bindings/uvromail/internal/mail/models";

const PAGE_SIZE = 50;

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
  const [error, setError] = useState<string | null>(null);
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
      setError(errorMessage(e));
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
      if (queryRef.current === q) setResults(found ?? []);
    } catch (e) {
      setError(errorMessage(e));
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
    return () => {
      offChanged();
      offStatus();
    };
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
    } catch (e) {
      setError(errorMessage(e));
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
      toast.error(errorMessage(e));
    }
  }

  /** Shows a message in the reading pane (drafts are shown read-only). */
  function select(m: MessageSummary, markRead = true) {
    cursor.current = m.id;
    setSelectedId(m.id);
    if (markRead && m.unread) {
      patch([m.id], () => ({ unread: false }));
      MailService.SetUnread([m.id], false).catch((e) => {
        patch([m.id], () => ({ unread: true }));
        toast.error(errorMessage(e));
      });
    }
  }

  /** Removes messages from the visible list; opens the next one if needed. */
  function removeFromList(ids: string[]) {
    const gone = new Set(ids);
    if (selectedId && gone.has(selectedId)) {
      const idx = list.findIndex((m) => m.id === selectedId);
      const after = list.slice(idx + 1).find((m) => !gone.has(m.id));
      const before = list.slice(0, idx).reverse().find((m) => !gone.has(m.id));
      const next = ids.length === 1 ? (after ?? before) : undefined;
      if (next) select(next);
      else setSelectedId(null);
    }
    const drop = (l: MessageSummary[]) => l.filter((x) => !gone.has(x.id));
    setMessages(drop);
    setResults((r) => (r ? drop(r) : r));
    setAIResults((r) => (r ? r.filter((x) => !gone.has(x.message.id)) : r));
  }

  /** Runs an action with an optimistic list update and an Undo toast. */
  async function withUndo(opts: {
    ids: string[];
    removeFromView: boolean;
    run: () => Promise<void>;
    undo: () => Promise<void>;
    message: string;
  }) {
    if (opts.removeFromView) removeFromList(opts.ids);
    setChecked(new Set());
    try {
      await opts.run();
      const undo = () => {
        lastUndo.current = null;
        opts.undo().catch((e) => toast.error(errorMessage(e)));
      };
      const toastId = toast(opts.message, {
        description: "Press Z to undo",
        action: { label: "Undo", onClick: undo },
      });
      lastUndo.current = { run: undo, toastId };
    } catch (e) {
      toast.error(errorMessage(e));
      reload();
    }
  }

  const count = (ids: string[], word: string) => (ids.length === 1 ? word : plural(ids.length, "message") + " " + word.toLowerCase());

  const bulk = {
    archive: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: view === "INBOX",
        run: () => MailService.Archive(ids),
        undo: () => MailService.MoveToInbox(ids),
        message: count(ids, "Archived"),
      }),
    moveToInbox: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: false,
        run: () => MailService.MoveToInbox(ids),
        undo: () => MailService.Archive(ids),
        message: count(ids, "Moved to inbox"),
      }),
    trash: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: view !== "TRASH",
        run: () => MailService.Trash(ids),
        undo: () => MailService.Untrash(ids),
        message: count(ids, "Moved to trash"),
      }),
    restore: (ids: string[]) =>
      withUndo({
        ids,
        removeFromView: view === "TRASH",
        run: () => MailService.Untrash(ids),
        undo: () => MailService.Trash(ids),
        message: count(ids, "Restored from trash"),
      }),
    setUnread: (ids: string[], unread: boolean) => {
      patch(ids, () => ({ unread }));
      if (unread && selectedId && ids.includes(selectedId)) setSelectedId(null);
      MailService.SetUnread(ids, unread).catch((e) => {
        toast.error(errorMessage(e));
        reload();
      });
    },
    setStarred: (ids: string[], starred: boolean) => {
      patch(ids, () => ({ starred }));
      MailService.SetStarred(ids, starred).catch((e) => {
        toast.error(errorMessage(e));
        reload();
      });
    },
    toggleLabel: (ids: string[], labelId: string, add: boolean) => {
      patch(ids, (m) => ({
        labels: add ? [...new Set([...(m.labels ?? []), labelId])] : (m.labels ?? []).filter((l) => l !== labelId),
      }));
      MailService.ModifyLabels(ids, add ? [labelId] : [], add ? [] : [labelId]).catch((e) => {
        toast.error(errorMessage(e));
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
        toast.error(errorMessage(e));
        reload();
      }
    },
  };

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
      toast.error(errorMessage(e));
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

  function applyTriage(plan: TriagePlan) {
    if (plan.archive.length) bulk.archive(plan.archive);
    if (plan.star.length) bulk.setStarred(plan.star, true);
    if (plan.markRead.length) bulk.setUnread(plan.markRead, false);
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
        toast.error(errorMessage(e));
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
    if (next !== cur) select(list[next], !extend);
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
      if (checked.size === 0) return false;
      setChecked(new Set());
    },
    "/": () => {
      searchRef.current?.focus();
      searchRef.current?.select();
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
      toast.dismiss(u.toastId);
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
    <div className="flex h-full bg-background text-foreground">
      {/* Sidebar */}
      <aside className="flex w-56 shrink-0 flex-col border-r bg-sidebar p-3">
        <Button onClick={newCompose}>
          <PenSquare /> Compose
        </Button>
        <ScrollArea className="mt-3 min-h-0 flex-1">
          <nav className="space-y-0.5">
            {SYSTEM_VIEWS.map(({ id, name, icon: Icon }) => (
              <NavItem key={id} active={view === id && !searching} onClick={() => switchView(id)}>
                <Icon className="size-4" />
                {name}
              </NavItem>
            ))}
          </nav>
          {userLabels.length > 0 && (
            <>
              <p className="mt-4 px-2 pb-1 text-xs font-medium text-muted-foreground">Labels</p>
              <nav className="space-y-0.5">
                {userLabels.map((l) => (
                  <NavItem key={l.id} active={view === l.id && !searching} onClick={() => switchView(l.id)}>
                    <LabelDot label={l} />
                    <span className="truncate">{l.name}</span>
                  </NavItem>
                ))}
              </nav>
            </>
          )}
        </ScrollArea>
        <div className="space-y-2 pt-2">
          <Separator />
          <div className="flex items-center gap-2 px-1">
            <span className="flex-1 truncate text-xs text-muted-foreground" title={email}>
              {email}
            </span>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" onClick={() => setAISettingsOpen(true)} aria-label="AI settings">
                  <Sparkles className={cn(ai?.configured && "text-primary")} />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{ai?.configured ? "AI settings" : "Set up AI features"}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" onClick={() => setHelpOpen(true)} aria-label="Keyboard shortcuts">
                  <Keyboard />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Keyboard shortcuts (?)</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" onClick={onSignOut} aria-label="Sign out">
                  <LogOut />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Sign out (clears the local mail cache)</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </aside>

      {/* Message list */}
      <section className="flex w-[440px] shrink-0 flex-col border-r">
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
            className={cn("pr-9 pl-8", aiMode && "border-primary/50")}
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
                {aiSearching ? <Loader2 className="animate-spin" /> : <Sparkles className={cn(aiMode && "text-primary")} />}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{aiMode ? "Switch to keyword search" : "Ask AI: search in plain language"}</TooltipContent>
          </Tooltip>
        </div>

        {error && <p className="m-3 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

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

      {/* Reading pane */}
      <main className="flex min-w-0 flex-1 flex-col">
        {selectedId ? (
          <MessageView id={selectedId} userLabels={userLabels} actions={actions} handle={viewHandle} />
        ) : (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            {checkedIds.length > 0 ? `${plural(checkedIds.length, "message")} selected` : "Select a message to read"}
          </div>
        )}
      </main>

      <ComposeDialog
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
      <span className="mr-auto text-sm font-medium">{ids.length} selected</span>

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

function NavItem({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-sm transition-colors",
        active ? "bg-sidebar-accent font-medium" : "text-muted-foreground hover:bg-sidebar-accent/50",
      )}
    >
      {children}
    </button>
  );
}

function SyncIndicator({ sync }: { sync: SyncStatus | null }) {
  if (sync?.state === "syncing") {
    return (
      <span className="shrink-0 text-xs text-muted-foreground">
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
        selected && "bg-accent",
        checked && "bg-primary/10 hover:bg-primary/15",
        selected && "shadow-[inset_2px_0_0_var(--primary)]",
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
          {msg.unread && <span className="size-2 shrink-0 rounded-full bg-blue-500" aria-label="Unread" />}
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
