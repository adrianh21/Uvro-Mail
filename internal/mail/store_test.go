package mail

import (
	"path/filepath"
	"slices"
	"testing"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := OpenStore(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func msg(id string, date int64, subject, from string, labels ...string) storedMessage {
	return storedMessage{
		MessageSummary: MessageSummary{ID: id, ThreadID: "t" + id, FromName: from, FromEmail: from + "@example.com", Subject: subject, Snippet: "snippet " + subject, Date: date},
		Labels:         labels,
	}
}

func mustUpsert(t *testing.T, s *Store, ms ...storedMessage) {
	t.Helper()
	for _, m := range ms {
		if err := s.UpsertMessage(m); err != nil {
			t.Fatal(err)
		}
	}
}

func ids(ms []MessageSummary) []string {
	out := make([]string, len(ms))
	for i, m := range ms {
		out[i] = m.ID
	}
	return out
}

func TestStoreListByLabelPaginates(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s,
		msg("a", 100, "one", "ann", "INBOX"),
		msg("b", 300, "two", "bob", "INBOX", "UNREAD"),
		msg("c", 200, "three", "cat", "INBOX", "STARRED"),
		msg("d", 200, "four", "dan", "INBOX"), // same date as c: tie broken by id
		msg("e", 400, "archived", "eve"),      // not in inbox
	)

	page1, next, err := s.ListByLabel("INBOX", "", 2)
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(page1); len(got) != 2 || got[0] != "b" || got[1] != "d" {
		t.Fatalf("page1 = %v", got)
	}
	if !page1[0].Unread {
		t.Error("b should be unread")
	}
	if got := page1[0].Labels; len(got) != 2 || !slices.Contains(got, "INBOX") || !slices.Contains(got, "UNREAD") {
		t.Errorf("b labels = %v", got)
	}
	page2, next2, err := s.ListByLabel("INBOX", next, 2)
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(page2); len(got) != 2 || got[0] != "c" || got[1] != "a" {
		t.Fatalf("page2 = %v", got)
	}
	if !page2[0].Starred {
		t.Error("c should be starred")
	}
	if next2 != "" {
		t.Errorf("expected no further pages, got cursor %q", next2)
	}
}

func TestStoreChangeLabelsAndDelete(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s, msg("a", 100, "hello", "ann", "INBOX", "UNREAD"))

	found, err := s.ChangeLabels("a", []string{"STARRED"}, []string{"UNREAD", "INBOX"})
	if err != nil || !found {
		t.Fatalf("found=%v err=%v", found, err)
	}
	inbox, _, _ := s.ListByLabel("INBOX", "", 10)
	if len(inbox) != 0 {
		t.Errorf("archived message still in inbox: %v", ids(inbox))
	}
	starred, _, _ := s.ListByLabel("STARRED", "", 10)
	if len(starred) != 1 || starred[0].Unread {
		t.Errorf("starred = %+v", starred)
	}

	if found, _ := s.ChangeLabels("missing", []string{"X"}, nil); found {
		t.Error("ChangeLabels on unknown id should report not found")
	}

	if err := s.PutBody(MessageDetail{ID: "a", HTML: "<p>x</p>"}); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteMessage("a"); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := s.GetBody("a"); ok {
		t.Error("body should be deleted with its message")
	}
	if res, _ := s.Search("hello", 10); len(res) != 0 {
		t.Error("deleted message still searchable")
	}
}

func TestStoreBodyOverlaysCurrentLabels(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s, msg("a", 100, "hi", "ann", "INBOX", "UNREAD"))
	if err := s.PutBody(MessageDetail{ID: "a", Subject: "hi", HTML: "<p>x</p>", Unread: true}); err != nil {
		t.Fatal(err)
	}
	s.ChangeLabels("a", []string{"STARRED"}, []string{"UNREAD"})
	d, ok, err := s.GetBody("a")
	if err != nil || !ok {
		t.Fatalf("ok=%v err=%v", ok, err)
	}
	if d.Unread || !d.Starred || d.HTML != "<p>x</p>" {
		t.Errorf("detail = %+v", d)
	}
	// Bodies for uncached messages are ignored.
	if err := s.PutBody(MessageDetail{ID: "zzz"}); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := s.GetBody("zzz"); ok {
		t.Error("orphan body was stored")
	}
}

func TestStoreSearch(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s,
		msg("a", 100, "Invoice from Plumber", "Mario", "INBOX"),
		msg("b", 200, "Café meetup", "Zoë", "INBOX"),
		msg("c", 300, "Invoice reminder", "Mario", "TRASH"),
		msg("d", 400, "Invoice spam", "Spammer", "SPAM"),
	)
	cases := []struct {
		q    string
		want []string
	}{
		{"invoice", []string{"a"}},           // trash + spam excluded
		{"inv plumb", []string{"a"}},         // prefix match, all words required
		{"cafe", []string{"b"}},              // diacritics folded
		{"zoe", []string{"b"}},               // sender name
		{"mario@example.com", []string{"a"}}, // email address
		{`invoice" (* NEAR`, []string{}},     // FTS syntax is neutralized (no error)
		{`"invoice" (`, []string{"a"}},       // stray quotes/parens ignored
		{"   ", []string{}},
		{"nothing-matches", []string{}},
	}
	for _, c := range cases {
		got, err := s.Search(c.q, 10)
		if err != nil {
			t.Errorf("%q: %v", c.q, err)
			continue
		}
		if g := ids(got); len(g) != len(c.want) || (len(g) > 0 && g[0] != c.want[0]) {
			t.Errorf("Search(%q) = %v, want %v", c.q, g, c.want)
		}
	}
}

func TestStoreEnsureAccountWipesOtherAccount(t *testing.T) {
	s := newTestStore(t)
	if err := s.EnsureAccount("me@example.com"); err != nil {
		t.Fatal(err)
	}
	mustUpsert(t, s, msg("a", 1, "x", "y", "INBOX"))
	s.setMetaUint(metaHistoryID, 42)

	if err := s.EnsureAccount("me@example.com"); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := s.ListByLabel("INBOX", "", 10); len(got) != 1 {
		t.Fatal("same account should keep cache")
	}
	if err := s.EnsureAccount("other@example.com"); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := s.ListByLabel("INBOX", "", 10); len(got) != 0 {
		t.Error("cache not wiped for a different account")
	}
	if _, ok, _ := s.getMetaUint(metaHistoryID); ok {
		t.Error("history id not cleared")
	}
	if acct, _ := s.Account(); acct != "other@example.com" {
		t.Errorf("account = %q", acct)
	}
}

func TestStoreOnDiskPathWithSpaces(t *testing.T) {
	path := filepath.Join(t.TempDir(), "dir with spaces", "mail.db")
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	mustUpsert(t, s, msg("a", 1, "persisted", "y", "INBOX"))
	s.Close()

	s, err = OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if got, _ := s.Search("persisted", 10); len(got) != 1 {
		t.Errorf("reopened store lost data: %v", got)
	}
}
