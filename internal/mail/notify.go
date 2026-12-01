package mail

import (
	"context"
	"errors"
	"log"
	"slices"
	"unicode"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

const (
	EventNewMail          = "mail:new"
	EventNotificationOpen = "notification:open"

	maxNotificationText = 200 // runes
)

func init() {
	application.RegisterEvent[[]MessageSummary](EventNewMail)
	application.RegisterEvent[string](EventNotificationOpen)
}

// notifier shows desktop notifications. It's a seam for tests.
type notifier interface {
	SendNotification(notifications.NotificationOptions) error
}

// startNotifications prepares desktop notifications. A failure only turns
// them off: mail must still work.
func (m *MailService) startNotifications(ctx context.Context, opts application.ServiceOptions) {
	ns := notifications.New()
	if err := ns.ServiceStartup(ctx, opts); err != nil {
		log.Printf("notifications unavailable: %v", err)
		return
	}
	ns.OnNotificationResponse(func(r notifications.NotificationResult) {
		if r.Error != nil {
			return
		}
		id, _ := r.Response.UserInfo["messageId"].(string)
		if app := application.Get(); app != nil {
			if w := app.Window.Current(); w != nil {
				w.UnMinimise()
				w.Show()
				w.Focus()
			}
		}
		emit[string](EventNotificationOpen)(id)
	})
	m.notifier, m.stopNotifier = ns, ns.ServiceShutdown
}

// ShowNotification shows a desktop notification. Clicking it brings the app
// to the front and opens messageID (if any).
func (m *MailService) ShowNotification(title, body, messageID string) error {
	if m.notifier == nil {
		return errors.New("notifications aren't available on this computer")
	}
	opts := notifications.NotificationOptions{
		ID:    "mail-" + messageID,
		Title: notificationText(title, "New mail"),
		Body:  notificationText(body, ""),
	}
	if messageID != "" {
		opts.Data = map[string]interface{}{"messageId": messageID}
	}
	return m.notifier.SendNotification(opts)
}

// notificationText makes text from an email safe to show outside the app: one
// line, no control or invisible direction-changing characters, not too long.
func notificationText(s, empty string) string {
	out := make([]rune, 0, len(s))
	for _, r := range s {
		switch {
		case unicode.IsSpace(r):
			r = ' '
		case unicode.IsControl(r), unicode.Is(unicode.Cf, r):
			continue
		}
		if r == ' ' && (len(out) == 0 || out[len(out)-1] == ' ') {
			continue
		}
		out = append(out, r)
		if len(out) == maxNotificationText {
			out = append(out, '…')
			break
		}
	}
	if len(out) == 0 {
		return empty
	}
	return string(out)
}

// newInboxMail picks the unread inbox messages among ids (newest first).
func (s *Store) newInboxMail(ids []string) ([]MessageSummary, error) {
	msgs, err := s.Summaries(ids)
	if err != nil {
		return nil, err
	}
	msgs = slices.DeleteFunc(msgs, func(m MessageSummary) bool {
		return !m.Unread || !slices.Contains(m.Labels, "INBOX") ||
			slices.Contains(m.Labels, "SPAM") || slices.Contains(m.Labels, "TRASH") || slices.Contains(m.Labels, "SENT")
	})
	slices.SortFunc(msgs, func(a, b MessageSummary) int { return int(min(max(b.Date-a.Date, -1), 1)) })
	return msgs, nil
}
