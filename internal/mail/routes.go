package mail

import (
	"cmp"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

// The Mail methods the app calls: each goes to the account its IDs belong
// to, or to every account for the combined views, and its results come back
// with tagged IDs (see ids.go).

// tool is an account to run what doesn't depend on one (the Claude key,
// files saved on this computer).
func (s *MailService) tool() *account {
	if all := s.all(); len(all) > 0 {
		return all[0]
	}
	return s.newAccount("")
}

// --- lists ---

// multiCursor is where each account's part of a combined list goes on.
type multiCursor map[string]string

const cursorDone = "-" // nothing more from that account

func (c multiCursor) encode() string {
	b, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(b)
}

func decodeMultiCursor(s string) multiCursor {
	c := multiCursor{}
	if b, err := base64.RawURLEncoding.DecodeString(s); err == nil && s != "" {
		_ = json.Unmarshal(b, &c)
	}
	return c
}

// ListMessages returns a page of a view: one account's folder or label when
// the view is tagged ("2:INBOX", "2:Label_5"), else every account's together.
func (s *MailService) ListMessages(view, cursor string, limit int, opts ListOptions) (InboxPage, error) {
	return s.list(view, cursor, limit, opts, (*account).ListMessages)
}

// ListConversations is ListMessages with one row per conversation.
func (s *MailService) ListConversations(view, cursor string, limit int, opts ListOptions) (InboxPage, error) {
	return s.list(view, cursor, limit, opts, (*account).ListConversations)
}

type lister func(a *account, view, cursor string, limit int, opts ListOptions) (InboxPage, error)

func (s *MailService) list(view, cursor string, limit int, opts ListOptions, list lister) (InboxPage, error) {
	if key, own, ok := splitID(view); ok {
		a, err := s.byKey(key)
		if err != nil {
			return InboxPage{}, err
		}
		page, err := list(a, own, cursor, limit, opts)
		page.Messages = tagSummaries(a.key, page.Messages)
		return page, err
	}
	norm, err := opts.normalized()
	if err != nil {
		return InboxPage{}, err
	}
	if limit <= 0 {
		limit = defaultPageSize
	}
	limit = min(limit, maxPageSize)

	type row struct {
		a   *account
		msg MessageSummary
	}
	from := decodeMultiCursor(cursor)
	accounts := s.live()
	var rows []row
	next := map[*account]string{}
	for _, a := range accounts {
		c := from[a.key]
		if c == cursorDone {
			continue
		}
		page, err := list(a, view, c, limit, opts)
		if err != nil {
			return InboxPage{}, s.whose(a, err)
		}
		for _, msg := range page.Messages {
			rows = append(rows, row{a, msg})
		}
		next[a] = page.NextPageToken
	}
	slices.SortStableFunc(rows, func(x, y row) int { return compareRows(norm, x.msg, y.msg) })
	taken := rows[:min(limit, len(rows))]

	// Each account goes on after the last of its rows on this page.
	to := multiCursor{}
	more := false
	for _, a := range accounts {
		c := from[a.key]
		if c == cursorDone {
			to[a.key] = cursorDone
			continue
		}
		var last *MessageSummary
		left := false
		for i := range rows {
			if rows[i].a != a {
				continue
			}
			if i < len(taken) {
				last = &rows[i].msg
			} else {
				left = true
			}
		}
		switch {
		case left && last != nil:
			c = norm.cursorAfter(*last)
		case left: // none of its rows made it to this page
		case next[a] != "":
			c = next[a]
		default:
			c = cursorDone
		}
		to[a.key] = c
		more = more || c != cursorDone
	}
	out := InboxPage{Messages: make([]MessageSummary, len(taken))}
	for i, r := range taken {
		out.Messages[i] = tagSummary(r.a.key, r.msg)
	}
	if more {
		out.NextPageToken = to.encode()
	}
	return out, nil
}

// compareRows orders rows of different accounts as each account orders its
// own.
func compareRows(o ListOptions, x, y MessageSummary) int {
	switch o.Sort {
	case SortOldest:
		return cmp.Or(cmp.Compare(x.Date, y.Date), strings.Compare(x.ID, y.ID))
	case SortSender:
		return cmp.Or(strings.Compare(senderSortKey(x), senderSortKey(y)),
			cmp.Compare(y.Date, x.Date), strings.Compare(y.ID, x.ID))
	}
	return cmp.Or(cmp.Compare(y.Date, x.Date), strings.Compare(y.ID, x.ID))
}

func senderSortKey(m MessageSummary) string {
	if m.FromName != "" {
		return sqliteLower(m.FromName)
	}
	return sqliteLower(m.FromEmail)
}

func newestFirst(list []MessageSummary) {
	slices.SortStableFunc(list, func(x, y MessageSummary) int { return cmp.Compare(y.Date, x.Date) })
}

// fromEach runs f on every signed-in account (or the one a tagged view
// names) and puts the results together, newest first.
func (s *MailService) fromEach(view string, f func(a *account, view string) ([]MessageSummary, error)) ([]MessageSummary, error) {
	accounts := s.live()
	if key, own, ok := splitID(view); ok {
		a, err := s.byKey(key)
		if err != nil {
			return nil, err
		}
		accounts, view = []*account{a}, own
	}
	out := []MessageSummary{}
	for _, a := range accounts {
		list, err := f(a, view)
		if err != nil {
			return nil, s.whose(a, err)
		}
		out = append(out, tagSummaries(a.key, list)...)
	}
	if len(accounts) > 1 {
		newestFirst(out)
	}
	return out, nil
}

// Search finds cached messages by subject, sender or snippet.
func (s *MailService) Search(query string) ([]MessageSummary, error) {
	out, err := s.fromEach("", func(a *account, _ string) ([]MessageSummary, error) { return a.Search(query) })
	if len(out) > searchLimit {
		out = out[:searchLimit]
	}
	return out, err
}

// SearchGmail asks Gmail to search each account.
func (s *MailService) SearchGmail(ctx context.Context, query string) ([]MessageSummary, error) {
	return s.fromEach("", func(a *account, _ string) ([]MessageSummary, error) { return a.SearchGmail(ctx, query) })
}

// ListNudges lists sent mail that may need a follow-up.
func (s *MailService) ListNudges() ([]MessageSummary, error) {
	return s.fromEach("", func(a *account, _ string) ([]MessageSummary, error) { return a.ListNudges() })
}

// GroupConversations turns search results into one row per conversation.
func (s *MailService) GroupConversations(ids []string) ([]MessageSummary, error) {
	out := []MessageSummary{}
	err := s.each(ids, func(a *account, own []string) error {
		list, err := a.GroupConversations(own)
		out = append(out, tagSummaries(a.key, list)...)
		return err
	})
	newestFirst(out)
	return out, err
}

// GetSummaries returns the cached summaries of messages, in the order asked.
func (s *MailService) GetSummaries(ids []string) ([]MessageSummary, error) {
	byID := map[string]MessageSummary{}
	err := s.each(ids, func(a *account, own []string) error {
		list, err := a.GetSummaries(own)
		for _, m := range tagSummaries(a.key, list) {
			byID[m.ID] = m
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	out := []MessageSummary{}
	for _, id := range ids {
		if m, ok := byID[id]; ok {
			out = append(out, m)
			delete(byID, id)
		}
	}
	return out, nil
}

// GetConversation returns the messages of a conversation in a view.
func (s *MailService) GetConversation(threadID, view string) ([]MessageSummary, error) {
	a, own, err := s.route(threadID)
	if err != nil {
		return nil, err
	}
	list, err := a.GetConversation(own, ownLabel(view))
	return tagSummaries(a.key, list), err
}

// CompleteThreads fetches the rest of conversations from Gmail.
func (s *MailService) CompleteThreads(ctx context.Context, threadIDs []string, view string) (map[string][]string, error) {
	out := map[string][]string{}
	err := s.each(threadIDs, func(a *account, own []string) error {
		got, err := a.CompleteThreads(ctx, own, ownLabel(view))
		for t, ids := range got {
			out[tagID(a.key, t)] = tagIDs(a.key, ids)
		}
		return err
	})
	return out, err
}

// UnreadCounts counts unread mail by label: Gmail's own labels for all the
// accounts together and for each ("2:INBOX"), your labels for their account.
func (s *MailService) UnreadCounts(conversations bool) (map[string]int, error) {
	out := map[string]int{}
	for _, a := range s.live() {
		counts, err := a.UnreadCounts(conversations)
		if err != nil {
			return nil, s.whose(a, err)
		}
		for label, n := range counts {
			if isUserLabel(label) {
				out[tagID(a.key, label)] = n
				continue
			}
			out[label] += n
			out[tagID(a.key, label)] = n
		}
	}
	return out, nil
}

// --- labels ---

// ListLabels lists Gmail's own labels once and every account's labels.
func (s *MailService) ListLabels() ([]Label, error) {
	out := []Label{}
	for i, a := range s.live() {
		list, err := a.ListLabels()
		if err != nil {
			return nil, s.whose(a, err)
		}
		for _, l := range list {
			switch {
			case isUserLabel(l.ID):
				l.ID, l.Account = tagID(a.key, l.ID), a.key
			case i > 0:
				continue
			}
			out = append(out, l)
		}
	}
	return out, nil
}

// CreateLabel makes a label in an account ("" for the first).
func (s *MailService) CreateLabel(ctx context.Context, account, name string) (Label, error) {
	a, err := s.sender(account)
	if err != nil {
		return Label{}, err
	}
	l, err := a.CreateLabel(ctx, name)
	return tagLabelList(a.key, []Label{l})[0], err
}

// RenameLabel renames a label.
func (s *MailService) RenameLabel(ctx context.Context, id, name string) (Label, error) {
	a, own, err := s.route(id)
	if err != nil {
		return Label{}, err
	}
	l, err := a.RenameLabel(ctx, own, name)
	return tagLabelList(a.key, []Label{l})[0], err
}

// DeleteLabel deletes a label.
func (s *MailService) DeleteLabel(ctx context.Context, id string) error {
	a, own, err := s.route(id)
	if err != nil {
		return err
	}
	return a.DeleteLabel(ctx, own)
}

// SetLabelColor sets a label's colors.
func (s *MailService) SetLabelColor(ctx context.Context, id, background, text string) error {
	a, own, err := s.route(id)
	if err != nil {
		return err
	}
	return a.SetLabelColor(ctx, own, background, text)
}

// GetMessageLabels returns the cached labels of each message.
func (s *MailService) GetMessageLabels(ids []string) (map[string][]string, error) {
	out := map[string][]string{}
	err := s.each(ids, func(a *account, own []string) error {
		got, err := a.GetMessageLabels(own)
		for id, labels := range got {
			out[tagID(a.key, id)] = tagLabels(a.key, labels)
		}
		return err
	})
	return out, err
}

// labelsFor keeps the labels that apply in an account: Gmail's own, and
// that account's.
func labelsFor(key string, labels []string) []string {
	out := []string{}
	for _, l := range labels {
		if k, own, ok := splitID(l); !ok {
			out = append(out, l)
		} else if k == key {
			out = append(out, own)
		}
	}
	return out
}

// ModifyLabels adds and removes labels. An account's labels only go on its
// own messages.
func (s *MailService) ModifyLabels(ctx context.Context, ids, add, remove []string) error {
	return s.each(ids, func(a *account, own []string) error {
		plus, minus := labelsFor(a.key, add), labelsFor(a.key, remove)
		if len(plus) == 0 && len(minus) == 0 {
			return nil
		}
		return a.ModifyLabels(ctx, own, plus, minus)
	})
}

// --- actions on messages ---

func (s *MailService) Archive(ctx context.Context, ids []string) error {
	return s.each(ids, func(a *account, own []string) error { return a.Archive(ctx, own) })
}

func (s *MailService) Trash(ctx context.Context, ids []string) error {
	return s.each(ids, func(a *account, own []string) error { return a.Trash(ctx, own) })
}

func (s *MailService) Untrash(ctx context.Context, ids []string) error {
	return s.each(ids, func(a *account, own []string) error { return a.Untrash(ctx, own) })
}

func (s *MailService) MoveToInbox(ctx context.Context, ids []string) error {
	return s.each(ids, func(a *account, own []string) error { return a.MoveToInbox(ctx, own) })
}

func (s *MailService) SetStarred(ctx context.Context, ids []string, starred bool) error {
	return s.each(ids, func(a *account, own []string) error { return a.SetStarred(ctx, own, starred) })
}

func (s *MailService) SetUnread(ctx context.Context, ids []string, unread bool) error {
	return s.each(ids, func(a *account, own []string) error { return a.SetUnread(ctx, own, unread) })
}

func (s *MailService) Mute(ctx context.Context, ids []string) error {
	return s.each(ids, func(a *account, own []string) error { return a.Mute(ctx, own) })
}

func (s *MailService) Unmute(ids []string) error {
	return s.each(ids, func(a *account, own []string) error { return a.Unmute(own) })
}

func (s *MailService) Snooze(ctx context.Context, ids []string, until int64) error {
	return s.each(ids, func(a *account, own []string) error { return a.Snooze(ctx, own, until) })
}

func (s *MailService) CancelSnooze(ids []string) error {
	return s.each(ids, func(a *account, own []string) error { return a.CancelSnooze(own) })
}

func (s *MailService) CancelSchedule(messageIDs []string) error {
	return s.each(messageIDs, func(a *account, own []string) error { return a.CancelSchedule(own) })
}

func (s *MailService) DiscardDraftMessages(ctx context.Context, messageIDs []string) error {
	return s.each(messageIDs, func(a *account, own []string) error { return a.DiscardDraftMessages(ctx, own) })
}

// MarkAllRead marks a view read: one account's, or every account's.
func (s *MailService) MarkAllRead(ctx context.Context, view string) ([]string, error) {
	out := []string{}
	_, err := s.fromEach(view, func(a *account, view string) ([]MessageSummary, error) {
		ids, err := a.MarkAllRead(ctx, view)
		out = append(out, tagIDs(a.key, ids)...)
		return nil, err
	})
	return out, err
}

// MailboxCount counts the messages under a label in Gmail.
func (s *MailService) MailboxCount(ctx context.Context, label string) (int, error) {
	n := 0
	_, err := s.fromEach(label, func(a *account, label string) ([]MessageSummary, error) {
		c, err := a.MailboxCount(ctx, label)
		n += c
		return nil, err
	})
	return n, err
}

// EmptyMailbox deletes everything in Trash or Spam for good: one account's,
// or every account's.
func (s *MailService) EmptyMailbox(ctx context.Context, label string) (int, error) {
	n := 0
	_, err := s.fromEach(label, func(a *account, label string) ([]MessageSummary, error) {
		c, err := a.EmptyMailbox(ctx, label)
		n += c
		return nil, err
	})
	return n, err
}

// --- one message ---

func (s *MailService) GetMessage(ctx context.Context, id string) (MessageDetail, error) {
	a, own, err := s.route(id)
	if err != nil {
		return MessageDetail{}, err
	}
	d, err := a.GetMessage(ctx, own)
	return tagDetail(a.key, d), err
}

func (s *MailService) GetMessageInfo(ctx context.Context, id string) (MessageInfo, error) {
	a, own, err := s.route(id)
	if err != nil {
		return MessageInfo{}, err
	}
	info, err := a.GetMessageInfo(ctx, own)
	info.ID, info.ThreadID = tagID(a.key, info.ID), tagID(a.key, info.ThreadID)
	return info, err
}

func (s *MailService) CheckSecurity(ctx context.Context, id string) (SecurityReport, error) {
	a, own, err := s.route(id)
	if err != nil {
		return SecurityReport{}, err
	}
	return a.CheckSecurity(ctx, own)
}

func (s *MailService) CheckSecurityAI(ctx context.Context, id string, refresh bool) (AISecurity, error) {
	a, own, err := s.route(id)
	if err != nil {
		return AISecurity{}, err
	}
	return a.CheckSecurityAI(ctx, own, refresh)
}

func (s *MailService) CachedSecurityAI(id string) (*AISecurity, error) {
	a, own, err := s.route(id)
	if err != nil {
		return nil, err
	}
	return a.CachedSecurityAI(own)
}

func (s *MailService) Summarize(ctx context.Context, id string, refresh bool) (Summary, error) {
	a, own, err := s.route(id)
	if err != nil {
		return Summary{}, err
	}
	return a.Summarize(ctx, own, refresh)
}

func (s *MailService) Unsubscribe(ctx context.Context, id string) (UnsubscribeResult, error) {
	a, own, err := s.route(id)
	if err != nil {
		return UnsubscribeResult{}, err
	}
	return a.Unsubscribe(ctx, own)
}

func (s *MailService) SaveOriginal(ctx context.Context, id string) (string, error) {
	a, own, err := s.route(id)
	if err != nil {
		return "", err
	}
	return a.SaveOriginal(ctx, own)
}

func (s *MailService) ImagePreviews(ctx context.Context, messageID string) ([]AttachmentPreview, error) {
	a, own, err := s.route(messageID)
	if err != nil {
		return nil, err
	}
	return a.ImagePreviews(ctx, own)
}

func (s *MailService) PreviewAttachment(ctx context.Context, messageID string, index int) (AttachmentPreview, error) {
	a, own, err := s.route(messageID)
	if err != nil {
		return AttachmentPreview{}, err
	}
	return a.PreviewAttachment(ctx, own, index)
}

func (s *MailService) SaveAttachment(ctx context.Context, messageID string, index int) (string, error) {
	a, own, err := s.route(messageID)
	if err != nil {
		return "", err
	}
	return a.SaveAttachment(ctx, own, index)
}

func (s *MailService) ShowSavedFile(path string) error { return s.tool().ShowSavedFile(path) }

func (s *MailService) DismissNudge(id string) error {
	a, own, err := s.route(id)
	if err != nil {
		return err
	}
	return a.DismissNudge(own)
}

// ShowNotification shows a desktop notification about a message (or none).
func (s *MailService) ShowNotification(title, body, messageID string) error {
	if messageID == "" {
		return s.tool().ShowNotification(title, body, "")
	}
	a, own, err := s.route(messageID)
	if err != nil {
		return err
	}
	return a.ShowNotification(title, body, own)
}

// --- writing ---

func (s *MailService) ReplyDraft(ctx context.Context, id string, replyAll bool) (Draft, error) {
	a, own, err := s.route(id)
	if err != nil {
		return Draft{}, err
	}
	d, err := a.ReplyDraft(ctx, own, replyAll)
	return tagDraft(a.key, d), err
}

func (s *MailService) ForwardDraft(ctx context.Context, id string) (Draft, error) {
	a, own, err := s.route(id)
	if err != nil {
		return Draft{}, err
	}
	d, err := a.ForwardDraft(ctx, own)
	return tagDraft(a.key, d), err
}

func (s *MailService) AIReplyDraft(ctx context.Context, id string, replyAll bool, instructions string) (Draft, error) {
	a, own, err := s.route(id)
	if err != nil {
		return Draft{}, err
	}
	d, err := a.AIReplyDraft(ctx, own, replyAll, instructions)
	return tagDraft(a.key, d), err
}

func (s *MailService) OpenDraft(ctx context.Context, messageID string) (Draft, error) {
	a, own, err := s.route(messageID)
	if err != nil {
		return Draft{}, err
	}
	d, err := a.OpenDraft(ctx, own)
	return tagDraft(a.key, d), err
}

// CancelScheduleForEdit releases a scheduled draft for editing only while the
// confirmed schedule still exists.
func (s *MailService) CancelScheduleForEdit(messageID string, expectedAt int64) error {
	a, own, err := s.route(messageID)
	if err != nil {
		return err
	}
	return a.cancelScheduleForEdit(own, expectedAt)
}

// draftFrom is the account a draft is sent from and the draft as it knows
// it. A draft moved to another account (a different From) starts afresh
// there: the copy saved in the old account is deleted, and a reply is no
// longer in the old account's conversation (the headers still thread it).
func (s *MailService) draftFrom(ctx context.Context, d Draft) (*account, Draft, error) {
	a, err := s.sender(d.Account)
	if err != nil {
		return nil, Draft{}, err
	}
	if key, own, ok := splitID(d.DraftID); ok && key != a.key {
		if old, err := s.byKey(key); err == nil {
			_ = old.DiscardDraft(ctx, own) // best effort: it's only a draft
		}
		d.DraftID = ""
	}
	if key, _, ok := splitID(d.ThreadID); ok && key != a.key {
		d.ThreadID = ""
	}
	return a, ownDraft(d), nil
}

func (s *MailService) SaveDraft(ctx context.Context, d Draft) (string, error) {
	a, own, err := s.draftFrom(ctx, d)
	if err != nil {
		return "", err
	}
	id, err := a.SaveDraft(ctx, own)
	return tagID(a.key, id), err
}

func (s *MailService) DiscardDraft(ctx context.Context, draftID string) error {
	a, own, err := s.route(draftID)
	if err != nil {
		return err
	}
	return a.DiscardDraft(ctx, own)
}

func (s *MailService) Send(ctx context.Context, d Draft) error {
	a, own, err := s.draftFrom(ctx, d)
	if err != nil {
		return err
	}
	return a.Send(ctx, own)
}

func (s *MailService) QueueSend(ctx context.Context, d Draft, delaySeconds int) (QueuedSend, error) {
	a, own, err := s.draftFrom(ctx, d)
	if err != nil {
		return QueuedSend{}, err
	}
	q, err := a.QueueSend(ctx, own, delaySeconds)
	q.ID, q.DraftID = tagID(a.key, q.ID), tagID(a.key, q.DraftID)
	return q, err
}

func (s *MailService) CancelSend(id string) error {
	a, own, err := s.route(id)
	if err != nil {
		return err
	}
	return a.CancelSend(own)
}

func (s *MailService) SendQueuedNow(id string) {
	if a, own, err := s.route(id); err == nil {
		a.SendQueuedNow(own)
	}
}

func (s *MailService) ScheduleSend(ctx context.Context, d Draft, at int64) (string, error) {
	a, own, err := s.draftFrom(ctx, d)
	if err != nil {
		return "", err
	}
	id, err := a.ScheduleSend(ctx, own, at)
	return tagID(a.key, id), err
}

// SearchContacts suggests addresses from every account, the best matches of
// each first.
func (s *MailService) SearchContacts(query string) ([]Contact, error) {
	var lists [][]Contact
	for _, a := range s.live() {
		list, err := a.SearchContacts(query)
		if err != nil {
			return nil, s.whose(a, err)
		}
		lists = append(lists, list)
	}
	out := []Contact{}
	seen := map[string]bool{}
	for i := 0; len(out) < contactSuggestions; i++ {
		any := false
		for _, list := range lists {
			if i >= len(list) {
				continue
			}
			any = true
			if c := list[i]; !seen[strings.ToLower(c.Email)] && len(out) < contactSuggestions {
				seen[strings.ToLower(c.Email)] = true
				out = append(out, c)
			}
		}
		if !any {
			break
		}
	}
	return out, nil
}

// ContactPhotos finds photos in any account's contacts.
func (s *MailService) ContactPhotos(ctx context.Context, emails []string) ([]ContactPhoto, error) {
	out := []ContactPhoto{}
	left := slices.Clone(emails)
	for _, a := range s.live() {
		if len(left) == 0 {
			break
		}
		got, err := a.ContactPhotos(ctx, left)
		if err != nil {
			return nil, s.whose(a, err)
		}
		found := map[string]bool{}
		for _, p := range got {
			found[strings.ToLower(p.Email)] = true
		}
		out = append(out, got...)
		left = slices.DeleteFunc(left, func(e string) bool { return found[strings.ToLower(e)] })
	}
	return out, nil
}

// --- rules ---

func (s *MailService) ListRules(ctx context.Context) ([]Rule, error) {
	out := []Rule{}
	for _, a := range s.live() {
		list, err := a.ListRules(ctx)
		if err != nil {
			return nil, s.whose(a, err)
		}
		for _, r := range list {
			r.Account, r.ID, r.LabelIDs = a.key, tagID(a.key, r.ID), tagLabels(a.key, r.LabelIDs)
			out = append(out, r)
		}
	}
	return out, nil
}

// CreateRule makes a rule in its account (r.Account; "" for the first).
func (s *MailService) CreateRule(ctx context.Context, r Rule, existing bool) error {
	a, err := s.sender(r.Account)
	if err != nil {
		return err
	}
	for _, l := range r.LabelIDs {
		if key, _, ok := splitID(l); ok && key != a.key {
			return errors.New("a rule can only add labels of its own account")
		}
	}
	r.Account, r.LabelIDs = "", labelsFor(a.key, r.LabelIDs)
	if _, own, ok := splitID(r.ID); ok {
		r.ID = own
	}
	return a.CreateRule(ctx, r, existing)
}

func (s *MailService) DeleteRule(ctx context.Context, id string) error {
	a, own, err := s.route(id)
	if err != nil {
		return err
	}
	return a.DeleteRule(ctx, own)
}

// --- AI ---

func (s *MailService) GetAIStatus() AIStatus { return s.tool().GetAIStatus() }

// SetAIProvider chooses the AI provider: "anthropic", "openai", "gemini"
// or "compatible".
func (s *MailService) SetAIProvider(provider string) error { return s.tool().SetAIProvider(provider) }

// SetAIKey checks and saves a provider's API key (baseURL is the server of
// an OpenAI-compatible provider) and switches AI features to it.
func (s *MailService) SetAIKey(ctx context.Context, provider, key, baseURL string) error {
	return s.tool().SetAIKey(ctx, provider, key, baseURL)
}

// ListAIModels lists the models a provider offers for its saved key.
func (s *MailService) ListAIModels(ctx context.Context, provider string) ([]AIModel, error) {
	return s.tool().ListAIModels(ctx, provider)
}

func (s *MailService) SetAIModel(ctx context.Context, id string) error {
	return s.tool().SetAIModel(ctx, id)
}

func (s *MailService) ClearAIKey(provider string) error { return s.tool().ClearAIKey(provider) }

func (s *MailService) ComposeAI(ctx context.Context, req ComposeAIRequest) (ComposeAIResult, error) {
	return s.tool().ComposeAI(ctx, req)
}

// Triage sorts each account's inbox.
func (s *MailService) Triage(ctx context.Context) ([]TriageItem, error) {
	out := []TriageItem{}
	for _, a := range s.live() {
		list, err := a.Triage(ctx)
		if err != nil {
			return nil, s.whose(a, err)
		}
		for _, it := range list {
			it.Message = tagSummary(a.key, it.Message)
			out = append(out, it)
		}
	}
	return out, nil
}

// AISearch asks Claude to find mail in each account.
func (s *MailService) AISearch(ctx context.Context, question string) ([]SearchResult, error) {
	out := []SearchResult{}
	for _, a := range s.live() {
		list, err := a.AISearch(ctx, question)
		if err != nil {
			return nil, s.whose(a, err)
		}
		for _, r := range list {
			r.Message = tagSummary(a.key, r.Message)
			out = append(out, r)
		}
	}
	return out, nil
}
