package mail

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"golang.org/x/sync/errgroup"
)

const costThreadsGet = 10

// Thread is the conversation behind a list row: its messages that the view
// covers. Trash and spam cover the messages in them; every other view covers
// the rest of the conversation, without drafts.
type Thread struct {
	// IDs of the messages, oldest first.
	IDs []string `json:"ids"`
	// UnreadIDs of the messages that are unread.
	UnreadIDs []string `json:"unreadIds"`
	// Senders in order of appearance; "" is you.
	Senders []string `json:"senders"`
	// ReplyTo is the newest message you didn't send (else the newest).
	ReplyTo string `json:"replyTo"`
	// HasDraft is set when a reply is being written.
	HasDraft bool `json:"hasDraft"`
}

// ListConversations is ListMessages with one row per conversation: its newest
// message in the view, with Thread set.
func (m *MailService) ListConversations(view, cursor string, limit int, opts ListOptions) (InboxPage, error) {
	if view == "" {
		view = "INBOX"
	}
	if limit <= 0 {
		limit = defaultPageSize
	}
	limit = min(limit, maxPageSize)
	if cursor == "" && view != "INBOX" && view != ViewSnoozed && view != ViewScheduled {
		m.backfill(view)
	}
	msgs, next, err := m.store.listConversations(view, cursor, limit, opts)
	if err != nil {
		return InboxPage{}, err
	}
	return InboxPage{Messages: msgs, NextPageToken: next}, nil
}

// GroupConversations turns search results into one row per conversation, at
// the place of its first match.
func (m *MailService) GroupConversations(ids []string) ([]MessageSummary, error) {
	if m.store == nil {
		return nil, errNotSignedIn
	}
	msgs, err := m.store.Summaries(ids)
	if err != nil {
		return nil, err
	}
	// Spam and trash are separate conversations from the rest of a thread.
	type key struct{ thread, scope string }
	seen := map[key]bool{}
	byScope := map[string][]MessageSummary{}
	rows := msgs[:0]
	for _, msg := range msgs {
		k := key{msg.ThreadID, scopeOf(msg)}
		if slices.Contains(msg.Labels, "DRAFT") {
			k.thread = "draft:" + msg.ID
		}
		if seen[k] {
			continue
		}
		seen[k] = true
		rows = append(rows, msg)
		byScope[k.scope] = append(byScope[k.scope], msg)
	}
	done := map[string]MessageSummary{}
	for scope, part := range byScope {
		if err := m.store.attachThreads(part, scope); err != nil {
			return nil, err
		}
		for _, msg := range part {
			done[msg.ID] = msg
		}
	}
	for i := range rows {
		rows[i] = done[rows[i].ID]
	}
	return rows, nil
}

// GetConversation returns the cached messages of a conversation that the view
// covers, oldest first, plus its drafts.
func (m *MailService) GetConversation(threadID, view string) ([]MessageSummary, error) {
	if m.store == nil {
		return nil, errNotSignedIn
	}
	byThread, err := m.store.threadMessages([]string{threadID})
	if err != nil {
		return nil, err
	}
	out := []MessageSummary{}
	for _, msg := range byThread[threadID] {
		if scopeOf(msg) == viewScope(view) {
			out = append(out, msg)
		}
	}
	return out, nil
}

// GetSummaries returns cached messages in the order of ids, skipping unknown ones.
func (m *MailService) GetSummaries(ids []string) ([]MessageSummary, error) {
	if m.store == nil {
		return nil, errNotSignedIn
	}
	return m.store.Summaries(ids)
}

// CompleteThreads downloads messages of conversations that aren't cached yet
// (such as old archived ones) and returns the ids the view covers for each.
// Later messages arrive with the normal sync, so each thread is only checked
// once per session.
func (m *MailService) CompleteThreads(ctx context.Context, threadIDs []string, view string) (map[string][]string, error) {
	s := m.currentSyncer()
	if s == nil {
		return nil, errNotSignedIn
	}
	changed, err := s.completeThreads(ctx, threadIDs)
	if changed {
		m.notifyChanged()
	}
	if err != nil {
		return nil, err
	}
	byThread, err := m.store.threadMessages(threadIDs)
	if err != nil {
		return nil, err
	}
	out := make(map[string][]string, len(threadIDs))
	for id, msgs := range byThread {
		if t := buildThread(msgs, viewScope(view)); t != nil {
			out[id] = t.thread.IDs
		}
	}
	return out, nil
}

