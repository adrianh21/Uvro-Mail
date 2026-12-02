package mail

import (
	"context"
	"errors"
	"slices"
	"testing"

	"google.golang.org/api/gmail/v1"
)

func labelByID(t *testing.T, m *MailService, id string) *Label {
	t.Helper()
	labels, err := m.ListLabels()
	if err != nil {
		t.Fatal(err)
	}
	for i := range labels {
		if labels[i].ID == id {
			return &labels[i]
		}
	}
	return nil
}

func TestEmptyMailbox(t *testing.T) {
	f := newFakeGmail()
	f.add("t1", 1000, "old", "TRASH")
	f.add("t2", 2000, "older", "TRASH")
	f.add("t3", 3000, "oldest", "TRASH")
	f.add("s1", 4000, "spam", "SPAM")
	f.add("i1", 5000, "keep", "INBOX")
	m, s := newTestService(t, f)
	ctx := context.Background()
	if err := s.Backfill(ctx, "TRASH"); err != nil {
		t.Fatal(err)
	}

	if n, err := m.MailboxCount(ctx, "TRASH"); err != nil || n != 3 {
		t.Fatalf("count = %d, %v", n, err)
	}
	if _, err := m.EmptyMailbox(ctx, "INBOX"); err == nil {
		t.Fatal("emptying the inbox should be refused")
	}

	f.modifyOnly = true
	if _, err := m.EmptyMailbox(ctx, "TRASH"); !errors.Is(err, ErrNeedsFullAccess) {
		t.Fatalf("err = %v, want ErrNeedsFullAccess", err)
	}
	if got := view(t, m, "TRASH"); len(got) != 3 {
		t.Fatalf("trash after refused delete = %v", got)
	}

	f.modifyOnly = false
	n, err := m.EmptyMailbox(ctx, "TRASH")
	if err != nil || n != 3 {
		t.Fatalf("deleted %d, %v", n, err)
	}
	if got := view(t, m, "TRASH"); len(got) != 0 {
		t.Errorf("cached trash = %v", got)
	}
	f.mu.Lock()
	left := slices.Sorted(func(yield func(string) bool) {
		for id := range f.messages {
			if !yield(id) {
				return
			}
		}
	})
	f.mu.Unlock()
	if !slices.Equal(left, []string{"i1", "s1"}) {
		t.Errorf("Gmail still has %v", left)
	}
}

func TestMarkAllRead(t *testing.T) {
	f := newFakeGmail()
	f.add("a", 1000, "a", "INBOX", "UNREAD", "Label_1")
	f.add("b", 2000, "b", "UNREAD", "Label_1")
	f.add("c", 3000, "c", "INBOX", "UNREAD")
	f.add("d", 4000, "d", "SPAM", "UNREAD", "Label_1")
	m, _ := newTestService(t, f)
	ctx := context.Background()

	got, err := m.MarkAllRead(ctx, "Label_1")
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(got)
	if !slices.Equal(got, []string{"a", "b"}) {
		t.Fatalf("marked %v, want a and b (spam left alone)", got)
	}
	f.mu.Lock()
	unread := func(id string) bool { return slices.Contains(f.messages[id].LabelIds, "UNREAD") }
	if unread("a") || unread("b") || !unread("c") || !unread("d") {
		t.Errorf("unread after: a=%v b=%v c=%v d=%v", unread("a"), unread("b"), unread("c"), unread("d"))
	}
	f.mu.Unlock()
	if l, _ := m.store.MessageLabels("a"); slices.Contains(l, "UNREAD") {
		t.Errorf("cache still unread: %v", l)
	}

	got, err = m.MarkAllRead(ctx, ViewAllMail)
	if err != nil || !slices.Equal(got, []string{"c"}) {
		t.Fatalf("all mail marked %v, %v", got, err)
	}
}

func TestRenameLabelMovesChildren(t *testing.T) {
	f := newFakeGmail()
	f.labels = append(f.labels,
		&gmail.Label{Id: "Label_2", Name: "Receipts/2024", Type: "user"},
		&gmail.Label{Id: "Label_3", Name: "Receiptsish", Type: "user"},
		&gmail.Label{Id: "Label_4", Name: "Bills", Type: "user"},
	)
	m, _ := newTestService(t, f)
	ctx := context.Background()

	if _, err := m.RenameLabel(ctx, "Label_1", "bills"); err == nil {
		t.Fatal("renaming onto an existing name should fail")
	}
	if _, err := m.RenameLabel(ctx, "INBOX", "Box"); err == nil {
		t.Fatal("renaming a system label should fail")
	}
	l, err := m.RenameLabel(ctx, "Label_1", "  Money / Receipts ")
	if err != nil || l.Name != "Money/Receipts" {
		t.Fatalf("renamed = %+v, %v", l, err)
	}
	for id, want := range map[string]string{"Label_1": "Money/Receipts", "Label_2": "Money/Receipts/2024", "Label_3": "Receiptsish"} {
		if got := labelByID(t, m, id); got == nil || got.Name != want {
			t.Errorf("%s = %+v, want %q", id, got, want)
		}
	}
}

func TestLabelColorAndDelete(t *testing.T) {
	f := newFakeGmail()
	f.add("a", 1000, "a", "INBOX", "Label_1")
	m, _ := newTestService(t, f)
	ctx := context.Background()

	if err := m.SetLabelColor(ctx, "Label_1", "#fb4c2f", "#ffffff"); err != nil {
		t.Fatal(err)
	}
	if l := labelByID(t, m, "Label_1"); l.Background != "#fb4c2f" || l.TextColor != "#ffffff" {
		t.Errorf("color = %+v", l)
	}
	if err := m.SetLabelColor(ctx, "Label_1", "", ""); err != nil {
		t.Fatal(err)
	}
	if l := labelByID(t, m, "Label_1"); l.Background != "" {
		t.Errorf("color not cleared: %+v", l)
	}

	if err := m.DeleteLabel(ctx, "Label_1"); err != nil {
		t.Fatal(err)
	}
	if labelByID(t, m, "Label_1") != nil {
		t.Error("label still cached")
	}
	if l, _ := m.store.MessageLabels("a"); !slices.Equal(l, []string{"INBOX"}) {
		t.Errorf("message labels = %v", l)
	}
}
