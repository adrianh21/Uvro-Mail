import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Events, Window } from "@wailsio/runtime";
import { useTheme } from "next-themes";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlarmClockOff,
  AlertCircle,
  Archive,
  Bell,
  BellOff,
  CalendarClock,
  CalendarX,
  Printer,
  CheckCheck,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Clock,
  Command as CommandIcon,
  Copy,
  FileText,
  FolderPlus,
  Forward,
  Inbox as InboxIcon,
  KeyRound,
  ListFilter,
  Keyboard,
  Loader2,
  LogOut,
  Mail,
  MailOpen,
  Mails,
  Palette,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Pencil,
  PenSquare,
  Plus,
  RefreshCw,
  Reply,
  ReplyAll,
  Search as SearchIcon,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  SquareCheck,
  Star,
  StarOff,
  Tag,
  Trash2,
  Undo2,
  X,
  LogIn,
  TriangleAlert,
  UserPlus,
} from "lucide-react";
import { toast } from "sonner";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ItemButton } from "@/components/ui/item-button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import { Toggle } from "@/components/ui/toggle";
import { ErrorBox } from "@/components/error-box";
import { LABEL_COLORS, LabelBadge, LabelDot, LabelInitial } from "@/components/mail-label";
import { SenderAvatar } from "@/components/sender-avatar";
import { IconButton, Tip } from "@/components/tip";
import { SecurityMark } from "@/components/security";
import { cn } from "@/lib/utils";
import { noteAIStatus, useAssistant } from "@/lib/ai";
import { errorMessage, formatFullDate, formatMailDate, initials } from "@/lib/format";
import { formatSnooze, SnoozeDialog } from "@/components/snooze";
import {
  dateGroup,
  hasOperators,
  labelTree,
  parseMailto,
  searchTerms,
  splitMatches,
  withSignature,
} from "@/lib/mail-text";
import { notifyError } from "@/lib/notify";
import { LIST, LIST_HEIGHT, RAIL_WIDTH, SIDEBAR, usePanes } from "@/lib/panes";
import { getPrefs, setPrefs, usePrefs, type ListSort } from "@/lib/prefs";
import { overlayOpen, useShortcuts, type ShortcutMap } from "@/lib/shortcuts";
import { appActions, setAppModule } from "@/lib/app-module";
import { formatAddress } from "@/lib/addresses";
import { membersOf, newestOf, replyTarget, setMembers, threadOf, toRows } from "@/lib/threads";
import { MessageView, type MessageActions, type MessageViewHandle } from "@/components/message-view";
import { AccountDot } from "@/components/account-dot";
import {
  ComposeWindow,
  EMPTY_DRAFT,
  type ComposeHandle,
  type ComposeMode,
  type EditDraft,
} from "@/components/compose-dialog";
import { CommandPalette, type Command } from "@/components/command-palette";
import { SettingsDialog } from "@/components/settings-dialog";
import { RuleDialog } from "@/components/rules";
import { NudgeBar } from "@/components/nudges";
import { TodayAgenda } from "@/components/today-agenda";
import { PaneResizer } from "@/components/pane-resizer";
import { LabelPicker } from "@/components/label-picker";
import { ShortcutsDialog } from "@/components/shortcuts-dialog";
import { confirmDialog, promptDialog } from "@/components/app-dialogs";
import { AIReplyDialog, AISettingsDialog, TriageDialog, type TriagePlan } from "@/components/ai";
import { accountColor, accountLabel, accountOf, accountsOf, accountView, baseView, getAccounts, useAccounts } from "@/lib/accounts";
import { accountInError } from "@/lib/reauth";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type {
  AIStatus,
  Draft,
  AccountInfo,
  Label,
  MessageSummary,
  SearchResult,
  ScheduledResult,
  SendResult,
  SyncStatus,
} from "../../bindings/uvromail/internal/mail/models";

/** Drag data: the rows being dragged, as JSON. */
const ROWS_MIME = "application/x-uvro-rows";

const PAGE_SIZE = 50;
const SEARCH_LIMIT = 100; // most results a search returns

/** Search filters offered under the search box. */
const FILTERS = [
  { token: "has:attachment", label: "Has attachment" },
  { token: "is:unread", label: "Unread" },
  { token: "is:starred", label: "Starred" },
  { token: "newer_than:7d", label: "Last 7 days" },
];

// How long a message must stay open before it counts as read, when you got
// there with the keyboard or because the previous message was removed.
const READ_DELAY_MS = 1000;

const SYSTEM_VIEWS = [
  { id: "INBOX", name: "Inbox", icon: InboxIcon },
  { id: "STARRED", name: "Starred", icon: Star },
  { id: "snoozed", name: "Snoozed", icon: Clock },
  { id: "SENT", name: "Sent", icon: Send },
  { id: "DRAFT", name: "Drafts", icon: FileText },
  { id: "scheduled", name: "Scheduled", icon: CalendarClock },
  { id: "ALL", name: "All Mail", icon: Mails },
  { id: "SPAM", name: "Spam", icon: ShieldAlert },
  { id: "TRASH", name: "Trash", icon: Trash2 },
];

const SORTS: { value: ListSort; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "sender", label: "Sender (A–Z)" },
];

/** Ways to narrow down a view; they reset when you switch views. */
const LIST_FILTERS = [
  { value: "unread", label: "Unread" },
  { value: "starred", label: "Starred" },
  { value: "suspicious", label: "Suspicious" },
];

