package mail

import (
	"context"
	"fmt"
	"slices"
	"testing"
)

func threadMsg(id, thread string, date int64, from string, labels ...string) storedMessage {
	m := msg(id, date, "subject", from, labels...)
	m.ThreadID = thread
	return m
}

func TestListConversations(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s,
		threadMsg("a1", "A", 100, "ann", "INBOX", "Label_1"),
		threadMsg("a2", "A", 200, "me", "SENT"),
		threadMsg("a3", "A", 300, "bob", "INBOX", "UNREAD"),
		threadMsg("a4", "A", 400, "me", "SENT"), // replying doesn't move it up in the inbox
		threadMsg("a5", "A", 500, "me", "DRAFT"),
		threadMsg("a6", "A", 600, "eve", "TRASH", "STARRED"),
		threadMsg("b1", "B", 350, "cat", "INBOX", "STARRED"),
		threadMsg("b2", "B", 350, "cat", "INBOX"), // same date: id decides
		threadMsg("c1", "C", 50, "dan", "INBOX"),
		threadMsg("d1", "D", 700, "me", "DRAFT"),
		threadMsg("e1", "E", 800, "spammer", "SPAM", "UNREAD"))

	list := func(view string) []MessageSummary {
		t.Helper()
		var out []MessageSummary
		cursor := ""
		for {
			page, next, err := s.listConversations(view, cursor, 2, ListOptions{})
			if err != nil {
				t.Fatal(err)
			}
			out = append(out, page...)
			if next == "" {
				return out
			}
			cursor = next
		}
	}
	for view, want := range map[string][]string{
		"INBOX":   {"b2", "a3", "c1"},
		"ALL":     {"d1", "a4", "b2", "c1"},
		"SENT":    {"a4"},
		"DRAFT":   {"d1", "a5"},
		"TRASH":   {"a6"},
		"SPAM":    {"e1"},
		"STARRED": {"b1"},
		"Label_1": {"a1"},
	} {
		if got := ids(list(view)); !slices.Equal(got, want) {
			t.Errorf("%s = %v, want %v", view, got, want)
		}
	}

	a := list("INBOX")[1]
	if a.Thread == nil {
		t.Fatal("no thread")
	}
	if got := fmt.Sprint(a.Thread.IDs, a.Thread.UnreadIDs, a.Thread.ReplyTo, a.Thread.HasDraft); got != "[a1 a2 a3 a4] [a3]a3true" {
		t.Errorf("thread = %s", got)
	}
	if !slices.Equal(a.Thread.Senders, []string{"ann", "", "bob"}) {
		t.Errorf("senders = %q", a.Thread.Senders)
	}
	if !a.Unread || a.Starred || !slices.Equal(a.Labels, []string{"INBOX", "Label_1", "UNREAD"}) {
		t.Errorf("row = %v %v %v", a.Unread, a.Starred, a.Labels)
	}
	if b := list("INBOX")[0]; !b.Starred || len(b.Thread.IDs) != 2 {
		t.Errorf("b = %+v", b)
	}
	if tr := list("TRASH")[0].Thread; !slices.Equal(tr.IDs, []string{"a6"}) || tr.HasDraft {
		t.Errorf("trash = %+v", tr)
	}
	if d := list("ALL")[0]; d.Thread != nil {
		t.Error("a lone draft isn't a conversation")
	}
	counts, err := s.UnreadCounts(true)
	if err != nil || counts["INBOX"] != 1 {
		t.Errorf("counts = %v, %v", counts, err)
	}
}

func TestUnreadCountsConversations(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s,
		threadMsg("a1", "A", 1, "x", "INBOX", "UNREAD"),
		threadMsg("a2", "A", 2, "x", "INBOX", "UNREAD"))
	one, _ := s.UnreadCounts(true)
	two, _ := s.UnreadCounts(false)
	if one["INBOX"] != 1 || two["INBOX"] != 2 {
		t.Errorf("counts = %v, %v", one, two)
	}
}

func TestGroupConversations(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s,
		threadMsg("a1", "A", 1, "x", "INBOX"),
		threadMsg("a2", "A", 2, "x"),
		threadMsg("a3", "A", 3, "x", "TRASH"),
		threadMsg("a4", "A", 4, "me", "DRAFT"),
		threadMsg("b1", "B", 2, "y"))
	m := &MailService{store: s}
	got, err := m.GroupConversations([]string{"a4", "a3", "a2", "b1", "a1", "gone"})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(ids(got), []string{"a4", "a3", "a2", "b1"}) {
		t.Fatalf("rows = %v", ids(got))
	}
	if got[0].Thread != nil || !slices.Equal(got[1].Thread.IDs, []string{"a3"}) || !slices.Equal(got[2].Thread.IDs, []string{"a1", "a2"}) {
		t.Errorf("threads = %v %v %v", got[0].Thread, got[1].Thread, got[2].Thread)
	}
	conv, err := m.GetConversation("A", "INBOX")
	if err != nil || !slices.Equal(ids(conv), []string{"a1", "a2", "a4"}) {
		t.Errorf("conversation = %v, %v", ids(conv), err)
	}
}

func TestCompleteThreads(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "cached", "INBOX")
	m, _ := newTestService(t, f)
	f.add("m0", 500, "old and archived")
	f.messages["m0"].ThreadId = "tm1"
	for range 2 {
		got, err := m.CompleteThreads(context.Background(), []string{"tm1", "gone"}, "INBOX")
		if err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(got["tm1"], []string{"m0", "m1"}) || len(got) != 1 {
			t.Errorf("ids = %v", got)
		}
	}
	if n := f.threadCalls.Load(); n != 2 {
		t.Errorf("checked %d times", n)
	}
}
