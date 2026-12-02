package mail

import (
	"context"
	"strings"
	"testing"

	"github.com/jhillyerd/enmime/v2"
	"google.golang.org/api/gmail/v1"
)

// phishingService has a look-alike PayPal message (m1) and a sent message
// to the real PayPal (s1).
func phishingService(t *testing.T) *MailService {
	t.Helper()
	f := newFakeGmail()
	f.add("s1", 500, "Hi Ann", "SENT")
	f.messages["s1"].Payload.Headers = append(f.messages["s1"].Payload.Headers,
		&gmail.MessagePartHeader{Name: "To", Value: "Ann <ann@paypal.com>"})
	f.add("m1", 1000, "Your account is locked", "INBOX")
	setRaw(t, f, "m1", enmime.Builder().From("PayPal", "security@paypa1.com").To("", "me@example.com").
		Subject("Your account is locked").
		HTML([]byte(`<p>Your account is locked. Sign in within 24 hours at <a href="https://paypal-secure.example/login">https://www.paypal.com/signin</a></p>`)))
	m, _ := newTestService(t, f)
	return m
}

func TestCheckSecurityAI(t *testing.T) {
	m := phishingService(t)
	answer := AISecurity{
		Verdict: "dangerous",
		Summary: "This is a phishing email pretending to be PayPal.",
		Reasons: []AISecurityReason{
			{Severity: "danger", Text: "Sent from paypa1.com, not paypal.com"},
			{Severity: "bogus", Text: "Threatens to lock the account in 24 hours"},
			{Severity: "info", Text: "  "},
		},
		Advice: "Don't use the link. Sign in from paypal.com directly.",
	}
	fc := withClaude(t, m, func(system, prompt string) (string, string) { return mustJSON(answer), "" })
	ctx := context.Background()

	s, err := m.CheckSecurityAI(ctx, "m1", false)
	if err != nil {
		t.Fatal(err)
	}
	if s.Verdict != "dangerous" || s.Raised || len(s.Reasons) != 2 || s.Reasons[1].Severity != "info" {
		t.Fatalf("result = %+v", s)
	}

	req, _ := fc.last()
	if oc := req["output_config"].(map[string]any); oc["effort"] != "medium" {
		t.Errorf("effort = %v", oc["effort"])
	}
	system, prompt := requestText(req)
	if !strings.Contains(system, "phishing") || !strings.Contains(system, untrustedNote) {
		t.Errorf("system = %q", system)
	}
	for _, want := range []string{
		"<email>", "Sign in within 24 hours",
		"<automatic_checks>", "[danger] Sender's address imitates paypal.com",
		"[warning] Links don't go where they say",
		`"https://www.paypal.com/signin" goes to paypal-secure.example`,
		"<attachments>\n- None.",
	} {
		if !strings.Contains(prompt, want) {
			t.Errorf("prompt lacks %q:\n%s", want, prompt)
		}
	}

	if c, err := m.CachedSecurityAI("m1"); err != nil || c == nil || c.Verdict != "dangerous" {
		t.Errorf("cached lookup: %+v, %v", c, err)
	}
	if c, err := m.CachedSecurityAI("s1"); err != nil || c != nil {
		t.Errorf("never checked: %+v, %v", c, err)
	}
	// Cached until refreshed.
	if again, err := m.CheckSecurityAI(ctx, "m1", false); err != nil || again.Summary != s.Summary || fc.count() != 1 {
		t.Fatalf("cached: %+v, %v, requests = %d", again, err, fc.count())
	}
	if _, err := m.CheckSecurityAI(ctx, "m1", true); err != nil || fc.count() != 2 {
		t.Fatalf("refresh: %v, requests = %d", err, fc.count())
	}
}

func TestCheckSecurityAIKeepsLocalDanger(t *testing.T) {
	m := phishingService(t)
	withClaude(t, m, func(system, prompt string) (string, string) {
		return mustJSON(AISecurity{Verdict: "safe", Summary: "Looks like a normal PayPal notice.", Reasons: []AISecurityReason{}}), ""
	})
	s, err := m.CheckSecurityAI(context.Background(), "m1", false)
	if err != nil {
		t.Fatal(err)
	}
	if s.Verdict != "suspicious" || !s.Raised {
		t.Errorf("result = %+v", s)
	}
}

func TestCheckSecurityAIErrors(t *testing.T) {
	m := phishingService(t)
	ctx := context.Background()
	fc := withClaude(t, m, func(system, prompt string) (string, string) {
		return mustJSON(map[string]any{"verdict": "maybe", "summary": "", "reasons": []any{}, "advice": ""}), ""
	})
	if _, err := m.CheckSecurityAI(ctx, "m1", false); err == nil || !strings.Contains(err.Error(), "unexpected verdict") {
		t.Errorf("bad verdict: %v", err)
	}
	if _, err := m.CheckSecurityAI(ctx, "s1", false); err == nil || fc.count() != 1 {
		t.Errorf("sent mail: %v, requests = %d", err, fc.count())
	}
	fc.mu.Lock()
	fc.reply = func(string, string) (string, string) { return "", "refusal" }
	fc.mu.Unlock()
	if _, err := m.CheckSecurityAI(ctx, "m1", false); err == nil || !strings.Contains(err.Error(), "declined") {
		t.Errorf("refusal: %v", err)
	}
}
