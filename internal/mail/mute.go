package mail

import (
	"context"
	"log"
	"slices"
	"strings"
)

// Mute: a muted conversation leaves the inbox, and replies to it skip the
// inbox (and notifications) too. They're still in All Mail and search.
// Mutes are kept in the local cache as a flag on the conversation's
// messages.

// Mute archives the conversations of messages and keeps their replies out
// of the inbox.
func (m *MailService) Mute(ctx context.Context, ids []string) error {
	if m.store == nil {
		return errNotSignedIn
	}
	all, err := m.store.conversationIDs(ids)
	if err != nil {
		return err
	}
	if err := m.ModifyLabels(ctx, all, nil, []string{"INBOX"}); err != nil {
		return err
	}
	for _, id := range all {
		if err := m.store.PutAIResult(kindMute, id, "1"); err != nil {
			return err
		}
	}
	m.notifyChanged()
	return nil
}

// Unmute lets replies to the conversations of messages into the inbox
// again. The app moves them back itself if wanted (as for Move to inbox).
func (m *MailService) Unmute(ids []string) error {
	if m.store == nil {
		return errNotSignedIn
	}
	all, err := m.store.conversationIDs(ids)
	if err != nil {
		return err
	}
	if err := m.store.deleteAIResults(kindMute, all); err != nil {
		return err
	}
	m.notifyChanged()
	return nil
}

// muteArrivals takes new mail in muted conversations out of the inbox and
// returns the rest, which is announced as usual.
func (m *MailService) muteArrivals(ctx context.Context, msgs []MessageSummary) []MessageSummary {
	var keep []MessageSummary
	var muted []string
	for _, msg := range msgs {
		if msg.Muted {
			muted = append(muted, msg.ID)
		} else {
			keep = append(keep, msg)
		}
	}
	if len(muted) == 0 {
		return msgs
	}
	if err := m.ModifyLabels(ctx, muted, nil, []string{"INBOX"}); err != nil {
		log.Printf("mute: %v", err)
		return msgs // better a reply in the inbox than lost
	}
	for _, id := range muted {
		if err := m.store.PutAIResult(kindMute, id, "1"); err != nil {
			log.Printf("mute: %v", err)
		}
	}
	return keep
}

// conversationIDs returns the cached messages of the conversations of ids,
// ids included.
func (s *Store) conversationIDs(ids []string) ([]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	out := slices.Clone(ids)
	const chunk = 500
	for start := 0; start < len(ids); start += chunk {
		part := ids[start:min(start+chunk, len(ids))]
		args := make([]any, len(part))
		for i, id := range part {
			args[i] = id
		}
		rows, err := s.db.Query(`SELECT DISTINCT t.id FROM messages m JOIN messages t ON t.thread_id = m.thread_id
			WHERE m.id IN (?`+strings.Repeat(",?", len(part)-1)+`)`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return nil, err
			}
			out = append(out, id)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	slices.Sort(out)
	return slices.Compact(out), nil
}
