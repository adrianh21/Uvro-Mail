package mail

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"google.golang.org/api/gmail/v1"
)

// Schedule send: the message waits in Gmail's Drafts and the app sends it
// when it's due. Gmail's own scheduled send isn't in its API, so this runs
// while the app does; anything due while it's closed goes out when it next
// starts. Schedules are kept in the cache's meta table, keyed by the
// draft's message id (so the Scheduled view can list them).

// ViewScheduled lists drafts scheduled to be sent.
const ViewScheduled = "scheduled"

const (
	EventScheduledSent = "send:scheduled"

	metaSendAt    = "sendat:" // + draft message id → "<unix ms> <draft id> <failed tries>"
	scheduleCheck = 30 * time.Second

	// A draft Gmail keeps refusing to send is tried this many times, then
	// left in Drafts instead of being retried every 30 seconds for ever.
	maxScheduleAttempts = 5
)

func init() {
	application.RegisterEvent[ScheduledResult](EventScheduledSent)
}

// ScheduledResult is pushed to the frontend when a scheduled message was
// sent, or couldn't be.
type ScheduledResult struct {
	Subject string `json:"subject"`
	Error   string `json:"error"` // empty when sent; otherwise it's kept in Drafts
}

// scheduleFailures remembers drafts whose send failed, so the failure is
// reported once rather than every check.
var scheduleFailures sync.Map

// clearScheduleFailures forgets which failures were already reported, so they
// are reported again after signing in afresh.
func clearScheduleFailures() {
	scheduleFailures.Range(func(k, _ any) bool {
		scheduleFailures.Delete(k)
		return true
	})
}

// ScheduleSend saves a message as a draft and sends it at `at` (unix ms).
// It returns the draft's message id, for CancelSchedule.
func (m *account) ScheduleSend(ctx context.Context, d Draft, at int64) (string, error) {
	m.scheduleMu.Lock()
	defer m.scheduleMu.Unlock()
	_, from, err := m.clientAndEmail()
	if err != nil {
		return "", err
	}
	if at <= time.Now().UnixMilli() {
		return "", errors.New("pick a time in the future")
	}
	if _, err := buildRawMessage(from, d, true); err != nil {
		return "", err
	}
	saved, err := m.saveDraft(ctx, d)
	if err != nil {
		return "", err
	}
	if saved.Message == nil || saved.Message.Id == "" {
		return "", errors.New("gmail didn't return the saved draft")
	}
	if err := m.store.setMeta(metaSendAt+saved.Message.Id, fmt.Sprintf("%d %s", at, saved.Id)); err != nil {
		return "", err
	}
	m.SyncNow() // pick up the draft so the Scheduled view lists it
	m.notifyChanged()
	return saved.Message.Id, nil
}

// CancelSchedule keeps drafts in Drafts but doesn't send them.
func (m *account) CancelSchedule(messageIDs []string) error {
	m.scheduleMu.Lock()
	defer m.scheduleMu.Unlock()
	if m.store == nil {
		return errNotSignedIn
	}
	for _, id := range messageIDs {
		if err := m.store.deleteMeta(metaSendAt + id); err != nil {
			return err
		}
	}
	m.notifyChanged()
	return nil
}