func (s *syncer) completeThreads(ctx context.Context, threadIDs []string) (changed bool, err error) {
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(fetchConcurrency)
	missing := make([][]string, len(threadIDs))
	for i, id := range threadIDs {
		if _, ok := s.complete.Load(id); ok {
			continue
		}
		g.Go(func() error {
			if err := s.limiter.WaitN(gctx, costThreadsGet); err != nil {
				return err
			}
			t, err := withRetry(gctx, s.gm.Users.Threads.Get("me", id).Format("minimal").Context(gctx).Do)
			if isNotFound(err) {
				return nil
			}
			if err != nil {
				return fmt.Errorf("load conversation: %w", err)
			}
			ids := make([]string, len(t.Messages))
			for j, msg := range t.Messages {
				ids[j] = msg.Id
			}
			have, err := s.store.ExistingIDs(ids)
			if err != nil {
				return err
			}
			missing[i] = slices.DeleteFunc(ids, func(id string) bool { return have[id] })
			return nil
		})
	}
	if err := g.Wait(); err != nil {
		return false, err
	}
	all := slices.Concat(missing...)
	if err := s.download(ctx, all, nil); err != nil {
		return len(all) > 0, err
	}
	for _, id := range threadIDs {
		s.complete.Store(id, true)
	}
	return len(all) > 0, nil
}

// scopeOf is "SPAM" or "TRASH" for messages in them, else "".
func scopeOf(m MessageSummary) string {
	switch {
	case slices.Contains(m.Labels, "TRASH"):
		return "TRASH"
	case slices.Contains(m.Labels, "SPAM"):
		return "SPAM"
	}
	return ""
}

func viewScope(view string) string {
	if view == "SPAM" || view == "TRASH" {
		return view
	}
	return ""
}

// conversation sums up a thread for its row.
type conversation struct {
	thread          Thread
	unread, starred bool
	attachments     bool
	security        string
	labels          []string
}

// buildThread sums up the messages (oldest first) in scope. It returns nil if
// there are none besides drafts.
func buildThread(msgs []MessageSummary, scope string) *conversation {
	c := conversation{thread: Thread{IDs: []string{}, UnreadIDs: []string{}, Senders: []string{}}}
	labels := map[string]int{}
	for _, msg := range msgs {
		if scopeOf(msg) != scope {
			continue
		}
		if slices.Contains(msg.Labels, "DRAFT") {
			c.thread.HasDraft = true
			continue
		}
		c.thread.IDs = append(c.thread.IDs, msg.ID)
		sent := slices.Contains(msg.Labels, "SENT")
		sender := msg.FromName
		if sent {
			sender = ""
		} else {
			c.thread.ReplyTo = msg.ID
		}
		if !slices.Contains(c.thread.Senders, sender) {
			c.thread.Senders = append(c.thread.Senders, sender)
		}
		if msg.Unread {
			c.thread.UnreadIDs = append(c.thread.UnreadIDs, msg.ID)
		}
		c.starred = c.starred || msg.Starred
		c.attachments = c.attachments || msg.Attachments
		if msg.Security == SeverityDanger || c.security == "" {
			c.security = msg.Security
		}
		for _, l := range msg.Labels {
			labels[l]++
		}
	}
	n := len(c.thread.IDs)
	if n == 0 {
		return nil
	}
	if c.thread.ReplyTo == "" {
		c.thread.ReplyTo = c.thread.IDs[n-1]
	}
	c.unread = len(c.thread.UnreadIDs) > 0
	if labels["SENT"] < n {
		delete(labels, "SENT") // only a conversation with nobody else is "sent"
	}
	for l := range labels {
		c.labels = append(c.labels, l)
	}
	slices.Sort(c.labels)
	return &c
}

