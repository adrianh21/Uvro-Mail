package mail

import (
	"context"
	"errors"
	"path/filepath"
	"slices"
	"testing"
)

// twoAccounts is a MailService with two signed-in accounts whose messages
// have the same Gmail IDs, so only the tags tell them apart.
func twoAccounts(t *testing.T) (*MailService, *fakeGmail, *fakeGmail) {
	t.Helper()
	f1, f2 := newFakeGmail(), newFakeGmail()
	f1.add("m1", 1000, "one-a", "INBOX", "UNREAD")
	f1.add("m2", 3000, "two-a", "INBOX")
	f1.add("m3", 5000, "three-a", "INBOX", "UNREAD", "Label_1")
	f2.add("m1", 2000, "one-b", "INBOX", "UNREAD")
	f2.add("m2", 4000, "two-b", "INBOX")
	f2.add("m3", 6000, "three-b", "SENT")
	a1, _ := newTestService(t, f1)
	a2, _ := newTestService(t, f2)
	a1.key, a2.key = "1", "2"
	a2.email = "other@example.com"
	return &MailService{accounts: []*account{a1, a2}}, f1, f2
}

func TestCombinedInboxPages(t *testing.T) {
	s, _, _ := twoAccounts(t)
	for _, conv := range []bool{false, true} {
		var got []string
		cursor := ""
		for range 10 {
			var page InboxPage
			var err error
			if conv {
				page, err = s.ListConversations("INBOX", cursor, 2, ListOptions{})
			} else {
				page, err = s.ListMessages("INBOX", cursor, 2, ListOptions{})
			}
			if err != nil {
				t.Fatal(err)
			}
			for _, m := range page.Messages {
				if m.Account == "" || m.ThreadID[:2] != m.Account+":" {
					t.Errorf("untagged row %+v", m)
				}
				got = append(got, m.ID)
			}
			if cursor = page.NextPageToken; cursor == "" {
				break
			}
		}
		want := []string{"1:m3", "2:m2", "1:m2", "2:m1", "1:m1"}
		if !slices.Equal(got, want) {
			t.Errorf("conversations=%v: inbox = %v, want %v", conv, got, want)
		}
	}

	oldest, err := s.ListMessages("INBOX", "", 10, ListOptions{Sort: SortOldest})
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(oldest.Messages); !slices.Equal(got, []string{"1:m1", "2:m1", "1:m2", "2:m2", "1:m3"}) {
		t.Errorf("oldest first = %v", got)
	}

	one, err := s.ListMessages("2:INBOX", "", 10, ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(one.Messages); !slices.Equal(got, []string{"2:m2", "2:m1"}) {
		t.Errorf("second account's inbox = %v", got)
	}
	label, err := s.ListMessages("1:Label_1", "", 10, ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(label.Messages); !slices.Equal(got, []string{"1:m3"}) || !slices.Contains(label.Messages[0].Labels, "1:Label_1") {
		t.Errorf("label = %+v", label.Messages)
	}
}

func TestActionsGoToTheirAccount(t *testing.T) {
	s, f1, f2 := twoAccounts(t)
	ctx := context.Background()
	if err := s.Archive(ctx, []string{"1:m1", "2:m2"}); err != nil {
		t.Fatal(err)
	}
	if slices.Contains(f1.messages["m1"].LabelIds, "INBOX") || slices.Contains(f2.messages["m2"].LabelIds, "INBOX") {
		t.Error("archived messages are still in the inbox")
	}
	if !slices.Contains(f1.messages["m2"].LabelIds, "INBOX") || !slices.Contains(f2.messages["m1"].LabelIds, "INBOX") {
		t.Error("archived a message of the other account")
	}

	// Labels of one account don't go on the other's messages.
	if err := s.ModifyLabels(ctx, []string{"1:m2", "2:m1"}, []string{"1:Label_1", "STARRED"}, nil); err != nil {
		t.Fatal(err)
	}
	if l := f1.messages["m2"].LabelIds; !slices.Contains(l, "Label_1") || !slices.Contains(l, "STARRED") {
		t.Errorf("first account's message labels = %v", l)
	}
	if l := f2.messages["m1"].LabelIds; slices.Contains(l, "Label_1") || !slices.Contains(l, "STARRED") {
		t.Errorf("second account's message labels = %v", l)
	}

	got, err := s.GetSummaries([]string{"2:m1", "1:m2"})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(ids(got), []string{"2:m1", "1:m2"}) || got[0].Subject != "one-b" {
		t.Errorf("summaries = %+v", got)
	}
	if _, err := s.GetSummaries([]string{"m1"}); err == nil {
		t.Error("an untagged ID was accepted")
	}
	if _, err := s.GetSummaries([]string{"9:m1"}); err == nil {
		t.Error("an ID of no account was accepted")
	}
}

func TestCombinedCountsAndLabels(t *testing.T) {
	s, _, _ := twoAccounts(t)
	counts, err := s.UnreadCounts(false)
	if err != nil {
		t.Fatal(err)
	}
	if counts["INBOX"] != 3 || counts["1:INBOX"] != 2 || counts["2:INBOX"] != 1 || counts["1:Label_1"] != 1 || counts["Label_1"] != 0 {
		t.Errorf("counts = %v", counts)
	}
	labels, err := s.ListLabels()
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, l := range labels {
		names = append(names, l.Account+"|"+l.ID)
	}
	slices.Sort(names)
	want := []string{"1|1:Label_1", "2|2:Label_1", "|INBOX", "|SENT"}
	if !slices.Equal(names, want) {
		t.Errorf("labels = %v, want %v", names, want)
	}
}

func TestDraftMovesToTheAccountItsSentFrom(t *testing.T) {
	s, f1, f2 := twoAccounts(t)
	ctx := context.Background()
	d := Draft{To: "x@example.com", Subject: "Hi", Text: "Hello"}
	id, err := s.SaveDraft(ctx, d)
	if err != nil {
		t.Fatal(err)
	}
	if k, _, _ := splitID(id); k != "1" || len(f1.drafts) != 1 {
		t.Fatalf("saved as %q in %d drafts", id, len(f1.drafts))
	}
	d.DraftID, d.Account, d.ThreadID = id, "2", "1:tm1"
	id2, err := s.SaveDraft(ctx, d)
	if err != nil {
		t.Fatal(err)
	}
	if k, _, _ := splitID(id2); k != "2" || len(f1.drafts) != 0 || len(f2.drafts) != 1 {
		t.Errorf("moved to %q; drafts %d and %d", id2, len(f1.drafts), len(f2.drafts))
	}
	for _, dr := range f2.drafts {
		if dr.Message.ThreadId != "" {
			t.Errorf("draft kept the other account's thread %q", dr.Message.ThreadId)
		}
	}
}

func TestIDTags(t *testing.T) {
	if k, own, ok := splitID("12:abc"); !ok || k != "12" || own != "abc" {
		t.Errorf("split = %q %q %v", k, own, ok)
	}
	if _, _, ok := splitID("INBOX"); ok {
		t.Error("a plain label split")
	}
	if got := tagLabels("2", []string{"INBOX", "Label_3", "CATEGORY_SOCIAL"}); !slices.Equal(got, []string{"INBOX", "2:Label_3", "CATEGORY_SOCIAL"}) {
		t.Errorf("tagged labels = %v", got)
	}
	if got := labelsFor("2", []string{"INBOX", "2:Label_3", "1:Label_3"}); !slices.Equal(got, []string{"INBOX", "Label_3"}) {
		t.Errorf("labels for 2 = %v", got)
	}
	if got := tagID("", "m1"); got != "m1" {
		t.Errorf("an account with no key tagged %q", got)
	}
	if got := freeKey([]*account{{key: "1"}, {key: "3"}}); got != "2" {
		t.Errorf("free key = %q", got)
	}
}

func TestAccountList(t *testing.T) {
	path := filepath.Join(t.TempDir(), accountsFileName)
	old := accountListPath
	accountListPath = func() (string, error) { return path, nil }
	t.Cleanup(func() { accountListPath = old })

	// Before there were several accounts, there's no list: the one account
	// is the first.
	list, err := loadAccountList()
	if !errors.Is(err, errNoAccountList) || len(list) != 1 || list[0].Key != firstAccountKey {
		t.Fatalf("no list = %v, %v", list, err)
	}
	if err := saveAccountList([]AccountInfo{{Key: "1", Email: "a@example.com"}, {Key: "3", Email: "b@example.com"}}); err != nil {
		t.Fatal(err)
	}
	list, err = loadAccountList()
	if err != nil || len(list) != 2 || list[1] != (savedAccount{Key: "3", Email: "b@example.com"}) {
		t.Errorf("list = %v, %v", list, err)
	}
	// Signed out of every account: an empty list, not the first account.
	if err := saveAccountList(nil); err != nil {
		t.Fatal(err)
	}
	if list, err = loadAccountList(); err != nil || len(list) != 0 {
		t.Errorf("empty list = %v, %v", list, err)
	}
}

func TestCombinedSyncStatus(t *testing.T) {
	s, _, _ := twoAccounts(t)
	a1, a2 := s.accounts[0], s.accounts[1]
	a1.syncer.status = SyncStatus{State: "idle", LastSync: 500}
	a2.syncer.status = SyncStatus{State: "error", Error: "offline", LastSync: 300}
	st := s.GetSyncStatus()
	if st.State != "error" || st.Error != "other@example.com: offline" || st.LastSync != 300 {
		t.Errorf("status = %+v", st)
	}
	a1.syncer.status = SyncStatus{State: "syncing", Phase: "initial", Done: 2, Total: 10}
	if st := s.GetSyncStatus(); st.State != "syncing" || st.Total != 10 {
		t.Errorf("status = %+v", st)
	}
}
