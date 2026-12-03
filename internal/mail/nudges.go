package mail

import (
	"regexp"
	"slices"
	"strings"
	"time"
)

// Follow-up nudges, like Gmail's: mail you sent a few days ago that got no
// answer and probably wanted one (it asked a question, or it started a
// conversation nobody has joined).

const (
	nudgeAfter = 3 * 24 * time.Hour
	nudgeUntil = 14 * 24 * time.Hour
	maxNudges  = 5
)

// Addresses nobody reads replies at.
var noReplyRE = regexp.MustCompile(`(?i)^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|bounce)`)

// ListNudges returns sent messages that may need a follow-up, newest first.
func (m *MailService) ListNudges() ([]MessageSummary, error) {
	if m.store == nil {
		return nil, errNotSignedIn
	}
	m.mu.Lock()
	me := strings.ToLower(m.email)
	m.mu.Unlock()
	return m.store.nudges(me, time.Now())
}

// DismissNudge stops suggesting a follow-up for a sent message.
func (m *MailService) DismissNudge(id string) error {
	if m.store == nil {
		return errNotSignedIn
	}
	if err := m.store.PutAIResult(kindNudge, id, "dismissed"); err != nil {
		return err
	}
	m.notifyChanged()
	return nil
}

func (s *Store) nudges(me string, now time.Time) ([]MessageSummary, error) {
	const draft = `EXISTS(SELECT 1 FROM message_labels d WHERE d.message_id = %s.id AND d.label_id = 'DRAFT')`
	rows, err := s.db.Query(`SELECT `+summaryColumns+` FROM messages m
		JOIN message_labels l ON l.message_id = m.id AND l.label_id = 'SENT'
		WHERE m.date BETWEEN ? AND ? AND `+notSpamOrTrash+`
		AND NOT `+strings.ReplaceAll(draft, "%s", "m")+`
		AND NOT EXISTS(SELECT 1 FROM messages n WHERE n.thread_id = m.thread_id AND n.id <> m.id
			AND (n.date > m.date OR (n.date = m.date AND n.id > m.id)) AND NOT `+strings.ReplaceAll(draft, "%s", "n")+`)
		AND NOT EXISTS(SELECT 1 FROM ai_results a WHERE a.message_id = m.id AND a.kind = 'nudge')
		AND EXISTS(SELECT 1 FROM message_recipients r WHERE r.message_id = m.id AND lower(r.email) <> ?)
		ORDER BY m.date DESC, m.id DESC LIMIT 50`,
		now.Add(-nudgeUntil).UnixMilli(), now.Add(-nudgeAfter).UnixMilli(), me)
	if err != nil {
		return nil, err
	}
	sent, err := scanSummaries(rows)
	if err != nil || len(sent) == 0 {
		return []MessageSummary{}, err
	}
	threadIDs := make([]string, len(sent))
	for i, msg := range sent {
		threadIDs[i] = msg.ThreadID
	}
	byThread, err := s.threadMessages(threadIDs)
	if err != nil {
		return nil, err
	}
	out := []MessageSummary{}
	for _, msg := range sent {
		if msg.Muted {
			continue
		}
		recipients, err := s.recipientEmails(msg.ID)
		if err != nil {
			return nil, err
		}
		if !slices.ContainsFunc(recipients, func(e string) bool { return e != me && !noReplyRE.MatchString(e) }) {
			continue
		}
		others := slices.ContainsFunc(byThread[msg.ThreadID], func(t MessageSummary) bool {
			return !slices.Contains(t.Labels, "SENT") && !slices.Contains(t.Labels, "DRAFT")
		})
		if others && !strings.Contains(msg.Snippet, "?") {
			continue // a reply in a conversation that didn't ask anything
		}
		out = append(out, msg)
		if len(out) == maxNudges {
			break
		}
	}
	return out, nil
}

func (s *Store) recipientEmails(id string) ([]string, error) {
	rows, err := s.db.Query(`SELECT lower(email) FROM message_recipients WHERE message_id = ?`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var e string
		if err := rows.Scan(&e); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}
