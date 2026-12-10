package mail

import (
	"context"
	"errors"
	"log"
	"slices"
	"time"
	"unicode"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

const (
	EventNewMail          = "mail:new"
	EventNotificationOpen = "notification:open"

	maxNotificationText = 200 // runes

	// A notification for mail with a one-time code gets a Copy code button.
	codeCategory   = "one-time-code"
	copyCodeAction = "copy-code"
	notifyCodeWait = 5 * time.Second // to fetch the message and find the code
)

func init() {
	application.RegisterEvent[[]MessageSummary](EventNewMail)
	application.RegisterEvent[string](EventNotificationOpen)
}

// notifier shows desktop notifications. It's a seam for tests.
type notifier interface {
	SendNotification(notifications.NotificationOptions) error
	SendNotificationWithActions(notifications.NotificationOptions) error
}

// startNotifications prepares desktop notifications, for all the accounts.
// A failure only turns them off (nil): mail must still work.
func startNotifications(ctx context.Context, opts application.ServiceOptions) (notifier, func() error) {
	ns := notifications.New()
	if err := ns.ServiceStartup(ctx, opts); err != nil {
		log.Printf("notifications unavailable: %v", err)
		return nil, nil
	}
	if err := ns.RegisterNotificationCategory(notifications.NotificationCategory{
		ID:      codeCategory,
		Actions: []notifications.NotificationAction{{ID: copyCodeAction, Title: "Copy code"}},
	}); err != nil {
		log.Printf("notification buttons unavailable: %v", err)
	}
	ns.OnNotificationResponse(func(r notifications.NotificationResult) {
		if r.Error != nil {
			return
		}
		// Copy code copies without bringing the app to the front.
		if r.Response.ActionIdentifier == copyCodeAction {
			code, _ := r.Response.UserInfo["code"].(string)
			if app := application.Get(); app != nil && code != "" {
				app.Clipboard.SetText(code)
			}
			return
		}
		if app := application.Get(); app != nil {
			if w := app.Window.Current(); w != nil {
				w.UnMinimise()
				w.Show()
				w.Focus()
			}
		}
		// A calendar reminder opens its event.
		if eventID, _ := r.Response.UserInfo["eventId"].(string); eventID != "" {
			calendarID, _ := r.Response.UserInfo["calendarId"].(string)
			start, _ := r.Response.UserInfo["start"].(string)
			emit[CalendarOpen](EventCalendarOpen)(CalendarOpen{CalendarID: calendarID, EventID: eventID, Start: start})
			return
		}
		id, _ := r.Response.UserInfo["messageId"].(string)
		emit[string](EventNotificationOpen)(id)
	})
	return ns, ns.ServiceShutdown
}

// ShowNotification shows a desktop notification. Clicking it brings the app
// to the front and opens messageID (if any). If that message has a one-time
// code, the notification shows it with a Copy code button.
func (m *account) ShowNotification(title, body, messageID string) error {
	if m.notifier == nil {
		return errors.New("notifications aren't available on this computer")
	}
	opts := notifications.NotificationOptions{
		ID:    "mail-" + m.q(messageID),
		Title: notificationText(title, "New mail"),
		Body:  notificationText(body, ""),
	}
	if messageID != "" {
		opts.Data = map[string]interface{}{"messageId": m.q(messageID)}
		if code := m.notificationCode(messageID); code != "" {
			opts.CategoryID = codeCategory
			opts.Data["code"] = code
			opts.Body = notificationText("Code "+code+" · "+body, "")
			return m.notifier.SendNotificationWithActions(opts)
		}
	}
	return m.notifier.SendNotification(opts)
}

// notificationCode is the one-time code in a new message, or "" if there's
// none, it can't be fetched in time, or the security checks find the
// message dangerous.
func (m *account) notificationCode(id string) string {
	if m.store == nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), notifyCodeWait)
	defer cancel()
	d, err := m.GetMessage(ctx, id)
	if err != nil || d.Code == "" {
		return ""
	}
	if r, err := m.CheckSecurity(ctx, id); err != nil || r.Level == SeverityDanger {
		return ""
	}
	return d.Code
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
