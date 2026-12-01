package mail

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	EventSendDone = "send:done"

	maxSendDelay = 60 * time.Second
	sendTimeout  = 2 * time.Minute
	// How long quitting or signing out waits for queued messages to go out.
	flushTimeout = 30 * time.Second
)

func init() {
	application.RegisterEvent[SendResult]("send:done")
}

// QueuedSend identifies a message waiting to be sent.
type QueuedSend struct {
	ID      string `json:"id"`
	DraftID string `json:"draftId"` // Gmail draft holding a copy until it's sent
}

// SendResult is pushed to the frontend as the "send:done" event.
type SendResult struct {
	ID    string `json:"id"`
	Error string `json:"error"` // empty when sent; otherwise the draft is kept
}

// outbox holds messages during their undo window.
type outbox struct {
	mu      sync.Mutex
	nextID  int
	waiting map[string]*outboxItem
	running map[chan struct{}]bool // closed when that send finishes
	failed  int                    // failed sends, so a flush can tell
	quiet   bool                   // shutting down: don't emit events
}

type outboxItem struct {
	draft Draft
	timer *time.Timer
}

// QueueSend checks a message, makes sure Gmail has a draft copy, and sends it
// after delaySeconds unless CancelSend is called first. The draft means the
// message is never lost, whatever happens before it's sent.
func (m *MailService) QueueSend(ctx context.Context, d Draft, delaySeconds int) (QueuedSend, error) {
	_, from, err := m.clientAndEmail()
	if err != nil {
		return QueuedSend{}, err
	}
	if _, err := buildRawMessage(from, d, true); err != nil {
		return QueuedSend{}, err
	}
	if d.DraftID == "" {
		if d.DraftID, err = m.SaveDraft(ctx, d); err != nil {
			return QueuedSend{}, err
		}
	}
	delay := min(max(time.Duration(delaySeconds)*time.Second, 0), maxSendDelay)

	o := &m.outbox
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.quiet {
		return QueuedSend{}, errors.New("the app is closing; the message is saved in Drafts")
	}
	if o.waiting == nil {
		o.waiting = map[string]*outboxItem{}
		o.running = map[chan struct{}]bool{}
	}
	o.nextID++
	id := fmt.Sprint(o.nextID)
	o.waiting[id] = &outboxItem{draft: d, timer: time.AfterFunc(delay, func() { m.sendQueued(id) })}
	return QueuedSend{ID: id, DraftID: d.DraftID}, nil
}

// CancelSend stops a queued message. It fails if the message is already on
// its way. The draft stays in Gmail.
func (m *MailService) CancelSend(id string) error {
	o := &m.outbox
	o.mu.Lock()
	defer o.mu.Unlock()
	it, ok := o.waiting[id]
	if !ok {
		return errors.New("too late to undo: the message was already sent")
	}
	it.timer.Stop()
	delete(o.waiting, id)
	return nil
}

// SendQueuedNow skips the rest of a message's undo window.
func (m *MailService) SendQueuedNow(id string) {
	go m.sendQueued(id)
}

// sendQueued sends a waiting message. Whoever removes it from the waiting set
// owns it, so it can't be sent twice or both sent and cancelled.
func (m *MailService) sendQueued(id string) {
	o := &m.outbox
	o.mu.Lock()
	it, ok := o.waiting[id]
	if !ok {
		o.mu.Unlock()
		return
	}
	it.timer.Stop()
	delete(o.waiting, id)
	done := make(chan struct{})
	o.running[done] = true
	o.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), sendTimeout)
	defer cancel()
	err := m.Send(ctx, it.draft)

	o.mu.Lock()
	delete(o.running, done)
	if err != nil {
		o.failed++
	}
	quiet := o.quiet
	o.mu.Unlock()
	if !quiet {
		res := SendResult{ID: id}
		if err != nil {
			res.Error = err.Error()
		}
		emit[SendResult](EventSendDone)(res)
	}
	close(done)
}

// flushOutbox sends everything still waiting and waits for it to finish.
func (m *MailService) flushOutbox() error {
	o := &m.outbox
	o.mu.Lock()
	failedBefore := o.failed
	ids := make([]string, 0, len(o.waiting))
	for id := range o.waiting {
		ids = append(ids, id)
	}
	pending := make([]chan struct{}, 0, len(o.running)+len(ids))
	for done := range o.running {
		pending = append(pending, done)
	}
	o.mu.Unlock()

	for _, id := range ids {
		done := make(chan struct{})
		pending = append(pending, done)
		go func() {
			defer close(done)
			m.sendQueued(id)
		}()
	}
	timeout := time.After(flushTimeout)
	for _, done := range pending {
		select {
		case <-done:
		case <-timeout:
			return errors.New("a message is still being sent; it's kept in Drafts until it goes out")
		}
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.failed > failedBefore {
		return errors.New("a message couldn't be sent; it's still in Drafts")
	}
	return nil
}
