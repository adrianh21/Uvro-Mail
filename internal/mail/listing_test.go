package mail

import (
	"slices"
	"strings"
	"testing"
)

// listAll pages through a view two rows at a time.
func listAll(t *testing.T, s *Store, view string, conversations bool, opts ListOptions) []string {
	t.Helper()
	var out []string
	cursor := ""
	for range 50 {
		var page []MessageSummary
		var next string
		var err error
		if conversations {
			page, next, err = s.listConversations(view, cursor, 2, opts)
		} else {
			page, next, err = s.listByLabel(view, cursor, 2, opts, "1")
		}
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, ids(page)...)
		if next == "" {
			return out
		}
		cursor = next
	}
	t.Fatal("paging never ended")
	return nil
}

func TestListSorted(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s,
		msg("a", 100, "one", "bob", "INBOX"),
		msg("b", 300, "two", "Ann", "INBOX"),
		msg("c", 200, "three", "carl", "INBOX"),
		msg("d", 200, "four", "ann", "INBOX"), // same sender as b, ignoring case
		msg("e", 400, "five", "", "INBOX"),    // no name: sorted by address
		msg("f", 500, "six", "zed"),           // not in the inbox
	)
	s.db.Exec(`UPDATE messages SET from_email = 'aaron@example.com' WHERE id = 'e'`)
	for _, c := range []struct {
		sort string
		want []string
	}{
		{"", []string{"e", "b", "d", "c", "a"}},
		{SortNewest, []string{"e", "b", "d", "c", "a"}},
		{SortOldest, []string{"a", "c", "d", "b", "e"}},
		{SortSender, []string{"e", "b", "d", "a", "c"}},
	} {
		if got := listAll(t, s, "INBOX", false, ListOptions{Sort: c.sort}); !slices.Equal(got, c.want) {
			t.Errorf("sort %q = %v, want %v", c.sort, got, c.want)
		}
	}
	if _, _, err := s.listByLabel("INBOX", "", 10, ListOptions{Sort: "size"}, "1"); err == nil {
		t.Error("unknown sort accepted")
	}
	if _, _, err := s.listByLabel("INBOX", "", 10, ListOptions{Filters: []string{"x'--"}}, "1"); err == nil {
		t.Error("unknown filter accepted")
	}
	// A cursor from an older version (or garbage) starts from the top.
	if got, _, err := s.listByLabel("INBOX", "200:c", 2, ListOptions{}, "1"); err != nil || !slices.Equal(ids(got), []string{"e", "b"}) {
		t.Errorf("old cursor: %v, %v", ids(got), err)
	}
}

func TestListFiltered(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s,
		msg("a", 100, "one", "ann", "INBOX", "UNREAD"),
		msg("b", 200, "two", "bob", "INBOX", "STARRED"),
		msg("c", 300, "three", "cat", "INBOX", "UNREAD", "STARRED"),
		msg("d", 400, "four", "dan", "INBOX"),
		msg("e", 500, "five", "eve", "UNREAD"), // archived
	)
	s.PutAIResult(alertKind, "d", SeverityWarning)
	s.PutAIResult(alertKind, "b", "")
	for _, c := range []struct {
		filters []string
		want    []string
	}{
		{nil, []string{"d", "c", "b", "a"}},
		{[]string{"unread"}, []string{"c", "a"}},
		{[]string{"starred"}, []string{"c", "b"}},
		{[]string{"unread", "starred", "unread"}, []string{"c"}},
		{[]string{"suspicious"}, []string{"d"}},
	} {
		got := listAll(t, s, "INBOX", false, ListOptions{Filters: c.filters})
		if !slices.Equal(got, c.want) {
			t.Errorf("filters %v = %v, want %v", c.filters, got, c.want)
		}
	}
	if got := listAll(t, s, ViewAllMail, false, ListOptions{Sort: SortOldest, Filters: []string{"unread"}}); !slices.Equal(got, []string{"a", "c", "e"}) {
		t.Errorf("all mail, unread, oldest = %v", got)
	}
}

func TestListConversationsFiltered(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s,
		threadMsg("a1", "A", 100, "ann", "INBOX", "UNREAD"),
		threadMsg("a2", "A", 300, "bob", "INBOX"), // the row; an older message is unread
		threadMsg("b1", "B", 200, "cat", "INBOX"),
		threadMsg("b2", "B", 250, "eve", "TRASH", "UNREAD", "STARRED"), // trash is its own conversation
		threadMsg("c1", "C", 400, "dan", "INBOX", "STARRED"),
	)
	for _, c := range []struct {
		opts ListOptions
		want []string
	}{
		{ListOptions{Filters: []string{"unread"}}, []string{"a2"}},
		{ListOptions{Filters: []string{"starred"}}, []string{"c1"}},
		{ListOptions{Sort: SortOldest}, []string{"b1", "a2", "c1"}},
		{ListOptions{Sort: SortSender}, []string{"a2", "b1", "c1"}},
	} {
		if got := listAll(t, s, "INBOX", true, c.opts); !slices.Equal(got, c.want) {
			t.Errorf("%+v = %v, want %v", c.opts, got, c.want)
		}
	}
	if got := listAll(t, s, "TRASH", true, ListOptions{Filters: []string{"starred"}}); !slices.Equal(got, []string{"b2"}) {
		t.Errorf("trash, starred = %v", got)
	}
}

func TestCursorRoundTrip(t *testing.T) {
	o := ListOptions{Sort: SortSender}
	c, ok := decodeCursor(o.cursorAfter(MessageSummary{ID: "x:y", Date: 5, FromName: "Ünïcode ABC"}))
	if !ok || c.ID != "x:y" || c.Date != 5 || c.Key != "Ünïcode abc" || c.Sort != SortSender {
		t.Errorf("cursor = %+v, %v", c, ok)
	}
	if _, ok := decodeCursor(""); ok {
		t.Error("empty cursor decoded")
	}
	if strings.ContainsAny(o.cursorAfter(MessageSummary{ID: "a b/c"}), " /+=") {
		t.Error("cursor isn't URL safe")
	}
}
