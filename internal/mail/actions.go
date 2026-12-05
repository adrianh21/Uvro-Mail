package mail

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	"google.golang.org/api/gmail/v1"
	"google.golang.org/api/googleapi"
)

// Gmail's batchModify accepts up to 1000 ids per call.
const batchModifyLimit = 1000

// ListLabels returns all Gmail labels (system and user), from the cache.
func (m *MailService) ListLabels() ([]Label, error) {
	return m.store.ListLabels()
}

// ListMessages returns a page of messages in a view: a label id such as
// "INBOX", "STARRED", "SENT", a user label id, or "ALL" for all mail.
// Opening a view other than the inbox for the first time downloads its
// recent messages in the background. opts sorts and filters the view.
func (m *MailService) ListMessages(view, cursor string, limit int, opts ListOptions) (InboxPage, error) {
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
	msgs, next, err := m.store.listByLabel(view, cursor, limit, opts, "1")
	if err != nil {
		return InboxPage{}, err
	}
	return InboxPage{Messages: msgs, NextPageToken: next}, nil
}

// GetMessageLabels returns the cached label ids of each message, so the UI can
// refresh the open message and undo exactly what changed. Messages that aren't
// cached are left out.
func (m *MailService) GetMessageLabels(ids []string) (map[string][]string, error) {
	if m.store == nil {
		return nil, errNotSignedIn
	}
	out := make(map[string][]string, len(ids))
	for _, id := range ids {
		cached, err := m.store.HasMessage(id)
		if err != nil {
			return nil, err
		}
		if !cached {
			continue
		}
		if out[id], err = m.store.MessageLabels(id); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// Archive removes messages from the inbox.
func (m *MailService) Archive(ctx context.Context, ids []string) error {
	return m.ModifyLabels(ctx, ids, nil, []string{"INBOX"})
}

// MoveToInbox puts messages back in the inbox (undo for Archive).
func (m *MailService) MoveToInbox(ctx context.Context, ids []string) error {
	return m.ModifyLabels(ctx, ids, []string{"INBOX"}, nil)
}

// SetStarred stars or unstars messages.
func (m *MailService) SetStarred(ctx context.Context, ids []string, starred bool) error {
	if starred {
		return m.ModifyLabels(ctx, ids, []string{"STARRED"}, nil)
	}
	return m.ModifyLabels(ctx, ids, nil, []string{"STARRED"})
}

// SetUnread marks messages read or unread.
func (m *MailService) SetUnread(ctx context.Context, ids []string, unread bool) error {
	if unread {
		return m.ModifyLabels(ctx, ids, []string{"UNREAD"}, nil)
	}
	return m.ModifyLabels(ctx, ids, nil, []string{"UNREAD"})
}

// ModifyLabels adds and removes labels on messages in Gmail, then updates
// the local cache immediately (the next history sync confirms it).
func (m *MailService) ModifyLabels(ctx context.Context, ids, add, remove []string) error {
	if len(ids) == 0 || (len(add) == 0 && len(remove) == 0) {
		return nil
	}
	gm, err := m.client()
	if err != nil {
		return err
	}
	for start := 0; start < len(ids); start += batchModifyLimit {
		chunk := ids[start:min(start+batchModifyLimit, len(ids))]
		call := gm.Users.Messages.BatchModify("me", &gmail.BatchModifyMessagesRequest{
			Ids:            chunk,
			AddLabelIds:    add,
			RemoveLabelIds: remove,
		}).Context(ctx)
		_, err := withQuickRetry(ctx, func(opts ...googleapi.CallOption) (struct{}, error) {
			return struct{}{}, call.Do(opts...)
		})
		if err != nil {
			return fmt.Errorf("update labels: %w", err)
		}
	}
	for _, id := range ids {
		if _, err := m.store.ChangeLabels(id, add, remove); err != nil {
			return err
		}
	}
	m.notifyChanged()
	return nil
}

// Trash moves messages to the trash. Gmail takes trashed mail out of Spam,
// so the cache does too; otherwise the Spam view would list it until the
// next sync.
func (m *MailService) Trash(ctx context.Context, ids []string) error {
	gm, err := m.client()
	if err != nil {
		return err
	}
	var errs []error
	for _, id := range ids {
		if _, err := withQuickRetry(ctx, gm.Users.Messages.Trash("me", id).Context(ctx).Do); err != nil {
			errs = append(errs, fmt.Errorf("trash %s: %w", id, err))
			continue
		}
		if _, err := m.store.ChangeLabels(id, []string{"TRASH"}, []string{"SPAM"}); err != nil {
			errs = append(errs, err)
		}
	}
	m.notifyChanged()
	return errors.Join(errs...)
}

// Untrash restores messages from the trash (undo for Trash). Gmail decides
// which labels come back, so the messages are re-fetched afterwards.
func (m *MailService) Untrash(ctx context.Context, ids []string) error {
	gm, err := m.client()
	if err != nil {
		return err
	}
	var errs []error
	for _, id := range ids {
		if _, err := withQuickRetry(ctx, gm.Users.Messages.Untrash("me", id).Context(ctx).Do); err != nil {
			errs = append(errs, fmt.Errorf("restore %s: %w", id, err))
			continue
		}
		if _, err := m.store.ChangeLabels(id, nil, []string{"TRASH"}); err != nil {
			errs = append(errs, err)
		}
	}
	m.notifyChanged()
	if s := m.currentSyncer(); s != nil {
		if err := s.Refresh(ctx, ids); err != nil {
			log.Printf("refresh after untrash: %v", err)
		}
	}
	return errors.Join(errs...)
}

// --- helpers ---

func (m *MailService) notifyChanged() {
	emit[int64](EventMailChanged)(time.Now().UnixMilli())
}

func (m *MailService) currentSyncer() *syncer {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.syncer
}

// backfill downloads a view's recent messages in the background (once).
func (m *MailService) backfill(view string) {
	m.mu.Lock()
	s, loopCtx := m.syncer, m.syncCtx
	m.mu.Unlock()
	if s == nil || loopCtx == nil {
		return
	}
	go func() {
		// Tied to the sync loop so it stops on sign-out.
		ctx, cancel := context.WithTimeout(loopCtx, 5*time.Minute)
		defer cancel()
		if err := s.Backfill(ctx, view); err != nil {
			log.Printf("backfill %s: %v", view, err)
		}
	}()
}
