package mail

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"google.golang.org/api/gmail/v1"
	"google.golang.org/api/googleapi"
)

// ErrNeedsFullAccess means the sign-in predates the full-access scope, so
// Gmail refuses permanent deletion until the user signs in again. The UI
// recognises it by this text.
var ErrNeedsFullAccess = errors.New("sign in again to allow Uvro Mail to permanently delete messages")

// Gmail's batchDelete accepts up to 1000 ids per call.
const batchDeleteLimit = 1000

// MailboxCount returns how many messages Gmail has in a label, such as TRASH
// or SPAM, including any that aren't cached.
func (m *MailService) MailboxCount(ctx context.Context, label string) (int, error) {
	gm, err := m.client()
	if err != nil {
		return 0, err
	}
	l, err := withRetry(ctx, gm.Users.Labels.Get("me", label).Context(ctx).Do)
	if err != nil {
		return 0, fmt.Errorf("count messages: %w", err)
	}
	return int(l.MessagesTotal), nil
}

// EmptyMailbox permanently deletes every message in Trash or Spam. It can't
// be undone.
func (m *MailService) EmptyMailbox(ctx context.Context, label string) (int, error) {
	if label != "TRASH" && label != "SPAM" {
		return 0, fmt.Errorf("only Trash and Spam can be emptied")
	}
	gm, err := m.client()
	if err != nil {
		return 0, err
	}
	ids, err := listMessageIDs(ctx, gm, []string{label}, true)
	if err != nil {
		return 0, err
	}
	deleted := 0
	for start := 0; start < len(ids); start += batchDeleteLimit {
		chunk := ids[start:min(start+batchDeleteLimit, len(ids))]
		err := gm.Users.Messages.BatchDelete("me", &gmail.BatchDeleteMessagesRequest{Ids: chunk}).Context(ctx).Do()
		if err != nil {
			if deleted > 0 {
				m.notifyChanged()
			}
			if insufficientScope(err) {
				return deleted, ErrNeedsFullAccess
			}
			return deleted, fmt.Errorf("delete messages: %w", err)
		}
		if err := m.store.DeleteMessages(chunk); err != nil {
			return deleted, err
		}
		deleted += len(chunk)
	}
	if deleted > 0 {
		m.notifyChanged()
	}
	return deleted, nil
}

// MarkAllRead marks every unread message in a view (a label id or "ALL") as
// read and returns their ids, so it can be undone with SetUnread.
func (m *MailService) MarkAllRead(ctx context.Context, view string) ([]string, error) {
	gm, err := m.client()
	if err != nil {
		return nil, err
	}
	labels := []string{"UNREAD"}
	if view != ViewAllMail && view != "UNREAD" {
		labels = append(labels, view)
	}
	// Like the views themselves, only Spam and Trash include spam and trash.
	ids, err := listMessageIDs(ctx, gm, labels, view == "SPAM" || view == "TRASH")
	if err != nil {
		return nil, err
	}
	if err := m.ModifyLabels(ctx, ids, nil, []string{"UNREAD"}); err != nil {
		return nil, err
	}
	return ids, nil
}

// RenameLabel renames a user label. Labels inside it ("Old/Child") move
// along with it, as in Gmail.
func (m *MailService) RenameLabel(ctx context.Context, id, name string) (Label, error) {
	gm, err := m.client()
	if err != nil {
		return Label{}, err
	}
	name, err = cleanLabelName(name)
	if err != nil {
		return Label{}, err
	}
	labels, err := m.store.ListLabels()
	if err != nil {
		return Label{}, err
	}
	var old *Label
	for i := range labels {
		if labels[i].ID == id {
			old = &labels[i]
		}
	}
	if old == nil || old.Type != "user" {
		return Label{}, errors.New("only your own labels can be renamed")
	}
	if name == old.Name {
		return *old, nil
	}
	for _, l := range labels {
		if l.ID != id && strings.EqualFold(l.Name, name) {
			return Label{}, fmt.Errorf("a label named “%s” already exists", l.Name)
		}
	}
	renamed := *old
	if err := patchLabelName(ctx, gm, id, name); err != nil {
		return Label{}, err
	}
	renamed.Name = name
	var errs []error
	for _, l := range labels {
		if l.Type == "user" && strings.HasPrefix(l.Name, old.Name+"/") {
			if err := patchLabelName(ctx, gm, l.ID, name+strings.TrimPrefix(l.Name, old.Name)); err != nil {
				errs = append(errs, err)
			}
		}
	}
	errs = append(errs, m.refreshLabels(ctx))
	return renamed, errors.Join(errs...)
}

