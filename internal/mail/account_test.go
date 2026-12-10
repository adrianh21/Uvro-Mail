package mail

import (
	"context"
	"testing"

	"google.golang.org/api/gmail/v1"
)

func TestAccountName(t *testing.T) {
	f := newFakeGmail()
	f.sendAs = []*gmail.SendAs{
		{SendAsEmail: "alias@example.com", DisplayName: "Alias"},
		{SendAsEmail: "me@example.com", DisplayName: " Pat Doe ", IsPrimary: true},
	}
	m, _ := newTestService(t, f)
	ctx := context.Background()

	name, err := m.accountName(ctx)
	if err != nil || name != "Pat Doe" {
		t.Fatalf("name = %q, %v", name, err)
	}
	// Cached: answered without Gmail until the next refresh.
	f.sendAs[1].DisplayName = "Patricia Doe"
	if name, _ := m.accountName(ctx); name != "Pat Doe" {
		t.Errorf("cached name = %q", name)
	}
	m.refreshAccountName(ctx)
	if name, _ := m.accountName(ctx); name != "Patricia Doe" {
		t.Errorf("refreshed name = %q", name)
	}

	// No display name in Gmail: the name on mail you sent.
	f.sendAs = []*gmail.SendAs{{SendAsEmail: "me@example.com", IsPrimary: true}}
	m.refreshAccountName(ctx)
	if name, _ := m.accountName(ctx); name != "" {
		t.Errorf("name with nothing known = %q", name)
	}
	old := msg("s1", 1000, "old", "x", "SENT")
	old.FromName, old.FromEmail = "Pat Old", "Me@Example.com"
	bare := msg("s2", 3000, "bare", "x", "SENT")
	bare.FromName, bare.FromEmail = "me@example.com", "me@example.com"
	newer := msg("s3", 2000, "newer", "x", "SENT")
	newer.FromName, newer.FromEmail = "Pat Doe", "me@example.com"
	other := msg("r1", 4000, "received", "Someone Else", "INBOX")
	mustUpsert(t, m.store, old, bare, newer, other)
	m.refreshAccountName(ctx)
	if name, _ := m.accountName(ctx); name != "Pat Doe" {
		t.Errorf("name from sent mail = %q", name)
	}
}