const listPage = (view: string, cursor: string, limit: number, filters: string[]) => {
  const { conversations, sort } = getPrefs();
  const opts = { sort, filters };
  return conversations
    ? MailService.ListConversations(view, cursor, limit, opts)
    : MailService.ListMessages(view, cursor, limit, opts);
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const isDraft = (m: MessageSummary) => !!m.labels?.includes("DRAFT") && !m.labels?.includes("SENT");

export function Inbox({ onSignOut, active = true }: {
  /** Signs out of one account. */
  onSignOut: (account: string) => void;
  /** Mail is the part of the app showing (its keys only work then). */
  active?: boolean;
}) {
  const [view, setView] = useState("INBOX");
  // What kind of view it is, whether all accounts' or one's ("2:INBOX").
  const kind = baseView(view);
  const accounts = useAccounts();
  const several = accounts.length > 1;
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
  const [compose, setCompose] = useState<{ mode: ComposeMode; draft: Draft | null; anchor?: string | null }>({
    mode: "new",
    draft: null,
  });
  const [helpOpen, setHelpOpen] = useState(false);
  /** Rows the snooze dialog is open for. */
  const [snoozeFor, setSnoozeFor] = useState<string[] | null>(null);
  /** The sender the rule dialog is open for, and whose mail it is. */
  const [ruleFor, setRuleFor] = useState<{ from: string; account: string } | null>(null);
  // Kept while the dialog closes, so its text doesn't change as it fades.
  const snoozeWhat = useRef("");
  const [ai, setAI] = useState<AIStatus | null>(null);
  const assistant = useAssistant();
  useEffect(() => noteAIStatus(ai), [ai]);
  const [aiSettingsOpen, setAISettingsOpen] = useState(false);
  const [aiReplyFor, setAIReplyFor] = useState<string | null>(null);
  const [triageOpen, setTriageOpen] = useState(false);
  const [aiMode, setAIMode] = useState(false); // search box asks Claude instead of keyword search
  const [aiResults, setAIResults] = useState<SearchResult[] | null>(null);
  const [aiSearching, setAISearching] = useState(false);
  const [gmailSearch, setGmailSearch] = useState(false); // the results came from Gmail itself
  const [gmailSearching, setGmailSearching] = useState(false);
  const [capped, setCapped] = useState(false); // there may be more matches than shown
  const [searchFocused, setSearchFocused] = useState(false);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [announcement, setAnnouncement] = useState(""); // for screen readers
  const [filters, setFilters] = useState<string[]>([]);
  const prefs = usePrefs();
  const { setTheme } = useTheme();

  const viewRef = useRef(view);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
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
  const opening = useRef<Promise<unknown>>(Promise.resolve()); // compose windows open one at a time
  const outgoing = useRef(new Map<string, Outgoing>()); // messages that can still be undone
  const readTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(readTimer.current), []);
  /** Which label picker is open (L or V), if any. */
  const [labelPicker, setLabelPicker] = useState<"label" | "move" | null>(null);
  const leaving = useRef(new Set<string>()); // rows an action is still moving out of the view
  const openRef = useRef<(id: string) => void>(() => {});
  const layoutRef = useRef<HTMLDivElement>(null);
  const panes = usePanes(layoutRef, prefs.readingPane);
  const { rail, sliding, fading } = useSidebarSlide(panes.collapsed);

  useEffect(() => {
    countRef.current = Math.max(PAGE_SIZE, messages.length);
  }, [messages.length]);

  const reload = useCallback(async () => {
    const seq = ++reloadSeq.current;
    try {
      const page = await listPage(viewRef.current, "", countRef.current, filtersRef.current);
      if (seq !== reloadSeq.current) return; // a newer reload won
      setMessages((prev) => {
        const rows = toRows(page.messages).filter((m) => !leaving.current.has(m.id));
        // A filtered view keeps the open message where it was, even once it
        // no longer matches (say, it was read), until the view changes.
        const open = cursor.current;
        if (!filtersRef.current.length || !open || leaving.current.has(open) || rows.some((m) => m.id === open)) return rows;
        const i = prev.findIndex((m) => m.id === open);
        return i < 0 ? rows : [...rows.slice(0, i), prev[i], ...rows.slice(i)];
      });
      setNextPage(page.nextPageToken);
      setError(null);
    } catch (e) {
      if (seq === reloadSeq.current) setError({ text: errorMessage(e), retry: "reload" });
    } finally {
      if (seq === reloadSeq.current) setLoaded(true);
    }
  }, []);

  const loadUnread = useCallback(() => {
    MailService.UnreadCounts(getPrefs().conversations)
      .then((c) => setUnread((c ?? {}) as Record<string, number>))
      .catch(() => {});
  }, []);

  const loadLabels = useCallback(() => {
    MailService.ListLabels()
      .then((l) => setLabels(l ?? []))
      .catch(() => {});
  }, []);

  // An account added, removed, or signed in again: its mail and labels come
  // or go. A view of an account that's gone goes back to all the inboxes.
  const liveAccounts = accounts.filter((a) => a.signedIn).map((a) => a.key).join(",");
  const seenAccounts = useRef(liveAccounts);
  useEffect(() => {
    if (seenAccounts.current === liveAccounts) return;
    seenAccounts.current = liveAccounts;
    const gone = accountOf(viewRef.current) && !liveAccounts.split(",").includes(accountOf(viewRef.current));
    if (gone) setView("INBOX");
    else void reload();
    loadLabels();
    loadUnread();
  }, [liveAccounts, reload, loadLabels, loadUnread]);

  const searchSeq = useRef(0);
  const searchKind = useRef<"local" | "gmail">("local"); // what Retry and refreshes run again
  /** Searches the copy on this computer, or (with `gmail`) all mail on Gmail. */
  const runSearch = useCallback(async (q: string, gmail: boolean) => {
    const seq = ++searchSeq.current;
    const current = () => seq === searchSeq.current && queryRef.current === q;
    searchKind.current = gmail ? "gmail" : "local";
    setGmailSearching(gmail);
    try {
      const found = (await (gmail ? MailService.SearchGmail(q) : MailService.Search(q))) ?? [];
      if (!current()) return;
      const ids = found.map((m) => m.id);
      const rows = getPrefs().conversations ? ((await MailService.GroupConversations(ids)) ?? []) : found;
      if (!current()) return;
      setResults(toRows(rows).filter((m) => !leaving.current.has(m.id)));
      setCapped(found.length >= SEARCH_LIMIT);
      setGmailSearch(gmail);
      setError(null);
      if (gmail) setAnnouncement(found.length === 1 ? "1 message found" : `${found.length} messages found`);
    } catch (e) {
      if (current()) setError({ text: errorMessage(e), retry: "search" });
    } finally {
      if (seq === searchSeq.current) setGmailSearching(false);
    }
  }, []);

  // Live updates from the sync engine (and from our own actions).
  useEffect(() => {
    MailService.GetAIStatus()
      .then(setAI)
      .catch(() => {});
    loadLabels();
    loadUnread();
    MailService.GetSyncStatus().then(setSync);
    const offChanged = Events.On("mail:changed", () => {
      // A sync emits these in bursts; one refresh once the burst settles is
      // enough, and each of these four is a round trip to the backend.
      clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => {
        reload();
        loadLabels();
        loadUnread();
        // Gmail searches aren't repeated on every sync: they use up quota.
        if (queryRef.current && searchKind.current === "local") runSearch(queryRef.current, false);
      }, 250);
    });
    const offNew = Events.On("mail:new", (ev) => onNewMail(ev.data ?? []));
    const offOpen = Events.On("notification:open", (ev) => {
      if (ev.data) openRef.current(ev.data);
    });
    const offStatus = Events.On("sync:status", (ev) => setSync(ev.data));
    const offSent = Events.On("send:done", (ev) => onSendDone(ev.data));
    const offScheduled = Events.On("send:scheduled", (ev) => onScheduledSent(ev.data));
    return () => {
      clearTimeout(refreshTimer.current);
      offSent();
      offScheduled();
      offNew();
      offOpen();
      offChanged();
      offStatus();
    };
    // onSendDone and onNewMail only touch refs, setters and toasts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, loadLabels, loadUnread, runSearch]);

  // Switching between conversations and messages.
  const grouped = useRef(prefs.conversations);
  useEffect(() => {
    if (grouped.current === prefs.conversations) return;
    grouped.current = prefs.conversations;
    setSelectedId(null);
    setChecked(new Set());
    setAIResults(null);
    reload();
    loadUnread();
    if (queryRef.current && !aiMode) runSearch(queryRef.current, searchKind.current === "gmail");
  }, [prefs.conversations, reload, loadUnread, runSearch, aiMode]);

  // Changing the order or filters.
  const listKey = `${prefs.sort}|${filters.join(",")}`;
  const shownKey = useRef(listKey);
  useEffect(() => {
    if (shownKey.current === listKey) return;
    shownKey.current = listKey;
    countRef.current = PAGE_SIZE;
    setChecked(new Set());
    anchor.current = null;
    scrollRef.current?.scrollTo({ top: 0 });
    reload();
  }, [listKey, reload]);

  // Switching views.
  useEffect(() => {
    viewRef.current = view;
    // Filters are for the view they were chosen in.
    filtersRef.current = [];
    shownKey.current = `${getPrefs().sort}|`;
    setFilters([]);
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
    searchSeq.current++; // drop a search still running for the old text
    setGmailSearching(false);
    if (!q) {
      searchKind.current = "local";
      setGmailSearch(false);
      setError((e) => (e?.retry === "search" ? null : e));
      setResults(null);
      setAIResults(null);
      return;
    }
    if (aiMode) return; // AI search runs on Enter, not on every keystroke
    const gmail = hasOperators(q);
    if (gmail) {
      searchKind.current = "gmail";
      setGmailSearching(true);
    }
    const timer = setTimeout(() => runSearch(q, gmail), gmail ? 600 : 200);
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
      const page = await listPage(forView, nextPage, PAGE_SIZE, filtersRef.current);
      // Drop the page if the view changed or a reload replaced the list meanwhile.
      if (viewRef.current !== forView || reloadSeq.current !== seq) return;
      setMessages((m) => {
        const have = new Set(m.map((x) => x.id));
        return [...m, ...toRows(page.messages).filter((x) => !have.has(x.id))];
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
    estimateSize: () => (prefs.density === "compact" ? 55 : 84),
    overscan: 10,
    getItemKey: (i) => list[i].id,
  });
  useEffect(() => virtualizer.measure(), [prefs.density, virtualizer]);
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
    if (listRef.current.some((m) => m.id === id)) setSelectedId(id);
    try {
      const draft = await MailService.OpenDraft(id);
      // Already being written: don't start over from the saved copy.
      if (composeOpen.current && composeHandle.current?.draftId() === draft.draftId) composeHandle.current.show();
      else await openCompose("draft", draft);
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
    MailService.SetUnread(membersOf(id), false).catch((e) => {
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
    const attempt = () =>
      run()
        .then(() => {
          if (queryRef.current && searchKind.current === "gmail") runSearch(queryRef.current, true);
        })
        .catch((e) => notifyError(e, attempt));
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
    rows: string[];
    /** Include messages of the conversations that aren't in the local copy. */
    complete?: boolean;
    removeFromView: boolean;
    run: (ids: string[], had: (label: string) => string[]) => Promise<void>;
    undo: (ids: string[], had: (label: string) => string[]) => (() => Promise<unknown>) | null;
    message: string;
  }) {
    const { rows } = opts;
    const found = messageIds(rows, opts.complete);
    if (opts.removeFromView) {
      rows.forEach((id) => leaving.current.add(id)); // a sync meanwhile won't bring them back
      removeFromList(rows);
    }
    setChecked(new Set());
    const settle = () => rows.forEach((id) => leaving.current.delete(id));
    try {
      const ids = await found;
      const labels = await labelsOf(ids);
      const had = (label: string) => ids.filter((id) => labels[id]?.includes(label));
      await opts.run(ids, had);
      settle();
      offerUndo(opts.message, opts.undo(ids, had));
      reload(); // rows that stay, e.g. because a reply just arrived
    } catch (e) {
      settle();
      notifyError(e, () => withUndo(opts));
      reload();
      if (queryRef.current && searchKind.current === "local") runSearch(queryRef.current, false);
    }
  }

  /** The messages that rows stand for. */
  async function messageIds(rows: string[], complete = false): Promise<string[]> {
    const ids = rows.flatMap(membersOf);
    if (!complete) return ids;
    for (const scope of ["", "SPAM", "TRASH"]) {
      const part = rows.flatMap((id) => {
        const t = threadOf(id);
        return t && t.scope === scope ? [{ id, threadId: t.threadId }] : [];
      });
      if (part.length === 0) continue;
      const full = (await MailService.CompleteThreads(part.map((p) => p.threadId), scope)) ?? {};
      for (const p of part) {
        const all = full[p.threadId];
        if (all) setMembers(p.id, all);
      }
    }
    return rows.flatMap(membersOf);
  }

  /** Current labels of messages: from the cache, else from the loaded rows. */
  async function labelsOf(ids: string[]) {
    const rows = new Map(listRef.current.map((m) => [m.id, m.labels ?? []]));
    const cached = (await MailService.GetMessageLabels(ids)) ?? {};
    return Object.fromEntries(ids.map((id) => [id, cached[id] ?? rows.get(id) ?? []]));
  }

  /** The ids without `drop`, or all of them if that leaves none. */
  const unlessAll = (ids: string[], drop: string[]) => {
    const rest = without(ids, drop);
    return rest.length ? rest : ids;
  };
  const without = (ids: string[], drop: string[]) => ids.filter((id) => !drop.includes(id));
  const noun = (rows: string[]) => (rows.some(threadOf) ? "conversation" : "message");
  const count = (rows: string[], word: string) =>
    rows.length === 1 ? word : `${plural(rows.length, noun(rows))} ${word.toLowerCase()}`;

  /** Snoozes rows until a time (unix ms); undo puts back what was there. */
  function snoozeRows(rows: string[], until: number) {
    const before = Math.max(0, ...rows.map((id) => listRef.current.find((m) => m.id === id)?.snoozedUntil ?? 0));
    withUndo({
      rows,
      removeFromView: kind === "INBOX",
      run: (ids) => MailService.Snooze(ids, until),
      undo: (ids, had) => async () => {
        if (before > Date.now()) return MailService.Snooze(ids, before);
        await MailService.CancelSnooze(ids);
        const back = had("INBOX");
        if (back.length) await MailService.MoveToInbox(back);
      },
      message: `${count(rows, "Snoozed")} until ${formatSnooze(until)}`,
    });
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      toast("Copied code");
    } catch (e) {
      notifyError(e);
    }
  }

  const bulk = {
    snooze: (rows: string[]) => setSnoozeFor(rows),
    unsnooze: (rows: string[]) => {
      const until = Math.max(0, ...rows.map((id) => listRef.current.find((m) => m.id === id)?.snoozedUntil ?? 0));
      withUndo({
        rows,
        removeFromView: kind === "snoozed",
        // Like Move to inbox: your own messages don't belong there.
        run: async (ids, had) => {
          await MailService.MoveToInbox(unlessAll(ids, had("SENT")));
          await MailService.CancelSnooze(ids);
        },
        undo: (ids) => (until > Date.now() ? () => MailService.Snooze(ids, until) : null),
        message: count(rows, "Unsnoozed"),
      });
    },
    /** Archives the conversations and keeps replies out of the inbox. */
    mute: (rows: string[]) =>
      withUndo({
        rows,
        complete: true,
        removeFromView: kind === "INBOX",
        run: (ids) => MailService.Mute(ids),
        undo: (ids, had) => async () => {
          await MailService.Unmute(ids);
          const back = had("INBOX");
          if (back.length) await MailService.MoveToInbox(back);
        },
        message: count(rows, "Muted"),
      }),
    unmute: (rows: string[]) =>
      withUndo({
        rows,
        complete: true,
        removeFromView: false,
        run: (ids) => MailService.Unmute(ids),
        undo: (ids) => () => MailService.Mute(ids),
        message: count(rows, "Unmuted"),
      }),
    /** Takes message ids (drafts); they stay in Drafts. */
    cancelSchedule: async (ids: string[]) => {
      if (kind === "scheduled") removeFromList(ids);
      try {
        await MailService.CancelSchedule(ids);
        toast(ids.length === 1 ? "Not scheduled anymore" : `${plural(ids.length, "message")} not scheduled anymore`, {
          description: "Kept in Drafts.",
        });
      } catch (e) {
        notifyError(e, () => bulk.cancelSchedule(ids));
      }
      reload();
    },
    archive: (rows: string[]) =>
      withUndo({
        rows,
        removeFromView: kind === "INBOX",
        run: (ids) => MailService.Archive(ids),
        undo: (_, had) => {
          const back = had("INBOX");
          return back.length ? () => MailService.MoveToInbox(back) : null;
        },
        message: count(rows, "Archived"),
      }),
    moveToInbox: (rows: string[]) =>
      withUndo({
        rows,
        removeFromView: false,
        // Your own messages don't belong there, unless there's nothing else.
        run: (ids, had) => MailService.MoveToInbox(unlessAll(ids, had("SENT"))),
        undo: (ids, had) => {
          const back = without(unlessAll(ids, had("SENT")), had("INBOX"));
          return back.length ? () => MailService.Archive(back) : null;
        },
        message: count(rows, "Moved to inbox"),
      }),
    trash: (rows: string[]) =>
      withUndo({
        rows,
        complete: true,
        removeFromView: kind !== "TRASH",
        run: (ids) => MailService.Trash(ids),
        undo: (ids, had) => {
          const back = without(ids, had("TRASH"));
          const inbox = without(had("INBOX"), had("TRASH"));
          const spam = without(had("SPAM"), had("TRASH"));
          if (!back.length) return null;
          return async () => {
            await MailService.Untrash(back);
            if (spam.length) await MailService.ModifyLabels(spam, ["SPAM"], ["INBOX"]);
            // Gmail doesn't promise to bring the inbox label back.
            if (inbox.length) await MailService.MoveToInbox(inbox);
          };
        },
        message: count(rows, "Moved to trash"),
      }),
    restore: (rows: string[]) =>
      withUndo({
        rows,
        complete: true,
        removeFromView: kind === "TRASH",
        run: (ids) => MailService.Untrash(ids),
        undo: (_, had) => {
          const back = had("TRASH");
          return back.length ? () => MailService.Trash(back) : null;
        },
        message: count(rows, "Restored from trash"),
      }),
    spam: (rows: string[]) =>
      withUndo({
        rows,
        complete: true,
        removeFromView: kind !== "SPAM",
        run: (ids, had) => MailService.ModifyLabels(without(ids, had("SENT")), ["SPAM"], ["INBOX"]),
        undo: (ids, had) => {
          const back = without(without(ids, had("SENT")), had("SPAM"));
          const inbox = back.filter((id) => had("INBOX").includes(id));
          const rest = without(back, inbox);
          if (!back.length) return null;
          return async () => {
            if (inbox.length) await MailService.ModifyLabels(inbox, ["INBOX"], ["SPAM"]);
            if (rest.length) await MailService.ModifyLabels(rest, [], ["SPAM"]);
          };
        },
        message: count(rows, "Moved to spam"),
      }),
    notSpam: (rows: string[]) =>
      withUndo({
        rows,
        complete: true,
        removeFromView: kind === "SPAM",
        run: (ids) => MailService.ModifyLabels(ids, ["INBOX"], ["SPAM"]),
        undo: (_, had) => {
          const back = had("SPAM");
          return back.length ? () => MailService.ModifyLabels(back, ["SPAM"], ["INBOX"]) : null;
        },
        message: count(rows, "Moved to inbox"),
      }),
    /** Marking a conversation unread marks its newest message from someone else. */
    setUnread: (rows: string[], unread: boolean) => {
      patch(rows, () => ({ unread }));
      if (unread && selectedId && rows.some((id) => id === selectedId || membersOf(selectedId).includes(id))) setSelectedId(null);
      const ids = unread ? rows.map(replyTarget) : rows.flatMap(membersOf);
      MailService.SetUnread(ids, unread).catch((e) => {
        notifyError(e, () => bulk.setUnread(rows, unread));
        reload();
      });
    },
    /** Starring a conversation stars its newest message. */
    setStarred: (rows: string[], starred: boolean) => {
      patch(rows, () => ({ starred }));
      MailService.SetStarred(starred ? rows.map(newestOf) : rows.flatMap(membersOf), starred).catch((e) => {
        notifyError(e, () => bulk.setStarred(rows, starred));
        reload();
      });
    },
    toggleLabel: async (rows: string[], labelId: string, add: boolean): Promise<boolean> => {
      patch(rows, (m) => ({
        labels: add ? [...new Set([...(m.labels ?? []), labelId])] : (m.labels ?? []).filter((l) => l !== labelId),
      }));
      try {
        const ids = await messageIds(rows, true);
        await MailService.ModifyLabels(ids, add ? [labelId] : [], add ? [] : [labelId]);
        return true;
      } catch (e) {
        notifyError(e, () => bulk.toggleLabel(rows, labelId, add));
        reload();
        return false;
      }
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

  /**
   * Opens the compose window, first saving a message that's being written.
   * Resolves to false if that one couldn't be put away.
   */
  function openCompose(mode: ComposeMode, draft: Draft, anchor: string | null = null): Promise<boolean> {
    const next = opening.current.then(async () => {
      if (composeOpen.current && !(await composeHandle.current?.close())) {
        composeHandle.current?.show();
        return false;
      }
      setCompose({ mode, draft, anchor });
      composeOpen.current = true;
      await new Promise((r) => setTimeout(r, 0)); // rendered, so it can be closed in turn
      return true;
    });
    opening.current = next.catch(() => {});
    return next;
  }

  /** A new message, reply or forward: adds the signature. */
  const startCompose = (mode: ComposeMode, draft: Draft, anchor: string | null = null) =>
    openCompose(mode, { ...draft, html: withSignature(draft.html, getPrefs().signature) }, anchor);

  // From the account shown, when it's one account's view.
  const newCompose = () => void startCompose("new", { ...EMPTY_DRAFT, account: accountOf(viewRef.current) });
  const startComposeRef = useRef(startCompose);
  startComposeRef.current = startCompose;

  /** Opens an undone or unsent message again. */
  async function reopen(draft: EditDraft, mode: ComposeMode) {
    if (!(await openCompose(mode, draft))) {
      toast("Your message is kept", {
        description: "Open it when you're done with this one. It's also in Drafts.",
        duration: Infinity,
        action: { label: "Open", onClick: () => reopen(draft, mode) },
      });
    }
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

  function onScheduledSent({ subject, error }: ScheduledResult) {
    const what = subject ? `“${subject}”` : "A scheduled message";
    if (!error) {
      toast.success(`${what} was sent`, { description: "It was scheduled to go out now." });
      return;
    }
    toast.error(`${what} couldn't be sent`, {
      description: `${error}. It's still in Scheduled and will be tried again.`,
      duration: Infinity,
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

    if (archive.length && kind === "INBOX") removeFromList(archive);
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

  /** The row showing a message. */
  const rowOf = (id: string) => listRef.current.find((m) => m.id === id || m.thread?.ids?.includes(id));

  function openById(id: string) {
    const m = rowOf(id);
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
      if (requireAI()) setAIReplyFor(replyTarget(id));
    },
    archive: (id) => bulk.archive([id]),
    snooze: (id) => bulk.snooze([id]),
    unsnooze: (id) => bulk.unsnooze([id]),
    moveToInbox: (id) => bulk.moveToInbox([id]),
    trash: (id) => bulk.trash([id]),
    restore: (id) => bulk.restore([id]),
    markUnread: (id) => bulk.setUnread([id], true),
    spam: (id) => bulk.spam([id]),
    notSpam: (id) => bulk.notSpam([id]),
    mailto: (href) => void startCompose("new", { ...EMPTY_DRAFT, account: accountOf(selectedId), ...parseMailto(href) }),
    toggleLabel: (id, labelId, on) => bulk.toggleLabel([id], labelId, on),
    compose: async (mode, rowId) => {
      const id = mode === "forward" ? newestOf(rowId) : replyTarget(rowId);
      // Written in place when it answers the conversation that's open.
      const open = selectedId;
      const anchor = open && (rowId === open || membersOf(open).includes(rowId)) ? open : null;
      try {
        const draft =
          mode === "forward"
            ? await MailService.ForwardDraft(id)
            : await MailService.ReplyDraft(id, mode === "replyAll");
        await startCompose(mode, draft, anchor);
      } catch (e) {
        notifyError(e, () => actions.compose(mode, rowId));
      }
    },
    updated: (id, change) => patch([id], () => change),
    mute: (id) => bulk.mute([id]),
    unmute: (id) => bulk.unmute([id]),
    cancelSchedule: (id) => void bulk.cancelSchedule([id]),
    makeRule: (from) => setRuleFor({ from, account: accountOf(selectedId) }),
  };

  async function followUp(id: string) {
    try {
      await startCompose("replyAll", await MailService.ReplyDraft(id, true));
    } catch (e) {
      notifyError(e, () => void followUp(id));
    }
  }

  /** What dropping rows on a sidebar item does, or undefined if nothing. */
  function dropOn(target: string): ((rows: string[]) => void) | undefined {
    const msgsOf = (rows: string[]) => listRef.current.filter((m) => rows.includes(m.id));
    const real = (rows: string[]) => msgsOf(rows).filter((m) => !isDraft(m)).map((m) => m.id);
    switch (target) {
      case "INBOX":
        return (rows) => real(rows).length && bulk.moveToInbox(real(rows));
      case "STARRED":
        return (rows) => real(rows).length && bulk.setStarred(real(rows), true);
      case "snoozed":
        return (rows) => real(rows).length && bulk.snooze(real(rows));
      case "ALL":
        return (rows) => {
          const inInbox = msgsOf(rows).filter((m) => m.labels?.includes("INBOX")).map((m) => m.id);
          if (inInbox.length) bulk.archive(inInbox);
        };
      case "TRASH":
        return (rows) => {
          const msgs = msgsOf(rows);
          const drafts = msgs.filter(isDraft).map((m) => m.id);
          if (drafts.length) void bulk.discardDrafts(drafts);
          const rest = msgs.filter((m) => !isDraft(m) && !m.labels?.includes("TRASH")).map((m) => m.id);
          if (rest.length) bulk.trash(rest);
        };
      case "SPAM":
        return (rows) => {
          const msgs = msgsOf(rows).filter((m) => canSpam([m]));
          if (msgs.length) bulk.spam(msgs.map((m) => m.id));
        };
      default: {
        const l = userLabels.find((x) => x.id === target);
        if (!l) return undefined;
        return (rows) => {
          const ids = real(rows);
          if (ids.length === 0) return;
          void bulk.toggleLabel(ids, l.id, true).then((ok) => {
            if (ok) toast(`Labelled ${ids.length === 1 ? noun(ids) : plural(ids.length, noun(ids))} “${l.name}”`);
          });
        };
      }
    }
  }

  /** Starts dragging a row, or the checked rows if it's one of them. */
  function startDrag(m: MessageSummary, e: React.DragEvent) {
    const rows = checked.has(m.id) ? checkedIds : [m.id];
    e.dataTransfer.setData(ROWS_MIME, JSON.stringify(rows));
    e.dataTransfer.setData("text/plain", rows.length === 1 ? m.subject || "(no subject)" : plural(rows.length, noun(rows)));
    e.dataTransfer.effectAllowed = "move";
    // A small label instead of a picture of the row.
    const ghost = document.createElement("div");
    ghost.textContent = rows.length === 1 ? m.subject || "(no subject)" : plural(rows.length, noun(rows));
    ghost.style.cssText =
      "position:fixed;top:-100px;left:0;max-width:280px;padding:4px 10px;border-radius:6px;font:13px system-ui;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:#2563eb;color:#fff";
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 12, 12);
    setTimeout(() => ghost.remove(), 0);
  }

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
    else if (retry === "search" && queryRef.current) runSearch(queryRef.current, searchKind.current === "gmail");
    else reload();
  }

  const userLabels = labels.filter((l) => l.type === "user");
  /** The labels that can go on messages: those of their account, none when
   * they're of different accounts. */
  const labelsFor = (ids: string[]) => {
    const of = accountsOf(ids);
    return of.length === 1 ? userLabels.filter((l) => l.account === of[0]) : [];
  };
  const viewName =
    SYSTEM_VIEWS.find((v) => v.id === kind)?.name ?? labels.find((l) => l.id === view)?.name ?? view;
  // One account's folder or label, when there are several.
  const viewAccount = several ? accountOf(view) : "";
  const syncing = sync?.state === "syncing";
  const downloading = syncing && (sync?.phase === "initial" || sync?.phase === "backfill");
  const checkedIds = list.filter((m) => checked.has(m.id)).map((m) => m.id);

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
    if (next !== cur) {
      select(list[next], extend ? "never" : "soon");
      // The list is one tab stop now, so nothing else tells a screen reader what moved.
      const m = list[next];
      setAnnouncement((m.fromName || m.fromEmail) + ", " + (m.subject || "(no subject)") + (m.unread ? ", unread" : ""));
    }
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
    const h = viewHandle.current;
    fn(h?.id === selectedId ? h.messageId : selectedId);
  };
  /** Through the open message when it's that one, so its star updates at once. */
  function starTargets(ids: string[], msgs: MessageSummary[]) {
    const h = viewHandle.current;
    if (ids.length === 1 && h?.id === ids[0] && ids[0] === selectedId) h.toggleStar();
    else bulk.setStarred(ids, !msgs.every((m) => m.starred));
  }

  const remove = onTargets((ids) => {
    if (kind === "DRAFT") bulk.discardDrafts(ids);
    else if (kind === "TRASH") return false; // no permanent delete
    else bulk.trash(ids);
  });

  /** Moves keyboard focus into the reading pane, so Tab reaches its actions. */
  function focusReader() {
    const h = viewHandle.current;
    if (!h || h.id !== selectedId) return false;
    h.focus();
  }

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
      if (!m) return false;
      if (isDraft(m)) {
        editDraft(m.id);
        return;
      }
      focusReader();
    },
    o: focusReader,
    n: () => {
      const h = viewHandle.current;
      if (!h || h.id !== selectedId) return false;
      return h.next();
    },
    p: () => {
      const h = viewHandle.current;
      if (!h || h.id !== selectedId) return false;
      return h.prev();
    },
    u: () => {
      if (!selectedId) return false;
      if (panes.single) {
        setSelectedId(null);
        return;
      }
      // Two panes: put focus back on the open row, so Tab carries on from the list.
      requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-row-primary]")?.focus());
    },
    l: () => {
      if (targets().length === 0) return false;
      setLabelPicker("label");
    },
    v: () => {
      if (targets().length === 0) return false;
      setLabelPicker("move");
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
      if (kind === "TRASH" || kind === "DRAFT" || kind === "SPAM") return false;
      if (kind !== "INBOX" && !msgs.some((m) => m.labels?.includes("INBOX"))) return false;
      bulk.archive(ids);
    }),
    "#": remove,
    Delete: remove,
    b: onTargets((ids, msgs) => {
      if (kind === "TRASH" || kind === "DRAFT" || kind === "SPAM") return false;
      if (msgs.length && msgs.every((m) => m.snoozedUntil > 0)) bulk.unsnooze(ids);
      else bulk.snooze(ids);
    }),
    s: onTargets((ids, msgs) => {
      if (kind === "DRAFT") return false;
      starTargets(ids, msgs);
    }),
    "!": onTargets((ids, msgs) => {
      if (!canSpam(msgs)) return false;
      bulk.spam(ids);
    }),
    "ctrl+,": () => setSettingsOpen(true),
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
    m: onTargets((ids, msgs) => {
      if (kind === "TRASH" || kind === "DRAFT" || kind === "SPAM" || msgs.some(isDraft)) return false;
      if (msgs.length && msgs.every((x) => x.muted)) bulk.unmute(ids);
      else bulk.mute(ids);
    }),
    "ctrl+p": () => {
      const h = viewHandle.current;
      if (!h || h.id !== selectedId) return false;
      h.print();
    },
    "?": () => setHelpOpen(true),
    "g i": () => switchView("INBOX"),
    "g s": () => switchView("STARRED"),
    "g t": () => switchView("SENT"),
    "g d": () => switchView("DRAFT"),
    "g a": () => switchView("ALL"),
  };
  useShortcuts(shortcuts, active);
  const activeRef = useRef(active);
  activeRef.current = active;

  // Other parts of the app open the settings, write and open mail through here.
  useEffect(() => {
    appActions.openSettings = () => setSettingsOpen(true);
    appActions.writeTo = (to) => {
      setAppModule("mail");
      void startComposeRef.current("new", { ...EMPTY_DRAFT, to: formatAddress(to) });
    };
    appActions.openMessage = (id) => {
      setAppModule("mail");
      openRef.current(id);
    };
  }, []);

  // Works while typing too, unlike the other shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!activeRef.current) return;
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "k" || e.defaultPrevented) return;
      e.preventDefault();
      if (!overlayOpen()) setPaletteOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  openRef.current = (id) => {
    if (rowOf(id)) openById(id);
    else {
      setSelectedId(id);
      markOpened(id);
    }
  };

  function onNewMail(fresh: MessageSummary[]) {
    if (fresh.length === 0) return;
    setAnnouncement(fresh.length === 1 ? `New message from ${fresh[0].fromName}` : `${fresh.length} new messages`);
    if (!getPrefs().notifications || document.hasFocus()) return;
    const show = (title: string, body: string, id: string) =>
      MailService.ShowNotification(title, body, id).catch(() => {}); // the mail itself is there
    // With several accounts, say which one the mail came to.
    const to = (m: MessageSummary) => (getAccounts().length > 1 ? ` · ${accountLabel(m.account)}` : "");
    if (fresh.length <= 3) fresh.forEach((m) => show(m.fromName || m.fromEmail, (m.subject || "(no subject)") + to(m), m.id));
    else show(`${fresh.length} new messages`, [...new Set(fresh.map((m) => m.fromName))].join(", "), "");
  }

  const inboxUnread = unread.INBOX ?? 0;
  useEffect(() => {
    Window.SetTitle(inboxUnread > 0 ? `(${inboxUnread}) Uvro Mail` : "Uvro Mail").catch(() => {});
    return () => void Window.SetTitle("Uvro Mail").catch(() => {});
  }, [inboxUnread]);

  useEffect(() => {
    if (sync?.state === "error") setAnnouncement(`Sync failed. ${sync.error}`);
  }, [sync?.state, sync?.error]);

  /** `parent` puts the new label inside that one; `account` is whose it is
   * (the one shown, else the first). */
  async function createLabel(parent?: string, account = accountOf(view)) {
    const name = await promptDialog({
      title: parent ? `New label in “${parent}”` : "New label",
      description: `${several ? `In ${accountLabel(account || accounts[0]?.key)}. ` : ""}Use a slash to put it inside another label, like Work/Clients.`,
      label: "Label name",
      placeholder: "Label name",
      defaultValue: parent ? parent + "/" : undefined,
      confirmLabel: "Create",
    });
    if (!name?.trim()) return;
    try {
      const l = await MailService.CreateLabel(account, name);
      loadLabels();
      toast(`Created label “${l.name}”`);
    } catch (e) {
      notifyError(e);
    }
  }

  async function markAllRead(viewId: string, name: string) {
    try {
      const ids = (await MailService.MarkAllRead(viewId)) ?? [];
      if (ids.length === 0) {
        toast(`No unread messages in ${name}`);
        return;
      }
      offerUndo(`${plural(ids.length, "message")} in ${name} marked as read`, () => MailService.SetUnread(ids, true));
    } catch (e) {
      notifyError(e, () => markAllRead(viewId, name));
    }
  }

  /** Permanently deletes everything in Trash or Spam, after asking. */
  async function emptyMailbox(label: "TRASH" | "SPAM") {
    const name = label === "TRASH" ? "Trash" : "Spam";
    let count: number;
    try {
      count = await MailService.MailboxCount(label);
    } catch (e) {
      notifyError(e, () => emptyMailbox(label));
      return;
    }
    if (count === 0) {
      toast(`${name} is already empty`);
      return;
    }
    const ok = await confirmDialog({
      title: `Empty ${name}?`,
      description: `${plural(count, "message")} will be permanently deleted from Gmail. This can't be undone.`,
      confirmLabel: "Delete forever",
      destructive: true,
    });
    if (ok) await runEmpty(label, name);
  }

  async function runEmpty(label: "TRASH" | "SPAM", name: string) {
    const id = toast.loading(`Emptying ${name}…`);
    try {
      const n = await MailService.EmptyMailbox(label);
      toast(`${plural(n, "message")} deleted forever`, { id });
    } catch (e) {
      toast.dismiss(id);
      if (!errorMessage(e).includes("permanently delete")) {
        notifyError(e, () => runEmpty(label, name));
        return;
      }
      // Signed in before the app asked for permission to delete.
      const again = await confirmDialog({
        title: "Allow permanent deletion?",
        description:
          "Emptying Trash and Spam needs permission to permanently delete messages, which your current sign-in doesn't include. Sign in again in your browser to allow it. Your mail on this computer is kept.",
        confirmLabel: "Sign in",
      });
      if (!again) return;
      try {
        await MailService.SignIn(accountInError(e, accountOf(label) || accounts[0]?.key));
      } catch (err) {
        notifyError(err);
        return;
      }
      await runEmpty(label, name);
    }
  }

  async function renameLabel(l: Label) {
    const name = await promptDialog({
      title: "Rename label",
      description: "Use a slash to move it inside another label, like Work/Clients.",
      label: "Label name",
      defaultValue: l.name,
      confirmLabel: "Rename",
    });
    if (!name?.trim() || name.trim() === l.name) return;
    try {
      const renamed = await MailService.RenameLabel(l.id, name);
      // Labels folded in the sidebar stay folded under their new name.
      const moved = (p: string) =>
        p === l.name || p.startsWith(l.name + "/") ? renamed.name + p.slice(l.name.length) : p;
      if (prefs.collapsedLabels.some((p) => moved(p) !== p)) {
        setPrefs({ collapsedLabels: getPrefs().collapsedLabels.map(moved) });
      }
      loadLabels();
      toast(`Renamed to “${renamed.name}”`);
    } catch (e) {
      notifyError(e);
      loadLabels();
    }
  }

  async function setLabelColor(l: Label, background: string, text: string) {
    try {
      await MailService.SetLabelColor(l.id, background, text);
      loadLabels();
    } catch (e) {
      notifyError(e, () => setLabelColor(l, background, text));
    }
  }

  async function deleteLabel(l: Label) {
    const inside = userLabels.some((x) => x.name.startsWith(l.name + "/"));
    const ok = await confirmDialog({
      title: `Delete label “${l.name}”?`,
      description: `Messages with this label stay in your mailbox${inside ? ", and labels inside it are kept" : ""}. This can't be undone.`,
      confirmLabel: "Delete label",
      destructive: true,
    });
    if (!ok) return;
    try {
      await MailService.DeleteLabel(l.id);
      if (view === l.id) switchView("INBOX");
      loadLabels();
      toast(`Deleted label “${l.name}”`);
    } catch (e) {
      notifyError(e, () => MailService.DeleteLabel(l.id).then(loadLabels));
    }
  }

  function mailboxMenu(id: string, name: string) {
    return (
      <>
        {id !== "DRAFT" && id !== "SENT" && (
          <ContextMenuItem disabled={!unread[id] && id !== "ALL" && id !== "STARRED"} onSelect={() => markAllRead(id, name)}>
            <CheckCheck /> Mark all as read
          </ContextMenuItem>
        )}
        <ContextMenuItem onSelect={() => MailService.SyncNow()}>
          <RefreshCw /> Sync now
        </ContextMenuItem>
        {(id === "TRASH" || id === "SPAM") && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={() => emptyMailbox(id)}>
              <Trash2 /> Empty {name}
            </ContextMenuItem>
          </>
        )}
      </>
    );
  }

  /** The right-click menu of a label, or of a folder in the label tree that isn't a label itself. */
  function labelMenu(l: Label | undefined, path: string, account: string, fold?: { folded: boolean; toggle: () => void }) {
    return (
      <>
        {l && (
          <>
            <ContextMenuItem disabled={!unread[l.id]} onSelect={() => markAllRead(l.id, l.name)}>
              <CheckCheck /> Mark all as read
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => renameLabel(l)}>
              <Pencil /> Rename…
            </ContextMenuItem>
            <ContextMenuSub>
              <ContextMenuSubTrigger>
                <Palette /> Color
              </ContextMenuSubTrigger>
              <ContextMenuSubContent className="w-auto">
                <div className="grid grid-cols-9 gap-0.5" role="group" aria-label="Label colors">
                  {LABEL_COLORS.map((c) => {
                    const current = l.background === c.background;
                    return (
                      <ContextMenuItem
                        key={c.background}
                        aria-label={c.name}
                        aria-checked={current}
                        role="menuitemradio"
                        className="justify-center p-1"
                        onSelect={() => setLabelColor(l, c.background, c.text)}
                      >
                        <span
                          className={cn(
                            "size-4 rounded-full border border-foreground/20",
                            current && "ring-2 ring-primary ring-offset-1 ring-offset-popover",
                          )}
                          style={{ background: c.background }}
                        />
                      </ContextMenuItem>
                    );
                  })}
                </div>
                <ContextMenuSeparator />
                <ContextMenuItem disabled={!l.background} onSelect={() => setLabelColor(l, "", "")}>
                  <X /> No color
                </ContextMenuItem>
              </ContextMenuSubContent>
            </ContextMenuSub>
          </>
        )}
        <ContextMenuItem onSelect={() => createLabel(path, account)}>
          <FolderPlus /> New label inside…
        </ContextMenuItem>
        {fold && (
          <ContextMenuItem onSelect={fold.toggle}>
            {fold.folded ? <ChevronsUpDown /> : <ChevronsDownUp />} {fold.folded ? "Show labels inside" : "Hide labels inside"}
          </ContextMenuItem>
        )}
        {l && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onSelect={() => deleteLabel(l)}>
              <Trash2 /> Delete label…
            </ContextMenuItem>
          </>
        )}
      </>
    );
  }

  async function signOut(account: string) {
    // Keeps what's being written as a draft before this screen goes away
    // (it may be written from this account).
    if (composeOpen.current && !(await composeHandle.current?.close())) return;
    onSignOut(account);
  }

  // Signing in happens in the browser; the account's mail then downloads in
  // the background like the first account's did.
  async function addAccount() {
    const waiting = toast.loading("Sign in to the other account in your browser…", {
      description: "Come back here when you're done.",
    });
    try {
      const before = new Set(accounts.map((a) => a.key));
      const status = await MailService.AddAccount();
      const added = (status.accounts ?? []).find((a) => !before.has(a.key));
      toast.success(added ? `Added ${added.email}` : "Signed in again", {
        id: waiting,
        description: added ? "Its mail is downloading; it shows up in your inbox as it arrives." : undefined,
      });
    } catch (e) {
      toast.dismiss(waiting);
      notifyError(e);
    }
  }

  async function signInTo(account: string) {
    try {
      await MailService.SignIn(account);
    } catch (e) {
      notifyError(e);
    }
  }

  /** The first account: the one shown in the menu when there's just one. */
  const me = accounts[0];

  function toggleFilter(token: string) {
    const words = query.trim().split(/\s+/).filter(Boolean);
    const next = words.includes(token) ? words.filter((w) => w !== token) : [...words, token];
    setQuery(next.length ? next.join(" ") + " " : "");
    searchRef.current?.focus();
  }

  /** Everything the command palette can do right now. */
  function commands(): Command[] {
    const ids = targets();
    const msgs = list.filter((m) => ids.includes(m.id));
    const what = ids.length > 1 ? plural(ids.length, noun(ids)) : `this ${noun(ids)}`;
    const out: Command[] = [];
    const add = (group: string, label: string, icon: React.ReactNode, run: () => void, keys?: string, keywords?: string) =>
      out.push({ id: `${group}:${out.length}`, group, label, icon, run, keys, keywords });
    if (msgs.length > 0 && msgs.every(isDraft)) {
      if (ids.length === 1) add("Message", "Edit draft", <PenSquare />, () => editDraft(ids[0]), "Enter");
      add("Message", ids.length > 1 ? "Discard drafts" : "Discard draft", <Trash2 />, () => bulk.discardDrafts(ids), "#");
      const scheduled = msgs.filter((m) => m.scheduledAt > 0).map((m) => m.id);
      if (scheduled.length) add("Message", "Cancel scheduled send", <CalendarX />, () => void bulk.cancelSchedule(scheduled));
    } else if (msgs.length > 0) {
      const spam = msgs.every((m) => m.labels?.includes("SPAM"));
      const trash = msgs.every((m) => m.labels?.includes("TRASH"));
      if (ids.length === 1) {
        const h = viewHandle.current;
        const to = h?.id === ids[0] ? h.messageId : ids[0];
        add("Message", "Reply", <Reply />, () => actions.compose("reply", to), "R");
        add("Message", "Reply all", <ReplyAll />, () => actions.compose("replyAll", to), "A");
        add("Message", "Forward", <Forward />, () => actions.compose("forward", to), "F");
        if (viewHandle.current?.id === ids[0])
          add("Message", "Summarize with AI", <Sparkles />, () => viewHandle.current?.summarize(), "Shift+S");
        add("Message", "Draft a reply with AI", <Sparkles />, () => actions.aiReply(to), "Shift+R");
      }
      if (trash) add("Message", `Restore ${what} from trash`, <Undo2 />, () => bulk.restore(ids));
      else {
        if (msgs.some((m) => m.labels?.includes("INBOX")))
          add("Message", `Archive ${what}`, <Archive />, () => bulk.archive(ids), "E");
        else if (!spam) add("Message", `Move ${what} to inbox`, <InboxIcon />, () => bulk.moveToInbox(ids));
        if (!spam) {
          if (msgs.every((m) => m.snoozedUntil > 0))
            add("Message", `Unsnooze ${what}`, <AlarmClockOff />, () => bulk.unsnooze(ids), "B");
          else add("Message", `Snooze ${what}…`, <Clock />, () => bulk.snooze(ids), "B", "remind later");
        }
        if (!spam) {
          if (msgs.every((m) => m.muted)) add("Message", `Unmute ${what}`, <Bell />, () => bulk.unmute(ids), "M");
          else add("Message", `Mute ${what}`, <BellOff />, () => bulk.mute(ids), "M", "ignore silence");
        }
        if (ids.length === 1 && msgs[0].fromEmail && !msgs[0].labels?.includes("SENT"))
          add("Message", "Always do this for this sender…", <ListFilter />, () => setRuleFor({ from: msgs[0].fromEmail, account: accountOf(ids[0]) }), undefined, "rule filter");
        if (ids.length === 1 && viewHandle.current?.id === ids[0])
          add("Message", "Print or save as PDF", <Printer />, () => viewHandle.current?.print(), "Ctrl+P");
        if (ids.length === 1 && msgs[0].code && msgs[0].security !== "danger")
          add("Message", "Copy code", <Copy />, () => void copyCode(msgs[0].code), undefined, "one-time passcode otp");
        add("Message", `Delete ${what}`, <Trash2 />, () => bulk.trash(ids), "#", "trash remove");
        if (spam) add("Message", "Not spam", <ShieldCheck />, () => bulk.notSpam(ids));
        else if (canSpam(msgs)) add("Message", "Report spam", <ShieldAlert />, () => bulk.spam(ids), "!", "junk");
      }
      const anyUnread = msgs.some((m) => m.unread);
      if (anyUnread) add("Message", "Mark as read", <MailOpen />, () => bulk.setUnread(ids, false), "Shift+I");
      else add("Message", "Mark as unread", <Mail />, () => bulk.setUnread(ids, true), "Shift+U");
      const starred = msgs.every((m) => m.starred);
      add("Message", starred ? "Remove star" : "Star", starred ? <StarOff /> : <Star />, () => starTargets(ids, msgs), "S");
      for (const l of labelsFor(ids)) {
        const on = msgs.every((m) => m.labels?.includes(l.id));
        add("Label", `${on ? "Remove label" : "Add label"} ${l.name}`, <LabelDot label={l} />, () =>
          bulk.toggleLabel(ids, l.id, !on),
        );
      }
    }
    add("General", "Compose", <PenSquare />, newCompose, "C", "new message write");
    if (compose.draft) add("General", "Back to the message you're writing", <PenSquare />, () => composeHandle.current?.show());
    add("General", "Search mail", <SearchIcon />, () => void shortcuts["/"](), "/", "find");
    add("General", "Sync now", <RefreshCw />, () => void MailService.SyncNow(), undefined, "refresh");
    add("General", "Settings", <Settings />, () => setSettingsOpen(true), "Ctrl+,", "preferences signature notifications");
    add("General", "AI settings", <Sparkles />, () => setAISettingsOpen(true));
    add("General", "Keyboard shortcuts", <Keyboard />, () => setHelpOpen(true), "?", "help");
    add("General", "New label", <Plus />, () => void createLabel(), undefined, "create");
    add("General", "Collapse or expand the sidebar", <PanelLeft />, panes.toggleSidebar, "Ctrl+B");
    if (kind === "INBOX") add("General", "Triage inbox with AI", <Sparkles />, () => requireAI() && setTriageOpen(true));
    const keys: Record<string, string> = { INBOX: "G I", STARRED: "G S", SENT: "G T", DRAFT: "G D", ALL: "G A" };
    for (const { id, name, icon: Icon } of SYSTEM_VIEWS)
      add("Go to", `Go to ${name}`, <Icon />, () => switchView(id), keys[id]);
    for (const l of userLabels)
      add("Go to", `Go to ${l.name}${several ? ` (${accountLabel(l.account)})` : ""}`, <LabelDot label={l} />, () => switchView(l.id), undefined, "label");
    if (several)
      for (const a of accounts)
        add("Go to", `Go to the inbox of ${a.email}`, <InboxIcon />, () => switchView(accountView(a.key, "INBOX")), undefined, "account");
    for (const t of ["light", "dark", "system"])
      add("Theme", `Use ${t} theme`, <Settings />, () => setTheme(t), undefined, "appearance mode");
    const other = prefs.density === "compact" ? "comfortable" : "compact";
    add("Theme", `Use ${other} message list`, <Mails />, () => setPrefs({ density: other }), undefined, "density");
    return out;
  }

  const canSpam = (msgs: MessageSummary[]) =>
    msgs.every((m) => !["SPAM", "TRASH", "SENT", "DRAFT"].some((l) => m.labels?.includes(l)));

  /** The right-click menu of a row. It acts on the whole selection if the row is in it. */
  function rowMenu(m: MessageSummary) {
    const ids = checked.has(m.id) ? checkedIds : [m.id];
    const msgs = list.filter((x) => ids.includes(x.id));
    if (msgs.every(isDraft)) {
      return (
        <>
          {ids.length === 1 && (
            <ContextMenuItem onSelect={() => editDraft(m.id)}>
              <PenSquare /> Edit draft
            </ContextMenuItem>
          )}
          {msgs.some((x) => x.scheduledAt > 0) && (
            <ContextMenuItem
              onSelect={() => void bulk.cancelSchedule(msgs.filter((x) => x.scheduledAt > 0).map((x) => x.id))}
            >
              <CalendarX /> Cancel scheduled send
            </ContextMenuItem>
          )}
          <ContextMenuItem onSelect={() => bulk.discardDrafts(ids)}>
            <Trash2 /> {ids.length === 1 ? "Discard draft" : `Discard ${plural(ids.length, "draft")}`}
          </ContextMenuItem>
        </>
      );
    }
    const every = (label: string) => msgs.every((x) => x.labels?.includes(label));
    const anyUnread = msgs.some((x) => x.unread);
    const allStarred = msgs.every((x) => x.starred);
    return (
      <>
        {ids.length === 1 ? (
          <>
            <ContextMenuItem onSelect={() => actions.compose("reply", m.id)}>
              <Reply /> Reply
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => actions.compose("replyAll", m.id)}>
              <ReplyAll /> Reply all
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => actions.compose("forward", m.id)}>
              <Forward /> Forward
            </ContextMenuItem>
          </>
        ) : (
          <p className="px-1.5 py-1 text-xs text-muted-foreground">{ids.length} selected</p>
        )}
        <ContextMenuSeparator />
        {every("TRASH") ? (
          <ContextMenuItem onSelect={() => bulk.restore(ids)}>
            <Undo2 /> Restore from trash
          </ContextMenuItem>
        ) : (
          <>
            {every("SPAM") ? (
              <ContextMenuItem onSelect={() => bulk.notSpam(ids)}>
                <ShieldCheck /> Not spam
              </ContextMenuItem>
            ) : msgs.some((x) => x.labels?.includes("INBOX")) ? (
              <ContextMenuItem onSelect={() => bulk.archive(ids)}>
                <Archive /> Archive
              </ContextMenuItem>
            ) : (
              <ContextMenuItem onSelect={() => bulk.moveToInbox(ids)}>
                <InboxIcon /> Move to inbox
              </ContextMenuItem>
            )}
            {!every("SPAM") &&
              (msgs.every((x) => x.snoozedUntil > 0) ? (
                <ContextMenuItem onSelect={() => bulk.unsnooze(ids)}>
                  <AlarmClockOff /> Unsnooze
                </ContextMenuItem>
              ) : (
                <ContextMenuItem onSelect={() => bulk.snooze(ids)}>
                  <Clock /> Snooze…
                </ContextMenuItem>
              ))}
            <ContextMenuItem onSelect={() => bulk.trash(ids)}>
              <Trash2 /> Delete
            </ContextMenuItem>
            {!every("SPAM") &&
              (msgs.every((x) => x.muted) ? (
                <ContextMenuItem onSelect={() => bulk.unmute(ids)}>
                  <Bell /> Unmute
                </ContextMenuItem>
              ) : (
                <ContextMenuItem onSelect={() => bulk.mute(ids)}>
                  <BellOff /> Mute
                </ContextMenuItem>
              ))}
            {canSpam(msgs) && (
              <ContextMenuItem onSelect={() => bulk.spam(ids)}>
                <ShieldAlert /> Report spam
              </ContextMenuItem>
            )}
          </>
        )}
        {ids.length === 1 && m.code && m.security !== "danger" && (
          <ContextMenuItem onSelect={() => void copyCode(m.code)}>
            <Copy /> Copy code {m.code}
          </ContextMenuItem>
        )}
        {ids.length === 1 && m.fromEmail && !m.labels?.includes("SENT") && (
          <ContextMenuItem onSelect={() => setRuleFor({ from: m.fromEmail, account: accountOf(m.id) })}>
            <ListFilter /> Always do this for this sender…
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => bulk.setUnread(ids, !anyUnread)}>
          {anyUnread ? <MailOpen /> : <Mail />} {anyUnread ? "Mark as read" : "Mark as unread"}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => starTargets(ids, msgs)}>
          {allStarred ? <StarOff /> : <Star />} {allStarred ? "Remove star" : "Star"}
        </ContextMenuItem>
        {labelsFor(ids).length > 0 && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <Tag /> Labels
            </ContextMenuSubTrigger>
            <ContextMenuSubContent className="max-h-80 w-56">
              {labelsFor(ids).map((l) => (
                <ContextMenuCheckboxItem
                  key={l.id}
                  checked={every(l.id)}
                  onCheckedChange={() => bulk.toggleLabel(ids, l.id, !every(l.id))}
                  onSelect={(e) => e.preventDefault()}
                >
                  <LabelDot label={l} />
                  <span className="truncate">{l.name}</span>
                </ContextMenuCheckboxItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => toggleCheck(list.indexOf(m), { shiftKey: false })}>
          <SquareCheck /> {checked.has(m.id) ? "Deselect" : "Select"}
        </ContextMenuItem>
      </>
    );
  }

  const terms = useMemo(() => (results !== null && aiResults === null ? searchTerms(query) : []), [query, results, aiResults]);
  // The label tree of each account; folded parents are saved as "<account>:<path>".
  const trees = useMemo(
    () =>
      accounts.map((a) => {
        const prefix = `${a.key}:`;
        const folded = prefs.collapsedLabels.filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
        return { account: a, tree: labelTree(userLabels.filter((l) => l.account === a.key), folded) };
      }),
    [labels, accounts, prefs.collapsedLabels], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const now = new Date();
  const groupAt = (i: number) => {
    if (aiResults || (!searching && prefs.sort === "sender")) return undefined;
    const group = dateGroup(list[i].date, now);
    return i > 0 && dateGroup(list[i - 1].date, now) === group ? undefined : group;
  };

  // What L and V act on: the checked rows, or the open one.
  const pickerIds = targets();
  const pickerMsgs = list.filter((m) => pickerIds.includes(m.id));

  // The rows are memoized, so they share one ref holding the latest version of
  // each handler rather than a fresh closure per row per render.
  const rowApi = useRef<RowApi>(null as unknown as RowApi);
  rowApi.current = { onRowClick, toggleCheck, starTargets, copyCode, startDrag, rowMenu, editDraft, bulk };
  // Chip lists are worked out once per list, not once per row per render.
  const chipsById = useMemo(() => {
    const out = new Map<string, Label[]>();
    for (const m of list) out.set(m.id, userLabels.filter((l) => (l.id !== view || searching) && m.labels?.includes(l.id)));
    return out;
  }, [list, userLabels, view, searching]);

  return (
    <div ref={layoutRef} className="flex h-full overflow-hidden bg-background text-foreground">
      {/* Sidebar: the edge slides while the contents keep their own width and are clipped. */}
      <aside
        className={cn("shrink-0 overflow-hidden border-r bg-sidebar", sliding && "transition-[width] duration-200 ease-in-out")}
        style={{ width: panes.sidebarWidth }}
      >
        <div
          className={cn(
            "flex h-full flex-col transition-opacity duration-100",
            rail ? "items-center px-2 py-3" : "p-3",
            fading && "opacity-0",
          )}
          style={{ width: (rail ? RAIL_WIDTH : panes.expandedWidth) - 1 }}
        >
          <div className={cn("flex w-full items-center gap-2", rail && "flex-col")}>
            {rail ? (
              <IconButton variant="default" size="icon" label="Compose" tip="Compose (C)" side="right" onClick={newCompose}>
                <PenSquare />
              </IconButton>
            ) : (
              <Button className="min-w-0 flex-1" onClick={newCompose}>
                <PenSquare /> Compose
              </Button>
            )}
            <IconButton
              size="icon"
              label={panes.collapsed ? "Expand sidebar" : "Collapse sidebar"}
              tip={`${panes.collapsed ? "Expand sidebar" : "Collapse sidebar"} (Ctrl+B)`}
              side="right"
              onClick={panes.toggleSidebar}
              aria-expanded={!panes.collapsed}
              className="aria-expanded:bg-transparent hover:bg-sidebar-accent"
            >
              <PanelLeft />
            </IconButton>
          </div>
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <ScrollArea className="mt-3 min-h-0 w-full flex-1">
                <nav className="space-y-0.5" aria-label="Mailboxes">
                  {SYSTEM_VIEWS.map(({ id, name, icon: Icon }) => (
                    <NavItem
                      key={id}
                      name={name}
                      icon={<Icon className="size-4 shrink-0" />}
                      collapsed={rail}
                      active={view === id && !searching}
                      count={id === "INBOX" || id === "SPAM" ? unread[id] : undefined}
                      quiet={id === "SPAM"}
                      onClick={() => switchView(id)}
                      menu={mailboxMenu(id, name)}
                      onDropRows={dropOn(id)}
                    />
                  ))}
                </nav>
                {several && (
                  <>
                    {rail ? (
                      <Separator className="mx-2 my-3 w-auto!" />
                    ) : (
                      <p className="mt-4 pr-1 pb-1 pl-2 text-xs font-medium text-muted-foreground">Accounts</p>
                    )}
                    <nav className="space-y-0.5" aria-label="Accounts">
                      {accounts.map((a) => {
                        const id = accountView(a.key, "INBOX");
                        return (
                          <NavItem
                            key={a.key}
                            name={a.email}
                            icon={<AccountDot account={a.key} />}
                            collapsed={rail}
                            active={view === id && !searching}
                            count={unread[id]}
                            onClick={() => switchView(id)}
                            menu={mailboxMenu(id, `the inbox of ${a.email}`)}
                          />
                        );
                      })}
                    </nav>
                  </>
                )}
                {rail ? (
                  userLabels.length > 0 && <Separator className="mx-2 my-3 w-auto!" />
                ) : (
                  !several && (
                    <div className="mt-4 flex items-center justify-between pr-1 pb-1 pl-2">
                      <p className="text-xs font-medium text-muted-foreground">Labels</p>
                      <IconButton size="icon-xs" className="hover:bg-sidebar-accent" label="New label" onClick={() => createLabel()}>
                        <Plus />
                      </IconButton>
                    </div>
                  )
                )}
                {rail ? (
                  <nav className="space-y-0.5" aria-label="Labels">
                    {userLabels.map((l) => (
                      <NavItem
                        key={l.id}
                        name={several ? `${l.name} (${accountLabel(l.account)})` : l.name}
                        icon={<LabelInitial label={l} />}
                        collapsed
                        active={view === l.id && !searching}
                        count={unread[l.id]}
                        onClick={() => switchView(l.id)}
                        menu={labelMenu(l, l.name, l.account)}
                        onDropRows={dropOn(l.id)}
                      />
                    ))}
                  </nav>
                ) : (
                  trees.map(({ account: a, tree }) => (
                    <div key={a.key}>
                      {several && (
                        <div className="mt-4 flex items-center justify-between gap-1 pr-1 pb-1 pl-2">
                          <p className="min-w-0 truncate text-xs font-medium text-muted-foreground">
                            Labels · {a.email}
                          </p>
                          <IconButton
                            size="icon-xs"
                            className="hover:bg-sidebar-accent"
                            label={`New label in ${a.email}`}
                            onClick={() => createLabel(undefined, a.key)}
                          >
                            <Plus />
                          </IconButton>
                        </div>
                      )}
                      <nav className="space-y-0.5" aria-label={several ? `Labels of ${a.email}` : "Labels"}>
                        {tree.map((n) => {
                          const key = `${a.key}:${n.path}`;
                          const folded = prefs.collapsedLabels.includes(key);
                          const toggle = () =>
                            setPrefs({
                              collapsedLabels: folded
                                ? prefs.collapsedLabels.filter((p) => p !== key)
                                : [...prefs.collapsedLabels, key],
                            });
                          const l = n.label;
                          return (
                            <div key={n.path} className="relative" style={{ paddingLeft: n.depth * 12 }}>
                              <NavItem
                                name={n.name}
                                icon={l ? <LabelDot label={l} /> : <span className="size-2.5" />}
                                collapsed={false}
                                active={!!l && view === l.id && !searching}
                                count={l && unread[l.id]}
                                onClick={() => (l ? switchView(l.id) : toggle())}
                                trailing={n.hasChildren}
                                menu={labelMenu(l, n.path, a.key, n.hasChildren ? { folded, toggle } : undefined)}
                                onDropRows={l ? dropOn(l.id) : undefined}
                              />
                              {n.hasChildren && (
                                <IconButton
                                  size="icon-xs"
                                  label={`${folded ? "Show" : "Hide"} labels in ${n.name}`}
                                  onClick={toggle}
                                  aria-expanded={!folded}
                                  className="absolute top-1 right-1 text-muted-foreground aria-expanded:bg-transparent hover:bg-foreground/10"
                                >
                                  <ChevronRight className={cn("size-3.5 transition-transform", !folded && "rotate-90")} />
                                </IconButton>
                              )}
                            </div>
                          );
                        })}
                      </nav>
                    </div>
                  ))
                )}
              </ScrollArea>
            </ContextMenuTrigger>
            <ContextMenuContent className="w-52">
              <ContextMenuItem onSelect={() => createLabel()}>
                <Plus /> New label…
              </ContextMenuItem>
              {prefs.collapsedLabels.length > 0 && (
                <ContextMenuItem onSelect={() => setPrefs({ collapsedLabels: [] })}>
                  <ChevronsUpDown /> Show all labels
                </ContextMenuItem>
              )}
              <ContextMenuItem onSelect={() => MailService.SyncNow()}>
                <RefreshCw /> Sync now
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={panes.toggleSidebar}>
                {panes.collapsed ? <PanelLeftOpen /> : <PanelLeftClose />} {panes.collapsed ? "Expand sidebar" : "Collapse sidebar"}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
          {!rail && prefs.calendar && prefs.mailAgenda && <TodayAgenda />}
          <div className="w-full border-t pt-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <ItemButton
                  aria-label={
                    several
                      ? `Accounts: ${accounts.map((a) => a.email).join(", ")}`
                      : `Account: ${me?.name ? `${me.name} (${me.email})` : (me?.email ?? "")}`
                  }
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md p-1 hover:bg-sidebar-accent aria-expanded:bg-sidebar-accent",
                    rail && "justify-center",
                  )}
                >
                  {several ? (
                    <span className="flex -space-x-1.5">
                      {accounts.slice(0, 3).map((a) => (
                        <AccountAvatar key={a.key} account={a} ring />
                      ))}
                    </span>
                  ) : (
                    me && <AccountAvatar account={me} />
                  )}
                  {!rail && (
                    <>
                      {several ? (
                        <span className="min-w-0 flex-1 truncate text-left text-sm font-medium">
                          {accounts.length} accounts
                        </span>
                      ) : (
                        <Tip label={me?.email ?? ""} side="top">
                          {me?.name ? (
                            <span className="min-w-0 flex-1 truncate text-left text-sm font-medium">{me.name}</span>
                          ) : (
                            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{me?.email}</span>
                          )}
                        </Tip>
                      )}
                      {accounts.some((a) => !a.signedIn) && (
                        <Tip label="An account needs you to sign in again" side="top">
                          <TriangleAlert className="size-3.5 shrink-0 text-destructive" />
                        </Tip>
                      )}
                      <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
                    </>
                  )}
                </ItemButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="w-64">
                {several ? (
                  accounts.map((a) => (
                    <DropdownMenuSub key={a.key}>
                      <DropdownMenuSubTrigger className="gap-2">
                        <AccountAvatar account={a} />
                        <span className="min-w-0 flex-1">
                          {a.name && <span className="block truncate text-sm">{a.name}</span>}
                          <span className="block truncate text-xs text-muted-foreground">{a.email}</span>
                        </span>
                        {!a.signedIn && <TriangleAlert className="text-destructive" />}
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className="w-52">
                        {a.signedIn ? (
                          <DropdownMenuItem onSelect={() => switchView(accountView(a.key, "INBOX"))}>
                            <InboxIcon /> Show its inbox
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem onSelect={() => void signInTo(a.key)}>
                            <LogIn /> Sign in again…
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onSelect={() => void signOut(a.key)}>
                          <LogOut /> Sign out…
                        </DropdownMenuItem>
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  ))
                ) : (
                  <DropdownMenuLabel className="font-normal">
                    {me?.name && <span className="block truncate text-sm font-medium">{me.name}</span>}
                    <span className="block truncate text-xs text-muted-foreground">{me?.email}</span>
                  </DropdownMenuLabel>
                )}
                <DropdownMenuItem onSelect={() => void addAccount()}>
                  <UserPlus /> Add another account…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
                  <Settings /> Settings
                  <DropdownMenuShortcut>Ctrl+,</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setPaletteOpen(true)}>
                  <CommandIcon /> Command palette
                  <DropdownMenuShortcut>Ctrl+K</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setAISettingsOpen(true)}>
                  <Sparkles className={cn(ai?.configured && "text-primary")} />
                  {ai?.configured ? "AI settings" : "Set up AI features"}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setHelpOpen(true)}>
                  <Keyboard /> Keyboard shortcuts
                  <DropdownMenuShortcut>?</DropdownMenuShortcut>
                </DropdownMenuItem>
                {!several && me && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => void signOut(me.key)}>
                      <LogOut /> Sign out…
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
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

      <div className={cn("relative flex min-w-0 flex-1", panes.below && "flex-col")}>
        {/* Message list (kept mounted behind the message, so it keeps its scroll position) */}
        <section
          aria-label="Messages"
          inert={readerOnly}
          className={cn(
            "flex min-h-0 min-w-0 flex-col",
            panes.single ? "flex-1" : panes.below ? "shrink-0 border-b" : "shrink-0 border-r",
          )}
          style={panes.single ? undefined : panes.below ? { height: panes.listHeight } : { width: panes.listWidth }}
        >
          {checkedIds.length > 0 ? (
            <BulkBar
              ids={checkedIds}
              list={list}
              view={view}
              userLabels={labelsFor(checkedIds)}
              onSelectAll={(all) => setChecked(all ? new Set(list.map((m) => m.id)) : new Set())}
              bulk={bulk}
            />
          ) : (
            <header className="flex h-12 items-center gap-2 border-b px-4">
              <h2 className="truncate font-semibold">{aiResults ? "AI search" : searching ? "Search" : viewName}</h2>
              {viewAccount && !searching && !aiResults && (
                <span className="min-w-0 truncate text-xs text-muted-foreground">{accountLabel(viewAccount)}</span>
              )}
              <SyncIndicator sync={sync} />
              <span className="flex-1" />
              {kind === "INBOX" && !searching && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => requireAI() && setTriageOpen(true)}
                >
                  <Sparkles /> Triage
                </Button>
              )}
              {!searching && (
                <SortFilterMenu
                  sort={prefs.sort}
                  onSort={(sort) => setPrefs({ sort })}
                  filters={filters}
                  onFilters={setFilters}
                />
              )}
              <IconButton
                label="Sync now"
                tip={sync?.lastSync ? `Last synced ${new Date(sync.lastSync).toLocaleTimeString()}` : "Sync now"}
                onClick={() => MailService.SyncNow()}
                disabled={syncing}
              >
                <RefreshCw className={cn(syncing && "animate-spin")} />
              </IconButton>
            </header>
          )}

          <div className="border-b p-2">
            <div className="relative">
            {aiMode ? (
              <Sparkles className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-primary" />
            ) : (
              <SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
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
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
              className={cn("pr-16 pl-8", aiMode && "border-primary")}
              aria-label={aiMode ? "Ask AI about your mail" : "Search mail"}
            />
            {query && (
              <IconButton
                className="absolute top-1/2 right-8 -translate-y-1/2"
                label="Clear search"
                tip="Clear search (Esc)"
                onClick={() => {
                  setQuery("");
                  searchRef.current?.focus();
                }}
              >
                <X />
              </IconButton>
            )}
            <IconButton
              className="absolute top-1/2 right-0.5 -translate-y-1/2"
              label={aiMode ? "Switch to keyword search" : "Ask AI instead"}
              tip={aiMode ? "Switch to keyword search" : "Ask AI: search in plain language"}
              onClick={toggleAIMode}
              aria-pressed={aiMode}
            >
              {aiSearching ? <Loader2 className="animate-spin" /> : <Sparkles className={cn(aiMode && "fill-primary/25 text-primary")} />}
            </IconButton>
            </div>
            {!aiMode && (searchFocused || query) && (
              <div className="flex flex-wrap items-center gap-1 pt-2" role="group" aria-label="Search filters">
                {FILTERS.map(({ token, label }) => {
                  const on = query.split(/\s+/).includes(token);
                  return (
                    <Tip key={token} label={token} side="bottom">
                      <Toggle
                        pressed={on}
                        onPressedChange={() => toggleFilter(token)}
                        onMouseDown={(e) => e.preventDefault()} // keep focus in the search box
                      >
                        {label}
                      </Toggle>
                    </Tip>
                  );
                })}
              </div>
            )}
          </div>

          {error && <ErrorBox className="m-3" text={error.text} onRetry={retryList} />}

          {filters.length > 0 && !searching && (
            <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground">
              <ListFilter className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                Showing only {filterNames(filters)}
              </span>
              <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => setFilters([])}>
                Clear
              </Button>
            </div>
          )}

          {kind === "INBOX" && !searching && prefs.nudges && <NudgeBar onOpen={openById} onFollowUp={(id) => void followUp(id)} />}

          <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
            {!loaded && !searching ? (
              <ListSkeleton />
            ) : list.length === 0 ? (
              <p className="p-8 text-center text-sm text-muted-foreground">
                {aiResults
                  ? `${assistant} didn't find any matching messages.`
                  : gmailSearching
                  ? "Searching Gmail…"
                  : searching
                  ? "No messages match."
                  : filters.length
                  ? `No ${filterNames(filters)} messages here.`
                  : downloading
                    ? `Downloading your mail… ${sync?.total ? `${sync.done} of ${sync.total}` : ""}`
                    : kind === "INBOX"
                      ? "Inbox zero. Nice."
                      : kind === "scheduled"
                        ? "Nothing scheduled. Choose Schedule send from the arrow next to Send."
                        : kind === "snoozed"
                          ? "Nothing snoozed."
                          : "Nothing here."}
              </p>
            ) : (
              <ul aria-label="Messages" className="relative" style={{ height: virtualizer.getTotalSize() }}>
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
                      group={groupAt(row.index)}
                      compact={prefs.density === "compact"}
                      sentView={kind === "SENT" && !searching}
                      account={several && (searching || !viewAccount) ? m.account : undefined}
                      chips={chipsById.get(m.id) ?? NO_CHIPS}
                      terms={terms}
                      api={rowApi}
                    />
                  );
                })}
              </ul>
            )}
            {results !== null && !aiResults && (
              <div className="flex flex-col items-center gap-2 p-4 text-center text-xs text-muted-foreground">
                {gmailSearching ? (
                  list.length > 0 && (
                    <span className="flex items-center gap-2">
                      <Loader2 className="size-3.5 animate-spin" /> Searching Gmail…
                    </span>
                  )
                ) : gmailSearch ? (
                  capped && `Showing the newest ${SEARCH_LIMIT} matches. Add words or dates to narrow it down.`
                ) : (
                  <>
                    <span>
                      {capped && `Showing the newest ${SEARCH_LIMIT} matches. `}
                      Searched senders, subjects and previews on this computer.
                    </span>
                    <Button size="sm" variant="outline" onClick={() => runSearch(query.trim(), true)}>
                      <SearchIcon /> Search all of Gmail
                    </Button>
                  </>
                )}
              </div>
            )}
            {loadingMore && (
              <div className="flex items-center justify-center gap-2 p-3 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> Loading more…
              </div>
            )}
          </div>
        </section>

        {!panes.single &&
          (panes.below ? (
            <PaneResizer
              horizontal
              label="Resize message list"
              value={panes.listHeight}
              min={LIST_HEIGHT.min}
              max={panes.listHeightMax}
              initial={LIST_HEIGHT.initial}
              onChange={panes.setListHeight}
            />
          ) : (
            <PaneResizer
              label="Resize message list"
              value={panes.listWidth}
              min={LIST.min}
              max={panes.listMax}
              initial={LIST.initial}
              onChange={panes.setList}
            />
          ))}

        {/* Reading pane */}
        <main
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col bg-background",
            panes.single && (readerOnly ? "absolute inset-0 z-10" : "hidden"),
          )}
        >
          {selectedId ? (
            <MessageView
              key={selectedId}
              id={selectedId}
              openIds={list.find((m) => m.id === selectedId)?.thread?.unreadIds ?? []}
              userLabels={labelsFor([selectedId])}
              actions={actions}
              handle={viewHandle}
              onBack={panes.single ? () => setSelectedId(null) : undefined}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
              {checkedIds.length > 0 ? `${plural(checkedIds.length, noun(checkedIds))} selected` : "Select a message to read"}
            </div>
          )}
        </main>
      </div>

      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
      <ComposeWindow
        ref={composeHandle}
        onQueued={onQueued}
        mode={compose.mode}
        draft={compose.draft}
        anchor={compose.anchor}
        onClose={() => setCompose((c) => ({ ...c, draft: null }))}
        aiReady={!!ai?.configured}
        onNeedAI={() => setAISettingsOpen(true)}
      />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} commands={paletteOpen ? commands() : NO_COMMANDS} />
      <SnoozeDialog
        open={snoozeFor !== null}
        what={
          snoozeFor
            ? (snoozeWhat.current = snoozeFor.length > 1 ? plural(snoozeFor.length, noun(snoozeFor)) : `this ${noun(snoozeFor)}`)
            : snoozeWhat.current
        }
        onPick={(until) => snoozeFor && snoozeRows(snoozeFor, until)}
        onClose={() => setSnoozeFor(null)}
      />
      <RuleDialog
        from={ruleFor?.from ?? null}
        account={ruleFor?.account ?? ""}
        userLabels={userLabels}
        onClose={() => setRuleFor(null)}
      />
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        aiConfigured={!!ai?.configured}
        onAISettings={() => {
          setSettingsOpen(false);
          setAISettingsOpen(true);
        }}
      />
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <LabelPicker
        open={labelPicker !== null}
        mode={labelPicker ?? "label"}
        labels={labelsFor(pickerIds)}
        count={pickerIds.length}
        isApplied={(labelId) => pickerMsgs.length > 0 && pickerMsgs.every((m) => m.labels?.includes(labelId))}
        onToggle={(labelId, on) => bulk.toggleLabel(pickerIds, labelId, on)}
        onMove={(labelId) => {
          bulk.toggleLabel(pickerIds, labelId, true);
          bulk.archive(pickerIds);
          setLabelPicker(null);
        }}
        onClose={() => setLabelPicker(null)}
      />
      <AISettingsDialog open={aiSettingsOpen} onOpenChange={setAISettingsOpen} status={ai} onStatus={setAI} />
      <AIReplyDialog
        messageId={aiReplyFor}
        onClose={() => setAIReplyFor(null)}
        onDraft={(draft, all) => {
          setAIReplyFor(null);
          void startCompose(all ? "replyAll" : "reply", draft);
        }}
      />
      <TriageDialog open={triageOpen} onOpenChange={setTriageOpen} onApply={applyTriage} onOpenMessage={openById} />
    </div>
  );
}

