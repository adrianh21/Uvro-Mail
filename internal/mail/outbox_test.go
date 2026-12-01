package mail

import (
	"context"
	"testing"
	"time"
)

func (f *fakeGmail) counts() (sent, drafts int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.sent), len(f.drafts)
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestQueueSendCancel(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)
	q, err := m.QueueSend(context.Background(), Draft{To: "bob@example.com", Text: "hi"}, 60)
	if err != nil || q.DraftID == "" {
		t.Fatalf("queued = %+v, err = %v", q, err)
	}
	if sent, drafts := f.counts(); sent != 0 || drafts != 1 {
		t.Fatalf("while queued: sent %d, drafts %d", sent, drafts)
	}
	if err := m.CancelSend(q.ID); err != nil {
		t.Fatal(err)
	}
	if err := m.CancelSend(q.ID); err == nil {
		t.Error("second cancel should fail")
	}
	m.sendQueued(q.ID) // a timer that lost the race
	if sent, drafts := f.counts(); sent != 0 || drafts != 1 {
		t.Errorf("after cancel: sent %d, drafts %d", sent, drafts)
	}
}

func TestQueueSendDelivers(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)
	q, err := m.QueueSend(context.Background(), Draft{To: "bob@example.com", Text: "hi"}, 0)
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "send", func() bool { sent, drafts := f.counts(); return sent == 1 && drafts == 0 })
	if m.CancelSend(q.ID) == nil {
		t.Error("cancel after sending should fail")
	}

	q, _ = m.QueueSend(context.Background(), Draft{To: "bob@example.com", Text: "now"}, 60)
	m.SendQueuedNow(q.ID)
	m.SendQueuedNow(q.ID) // double click sends once
	waitFor(t, "send now", func() bool { sent, _ := f.counts(); return sent == 2 })
	if err := m.flushOutbox(); err != nil {
		t.Fatal(err)
	}
	if sent, _ := f.counts(); sent != 2 {
		t.Errorf("sent %d", sent)
	}
}

func TestQueueSendValidatesFirst(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)
	if _, err := m.QueueSend(context.Background(), Draft{Text: "hi"}, 0); err == nil {
		t.Error("no recipients should fail")
	}
	if sent, drafts := f.counts(); sent != 0 || drafts != 0 {
		t.Errorf("sent %d, drafts %d", sent, drafts)
	}
}

func TestFlushOutboxSendsAndReportsFailure(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)
	ctx := context.Background()
	if _, err := m.QueueSend(ctx, Draft{To: "bob@example.com", Text: "hi"}, 60); err != nil {
		t.Fatal(err)
	}
	if err := m.flushOutbox(); err != nil {
		t.Fatal(err)
	}
	if sent, _ := f.counts(); sent != 1 {
		t.Fatalf("sent %d", sent)
	}
	// The draft is gone from Gmail: sending it fails.
	if _, err := m.QueueSend(ctx, Draft{DraftID: "gone", To: "bob@example.com", Text: "hi"}, 60); err != nil {
		t.Fatal(err)
	}
	if err := m.flushOutbox(); err == nil {
		t.Error("failed send should be reported")
	}
}
