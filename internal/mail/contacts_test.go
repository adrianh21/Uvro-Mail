package mail

import (
	"context"
	"slices"
	"testing"

	"google.golang.org/api/gmail/v1"
)

func TestSearchContacts(t *testing.T) {
	s := newTestStore(t)
	put := func(id, name, email string, date int64, labels []string, to ...Contact) {
		mustUpsert(t, s, storedMessage{
			MessageSummary: MessageSummary{ID: id, ThreadID: id, FromName: name, FromEmail: email, Date: date},
			Labels:         labels, Recipients: to,
		})
	}
	put("1", "Sam Rivera", "Sam@example.com", 10, []string{"INBOX"})
	put("2", "Sam Newer", "sam@example.com", 90, []string{"INBOX"})
	put("3", "Samantha", "samantha@corp.test", 99, []string{"INBOX"})
	put("4", "Samples", "no-reply@samples.test", 99, []string{"INBOX"})
	put("5", "Sam Spam", "sam@spam.test", 99, []string{"SPAM"})
	put("6", "Me", "me@example.com", 50, []string{"SENT"}, Contact{Name: "Sam R", Email: "sam@example.com"}, Contact{Email: "ann@corp.test"})
	put("7", "boss@corp.test", "samiam@evil.test", 5, []string{"INBOX"})

	emails := func(q string) []string {
		t.Helper()
		got, err := s.SearchContacts(q, 8)
		if err != nil {
			t.Fatal(err)
		}
		out := []string{}
		for _, c := range got {
			out = append(out, c.Email)
		}
		return out
	}
	for q, want := range map[string][]string{
		"sam":     {"sam@example.com", "samantha@corp.test", "samiam@evil.test"}, // written to first, then newest
		"SAM r":   {"sam@example.com"},
		"corp":    {"ann@corp.test", "samantha@corp.test"},
		"@corp.t": {"ann@corp.test", "samantha@corp.test"},
		"me@":     {}, // you, as a sender
		"amanth":  {}, // word starts only
		"  ":      {},
	} {
		if got := emails(q); !slices.Equal(got, want) {
			t.Errorf("%q = %v, want %v", q, got, want)
		}
	}
	got, _ := s.SearchContacts("sam", 8)
	if got[0].Name != "Sam R" {
		t.Errorf("name = %q, want the one used in sent mail", got[0].Name)
	}
	if got[2].Name != "" {
		t.Errorf("a name posing as an address should be dropped, got %q", got[2].Name)
	}
}

func TestBackfillRecipients(t *testing.T) {
	f := newFakeGmail()
	for _, id := range []string{"s1", "s2", "s3"} {
		f.add(id, 1000, "hello", "SENT")
		f.messages[id].Payload.Headers = append(f.messages[id].Payload.Headers,
			&gmail.MessagePartHeader{Name: "To", Value: `"Lee, Dana" <Dana@Example.com>, bob@example.com`})
	}
	f.add("i1", 2000, "in", "INBOX")
	m, s := newTestService(t, f)
	if got, _ := m.SearchContacts("dana"); len(got) != 1 || got[0] != (Contact{Name: "Lee, Dana", Email: "dana@example.com"}) {
		t.Fatalf("after sync = %+v", got)
	}

	// A cache from before recipients were stored is filled in, once.
	if _, err := s.store.db.Exec(`DELETE FROM message_recipients`); err != nil {
		t.Fatal(err)
	}
	before := f.getCalls.Load()
	for range 2 {
		if err := s.backfillRecipients(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if n := f.getCalls.Load() - before; n != 3 {
		t.Errorf("downloaded %d messages, want 3", n)
	}
	if got, _ := m.SearchContacts("bob"); len(got) != 1 {
		t.Errorf("after backfill = %+v", got)
	}
}
