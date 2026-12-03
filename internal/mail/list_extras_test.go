package mail

import (
	"context"
	"slices"
	"testing"
	"time"
)

func TestSummariesDecodeSnippetsAndFindCodes(t *testing.T) {
	s := newTestStore(t)
	a := msg("a", 1, "Hello", "ann", "INBOX")
	a.Snippet = "Here&#39;s a quick summary &amp; more &lt;3"
	b := msg("b", 2, "Your verification code", "bob", "INBOX")
	b.Snippet = "Your verification code is: 482910. It expires in 10 minutes."
	c := msg("c", 3, "Your verification code", "me", "SENT")
	c.Snippet = b.Snippet
	mustUpsert(t, s, a, b, c)
	got, err := s.Summaries([]string{"a", "b", "c"})
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]MessageSummary{}
	for _, m := range got {
		byID[m.ID] = m
	}
	if m := byID["a"]; m.Snippet != "Here's a quick summary & more <3" || m.Code != "" {
		t.Errorf("a = %q, code %q", m.Snippet, m.Code)
	}
	if byID["b"].Code != "482910" || byID["c"].Code != "" {
		t.Errorf("codes = %q, %q", byID["b"].Code, byID["c"].Code)
	}

	// No code for mail the checks found dangerous.
	if err := s.PutAIResult(alertKind, "b", "danger"); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Summaries([]string{"b"}); got[0].Code != "" {
		t.Errorf("dangerous mail code = %q", got[0].Code)
	}
}

func TestAttachmentFlags(t *testing.T) {
	s := newTestStore(t)
	a := msg("a", 1, "mixed", "ann", "INBOX")
	a.Attachments = true
	mustUpsert(t, s, a, msg("b", 2, "plain", "bob", "INBOX"))
	has := func(id string) bool {
		t.Helper()
		got, err := s.Summaries([]string{id})
		if err != nil || len(got) != 1 {
			t.Fatalf("summaries = %v, %v", got, err)
		}
		return got[0].Attachments
	}
	if !has("a") || has("b") {
		t.Fatal("flags from the metadata")
	}
	// The body knows better, and a later sync doesn't overrule it.
	if err := s.PutBody(MessageDetail{ID: "a"}); err != nil {
		t.Fatal(err)
	}
	if err := s.PutBody(MessageDetail{ID: "b", Attachments: []Attachment{{Filename: "x.pdf"}}}); err != nil {
		t.Fatal(err)
	}
	mustUpsert(t, s, a)
	if has("a") || !has("b") {
		t.Error("flags from the body")
	}

	// Older caches: bodies first, then the newest messages without a flag.
	if _, err := s.db.Exec(`DELETE FROM ai_results`); err != nil {
		t.Fatal(err)
	}
	mustUpsert(t, s, msg("c", 3, "spam", "eve", "SPAM"))
	if _, err := s.db.Exec(`DELETE FROM ai_results WHERE message_id = 'c'`); err != nil {
		t.Fatal(err)
	}
	if err := s.flagFromBodies(); err != nil {
		t.Fatal(err)
	}
	if has("a") || !has("b") {
		t.Error("flags from stored bodies")
	}
	mustUpsert(t, s, msg("d", 4, "new", "dan", "INBOX"))
	if _, err := s.db.Exec(`DELETE FROM ai_results WHERE message_id = 'd'`); err != nil {
		t.Fatal(err)
	}
	if got, err := s.unflagged(10); err != nil || !slices.Equal(got, []string{"d"}) {
		t.Errorf("unflagged = %v, %v", got, err)
	}
}

func TestSnooze(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "one", "INBOX")
	f.add("m2", 2000, "two", "INBOX")
	f.add("m3", 3000, "three", "INBOX")
	m, _ := newTestService(t, f)
	ctx := context.Background()

	if err := m.Snooze(ctx, []string{"m1"}, time.Now().Add(-time.Minute).UnixMilli()); err == nil {
		t.Error("snoozed into the past")
	}
	until := time.Now().Add(time.Hour)
	if err := m.Snooze(ctx, []string{"m1", "m2", "m3"}, until.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if got := view(t, m, "INBOX"); len(got) != 0 {
		t.Errorf("inbox while snoozed = %v", got)
	}
	page, err := m.ListMessages(ViewSnoozed, "", 10, ListOptions{})
	if err != nil || !slices.Equal(ids(page.Messages), []string{"m3", "m2", "m1"}) || page.Messages[0].SnoozedUntil != until.UnixMilli() {
		t.Fatalf("snoozed = %+v, %v", page.Messages, err)
	}
	conv, err := m.ListConversations(ViewSnoozed, "", 10, ListOptions{})
	if err != nil || len(conv.Messages) != 3 {
		t.Fatalf("snoozed conversations = %+v, %v", conv.Messages, err)
	}

	// Unsnoozing one brings it back now; one goes to the trash meanwhile.
	if err := m.MoveToInbox(ctx, []string{"m3"}); err != nil {
		t.Fatal(err)
	}
	if err := m.CancelSnooze([]string{"m3"}); err != nil {
		t.Fatal(err)
	}
	if err := m.Trash(ctx, []string{"m2"}); err != nil {
		t.Fatal(err)
	}
	if err := m.wakeSnoozed(ctx, time.Now()); err != nil {
		t.Fatal(err)
	}
	if got := view(t, m, "INBOX"); !slices.Equal(got, []string{"m3"}) {
		t.Errorf("inbox before it's due = %v", got)
	}

	if err := m.wakeSnoozed(ctx, until); err != nil {
		t.Fatal(err)
	}
	if got := view(t, m, "INBOX"); !slices.Equal(got, []string{"m3", "m1"}) {
		t.Errorf("inbox when due = %v", got)
	}
	if l := f.messages["m1"].LabelIds; !slices.Contains(l, "INBOX") || !slices.Contains(l, "UNREAD") {
		t.Errorf("m1 in Gmail = %v", l)
	}
	if l := f.messages["m2"].LabelIds; slices.Contains(l, "INBOX") {
		t.Errorf("trashed mail came back: %v", l)
	}
	if page, _ := m.ListMessages(ViewSnoozed, "", 10, ListOptions{}); len(page.Messages) != 0 {
		t.Errorf("still snoozed = %v", ids(page.Messages))
	}
}
