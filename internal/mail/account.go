package mail

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
	"google.golang.org/api/gmail/v1"
)

// Your name as Gmail shows it, for the sidebar. It comes from the display
// name of your main "send mail as" address (Gmail settings), or failing that
// from the name on mail you sent. It's kept in the cache so the sidebar shows
// it at once, and refreshed in the background after signing in.

const (
	// EventAccountName is pushed when the name is (re)loaded from Gmail.
	EventAccountName = "account:name"

	metaAccountName = "account_name"
)

func init() {
	application.RegisterEvent[string](EventAccountName)
}

// AccountName returns your name ("" if Gmail doesn't know it). It answers from
// the cache when it can; the background refresh after signing in keeps it
// current.
func (m *MailService) AccountName(ctx context.Context) (string, error) {
	if m.store == nil {
		return "", errNotSignedIn
	}
	if name, ok, err := m.store.getMeta(metaAccountName); err != nil || ok {
		return name, err
	}
	return m.loadAccountName(ctx)
}

// refreshAccountName reloads the name from Gmail and tells the frontend if it
// changed.
func (m *MailService) refreshAccountName(ctx context.Context) {
	before, _, _ := m.store.getMeta(metaAccountName)
	name, err := m.loadAccountName(ctx)
	if err != nil {
		if ctx.Err() == nil {
			log.Printf("account name: %v", err)
		}
		return
	}
	if name != before {
		emit[string](EventAccountName)(name)
	}
}

// loadAccountName asks Gmail for the name and caches it.
func (m *MailService) loadAccountName(ctx context.Context) (string, error) {
	gm, email, err := m.clientAndEmail()
	if err != nil {
		return "", err
	}
	res, err := withQuickRetry(ctx, gm.Users.Settings.SendAs.List("me").Context(ctx).Do)
	if err != nil {
		return "", err
	}
	name := sendAsName(res.SendAs, email)
	if name == "" {
		if name, err = m.store.sentName(email); err != nil {
			return "", err
		}
	}
	return name, m.store.setMeta(metaAccountName, name)
}

// sendAsName is the display name of the primary send-as address (or the one
// for email), "" if it has none.
func sendAsName(list []*gmail.SendAs, email string) string {
	var match string
	for _, s := range list {
		name := strings.TrimSpace(s.DisplayName)
		if name == "" {
			continue
		}
		if s.IsPrimary {
			return name
		}
		if strings.EqualFold(s.SendAsEmail, email) {
			match = name
		}
	}
	return match
}

// sentName is the name on the newest sent message from email that has one.
func (s *Store) sentName(email string) (string, error) {
	var name string
	err := s.db.QueryRow(`SELECT m.from_name FROM messages m
		JOIN message_labels l ON l.message_id = m.id AND l.label_id = 'SENT'
		WHERE m.from_email = ? COLLATE NOCASE AND TRIM(m.from_name) <> '' AND m.from_name <> m.from_email COLLATE NOCASE
		ORDER BY m.date DESC LIMIT 1`, email).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return strings.TrimSpace(name), err
}