// runScheduled sends scheduled drafts when they're due, until ctx ends.
func (m *account) runScheduled(ctx context.Context) {
	t := time.NewTicker(scheduleCheck)
	defer t.Stop()
	for {
		if err := m.sendDue(ctx, time.Now()); err != nil && ctx.Err() == nil {
			log.Printf("scheduled send: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// sendDue sends the drafts due by now.
func (m *account) sendDue(ctx context.Context, now time.Time) error {
	m.scheduleMu.Lock()
	defer m.scheduleMu.Unlock()
	due, err := m.store.dueScheduled(now.UnixMilli())
	if err != nil || len(due) == 0 {
		return err
	}
	gm, err := m.client()
	if err != nil {
		return err
	}
	sent := false
	for _, s := range due {
		subject := s.messageID
		if msgs, err := m.store.Summaries([]string{s.messageID}); err == nil && len(msgs) > 0 {
			subject = msgs[0].Subject
		}
		_, err := withRetry(ctx, gm.Users.Drafts.Send("me", &gmail.Draft{Id: s.draftID}).Context(ctx).Do)
		switch {
		case err == nil:
			sent = true
			scheduleFailures.Delete(s.draftID)
			emit[ScheduledResult](EventScheduledSent)(ScheduledResult{Subject: subject})
		case isNotFound(err):
			// Sent or deleted elsewhere.
		case ctx.Err() != nil:
			return ctx.Err()
		default:
			attempts := s.attempts + 1
			if attempts >= maxScheduleAttempts {
				// Give up rather than retry for ever: the draft stays in
				// Drafts, where it can be fixed or deleted.
				if err := m.store.deleteMeta(metaSendAt + s.messageID); err != nil {
					return err
				}
				scheduleFailures.Delete(s.draftID)
				emit[ScheduledResult](EventScheduledSent)(ScheduledResult{
					Subject: subject,
					Error:   fmt.Sprintf("couldn't send it after %d tries (%v). It's still in Drafts.", attempts, err),
				})
				continue
			}
			if err := m.store.setScheduleAttempts(s.messageID, s.draftID, s.at, attempts); err != nil {
				return err
			}
			if _, told := scheduleFailures.LoadOrStore(s.draftID, true); !told {
				emit[ScheduledResult](EventScheduledSent)(ScheduledResult{Subject: subject, Error: err.Error()})
			}
			continue // tried again next check
		}
		if err := m.store.deleteMeta(metaSendAt + s.messageID); err != nil {
			return err
		}
	}
	if sent {
		m.SyncNow()
	}
	m.notifyChanged()
	return nil
}

type scheduled struct {
	messageID, draftID string
	at                 int64
	attempts           int // times sending has failed so far
}

// dueScheduled returns the schedules due by now (unix ms), oldest first.
func (s *Store) dueScheduled(now int64) ([]scheduled, error) {
	rows, err := s.db.Query(`SELECT key, value FROM meta WHERE key LIKE ? AND CAST(value AS INTEGER) <= ?
		ORDER BY CAST(value AS INTEGER)`, metaSendAt+"%", now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []scheduled
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			return nil, err
		}
		if sc, ok := parseSchedule(key, value); ok {
			out = append(out, sc)
		}
	}
	return out, rows.Err()
}

func parseSchedule(key, value string) (scheduled, bool) {
	at, rest, ok := strings.Cut(value, " ")
	if !ok {
		return scheduled{}, false
	}
	draftID, tries, _ := strings.Cut(rest, " ")
	n, err := strconv.ParseInt(at, 10, 64)
	if err != nil || draftID == "" {
		return scheduled{}, false
	}
	sc := scheduled{messageID: strings.TrimPrefix(key, metaSendAt), draftID: draftID, at: n}
	if a, err := strconv.Atoi(tries); err == nil && a > 0 {
		sc.attempts = a
	}
	return sc, true
}

// setScheduleAttempts remembers how many times sending a scheduled draft has
// failed, so it isn't retried for ever.
func (s *Store) setScheduleAttempts(messageID, draftID string, at int64, attempts int) error {
	return s.setMeta(metaSendAt+messageID, fmt.Sprintf("%d %s %d", at, draftID, attempts))
}

// scheduledAt returns the send time in milliseconds, or zero for an unscheduled draft.
func (s *Store) scheduledAt(messageID string) (int64, error) {
	v, ok, err := s.getMeta(metaSendAt + messageID)
	if err != nil || !ok {
		return 0, err
	}
	sc, _ := parseSchedule(metaSendAt+messageID, v)
	return sc.at, nil
}

func (m *account) cancelScheduleForEdit(messageID string, expectedAt int64) error {
	m.scheduleMu.Lock()
	defer m.scheduleMu.Unlock()
	if m.store == nil {
		return errNotSignedIn
	}
	at, err := m.store.scheduledAt(messageID)
	if err != nil {
		return err
	}
	if at == 0 || at != expectedAt {
		return errors.New("the scheduled send changed or already went out; reopen the draft to check")
	}
	if err := m.store.deleteMeta(metaSendAt + messageID); err != nil {
		return err
	}
	m.notifyChanged()
	return nil
}