const NO_COMMANDS: Command[] = [];

/** A message in its undo window. */
type Outgoing = { run: () => void; toastId: string | number; draft: EditDraft; mode: ComposeMode };

/** A failed load, and what its Retry button should do. */
type ListError = { text: string; retry: "reload" | "search" | "more" };

type Bulk = {
  archive: (ids: string[]) => void;
  /** Asks when to bring them back. */
  snooze: (ids: string[]) => void;
  unsnooze: (ids: string[]) => void;
  moveToInbox: (ids: string[]) => void;
  trash: (ids: string[]) => void;
  restore: (ids: string[]) => void;
  spam: (ids: string[]) => void;
  notSpam: (ids: string[]) => void;
  setUnread: (ids: string[], unread: boolean) => void;
  setStarred: (ids: string[], starred: boolean) => void;
  toggleLabel: (ids: string[], labelId: string, add: boolean) => Promise<boolean>;
  discardDrafts: (ids: string[]) => void;
};

function BulkBar({ ids, list, view, userLabels, onSelectAll, bulk }: {
  ids: string[];
  list: MessageSummary[];
  view: string;
  /** The labels of the selected messages' account. */
  userLabels: Label[];
  onSelectAll: (all: boolean) => void;
  bulk: Bulk;
}) {
  const kind = baseView(view);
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

      {kind === "DRAFT" ? (
        <IconButton label="Discard drafts (#)" onClick={() => bulk.discardDrafts(ids)}>
          <Trash2 />
        </IconButton>
      ) : kind === "TRASH" ? (
        <IconButton label="Restore from trash" onClick={() => bulk.restore(ids)}>
          <Undo2 />
        </IconButton>
      ) : (
        <>
          {kind === "SPAM" ? (
            <IconButton label="Not spam" onClick={() => bulk.notSpam(ids)}>
              <ShieldCheck />
            </IconButton>
          ) : kind === "INBOX" || anyInInbox ? (
            <IconButton label="Archive (E)" onClick={() => bulk.archive(ids)}>
              <Archive />
            </IconButton>
          ) : (
            <IconButton label="Move to inbox" onClick={() => bulk.moveToInbox(ids)}>
              <InboxIcon />
            </IconButton>
          )}
          {kind !== "SPAM" &&
            (selected.length > 0 && selected.every((m) => m.snoozedUntil > 0) ? (
              <IconButton label="Unsnooze (B)" onClick={() => bulk.unsnooze(ids)}>
                <AlarmClockOff />
              </IconButton>
            ) : (
              <IconButton label="Snooze (B)" onClick={() => bulk.snooze(ids)}>
                <Clock />
              </IconButton>
            ))}
          <IconButton label="Delete (#)" onClick={() => bulk.trash(ids)}>
            <Trash2 />
          </IconButton>
        </>
      )}
      {kind !== "DRAFT" && (
        <>
          {anyUnread ? (
            <IconButton label="Mark as read (Shift+I)" onClick={() => bulk.setUnread(ids, false)}>
              <MailOpen />
            </IconButton>
          ) : (
            <IconButton label="Mark as unread (Shift+U)" onClick={() => bulk.setUnread(ids, true)}>
              <Mail />
            </IconButton>
          )}
          <IconButton label={allStarred ? "Remove star (S)" : "Star (S)"} onClick={() => bulk.setStarred(ids, !allStarred)}>
            {allStarred ? <StarOff /> : <Star />}
          </IconButton>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label="Labels">
                <Tag />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-80 w-56 overflow-y-auto">
              <DropdownMenuLabel>Label {plural(ids.length, ids.some(threadOf) ? "conversation" : "message")}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {userLabels.length === 0 && (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">No labels yet. Create one in the sidebar.</p>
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
                      <Tip label={`On ${n} of ${ids.length}`}>
                        <span className="ml-auto pl-2 text-xs text-muted-foreground">
                          {n}/{ids.length}
                        </span>
                      </Tip>
                    )}
                  </DropdownMenuCheckboxItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
      <IconButton label="Clear selection (Esc)" onClick={() => onSelectAll(false)}>
        <X />
      </IconButton>
    </header>
  );
}

const SLIDE_MS = 200;
const FADE_MS = 100;

/**
 * Animates collapsing and expanding the sidebar: the width slides (only while
 * toggling, so dragging the edge stays immediate) and the contents fade out,
 * switch between the full sidebar and the icon rail halfway, and fade back in.
 */
function useSidebarSlide(collapsed: boolean) {
  const [rail, setRail] = useState(collapsed);
  const [sliding, setSliding] = useState(false);
  const [fading, setFading] = useState(false);
  const shown = useRef(collapsed);
  useEffect(() => {
    if (shown.current === collapsed) return;
    shown.current = collapsed;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setRail(collapsed);
      return;
    }
    setSliding(true);
    setFading(true);
    const swap = setTimeout(() => {
      setRail(collapsed);
      setFading(false);
    }, FADE_MS);
    const done = setTimeout(() => setSliding(false), SLIDE_MS);
    return () => {
      clearTimeout(swap);
      clearTimeout(done);
    };
  }, [collapsed]);
  // Sliding from the first render after a toggle, before the effect runs.
  return { rail, sliding: sliding || rail !== collapsed, fading };
}

