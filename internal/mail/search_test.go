package mail

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

func TestSearchGmailDownloadsMissing(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "cached", "INBOX")
	m, _ := newTestService(t, f)
	f.add("m2", 3000, "not cached yet", "Label_1")
	got, err := m.SearchGmail(context.Background(), "has:attachment")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(ids(got), []string{"m2", "m1"}) {
		t.Errorf("results = %v", ids(got))
	}
	if q := f.lastQuery; q != "has:attachment" {
		t.Errorf("query = %q", q)
	}
	if got, err := m.SearchGmail(context.Background(), "  "); err != nil || len(got) != 0 {
		t.Errorf("blank = %v, %v", got, err)
	}
}

func TestUnreadCounts(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s,
		msg("a", 1, "x", "y", "INBOX", "UNREAD", "Label_1"),
		msg("b", 2, "x", "y", "INBOX", "UNREAD"),
		msg("c", 3, "x", "y", "INBOX"),
		msg("d", 4, "x", "y", "SPAM", "UNREAD", "Label_1"))
	got, err := s.UnreadCounts(false)
	if err != nil {
		t.Fatal(err)
	}
	if got["INBOX"] != 2 || got["Label_1"] != 1 || got["SPAM"] != 1 {
		t.Errorf("counts = %v", got)
	}
}

func TestCreateLabel(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)
	if _, err := m.CreateLabel(context.Background(), "Work/ /x"); err == nil {
		t.Error("empty part should fail")
	}
	l, err := m.CreateLabel(context.Background(), "  Work /  Big   project ")
	if err != nil || l.Name != "Work/Big project" {
		t.Fatalf("label = %+v, %v", l, err)
	}
	all, _ := m.ListLabels()
	if !slices.ContainsFunc(all, func(x Label) bool { return x.ID == l.ID }) {
		t.Errorf("not listed: %+v", all)
	}
}

func TestNewMailReportedOnce(t *testing.T) {
	f := newFakeGmail()
	f.add("old", 1000, "old", "INBOX", "UNREAD")
	m, s := newTestService(t, f)
	var got []string
	s.onNew = func(ms []MessageSummary) { got = append(got, ids(ms)...) }
	f.add("new", 2000, "hello", "INBOX", "UNREAD")
	f.add("newer", 3000, "hello", "INBOX", "UNREAD")
	f.add("read", 3000, "hello", "INBOX")
	f.add("spam", 3000, "hello", "SPAM", "UNREAD")
	for range 2 {
		if err := s.Sync(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if !slices.Equal(got, []string{"newer", "new"}) {
		t.Errorf("reported %v", got)
	}
	// Reading and unreading old mail isn't new mail.
	if err := m.SetUnread(context.Background(), []string{"old"}, false); err != nil {
		t.Fatal(err)
	}
	f.relabel("old", []string{"UNREAD"}, nil)
	if err := s.Sync(context.Background()); err != nil || len(got) != 2 {
		t.Errorf("reported %v, %v", got, err)
	}
}

type fakeNotifier struct{ got []notifications.NotificationOptions }

func (n *fakeNotifier) SendNotification(o notifications.NotificationOptions) error {
	n.got = append(n.got, o)
	return nil
}

func (n *fakeNotifier) SendNotificationWithActions(o notifications.NotificationOptions) error {
	return n.SendNotification(o)
}

func TestShowNotificationCleansText(t *testing.T) {
	m := &MailService{}
	if err := m.ShowNotification("a", "b", "1"); err == nil {
		t.Error("should fail when unavailable")
	}
	n := &fakeNotifier{}
	m.notifier = n
	if err := m.ShowNotification("Evil\u202Egnp\n\tname\x00", strings.Repeat("é", 500), "m1"); err != nil {
		t.Fatal(err)
	}
	if got := n.got[0]; got.Title != "Evilgnp name" || len([]rune(got.Body)) != maxNotificationText+1 || got.Data["messageId"] != "m1" {
		t.Errorf("notification = %+v", got)
	}
	_ = m.ShowNotification("\u200b", "", "")
	if n.got[1].Title != "New mail" {
		t.Errorf("title = %q", n.got[1].Title)
	}
}

func TestSummariesListSentRecipients(t *testing.T) {
	s := newTestStore(t)
	m := msg("a", 1, "x", "me", "SENT")
	m.Recipients = []Contact{{Name: "Ann", Email: "ann@x.co"}, {Email: "bob@x.co"}}
	mustUpsert(t, s, m)
	got, err := s.Summaries([]string{"missing", "a", "a"})
	if err != nil || len(got) != 1 || got[0].To != "Ann, bob@x.co" {
		t.Errorf("summaries = %+v, %v", got, err)
	}
}
