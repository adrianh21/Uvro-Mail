package mail

import (
	"context"
	"encoding/base64"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestParseListUnsubscribe(t *testing.T) {
	for _, c := range []struct {
		header, post string
		want         *Unsubscribe
	}{
		{"", "", nil},
		{"<https://x.example/u?id=1>", "", &Unsubscribe{URL: "https://x.example/u?id=1"}},
		{"<mailto:leave@list.example?subject=unsubscribe>, <https://x.example/u>", "List-Unsubscribe=One-Click",
			&Unsubscribe{OneClick: true, URL: "https://x.example/u", Mailto: "mailto:leave@list.example?subject=unsubscribe"}},
		// One-click needs https.
		{"<http://x.example/u>", "List-Unsubscribe=One-Click", &Unsubscribe{URL: "http://x.example/u"}},
		{"<mailto:leave@list.example>", "", &Unsubscribe{Mailto: "mailto:leave@list.example"}},
		{"https://no-brackets.example, <javascript:alert(1)>", "", nil},
	} {
		got := parseListUnsubscribe(c.header, c.post)
		if (got == nil) != (c.want == nil) || (got != nil && *got != *c.want) {
			t.Errorf("parse(%q, %q) = %+v, want %+v", c.header, c.post, got, c.want)
		}
	}
}

func TestUnsubscribeEmailAndHosts(t *testing.T) {
	d, err := unsubscribeEmail("mailto:leave%2Bme@list.example?subject=Remove%20me&body=please")
	if err != nil || d.To != "leave+me@list.example" || d.Subject != "Remove me" || d.Text != "please" {
		t.Errorf("draft = %+v, %v", d, err)
	}
	if d, _ := unsubscribeEmail("mailto:leave@list.example"); d.Subject != "unsubscribe" || d.Text != "unsubscribe" {
		t.Errorf("defaults = %+v", d)
	}
	if _, err := unsubscribeEmail("mailto:nobody"); err == nil {
		t.Error("accepted an address without @")
	}
	for host, want := range map[string]bool{
		"list.example.com": true, "localhost": false, "127.0.0.1": false, "10.1.2.3": false,
		"192.168.0.10": false, "169.254.1.1": false, "printer.local": false, "intranet": false, "8.8.8.8": true,
	} {
		if publicHost(host) != want {
			t.Errorf("publicHost(%q) = %v", host, !want)
		}
	}
	if err := postOneClick(context.Background(), "https://127.0.0.1/unsub"); err == nil {
		t.Error("posted to this computer")
	}
}

func TestUnsubscribe(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "news", "INBOX")
	f.add("m2", 2000, "web", "INBOX")
	f.add("m3", 3000, "scam", "INBOX")
	m, _ := newTestService(t, f)
	ctx := context.Background()
	for id, u := range map[string]*Unsubscribe{
		"m1": {Mailto: "mailto:leave@list.example?subject=bye"},
		"m2": {URL: "https://list.example/u"},
		"m3": {Mailto: "mailto:leave@scam.example"},
	} {
		if err := m.store.PutBody(MessageDetail{ID: id, Unsubscribe: u, ListChecked: true}); err != nil {
			t.Fatal(err)
		}
	}

	res, err := m.Unsubscribe(ctx, "m1")
	if err != nil || res.Method != "email" || len(f.sent) != 1 {
		t.Fatalf("mailto = %+v, %v, sent %d", res, err, len(f.sent))
	}
	raw, _ := base64.URLEncoding.DecodeString(f.sent[0].Raw)
	if !strings.Contains(string(raw), "leave@list.example") || !strings.Contains(string(raw), "Subject: bye") {
		t.Errorf("unsubscribe email:\n%s", raw)
	}
	if d, _ := m.GetMessage(ctx, "m1"); !d.Unsubscribed {
		t.Error("not marked unsubscribed")
	}

	if res, err := m.Unsubscribe(ctx, "m2"); err != nil || res.Method != "website" || res.URL != "https://list.example/u" {
		t.Errorf("website = %+v, %v", res, err)
	}

	if err := m.store.PutAIResult(alertKind, "m3", SeverityDanger); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Unsubscribe(ctx, "m3"); !errors.Is(err, errUnsubscribeScam) || len(f.sent) != 1 {
		t.Errorf("scam = %v, sent %d", err, len(f.sent))
	}
}