/** An account's initials, ringed in its color. */
function AccountAvatar({ account, ring }: { account: AccountInfo; ring?: boolean }) {
  return (
    <Avatar size="sm" className={cn(ring && "ring-2 ring-sidebar")}>
      <AvatarFallback style={{ boxShadow: `inset 0 0 0 1.5px ${accountColor(account.key)}` }}>
        {account.name ? initials(account.name) : initials(account.email)[0]}
      </AvatarFallback>
    </Avatar>
  );
}

function NavItem({ name, icon, active, collapsed, count = 0, quiet, trailing, onClick, menu, onDropRows }: {
  name: string;
  icon: React.ReactNode;
  active: boolean;
  collapsed: boolean;
  /** Unread messages. */
  count?: number;
  /** Don't emphasize the name when there's unread mail. */
  quiet?: boolean;
  /** Leave room for a button on the right. */
  trailing?: boolean;
  onClick: () => void;
  /** Right-click menu items. */
  menu?: React.ReactNode;
  /** Messages dragged from the list can be dropped here. */
  onDropRows?: (rows: string[]) => void;
}) {
  const [over, setOver] = useState(false);
  const drop = onDropRows && {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(ROWS_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: React.DragEvent) => {
      setOver(false);
      const raw = e.dataTransfer.getData(ROWS_MIME);
      if (!raw) return;
      e.preventDefault();
      try {
        const rows = JSON.parse(raw);
        if (Array.isArray(rows) && rows.length) onDropRows(rows.filter((r): r is string => typeof r === "string"));
      } catch {
        /* not ours */
      }
    },
  };
  const button = (
    <ItemButton
      {...drop}
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      aria-label={count > 0 ? `${name}, ${count} unread` : collapsed ? name : undefined}
      className={cn(
        "flex w-full items-center gap-3 rounded-md px-2 py-1.5",
        active
          ? "bg-primary/12 font-medium text-foreground [&_svg]:text-primary"
          : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
        collapsed && "relative h-8 justify-center px-0",
        trailing && "pr-8",
        !active && "data-[state=open]:bg-sidebar-accent data-[state=open]:text-foreground",
        count > 0 && !quiet && !collapsed && "font-semibold text-foreground",
        over && "bg-primary/20 text-foreground ring-2 ring-primary",
      )}
    >
      {icon}
      {!collapsed && <span className="min-w-0 flex-1 truncate text-left">{name}</span>}
      {!collapsed && count > 0 && <span className="shrink-0 text-xs tabular-nums">{count > 999 ? "999+" : count}</span>}
      {collapsed && count > 0 && !quiet && <span className="absolute top-1 right-1 size-2 rounded-full bg-primary" />}
    </ItemButton>
  );
  const tip = collapsed && (count > 0 ? `${name} (${count} unread)` : name);
  if (!menu) {
    return (
      <Tip label={tip} side="right">
        {button}
      </Tip>
    );
  }
  return (
    <ContextMenu>
      <Tip label={tip} side="right">
        <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
      </Tip>
      <ContextMenuContent className="w-52">{menu}</ContextMenuContent>
    </ContextMenu>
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
      <Tip label={sync.error} className="max-w-80">
        <span className="flex shrink-0 items-center gap-1 text-xs text-destructive">
          <AlertCircle className="size-3.5" /> Sync failed
        </span>
      </Tip>
    );
  }
  return null;
}

