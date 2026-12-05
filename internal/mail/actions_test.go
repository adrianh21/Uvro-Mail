package mail

import (
	"context"
	"slices"
	"testing"
)

// newTestService returns a signed-in MailService backed by the fake Gmail,
// after one full sync.
func newTestService(t *testing.T, f *fakeGmail) (*MailService, *syncer) {
	t.Helper()
	s, store, _ := newTestSyncer(t, f)
	if err := s.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	return &MailService{gm: s.gm, email: "me@example.com", store: store, syncer: s, syncCtx: ctx}, s
}

func view(t *testing.T, m *MailService, v string) []string {
	t.Helper()
	page, _, err := m.store.ListByLabel(v, "", 100)
	if err != nil {
		t.Fatal(err)
	}
	return ids(page)
}

func TestLabelsSyncedWithColors(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)
	labels, err := m.ListLabels()
	if err != nil {
		t.Fatal(err)
	}
	var receipts *Label
	for i := range labels {
		if labels[i].ID == "Label_1" {
			receipts = &labels[i]
		}
	}
	if len(labels) != 3 || receipts == nil || receipts.Name != "Receipts" || receipts.Background != "#16a766" {
		t.Fatalf("labels = %+v", labels)
	}
}

func TestActionsUpdateGmailAndCache(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "one", "INBOX", "UNREAD")
	f.add("m2", 2000, "two", "INBOX")
	m, s := newTestService(t, f)
	ctx := context.Background()

	if err := m.Archive(ctx, []string{"m1"}); err != nil {
		t.Fatal(err)
	}
	if got := view(t, m, "INBOX"); !slices.Equal(got, []string{"m2"}) {
		t.Errorf("inbox after archive = %v", got)
	}
	if got := view(t, m, ViewAllMail); !slices.Equal(got, []string{"m2", "m1"}) {
		t.Errorf("all mail after archive = %v", got)
	}
	if slices.Contains(f.messages["m1"].LabelIds, "INBOX") {
		t.Error("archive not sent to Gmail")
	}

	if err := m.MoveToInbox(ctx, []string{"m1"}); err != nil {
		t.Fatal(err)
	}
	if err := m.SetStarred(ctx, []string{"m1", "m2"}, true); err != nil {
		t.Fatal(err)
	}
	if err := m.SetUnread(ctx, []string{"m1"}, false); err != nil {
		t.Fatal(err)
	}
	if err := m.ModifyLabels(ctx, []string{"m2"}, []string{"Label_1"}, nil); err != nil {
		t.Fatal(err)
	}
	if got := view(t, m, "STARRED"); !slices.Equal(got, []string{"m2", "m1"}) {
		t.Errorf("starred = %v", got)
	}
	if got := view(t, m, "Label_1"); !slices.Equal(got, []string{"m2"}) {
		t.Errorf("user label view = %v", got)
	}
	page, _, _ := m.store.ListByLabel("INBOX", "", 10)
	if page[1].ID != "m1" || page[1].Unread {
		t.Errorf("m1 should be in inbox and read: %+v", page)
	}

	// Trash hides the message from every view except Trash; untrash restores it.
	if err := m.Trash(ctx, []string{"m2"}); err != nil {
		t.Fatal(err)
	}
	for _, v := range []string{"INBOX", "STARRED", "Label_1", ViewAllMail} {
		if slices.Contains(view(t, m, v), "m2") {
			t.Errorf("trashed message still in %s", v)
		}
	}
	if got := view(t, m, "TRASH"); !slices.Equal(got, []string{"m2"}) {
		t.Errorf("trash = %v", got)
	}
	if err := m.Untrash(ctx, []string{"m2"}); err != nil {
		t.Fatal(err)
	}
	if got := view(t, m, "INBOX"); !slices.Contains(got, "m2") {
		t.Errorf("untrashed message not back in inbox: %v", got)
	}

	// The next history sync agrees with what we applied locally.
	if err := s.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	if got := view(t, m, "INBOX"); !slices.Equal(got, []string{"m2", "m1"}) {
		t.Errorf("inbox after sync = %v", got)
	}
	labels, _ := m.store.MessageLabels("m2")
	if !slices.Contains(labels, "Label_1") || !slices.Contains(labels, "STARRED") || slices.Contains(labels, "TRASH") {
		t.Errorf("m2 labels after sync = %v", labels)
	}
}