func patchLabelName(ctx context.Context, gm *gmail.Service, id, name string) error {
	_, err := gm.Users.Labels.Patch("me", id, &gmail.Label{Name: name}).Context(ctx).Do()
	if err != nil {
		return fmt.Errorf("rename label: %w", err)
	}
	return nil
}

// SetLabelColor sets a user label's colors, which must come from Gmail's
// label palette. An empty background removes the color.
func (m *MailService) SetLabelColor(ctx context.Context, id, background, text string) error {
	gm, err := m.client()
	if err != nil {
		return err
	}
	patch := &gmail.Label{}
	if background == "" {
		patch.NullFields = []string{"Color"}
	} else {
		patch.Color = &gmail.LabelColor{BackgroundColor: background, TextColor: text}
	}
	if _, err := gm.Users.Labels.Patch("me", id, patch).Context(ctx).Do(); err != nil {
		return fmt.Errorf("change label color: %w", err)
	}
	return m.refreshLabels(ctx)
}

// DeleteLabel deletes a user label. Its messages stay in the mailbox; labels
// inside it are kept.
func (m *MailService) DeleteLabel(ctx context.Context, id string) error {
	gm, err := m.client()
	if err != nil {
		return err
	}
	if err := gm.Users.Labels.Delete("me", id).Context(ctx).Do(); err != nil {
		return fmt.Errorf("delete label: %w", err)
	}
	if err := m.store.RemoveLabel(id); err != nil {
		return err
	}
	err = m.refreshLabels(ctx)
	m.notifyChanged()
	return err
}

func (m *MailService) refreshLabels(ctx context.Context) error {
	if s := m.currentSyncer(); s != nil {
		return s.syncLabels(ctx)
	}
	return nil
}

// listMessageIDs lists the ids of every message that has all of the labels.
func listMessageIDs(ctx context.Context, gm *gmail.Service, labels []string, includeSpamTrash bool) ([]string, error) {
	var ids []string
	token := ""
	for {
		call := gm.Users.Messages.List("me").LabelIds(labels...).IncludeSpamTrash(includeSpamTrash).
			MaxResults(500).Fields("messages/id", "nextPageToken").Context(ctx)
		if token != "" {
			call = call.PageToken(token)
		}
		resp, err := withRetry(ctx, call.Do)
		if err != nil {
			return nil, fmt.Errorf("list messages: %w", err)
		}
		for _, msg := range resp.Messages {
			ids = append(ids, msg.Id)
		}
		if token = resp.NextPageToken; token == "" {
			return ids, nil
		}
	}
}

func insufficientScope(err error) bool {
	var gerr *googleapi.Error
	if !errors.As(err, &gerr) || gerr.Code != http.StatusForbidden {
		return false
	}
	for _, e := range gerr.Errors {
		if e.Reason == "insufficientPermissions" {
			return true
		}
	}
	return strings.Contains(strings.ToLower(gerr.Message), "insufficient authentication scopes")
}

// DeleteMessages removes messages from the cache (labels and bodies cascade).
func (s *Store) DeleteMessages(ids []string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, id := range ids {
		if _, err := tx.Exec(`DELETE FROM messages WHERE id = ?`, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// RemoveLabel takes a deleted label off every cached message.
func (s *Store) RemoveLabel(id string) error {
	_, err := s.db.Exec(`DELETE FROM message_labels WHERE label_id = ?`, id)
	return err
}