func TestScheduleSend(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)
	ctx := context.Background()
	d := Draft{To: "bob@example.com", Subject: "Later", Text: "hi", HTML: "<p>hi</p>"}

	if _, err := m.ScheduleSend(ctx, d, time.Now().Add(-time.Minute).UnixMilli()); err == nil {
		t.Error("scheduled into the past")
	}
	if _, err := m.ScheduleSend(ctx, Draft{Subject: "x"}, time.Now().Add(time.Hour).UnixMilli()); err == nil {
		t.Error("scheduled without recipients")
	}
	at := time.Now().Add(time.Hour)
	id, err := m.ScheduleSend(ctx, d, at.UnixMilli())
	if err != nil || id == "" || len(f.drafts) != 1 {
		t.Fatalf("schedule = %q, %v, drafts %d", id, err, len(f.drafts))
	}
	// The sync brings the draft in.
	mustUpsert(t, m.store, msg(id, 5000, "Later", "me", "DRAFT"))
	page, err := m.ListMessages(ViewScheduled, "", 10, ListOptions{})
	if err != nil || !slices.Equal(ids(page.Messages), []string{id}) || page.Messages[0].ScheduledAt != at.UnixMilli() {
		t.Fatalf("scheduled view = %+v, %v", page.Messages, err)
	}
	if conv, err := m.ListConversations(ViewScheduled, "", 10, ListOptions{}); err != nil || len(conv.Messages) != 1 {
		t.Fatalf("scheduled conversations = %+v, %v", conv.Messages, err)
	}

	if err := m.sendDue(ctx, time.Now()); err != nil || len(f.sent) != 0 {
		t.Fatalf("sent early: %v, %d", err, len(f.sent))
	}
	if err := m.sendDue(ctx, at); err != nil || len(f.sent) != 1 || len(f.drafts) != 0 {
		t.Fatalf("due: %v, sent %d, drafts %d", err, len(f.sent), len(f.drafts))
	}
	if page, _ := m.ListMessages(ViewScheduled, "", 10, ListOptions{}); len(page.Messages) != 0 {
		t.Errorf("still scheduled: %v", ids(page.Messages))
	}

	// Loading a draft for the edit prompt leaves its schedule in place.
	id, err = m.ScheduleSend(ctx, d, at.UnixMilli())
	if err != nil {
		t.Fatal(err)
	}
	opened, err := m.OpenDraft(ctx, id)
	if err != nil || opened.ScheduledAt != at.UnixMilli() {
		t.Fatalf("open = %+v, %v", opened.ScheduledAt, err)
	}
	if due, err := m.store.dueScheduled(at.UnixMilli()); err != nil || len(due) != 1 {
		t.Fatalf("open changed schedule: %v, %v", due, err)
	}
	if err := m.cancelScheduleForEdit(id, at.Add(time.Minute).UnixMilli()); err == nil {
		t.Fatal("cancelled a schedule different from the one confirmed")
	}
	if err := m.cancelScheduleForEdit(id, at.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := m.cancelScheduleForEdit(id, at.UnixMilli()); err == nil {
		t.Fatal("allowed editing a schedule that no longer exists")
	}
	if err := m.sendDue(ctx, at.Add(time.Hour)); err != nil || len(f.sent) != 1 {
		t.Errorf("sent a cancelled schedule: %v, %d", err, len(f.sent))
	}

	// A draft deleted elsewhere is forgotten.
	id, _ = m.ScheduleSend(ctx, d, at.UnixMilli())
	clear(f.drafts)
	if err := m.sendDue(ctx, at); err != nil {
		t.Fatal(err)
	}
	if due, _ := m.store.dueScheduled(at.Add(time.Hour).UnixMilli()); len(due) != 0 {
		t.Errorf("kept %v", due)
	}
	_ = id
}