/** Who wrote in a conversation: full name if it's one person, else first names. */
function senderNames(m: MessageSummary) {
  const names = (m.thread?.senders ?? []).map((s) => s || "me");
  if (names.length < 2) return names[0] === "me" ? "me" : m.fromName;
  const short = names.map((n) => (n.includes("@") ? n.split("@")[0] : n.replace(/["']/g, "").split(/[\s,]+/)[0] || n));
  return (short.length > 3 ? [short[0], "…", ...short.slice(-2)] : short).join(", ").replace(", …, ", " … ");
}

/** Text with the searched words marked. */
function Highlight({ text, terms }: { text: string; terms: string[] }) {
  return splitMatches(text, terms).map((p, i) =>
    p.hit ? (
      <mark key={i} className="rounded-xs bg-yellow-300/60 text-inherit dark:bg-yellow-500/35">
        {p.text}
      </mark>
    ) : (
      p.text
    ),
  );
}

/** "unread and starred", for the filter bar. */
function filterNames(filters: string[]) {
  const names = LIST_FILTERS.filter((f) => filters.includes(f.value)).map((f) => f.label.toLowerCase());
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names.join("");
}

function SortFilterMenu({ sort, onSort, filters, onFilters }: {
  sort: ListSort;
  onSort: (sort: ListSort) => void;
  filters: string[];
  onFilters: (filters: string[]) => void;
}) {
  const sortLabel = SORTS.find((s) => s.value === sort)?.label ?? "";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          label="Sort and filter"
          tip={filters.length ? `Sorted ${sortLabel.toLowerCase()}, showing only ${filterNames(filters)}` : `Sort and filter (${sortLabel.toLowerCase()})`}
          className={cn("relative", filters.length > 0 && "text-primary")}
        >
          <ListFilter />
          {filters.length > 0 && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" />}
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={sort} onValueChange={(v) => onSort(v as ListSort)}>
          {SORTS.map((s) => (
            <DropdownMenuRadioItem key={s.value} value={s.value}>
              {s.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Show only</DropdownMenuLabel>
        {LIST_FILTERS.map((f) => (
          <DropdownMenuCheckboxItem
            key={f.value}
            checked={filters.includes(f.value)}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(on) =>
              onFilters(on ? [...filters, f.value] : filters.filter((x) => x !== f.value))
            }
          >
            {f.label}
          </DropdownMenuCheckboxItem>
        ))}
        {filters.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => onFilters([])}>Clear filters</DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What the rows call back into. Held in a ref, so its identity never changes. */
type RowApi = {
  onRowClick: (index: number, e: React.MouseEvent) => void;
  toggleCheck: (index: number, e: { shiftKey: boolean }) => void;
  starTargets: (ids: string[], msgs: MessageSummary[]) => void;
  copyCode: (code: string) => void;
  startDrag: (m: MessageSummary, e: React.DragEvent) => void;
  rowMenu: (m: MessageSummary) => React.ReactNode;
  editDraft: (id: string) => void;
  bulk: Bulk;
};

const NO_CHIPS: Label[] = [];

/** The first recipient's name and address: "Jordan Vale <jv@x.com>, pat@y.com" gives Jordan Vale, jv@x.com. */
function firstRecipient(to: string) {
  const first = to.split(/[,;]/)[0].trim();
  const open = first.indexOf("<");
  const close = first.indexOf(">", open);
  if (open >= 0 && close > open) {
    return { name: first.slice(0, open).replace(/"/g, "").trim(), email: first.slice(open + 1, close).trim() };
  }
  return { name: "", email: first };
}

function MessageRowImpl({
  index, measureRef, top, msg, note, selected, checked, group, compact, sentView, account, chips, terms, api,
}: {
  index: number;
  measureRef: (el: HTMLElement | null) => void;
  top: number;
  msg: MessageSummary;
  note?: string;
  selected: boolean;
  checked: boolean;
  /** Date heading shown above the row. */
  group?: string;
  compact: boolean;
  /** Show who it's to instead of yourself. */
  sentView: boolean;
  /** Mark whose mail it is (in the views of all accounts). */
  account?: string;
  chips: Label[];
  terms: string[];
  api: React.RefObject<RowApi>;
}) {
  const draft = isDraft(msg);
  const has = (l: string) => !!msg.labels?.includes(l);
  const sent = sentView || (has("SENT") && !has("INBOX"));
  const name = sent && msg.to ? `To: ${msg.to}` : senderNames(msg);
  const size = msg.thread?.ids?.length ?? 1;
  const ids = [msg.id];
  // Not offered for mail the checks think is a scam.
  const code = msg.security === "danger" ? "" : msg.code;
  // Built here rather than by the parent, so they keep their identity from one
  // render to the next and the memo below can do its job.
  const bulk = api.current.bulk;
  const onStar = useCallback(() => api.current.starTargets([msg.id], [msg]), [api, msg]);
  const onClick = useCallback((e: React.MouseEvent) => api.current.onRowClick(index, e), [api, index]);
  const onCheck = useCallback((e: { shiftKey: boolean }) => api.current.toggleCheck(index, e), [api, index]);
  const onCopyCode = useCallback((c: string) => api.current.copyCode(c), [api]);
  const onDragStart = useCallback((e: React.DragEvent) => api.current.startDrag(msg, e), [api, msg]);
  const menu = useCallback(() => api.current.rowMenu(msg), [api, msg]);
  const edit = useCallback(() => api.current.editDraft(msg.id), [api, msg]);
  const onDoubleClick = draft ? edit : undefined;
  // The hover actions sit at the end of the subject line. A spacer as wide
  // as them makes the subject give way, as in Gmail, instead of the buttons
  // covering the labels.
  const rowRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = rowRef.current;
    const bar = barRef.current;
    if (!row || !bar) return;
    const fit = () => row.style.setProperty("--actions-w", `${bar.offsetWidth}px`);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);
  return (
    <li
      ref={measureRef}
      data-index={index}
      style={{ transform: `translateY(${top}px)` }}
      aria-current={selected || undefined}
      className="absolute top-0 left-0 w-full"
    >
      {group && (
        <div className="border-b bg-muted/40 px-4 py-1 text-xs font-medium text-muted-foreground">{group}</div>
      )}
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            ref={rowRef}
            draggable
            onDragStart={onDragStart}
            className={cn(
              "group relative flex items-start gap-2 border-b pl-3 transition-colors hover:bg-accent/50 data-[state=open]:bg-accent",
              selected && "bg-primary/10 shadow-[inset_3px_0_0_var(--primary)] hover:bg-primary/15 dark:bg-primary/20 dark:hover:bg-primary/25",
              checked && "bg-primary/15 hover:bg-primary/20 dark:bg-primary/25 dark:hover:bg-primary/30",
            )}
          >
            <Checkbox
              tabIndex={-1}
              className={cn(compact ? "mt-2.5" : "mt-3.5", !checked && "opacity-40 group-hover:opacity-100")}
              checked={checked}
              onClick={(e) => {
                e.preventDefault();
                onCheck(e);
              }}
              aria-label={`Select message from ${msg.fromName}`}
            />
            {!compact && (
              <SenderAvatar
                {...(sent && msg.to ? firstRecipient(msg.to) : { name: msg.fromName, email: msg.fromEmail })}
                className="mt-3"
              />
            )}
            <ItemButton
              onClick={onClick}
              onDoubleClick={onDoubleClick}
              // One tab stop for the whole list; j and k move within it.
              tabIndex={selected ? 0 : -1}
              data-row-primary={selected || undefined}
              className={cn("flex min-w-0 flex-1 flex-col gap-0.5 pr-4", compact ? "py-1.5" : "py-3")}
            >
              <div className="flex w-full items-center gap-2">
                {msg.unread && <span className="size-2 shrink-0 rounded-full bg-primary" role="img" aria-label="Unread" />}
                <span className={cn("flex-1 truncate text-sm", msg.unread ? "font-semibold" : "text-foreground/80")}>
                  {draft ? (
                    <>
                      <span className="text-destructive">Draft</span>
                      {msg.to && <span className="text-muted-foreground"> · {msg.to}</span>}
                    </>
                  ) : (
                    <>
                      <Highlight text={name} terms={terms} />
                      {msg.thread?.hasDraft && <span className="font-normal text-destructive">, Draft</span>}
                    </>
                  )}
                </span>
                {size > 1 && (
                  <Tip label={`${size} messages`}>
                    <Badge className="h-4 rounded border-0 bg-muted px-1 text-[11px] font-normal text-muted-foreground tabular-nums">
                      {size}
                      <span className="sr-only"> messages</span>
                    </Badge>
                  </Tip>
                )}
                {account && (
                  <Tip label={accountLabel(account)}>
                    <span role="img" aria-label={`In ${accountLabel(account)}`} className="flex">
                      <AccountDot account={account} className="size-2" />
                    </span>
                  </Tip>
                )}
                {msg.security && <SecurityMark level={msg.security} />}
                {msg.attachments && (
                  <Paperclip className="size-3.5 shrink-0 text-muted-foreground" role="img" aria-label="Has attachments" />
                )}
                {msg.starred && <Star className="size-3.5 shrink-0 fill-yellow-400 text-yellow-400" aria-label="Starred" />}
                {msg.muted && <BellOff className="size-3.5 shrink-0 text-muted-foreground" role="img" aria-label="Muted" />}
                {msg.scheduledAt > 0 ? (
                  <Tip label={`Sends ${formatFullDate(msg.scheduledAt)}`}>
                    <span className="flex shrink-0 items-center gap-1 text-xs text-primary">
                      <CalendarClock className="size-3" aria-hidden />
                      {formatSnooze(msg.scheduledAt)}
                    </span>
                  </Tip>
                ) : msg.snoozedUntil > 0 ? (
                  <Tip label={`Snoozed until ${formatFullDate(msg.snoozedUntil)}`}>
                    <span className="flex shrink-0 items-center gap-1 text-xs text-primary">
                      <Clock className="size-3" aria-hidden />
                      {formatSnooze(msg.snoozedUntil)}
                    </span>
                  </Tip>
                ) : (
                  <Tip label={formatFullDate(msg.date)}>
                    <span className="shrink-0 text-xs text-muted-foreground">{formatMailDate(msg.date)}</span>
                  </Tip>
                )}
              </div>
              <div className="flex w-full items-center gap-1.5">
                <span className={cn("min-w-0 flex-1 truncate text-sm", msg.unread ? "font-medium" : "text-foreground/80")}>
                  <Highlight text={msg.subject || "(no subject)"} terms={terms} />
                </span>
                {code && (
                  <span className="flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 font-mono text-xs font-semibold tracking-wider text-foreground group-hover:hidden group-has-[:focus-visible]:hidden">
                    <KeyRound className="size-3 text-muted-foreground" aria-hidden />
                    <span className="sr-only">Code </span>
                    {code}
                  </span>
                )}
                {chips.length > 0 && (
                  // Shrinks (labels cut short) when the hover actions need the room.
                  <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                    {chips.slice(0, 2).map((l) => (
                      <LabelBadge key={l.id} label={l} short className="max-w-24 min-w-6 shrink py-0 text-[11px] leading-4" />
                    ))}
                    {chips.length > 2 && (
                      <Tip label={chips.map((l) => l.name).join(", ")}>
                        <span className="shrink-0 text-[11px] text-muted-foreground">+{chips.length - 2}</span>
                      </Tip>
                    )}
                  </span>
                )}
                <span
                  aria-hidden
                  className="hidden w-[calc(var(--actions-w,0px)-8px)] shrink-0 group-hover:block group-has-[:focus-visible]:block"
                />
              </div>
              {!compact && (
                <div className="line-clamp-2 text-xs text-muted-foreground">
                  <Highlight text={msg.snippet} terms={terms} />
                </div>
              )}
              {note && (
                <div className="mt-0.5 flex items-start gap-1 text-xs text-primary">
                  <Sparkles className="mt-0.5 size-3 shrink-0" />
                  <span>{note}</span>
                </div>
              )}
            </ItemButton>
            <div
              ref={barRef}
              className={cn(
                "invisible absolute right-2 flex rounded-md bg-popover p-0.5 shadow-sm ring-1 ring-foreground/10 group-hover:visible group-has-[:focus-visible]:visible",
                compact ? "top-6" : "top-7.5",
              )}
            >
              {draft ? (
                <>
                  {onDoubleClick && (
                    <RowButton label="Edit draft" tip="Edit draft (or double-click)" onClick={onDoubleClick}>
                      <PenSquare />
                    </RowButton>
                  )}
                  <RowButton label="Discard draft" onClick={() => bulk.discardDrafts(ids)}>
                    <Trash2 />
                  </RowButton>
                </>
              ) : (
                <>
                  {has("TRASH") ? (
                    <RowButton label="Restore from trash" onClick={() => bulk.restore(ids)}>
                      <Undo2 />
                    </RowButton>
                  ) : has("SPAM") ? (
                    <RowButton label="Not spam" onClick={() => bulk.notSpam(ids)}>
                      <ShieldCheck />
                    </RowButton>
                  ) : has("INBOX") ? (
                    <RowButton label="Archive" onClick={() => bulk.archive(ids)}>
                      <Archive />
                    </RowButton>
                  ) : (
                    <RowButton label="Move to inbox" onClick={() => bulk.moveToInbox(ids)}>
                      <InboxIcon />
                    </RowButton>
                  )}
                  {/* Stands in for the code chip while the actions show. */}
                  {code && (
                    <Tip label="Copy code">
                      <Button
                        size="xs"
                        variant="ghost"
                        tabIndex={-1}
                        className="font-mono font-semibold tracking-wider"
                        aria-label={`Copy code ${code}`}
                        onClick={() => onCopyCode(code)}
                      >
                        <KeyRound className="text-muted-foreground" />
                        {code}
                        <Copy />
                      </Button>
                    </Tip>
                  )}
                  {!has("TRASH") &&
                    !has("SPAM") &&
                    (msg.snoozedUntil > 0 ? (
                      <RowButton label="Unsnooze" onClick={() => bulk.unsnooze(ids)}>
                        <AlarmClockOff />
                      </RowButton>
                    ) : (
                      <RowButton label="Snooze" onClick={() => bulk.snooze(ids)}>
                        <Clock />
                      </RowButton>
                    ))}
                  {!has("TRASH") && (
                    <RowButton label="Delete" onClick={() => bulk.trash(ids)}>
                      <Trash2 />
                    </RowButton>
                  )}
                  <RowButton
                    label={msg.unread ? "Mark as read" : "Mark as unread"}
                    onClick={() => bulk.setUnread(ids, !msg.unread)}
                  >
                    {msg.unread ? <MailOpen /> : <Mail />}
                  </RowButton>
                  <RowButton label={msg.starred ? "Remove star" : "Star"} onClick={onStar}>
                    <Star className={cn(msg.starred && "fill-yellow-400 text-yellow-400")} />
                  </RowButton>
                </>
              )}
            </div>
          </div>
        </ContextMenuTrigger>
        {/* Focus may have moved on already, e.g. to a reply. */}
        <ContextMenuContent onCloseAutoFocus={(e) => e.preventDefault()}>
          <RowMenu render={menu} />
        </ContextMenuContent>
      </ContextMenu>
    </li>
  );
}

const MessageRow = memo(MessageRowImpl);

/** Builds the menu only once it's opened. */
function RowMenu({ render }: { render: () => React.ReactNode }) {
  return <>{render()}</>;
}

function RowButton(props: Omit<React.ComponentProps<typeof IconButton>, "size">) {
  // Reached by shortcut and from the right-click menu (Shift+F10), not by
  // tabbing through every row: the list keeps a single tab stop.
  return <IconButton size="icon-xs" tabIndex={-1} {...props} />;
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
