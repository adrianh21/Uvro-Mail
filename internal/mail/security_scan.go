package mail

import (
	"context"
	"errors"
	"log"
	"time"
)

// alertKind stores a message's security level for the message list: the
// local checks' level, replaced by Claude's verdict once there is one.
const alertKind = "alert"

// maxScan is how many new messages one sync scans; a big batch (say, after
// a long time offline) is mostly old mail nobody is about to open.
const maxScan = 25

// alertFromLevel maps a level or Claude's verdict to what the list shows:
// "danger", "warning" or "" (nothing).
func alertFromLevel(level string) string {
	switch level {
	case SeverityDanger, "dangerous":
		return SeverityDanger
	case SeverityWarning, "suspicious":
		return SeverityWarning
	}
	return ""
}

// setAlert stores a message's list alert and reports whether it changed.
func (m *MailService) setAlert(id, alert string) bool {
	if m.store == nil {
		return false
	}
	old, err := m.cachedAI(alertKind, id)
	if err != nil || old == alert {
		return false
	}
	// Stored as a plain word, not JSON, so the list query can read it.
	if err := m.store.PutAIResult(alertKind, id, alert); err != nil {
		return false
	}
	return true
}

// noteLocalAlert records the local checks' level, unless Claude has
// already given a verdict (which is better informed).
func (m *MailService) noteLocalAlert(id, level string) {
	if ai, err := m.CachedSecurityAI(id); err != nil || ai != nil {
		return
	}
	if m.setAlert(id, alertFromLevel(level)) {
		emit[int64](EventMailChanged)(time.Now().UnixMilli())
	}
}

// SetAutoSecurityAI turns on or off asking Claude about new mail the local
// checks find suspicious. It's off until the app says otherwise.
func (m *MailService) SetAutoSecurityAI(on bool) {
	m.autoSecurityAI.Store(on)
}

// scanNewMail runs the security checks on newly arrived inbox mail, so the
// list can flag it before it's opened. With automatic AI checks on, Claude
// also reviews whatever the local checks found suspicious. Scans run one at
// a time; failures are only logged.
func (m *MailService) scanNewMail(ctx context.Context, msgs []MessageSummary) {
	m.scanMu.Lock()
	defer m.scanMu.Unlock()
	if len(msgs) > maxScan {
		msgs = msgs[:maxScan]
	}
	for _, msg := range msgs {
		if ctx.Err() != nil {
			return
		}
		r, err := m.CheckSecurity(ctx, msg.ID)
		if err != nil {
			log.Printf("security scan of %s: %v", msg.ID, err)
			continue
		}
		if r.Skipped != "" || alertFromLevel(r.Level) == "" || !m.autoSecurityAI.Load() {
			continue
		}
		if _, err := m.CheckSecurityAI(ctx, msg.ID, false); err != nil {
			if errors.Is(err, errNoAIKey) {
				return // nothing more to do until a key is set up
			}
			log.Printf("AI security check of %s: %v", msg.ID, err)
		}
	}
}
