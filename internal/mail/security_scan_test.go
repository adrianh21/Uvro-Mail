package mail

import (
	"context"
	"testing"

	"github.com/zalando/go-keyring"
)

func alertOf(t *testing.T, m *MailService, id string) string {
	t.Helper()
	got, err := m.store.Summaries([]string{id})
	if err != nil || len(got) != 1 {
		t.Fatalf("summary of %s: %v, %v", id, got, err)
	}
	return got[0].Security
}

func TestScanNewMail(t *testing.T) {
	m := phishingService(t)
	verdict := "suspicious"
	fc := withClaude(t, m, func(system, prompt string) (string, string) {
		return mustJSON(AISecurity{Verdict: verdict, Summary: "Be careful.", Reasons: []AISecurityReason{}}), ""
	})
	ctx := context.Background()
	msgs, err := m.store.Summaries([]string{"m1"})
	if err != nil {
		t.Fatal(err)
	}
	if alertOf(t, m, "m1") != "" {
		t.Fatal("flagged before any check")
	}

	// Automatic AI checks are off by default: only the local checks run.
	m.scanNewMail(ctx, msgs)
	if got := alertOf(t, m, "m1"); got != SeverityDanger || fc.count() != 0 {
		t.Fatalf("local scan: alert = %q, requests = %d", got, fc.count())
	}

	// With them on, Claude's verdict replaces the local level.
	m.SetAutoSecurityAI(true)
	m.scanNewMail(ctx, msgs)
	if got := alertOf(t, m, "m1"); got != SeverityWarning || fc.count() != 1 {
		t.Fatalf("AI scan: alert = %q, requests = %d", got, fc.count())
	}
	// Later local checks (opening the message) don't undo it, and Claude
	// isn't asked twice.
	if _, err := m.CheckSecurity(ctx, "m1"); err != nil {
		t.Fatal(err)
	}
	m.scanNewMail(ctx, msgs)
	if got := alertOf(t, m, "m1"); got != SeverityWarning || fc.count() != 1 {
		t.Fatalf("rescan: alert = %q, requests = %d", got, fc.count())
	}
	// A fresh "safe" verdict clears the flag... except local danger keeps
	// it at least suspicious.
	verdict = "safe"
	if _, err := m.CheckSecurityAI(ctx, "m1", true); err != nil {
		t.Fatal(err)
	}
	if got := alertOf(t, m, "m1"); got != SeverityWarning {
		t.Fatalf("raised verdict: alert = %q", got)
	}
}

func TestScanNewMailWithoutAIKey(t *testing.T) {
	keyring.MockInit()
	m := phishingService(t)
	m.SetAutoSecurityAI(true)
	msgs, _ := m.store.Summaries([]string{"m1", "s1"})
	m.scanNewMail(context.Background(), msgs)
	if got := alertOf(t, m, "m1"); got != SeverityDanger {
		t.Errorf("m1 alert = %q", got)
	}
	if got := alertOf(t, m, "s1"); got != "" {
		t.Errorf("sent mail alert = %q", got)
	}
}

func TestThreadAlertIsTheWorst(t *testing.T) {
	c := buildThread([]MessageSummary{
		{ID: "a", Security: SeverityWarning},
		{ID: "b", Security: SeverityDanger},
		{ID: "c"},
	}, "")
	if c.security != SeverityDanger {
		t.Errorf("security = %q", c.security)
	}
	if c := buildThread([]MessageSummary{{ID: "a"}, {ID: "b", Security: SeverityWarning}, {ID: "c"}}, ""); c.security != SeverityWarning {
		t.Errorf("security = %q", c.security)
	}
}