// attachThreads fills in Thread, and the labels and flags of the whole
// conversation. Drafts stay single messages.
func (s *Store) attachThreads(msgs []MessageSummary, scope string) error {
	ids := make([]string, len(msgs))
	for i, msg := range msgs {
		ids[i] = msg.ThreadID
	}
	byThread, err := s.threadMessages(ids)
	if err != nil {
		return err
	}
	for i := range msgs {
		msg := &msgs[i]
		if slices.Contains(msg.Labels, "DRAFT") {
			continue
		}
		c := buildThread(byThread[msg.ThreadID], scope)
		if c == nil {
			continue
		}
		msg.Thread, msg.Unread, msg.Starred, msg.Labels, msg.Security = &c.thread, c.unread, c.starred, c.labels, c.security
		msg.Attachments = c.attachments
	}
	return nil
}

// threadMessages returns all cached messages of each thread, oldest first.
func (s *Store) threadMessages(threadIDs []string) (map[string][]MessageSummary, error) {
	out := make(map[string][]MessageSummary, len(threadIDs))
	const chunk = 500
	for start := 0; start < len(threadIDs); start += chunk {
		part := threadIDs[start:min(start+chunk, len(threadIDs))]
		args := make([]any, len(part))
		for i, id := range part {
			args[i] = id
			delete(out, id) // a repeat in a later chunk replaces, not doubles
		}
		rows, err := s.db.Query(`SELECT `+summaryColumns+` FROM messages m
			WHERE m.thread_id IN (?`+strings.Repeat(",?", len(part)-1)+`)
			ORDER BY m.date, m.id`, args...)
		if err != nil {
			return nil, err
		}
		msgs, err := scanSummaries(rows)
		if err != nil {
			return nil, err
		}
		for _, msg := range msgs {
			out[msg.ThreadID] = append(out[msg.ThreadID], msg)
		}
	}
	return out, nil
}

// listConversations is ListByLabel with one row per thread. A thread shows up
// as its newest message in the view; a draft only if nothing else is.
func (s *Store) listConversations(label, cursor string, limit int, opts ListOptions) ([]MessageSummary, string, error) {
	const drafts = `EXISTS(SELECT 1 FROM message_labels d WHERE d.message_id = %s.id AND d.label_id = 'DRAFT')`
	mDraft, nDraft := fmt.Sprintf(drafts, "m"), fmt.Sprintf(drafts, "n")
	newer := `SELECT 1 FROM messages n WHERE n.thread_id = m.thread_id AND n.id <> m.id`
	var newerArgs []any
	switch label {
	case ViewAllMail:
	case ViewSnoozed:
		newer += ` AND EXISTS(SELECT 1 FROM ai_results nz WHERE nz.message_id = n.id AND nz.kind = 'snooze')`
	default:
		newer += ` AND EXISTS(SELECT 1 FROM message_labels nl WHERE nl.message_id = n.id AND nl.label_id = ?)`
		newerArgs = append(newerArgs, label)
	}
	if viewScope(label) == "" {
		newer += ` AND NOT EXISTS(SELECT 1 FROM message_labels x WHERE x.message_id = n.id AND x.label_id IN ('SPAM', 'TRASH'))`
	}
	newer += ` AND (` + nDraft + ` < ` + mDraft + ` OR (` + nDraft + ` = ` + mDraft + `
		AND (n.date > m.date OR (n.date = m.date AND n.id > m.id))))`
	if label == "DRAFT" || label == ViewScheduled {
		return s.listByLabel(label, cursor, limit, opts, "1")
	}
	opts.threads, opts.scope = true, viewScope(label)
	msgs, next, err := s.listByLabel(label, cursor, limit, opts, `NOT EXISTS (`+newer+`)`, newerArgs...)
	if err != nil {
		return nil, "", err
	}
	return msgs, next, s.attachThreads(msgs, viewScope(label))
}
