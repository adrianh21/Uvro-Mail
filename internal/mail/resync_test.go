package mail

import (
	"slices"
	"testing"
)

// A history id that has expired makes the syncer rebuild the cache. What only
// exists on this computer must survive that: which account the cache belongs
// to, scheduled sends, and the snooze/mute/follow-up marks on messages.
func TestStoreResyncKeepsAccountSchedulesAndMarks(t *testing.T) {
	s := newTestStore(t)
	if err := s.EnsureAccount("me@example.com"); err != nil {
		t.Fatal(err)
	}
	mustUpsert(t, s, msg("a", 1, "one", "bob", "INBOX"), msg("b", 2, "two", "ann", "INBOX"))
	if err := s.setMeta(metaSendAt+"b", "12345 draft-1"); err != nil {
		t.Fatal(err)
	}
	if err := s.setMeta(metaHistoryID, "77"); err != nil {
		t.Fatal(err)
	}
	for kind, id := range map[string]string{kindSnooze: "a", kindMute: "b", kindNudge: "a"} {
		if err := s.PutAIResult(kind, id, "1"); err != nil {
			t.Fatal(err)
		}
	}

	if err := s.ResetForResync(); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Account(); got != "me@example.com" {
		t.Errorf("account after resync = %q, want me@example.com", got)
	}
	if v, ok, _ := s.getMeta(metaSendAt + "b"); !ok || v != "12345 draft-1" {
		t.Errorf("scheduled send after resync = %q, %v", v, ok)
	}
	if _, ok, _ := s.getMeta(metaHistoryID); ok {
		t.Error("history id survived a resync")
	}
	if got, _, _ := s.ListByLabel("INBOX", "", 10); len(got) != 0 {
		t.Errorf("mail after resync = %v, want none", ids(got))
	}

	// Once the messages are downloaded again, the marks come back.
	mustUpsert(t, s, msg("a", 1, "one", "bob", "INBOX"), msg("b", 2, "two", "ann", "INBOX"))
	restored, err := s.RestoreFlags()
	if err != nil || !restored {
		t.Fatalf("RestoreFlags = %v, %v", restored, err)
	}
	for kind, id := range map[string]string{kindSnooze: "a", kindMute: "b", kindNudge: "a"} {
		if got, _ := s.GetAIResults(kind, []string{id}); got[id] != "1" {
			t.Errorf("%s mark after restore = %v", kind, got)
		}
	}
	if _, ok, _ := s.getMeta(metaSendAt + "b"); !ok {
		t.Error("scheduled send lost by RestoreFlags")
	}
}

// Signing out, or a cache that belongs to another account, still wipes
// everything.
func TestStoreResetWipesLocalState(t *testing.T) {
	s := newTestStore(t)
	if err := s.EnsureAccount("me@example.com"); err != nil {
		t.Fatal(err)
	}
	mustUpsert(t, s, msg("a", 1, "one", "bob", "INBOX"))
	if err := s.setMeta(metaSendAt+"a", "12345 draft-1"); err != nil {
		t.Fatal(err)
	}
	if err := s.PutAIResult(kindSnooze, "a", "1"); err != nil {
		t.Fatal(err)
	}
	if err := s.Reset(); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Account(); got != "" {
		t.Errorf("account after reset = %q", got)
	}
	if _, ok, _ := s.getMeta(metaSendAt + "a"); ok {
		t.Error("scheduled send survived a reset")
	}
	if got, _ := s.GetAIResults(kindSnooze, []string{"a"}); len(got) != 0 {
		t.Errorf("snooze survived a reset: %v", got)
	}
}

// A cursor made in one order says nothing about where a page starts in
// another, so the list begins at the top instead of skipping or repeating rows.
func TestListRejectsCursorFromAnotherSort(t *testing.T) {
	s := newTestStore(t)
	mustUpsert(t, s,
		msg("a", 100, "one", "bob", "INBOX"),
		msg("b", 300, "two", "ann", "INBOX"),
		msg("c", 200, "three", "carl", "INBOX"),
	)
	newest := ListOptions{Sort: SortNewest}
	_, cursor, err := s.listByLabel("INBOX", "", 1, newest, "1")
	if err != nil || cursor == "" {
		t.Fatalf("first page = %q, %v", cursor, err)
	}
	// The same cursor read as "oldest first" would skip rows; it restarts.
	got, _, err := s.listByLabel("INBOX", cursor, 10, ListOptions{Sort: SortOldest}, "1")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"a", "c", "b"}; !slices.Equal(ids(got), want) {
		t.Errorf("oldest with a newest cursor = %v, want %v", ids(got), want)
	}
	// In its own order it still pages from where it left off.
	got, _, err = s.listByLabel("INBOX", cursor, 10, newest, "1")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"c", "a"}; !slices.Equal(ids(got), want) {
		t.Errorf("newest with its own cursor = %v, want %v", ids(got), want)
	}
}
