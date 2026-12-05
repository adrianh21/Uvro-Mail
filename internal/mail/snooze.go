package mail

import (
	"context"
	"errors"
	"fmt"
	"log"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Snooze: messages leave the inbox until a time you pick, then come back
// unread (with a new-mail notification). Gmail's own snooze isn't in its
// API, so snoozes are kept in the local cache and run while the app does;
// mail that's due while the app is closed comes back when it next starts.

// ViewSnoozed lists snoozed messages.
const ViewSnoozed = "snoozed"

const snoozeCheck = 30 * time.Second

// Snooze takes messages out of the inbox until `until` (unix ms).
func (m *MailService) Snooze(ctx context.Context, ids []string, until int64) error {
	if m.store == nil {
		return errNotSignedIn
	}
	if until <= time.Now().UnixMilli() {
		return errors.New("pick a time in the future")
	}
	// Record the snooze before taking the mail out of the inbox: a message
	// that isn't cached would otherwise be archived in Gmail with nothing
	// left to bring it back.
	for _, id := range ids {
		cached, err := m.store.HasMessage(id)
		if err != nil {
			return err
		}
		if !cached {
			return fmt.Errorf("this message isn't in the local copy yet; try again in a moment")
		}
	}
	for _, id := range ids {
		if err := m.store.PutAIResult(kindSnooze, id, strconv.FormatInt(until, 10)); err != nil {
			return err
		}
	}
	if err := m.ModifyLabels(ctx, ids, nil, []string{"INBOX"}); err != nil {
		_ = m.store.deleteAIResults(kindSnooze, ids) // it's still in the inbox
		return err
	}
	m.notifyChanged()
	return nil
}

// CancelSnooze forgets snoozes; the app moves the mail back to the inbox
// itself (as for Move to inbox), so it's also the undo for Snooze.
func (m *MailService) CancelSnooze(ids []string) error {
	if m.store == nil {
		return errNotSignedIn
	}
	if err := m.store.deleteAIResults(kindSnooze, ids); err != nil {
		return err
	}
	m.notifyChanged()
	return nil
}

// runSnoozes wakes snoozed mail when it's due, until ctx ends.
func (m *MailService) runSnoozes(ctx context.Context) {
	t := time.NewTicker(snoozeCheck)
	defer t.Stop()
	for {
		if err := m.wakeSnoozed(ctx, time.Now()); err != nil && ctx.Err() == nil {
			log.Printf("snooze: %v", err) // tried again next time
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// wakeSnoozed brings back the mail that's due by now: into the inbox, the
// newest message of each conversation unread. Mail you've since moved to
// spam or trash stays there.
func (m *MailService) wakeSnoozed(ctx context.Context, now time.Time) error {
	due, err := m.store.dueSnoozes(now.UnixMilli())
	if err != nil || len(due) == 0 {
		return err
	}
	msgs, err := m.store.GetSummaries(due)
	if err != nil {
		return err
	}
	var back, gone []string
	newest := map[string]MessageSummary{}
	for _, msg := range msgs {
		if slices.Contains(msg.Labels, "SPAM") || slices.Contains(msg.Labels, "TRASH") {
			gone = append(gone, msg.ID)
			continue
		}
		back = append(back, msg.ID)
		if n, ok := newest[msg.ThreadID]; !ok || msg.Date > n.Date {
			newest[msg.ThreadID] = msg
		}
	}
	var unread []string
	for _, msg := range newest {
		unread = append(unread, msg.ID)
	}
	if err := m.ModifyLabels(ctx, back, []string{"INBOX"}, nil); err != nil {
		return err
	}
	if err := m.ModifyLabels(ctx, unread, []string{"UNREAD"}, nil); err != nil {
		return err
	}
	if err := m.store.deleteAIResults(kindSnooze, slices.Concat(back, gone)); err != nil {
		return err
	}
	m.notifyChanged()
	if len(unread) > 0 {
		if woken, err := m.store.GetSummaries(unread); err == nil {
			emit[[]MessageSummary](EventNewMail)(woken)
		}
	}
	return nil
}

// dueSnoozes returns the snoozed messages due by now (unix ms).
func (s *Store) dueSnoozes(now int64) ([]string, error) {
	rows, err := s.db.Query(`SELECT message_id FROM ai_results
		WHERE kind = ? AND CAST(result AS INTEGER) <= ? ORDER BY message_id`, kindSnooze, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// deleteAIResults forgets results of one kind for messages.
func (s *Store) deleteAIResults(kind string, ids []string) error {
	const chunk = 500
	for start := 0; start < len(ids); start += chunk {
		part := ids[start:min(start+chunk, len(ids))]
		args := []any{kind}
		for _, id := range part {
			args = append(args, id)
		}
		if _, err := s.db.Exec(`DELETE FROM ai_results WHERE kind = ? AND message_id IN (?`+
			strings.Repeat(",?", len(part)-1)+`)`, args...); err != nil {
			return err
		}
	}
	return nil
}