func TestGetMessageLabels(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "one", "INBOX", "UNREAD")
	f.add("m2", 2000, "two", "INBOX")
	m, _ := newTestService(t, f)
	if err := m.Archive(context.Background(), []string{"m2"}); err != nil {
		t.Fatal(err)
	}
	got, err := m.GetMessageLabels([]string{"m1", "m2", "missing"})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || !slices.Equal(got["m1"], []string{"INBOX", "UNREAD"}) {
		t.Errorf("labels = %v", got)
	}
	// Cached but unlabelled (archived) is an empty list, not "missing".
	if l, ok := got["m2"]; !ok || l == nil || len(l) != 0 {
		t.Errorf("archived labels = %v, present %v", l, ok)
	}
}

func TestBackfillDownloadsViewOnce(t *testing.T) {
	f := newFakeGmail()
	f.add("in1", 9000, "inbox", "INBOX")
	// Older sent mail: outside the "recent" window used by the first sync.
	for i := range initialRecentLimit + 3 {
		f.add("x"+itoa(i), int64(8000-i), "filler")
	}
	f.add("sent1", 1, "old sent mail", "SENT")
	m, s := newTestService(t, f)
	ctx := context.Background()

	if slices.Contains(view(t, m, "SENT"), "sent1") {
		t.Fatal("test setup: sent1 should not be cached by the first sync")
	}
	if err := s.Backfill(ctx, "SENT"); err != nil {
		t.Fatal(err)
	}
	if got := view(t, m, "SENT"); !slices.Equal(got, []string{"sent1"}) {
		t.Errorf("sent after backfill = %v", got)
	}
	before := f.getCalls.Load()
	if err := s.Backfill(ctx, "SENT"); err != nil {
		t.Fatal(err)
	}
	if f.getCalls.Load() != before {
		t.Error("second backfill of the same view fetched again")
	}
}

func itoa(i int) string {
	return string(rune('a'+i/26/26%26)) + string(rune('a'+i/26%26)) + string(rune('a'+i%26))
}

// Trashing spam takes it out of the Spam view straight away, not only after
// the next sync.
func TestTrashSpam(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "one", "SPAM", "UNREAD")
	f.add("m2", 2000, "two", "SPAM", "UNREAD")
	m, _ := newTestService(t, f)
	ctx := context.Background()
	// Spam isn't part of the first sync; say it was opened since.
	for _, id := range []string{"m1", "m2"} {
		sp := msg(id, f.messages[id].InternalDate, id, "s", "SPAM", "UNREAD")
		sp.ThreadID = "t" + id
		mustUpsert(t, m.store, sp)
	}
	if got := view(t, m, "SPAM"); !slices.Equal(got, []string{"m2", "m1"}) {
		t.Fatalf("spam before = %v", got)
	}

	if err := m.Trash(ctx, []string{"m2"}); err != nil {
		t.Fatal(err)
	}
	if got := view(t, m, "SPAM"); !slices.Equal(got, []string{"m1"}) {
		t.Errorf("spam = %v", got)
	}
	if got := view(t, m, "TRASH"); !slices.Equal(got, []string{"m2"}) {
		t.Errorf("trash = %v", got)
	}
	page, err := m.ListConversations("SPAM", "", 50, ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(page.Messages); !slices.Equal(got, []string{"m1"}) {
		t.Errorf("spam conversations = %v", got)
	}
	for _, conv := range []bool{false, true} {
		counts, err := m.UnreadCounts(conv)
		if err != nil {
			t.Fatal(err)
		}
		if counts["SPAM"] != 1 {
			t.Errorf("spam unread count (conversations %v) = %d", conv, counts["SPAM"])
		}
	}
	if l := f.messages["m2"].LabelIds; slices.Contains(l, "SPAM") || !slices.Contains(l, "TRASH") {
		t.Errorf("m2 in Gmail = %v", l)
	}
}