func TestMute(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "plans", "INBOX")
	f.add("m2", 2000, "re: plans", "INBOX")
	f.messages["m2"].ThreadId = "tm1"
	f.add("other", 1500, "other", "INBOX")
	m, _ := newTestService(t, f)
	ctx := context.Background()

	if err := m.Mute(ctx, []string{"m1"}); err != nil {
		t.Fatal(err)
	}
	if got := view(t, m, "INBOX"); !slices.Equal(got, []string{"other"}) {
		t.Errorf("inbox = %v", got)
	}
	if got, _ := m.store.Summaries([]string{"m1", "m2", "other"}); !got[0].Muted || !got[1].Muted || got[2].Muted {
		t.Errorf("muted = %v %v %v", got[0].Muted, got[1].Muted, got[2].Muted)
	}

	// A reply arrives: it skips the inbox and isn't announced.
	f.add("m3", 3000, "re: re: plans", "INBOX", "UNREAD")
	f.messages["m3"].ThreadId = "tm1"
	f.add("m4", 3500, "unrelated", "INBOX", "UNREAD")
	s := m.currentSyncer()
	if err := s.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	arrived, _ := m.store.Summaries([]string{"m3", "m4"})
	if kept := m.muteArrivals(ctx, arrived); !slices.Equal(ids(kept), []string{"m4"}) {
		t.Errorf("announced %v", ids(kept))
	}
	if got := view(t, m, "INBOX"); slices.Contains(got, "m3") {
		t.Errorf("muted reply in the inbox: %v", got)
	}
	if l := f.messages["m3"].LabelIds; slices.Contains(l, "INBOX") || !slices.Contains(l, "UNREAD") {
		t.Errorf("m3 in Gmail = %v", l)
	}

	if err := m.Unmute([]string{"m3"}); err != nil {
		t.Fatal(err)
	}
	if got, _ := m.store.Summaries([]string{"m1"}); got[0].Muted {
		t.Error("still muted")
	}
}

func TestNudges(t *testing.T) {
	s := newTestStore(t)
	now := time.Now()
	day := func(n int) int64 { return now.Add(-time.Duration(n) * 24 * time.Hour).UnixMilli() }
	sent := func(id, thread string, date int64, snippet, to string) storedMessage {
		m := msg(id, date, "subject "+id, "me", "SENT")
		m.ThreadID, m.FromEmail, m.Snippet = thread, "me@example.com", snippet
		m.Recipients = []Contact{{Email: to}}
		return m
	}
	from := func(id, thread string, date int64) storedMessage {
		m := msg(id, date, "subject "+id, "bob", "INBOX")
		m.ThreadID = thread
		return m
	}
	mustUpsert(t, s,
		sent("new", "t1", day(5), "Here's the plan", "bob@example.com"), // started, no reply
		from("q0", "t2", day(9)), sent("q", "t2", day(5), "Can you do Monday?", "bob@example.com"), // asked
		from("r0", "t3", day(9)), sent("r", "t3", day(5), "Thanks, sounds good", "bob@example.com"), // nothing asked
		sent("recent", "t4", day(1), "Hello?", "bob@example.com"),
		sent("old", "t5", day(20), "Hello?", "bob@example.com"),
		sent("bot", "t6", day(5), "Hello?", "noreply@shop.example"),
		sent("self", "t7", day(5), "Note to self?", "me@example.com"),
		sent("answered", "t8", day(6), "Hello?", "bob@example.com"), from("a1", "t8", day(4)),
	)
	got, err := s.nudges("me@example.com", now)
	if err != nil || !slices.Equal(ids(got), []string{"q", "new"}) {
		t.Fatalf("nudges = %v, %v", ids(got), err)
	}
	if err := s.PutAIResult(kindNudge, "new", "dismissed"); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.nudges("me@example.com", now); !slices.Equal(ids(got), []string{"q"}) {
		t.Errorf("after dismissing = %v", ids(got))
	}
}

