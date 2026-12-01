package mail

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"google.golang.org/api/gmail/v1"
)

const gmailSearchLimit = 100

// SearchGmail searches the whole mailbox on Gmail (message bodies included)
// and understands Gmail's operators, such as from:, has:attachment and
// before:. Matches that aren't cached yet are downloaded.
func (m *MailService) SearchGmail(ctx context.Context, query string) ([]MessageSummary, error) {
	s := m.currentSyncer()
	if s == nil {
		return nil, errNotSignedIn
	}
	query = strings.TrimSpace(query)
	if query == "" {
		return []MessageSummary{}, nil
	}
	if err := s.limiter.WaitN(ctx, costMessagesList); err != nil {
		return nil, err
	}
	resp, err := withRetry(ctx, s.gm.Users.Messages.List("me").Q(query).MaxResults(gmailSearchLimit).Context(ctx).Do)
	if err != nil {
		return nil, fmt.Errorf("search Gmail: %w", err)
	}
	ids := make([]string, len(resp.Messages))
	for i, msg := range resp.Messages {
		ids[i] = msg.Id
	}
	have, err := m.store.ExistingIDs(ids)
	if err != nil {
		return nil, err
	}
	var missing []string
	for _, id := range ids {
		if !have[id] {
			missing = append(missing, id)
		}
	}
	if err := s.download(ctx, missing, nil); err != nil {
		return nil, err
	}
	return m.store.Summaries(ids)
}

// CreateLabel creates a Gmail label. "Parent/Child" nests it, as in Gmail.
func (m *MailService) CreateLabel(ctx context.Context, name string) (Label, error) {
	gm, err := m.client()
	if err != nil {
		return Label{}, err
	}
	name, err = cleanLabelName(name)
	if err != nil {
		return Label{}, err
	}
	l, err := gm.Users.Labels.Create("me", &gmail.Label{
		Name: name, LabelListVisibility: "labelShow", MessageListVisibility: "show",
	}).Context(ctx).Do()
	if err != nil {
		return Label{}, fmt.Errorf("create label: %w", err)
	}
	if s := m.currentSyncer(); s != nil {
		if err := s.syncLabels(ctx); err != nil {
			return Label{}, err
		}
	}
	return Label{ID: l.Id, Name: l.Name, Type: "user"}, nil
}

func cleanLabelName(name string) (string, error) {
	parts := strings.Split(name, "/")
	for i, p := range parts {
		parts[i] = strings.Join(strings.Fields(p), " ")
		if parts[i] == "" {
			return "", errors.New("enter a name for the label")
		}
	}
	name = strings.Join(parts, "/")
	if len([]rune(name)) > 225 {
		return "", errors.New("label names can be at most 225 characters")
	}
	return name, nil
}

// UnreadCounts returns the number of unread cached messages (or conversations)
// per label, leaving out spam and trash (except in their own counts).
func (m *MailService) UnreadCounts(conversations bool) (map[string]int, error) {
	if m.store == nil {
		return nil, errNotSignedIn
	}
	return m.store.UnreadCounts(conversations)
}

func (s *Store) UnreadCounts(conversations bool) (map[string]int, error) {
	what := "u.message_id"
	if conversations {
		what = "m.thread_id"
	}
	rows, err := s.db.Query(`SELECT l.label_id, COUNT(DISTINCT ` + what + `)
		FROM message_labels u JOIN message_labels l ON l.message_id = u.message_id
		JOIN messages m ON m.id = u.message_id
		WHERE u.label_id = 'UNREAD' AND (l.label_id IN ('SPAM', 'TRASH') OR NOT EXISTS (
			SELECT 1 FROM message_labels x WHERE x.message_id = u.message_id AND x.label_id IN ('SPAM', 'TRASH')))
		GROUP BY l.label_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int{}
	for rows.Next() {
		var id string
		var n int
		if err := rows.Scan(&id, &n); err != nil {
			return nil, err
		}
		out[id] = n
	}
	return out, rows.Err()
}

// Summaries returns cached messages in the order of ids, skipping unknown ones.
func (s *Store) Summaries(ids []string) ([]MessageSummary, error) {
	byID := make(map[string]MessageSummary, len(ids))
	const chunk = 500
	for start := 0; start < len(ids); start += chunk {
		part := ids[start:min(start+chunk, len(ids))]
		args := make([]any, len(part))
		for i, id := range part {
			args[i] = id
		}
		rows, err := s.db.Query(`SELECT `+summaryColumns+` FROM messages m
			WHERE m.id IN (?`+strings.Repeat(",?", len(part)-1)+`)`, args...)
		if err != nil {
			return nil, err
		}
		msgs, err := scanSummaries(rows)
		if err != nil {
			return nil, err
		}
		for _, msg := range msgs {
			byID[msg.ID] = msg
		}
	}
	out := make([]MessageSummary, 0, len(byID))
	for _, id := range ids {
		if msg, ok := byID[id]; ok {
			out = append(out, msg)
			delete(byID, id)
		}
	}
	return out, nil
}
