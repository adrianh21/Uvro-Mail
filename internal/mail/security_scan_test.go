package mail

import (
	"context"
	"slices"
	"testing"

	"github.com/jhillyerd/enmime/v2"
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
	m.SetAutoSecurityAI(true, false)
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
	m.SetAutoSecurityAI(true, false)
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

func TestScanNewSendersWithAI(t *testing.T) {
	f := newFakeGmail()
	f.add("n1", 1000, "Lunch?", "INBOX")
	setRaw(t, f, "n1", enmime.Builder().From("Bo", "bo@cafe.example").To("", "me@example.com").
		Subject("Lunch?").Text([]byte("Want to grab lunch on Friday?")))
	m, _ := newTestService(t, f)
	fc := withClaude(t, m, func(system, prompt string) (string, string) {
		return mustJSON(AISecurity{Verdict: "safe", Summary: "Looks fine.", Reasons: []AISecurityReason{}}), ""
	})
	ctx := context.Background()
	msgs, _ := m.store.Summaries([]string{"n1"})

	// Nothing suspicious, so only reviewed when new senders are included.
	m.SetAutoSecurityAI(true, false)
	m.scanNewMail(ctx, msgs)
	if fc.count() != 0 {
		t.Fatalf("requests without new senders = %d", fc.count())
	}
	m.SetAutoSecurityAI(false, true) // needs automatic checks on
	m.scanNewMail(ctx, msgs)
	if fc.count() != 0 {
		t.Fatalf("requests with checks off = %d", fc.count())
	}
	m.SetAutoSecurityAI(true, true)
	m.scanNewMail(ctx, msgs)
	m.scanNewMail(ctx, msgs)
	if fc.count() != 1 {
		t.Fatalf("requests with new senders = %d", fc.count())
	}
}

func TestCheckPressure(t *testing.T) {
	cases := []struct {
		name      string
		d         MessageDetail
		firstTime bool
		want      []string
	}{
		{"account threat", MessageDetail{Subject: "URGENT: ACCOUNT SUSPENDED YOUR ACCOUNT IS DISABLED"}, true,
			[]string{"warning: Pressures you to act"}},
		{"deletion threat in the body", MessageDetail{Subject: "Notice", Text: "All photos will be permanently deleted tonight."}, true,
			[]string{"warning: Pressures you to act"}},
		{"storage scare in HTML", MessageDetail{Subject: "Hi", HTML: "<p>Your storage is running out</p>"}, true,
			[]string{"warning: Pressures you to act"}},
		{"known sender", MessageDetail{Subject: "Unusual sign-in activity"}, false, nil},
		{"ordinary mail", MessageDetail{Subject: "Lunch?", Text: "Want to grab lunch on Friday?"}, true, nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := run(func(r *reportBuilder) { checkPressure(r, c.d, c.firstTime) })
			if got := findingTitles(r); !slices.Equal(got, c.want) {
				t.Errorf("findings = %q, want %q", got, c.want)
			}
		})
	}
}