func TestRules(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "receipt", "INBOX", "UNREAD")
	f.add("m2", 2000, "spammed", "SPAM")
	m, _ := newTestService(t, f)
	ctx := context.Background()
	// Spam isn't part of the first sync; say it was opened since.
	spam := msg("m2", 2000, "spammed", "s", "SPAM")
	spam.ThreadID = "tm2"
	mustUpsert(t, m.store, spam)

	if err := m.CreateRule(ctx, Rule{From: "s@example.com"}, false); err == nil {
		t.Error("a rule that does nothing")
	}
	if err := m.CreateRule(ctx, Rule{From: "a b"}, false); err == nil {
		t.Error("a sender with spaces")
	}
	r := Rule{From: "@example.com", LabelIDs: []string{"Label_1", "INBOX"}, Archive: true, MarkRead: true, NeverSpam: true}
	if err := m.CreateRule(ctx, r, true); err != nil {
		t.Fatal(err)
	}
	if len(f.filters) != 1 || f.filters[0].Criteria.From != "@example.com" ||
		!slices.Equal(f.filters[0].Action.AddLabelIds, []string{"Label_1"}) ||
		!slices.Equal(f.filters[0].Action.RemoveLabelIds, []string{"INBOX", "UNREAD", "SPAM"}) {
		t.Fatalf("filter = %+v %+v", f.filters[0].Criteria, f.filters[0].Action)
	}
	// Applied to the mail here: archived, read, labelled, out of spam.
	for _, id := range []string{"m1", "m2"} {
		l := f.messages[id].LabelIds
		if slices.Contains(l, "INBOX") || slices.Contains(l, "UNREAD") || slices.Contains(l, "SPAM") || !slices.Contains(l, "Label_1") {
			t.Errorf("%s = %v", id, l)
		}
	}

	rules, err := m.ListRules(ctx)
	if err != nil || len(rules) != 1 || rules[0].From != "@example.com" || !rules[0].Archive || !rules[0].MarkRead ||
		!rules[0].NeverSpam || !slices.Equal(rules[0].LabelIDs, []string{"Label_1"}) {
		t.Fatalf("rules = %+v, %v", rules, err)
	}
	if err := m.DeleteRule(ctx, rules[0].ID); err != nil || len(f.filters) != 0 {
		t.Errorf("delete = %v, %d left", err, len(f.filters))
	}

	f.noSettings = true
	if err := m.CreateRule(ctx, Rule{From: "x@example.com", Star: true}, false); !errors.Is(err, ErrNeedsRulesAccess) {
		t.Errorf("without the scope = %v", err)
	}
	if _, err := m.ListRules(ctx); !errors.Is(err, ErrNeedsRulesAccess) {
		t.Errorf("list without the scope = %v", err)
	}
}

func TestFromSender(t *testing.T) {
	s := newTestStore(t)
	a := msg("a", 1, "x", "ann", "INBOX")
	b := msg("b", 2, "x", "bob", "SPAM")
	c := msg("c", 3, "x", "cat", "TRASH")
	d := msg("d", 4, "x", "dan", "INBOX")
	d.FromEmail = "dan@other.example"
	e := msg("e", 5, "x", "eve", "INBOX")
	e.FromEmail = "eve@notexample.com"
	mustUpsert(t, s, a, b, c, d, e)
	if got, spam, err := s.fromSender("ANN@example.com"); err != nil || !slices.Equal(got, []string{"a"}) || len(spam) != 0 {
		t.Errorf("address = %v %v %v", got, spam, err)
	}
	got, spam, err := s.fromSender("@example.com")
	slices.Sort(got)
	if err != nil || !slices.Equal(got, []string{"a"}) || !slices.Equal(spam, []string{"b"}) {
		t.Errorf("domain = %v %v %v", got, spam, err)
	}
	if got, _, _ := s.fromSender("other.example"); !slices.Equal(got, []string{"d"}) {
		t.Errorf("bare domain = %v", got)
	}
}
