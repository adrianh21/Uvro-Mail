package mail

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/jhillyerd/enmime/v2"
	"google.golang.org/api/gmail/v1"
)

func findingTitles(r SecurityReport) []string {
	var out []string
	for _, f := range r.Findings {
		out = append(out, f.Severity+": "+f.Title)
	}
	return out
}

func run(check func(*reportBuilder)) SecurityReport {
	var r reportBuilder
	check(&r)
	return r.report()
}

func TestCheckLinks(t *testing.T) {
	cases := []struct {
		name, html string
		want       []string // severity: title
		passed     bool
	}{
		{"ordinary links", `<a href="https://shop.example/orders">www.shop.example/orders</a> <a href="https://shop.example">Track your order</a> <a href="mailto:a@b.c">a@b.c</a>`, nil, true},
		{"subdomain of the shown site", `<a href="https://login.shop.example/x">shop.example</a>`, nil, true},
		{"text shows another site", `<a href="https://evil.example/login">https://www.mybank.com/login</a>`, []string{"warning: Links don't go where they say"}, false},
		{"click tracker in between", `<a href="https://u123.ct.sendgrid.net/ls/click?x">www.shop.example</a>`, nil, true},
		{"userinfo trick", `<a href="https://www.mybank.com@evil.example/">Sign in</a>`, []string{"danger: A link hides where it goes"}, false},
		{"bare IP", `<a href="http://192.0.2.7/verify">Verify</a>`, []string{"warning: Links go to a bare IP address"}, false},
		{"punycode", `<a href="https://xn--pypal-4ve.com/">PayPal</a>`, []string{"warning: Links use look-alike characters"}, false},
		{"shortener is only info", `<a href="https://bit.ly/abc">here</a>`, []string{"info: Shortened links"}, true},
		{"no links", `<p>Hello</p>`, nil, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := run(func(r *reportBuilder) { checkLinks(r, c.html) })
			if got := findingTitles(r); !slices.Equal(got, c.want) {
				t.Errorf("findings = %q, want %q", got, c.want)
			}
			if (len(r.Passed) > 0) != c.passed {
				t.Errorf("passed = %q", r.Passed)
			}
		})
	}
}

func TestCheckAttachments(t *testing.T) {
	r := run(func(r *reportBuilder) {
		checkAttachments(r, []Attachment{
			{Filename: "Invoice.PDF.exe"},
			{Filename: "setup.msi"},
			{Filename: "statement.html"},
			{Filename: "Q3 budget.xlsm"},
			{Filename: "photos.zip"},
			{Filename: "report.pdf"},
		})
	})
	want := []string{
		"danger: Attachment disguised as a document",
		"danger: Attachment is a program",
		"warning: Risky attachment",
		"warning: Risky attachment",
		"info: Compressed attachment",
	}
	if got := findingTitles(r); !slices.Equal(got, want) {
		t.Errorf("findings = %q", got)
	}
	if r.Level != SeverityDanger {
		t.Errorf("level = %s", r.Level)
	}

	ok := run(func(r *reportBuilder) {
		checkAttachments(r, []Attachment{{Filename: "report.pdf"}, {Filename: "photo.jpg"}})
	})
	if ok.Level != "ok" || len(ok.Passed) != 1 || ok.Passed[0] != "2 attachments look like ordinary files" {
		t.Errorf("ordinary files: %+v", ok)
	}
}

func TestCheckSender(t *testing.T) {
	known := map[string]bool{"paypal.com": true, "amazon.com": true, "google.com": true, "ups.com": true}
	cases := []struct {
		name     string
		d        MessageDetail
		wroteTo  bool
		received int
		want     []string
	}{
		{"known correspondent", MessageDetail{FromName: "Ann", FromEmail: "ann@paypal.com"}, true, 3, nil},
		{"name shows another address", MessageDetail{FromName: "service@paypal.com", FromEmail: "x@evil.example"}, false, 2,
			[]string{"danger: Sender's name shows a different address"}},
		{"name is just the address", MessageDetail{FromName: "x@shop.example", FromEmail: "X@shop.example"}, false, 2, nil},
		{"digit for letter", MessageDetail{FromName: "PayPal", FromEmail: "service@paypa1.com"}, false, 2,
			[]string{"danger: Sender's address imitates paypal.com"}},
		{"rn for m", MessageDetail{FromName: "Amazon", FromEmail: "orders@arnazon.com"}, false, 2,
			[]string{"danger: Sender's address imitates amazon.com"}},
		{"one letter off", MessageDetail{FromName: "Google", FromEmail: "no-reply@gooogle.com"}, false, 2,
			[]string{"danger: Sender's address imitates google.com"}},
		{"short names aren't compared", MessageDetail{FromName: "USPS", FromEmail: "track@usps.com"}, false, 2, nil},
		{"subdomain of a known domain", MessageDetail{FromName: "PayPal", FromEmail: "service@mail.paypal.com"}, false, 2, nil},
		{"first time sender", MessageDetail{FromName: "New", FromEmail: "hi@fresh.example"}, false, 0,
			[]string{"info: First message from this sender"}},
		{"reply-to elsewhere", MessageDetail{FromName: "Shop", FromEmail: "news@shop.example", ReplyTo: "Help <help@helpdesk.example>"}, false, 4,
			[]string{"info: Replies go to a different address"}},
		{"reply-to elsewhere from a stranger", MessageDetail{FromName: "CEO", FromEmail: "ceo@company.example", ReplyTo: "ceo.private@freemail.example"}, false, 0,
			[]string{"warning: Replies go to a different address", "info: First message from this sender"}},
		{"reply-to same domain", MessageDetail{FromName: "Shop", FromEmail: "news@shop.example", ReplyTo: "help@support.shop.example"}, false, 4, nil},
		{"punycode sender", MessageDetail{FromName: "Apple", FromEmail: "id@xn--pple-43d.com"}, false, 2,
			[]string{"warning: Sender's address uses look-alike characters"}},
		{"made-up domain ending", MessageDetail{FromName: "Cloud", FromEmail: "alert-142@emkgm.qfp"}, false, 2,
			[]string{"danger: Sender's address can't be real"}},
		{"new domain ending", MessageDetail{FromName: "Shop", FromEmail: "hi@shop.store"}, false, 2, nil},
		{"uses your name", MessageDetail{FromName: "me.myself", FromEmail: "alert@cloud-notice.example"}, false, 2,
			[]string{"warning: Sender uses your name"}},
		{"your name in a longer name", MessageDetail{FromName: "Storage for MeMyself", FromEmail: "alert@cloud-notice.example"}, false, 2,
			[]string{"warning: Sender uses your name"}},
		{"from you", MessageDetail{FromName: "me.myself", FromEmail: "Me.Myself@gmail.com"}, true, 2, nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := run(func(r *reportBuilder) { checkSender(r, c.d, "me.myself@gmail.com", c.wroteTo, c.received, known) })
			if got := findingTitles(r); !slices.Equal(got, c.want) {
				t.Errorf("findings = %q, want %q", got, c.want)
			}
		})
	}
}

func TestCheckAuth(t *testing.T) {
	no := false
	cases := []struct {
		name string
		a    authSummary
		want []string
		pass bool
	}{
		{"all pass", authSummary{Auth: []AuthCheck{{"spf", "pass", "x"}, {"dkim", "pass", "x"}, {"dmarc", "pass", "x"}}}, nil, true},
		{"dmarc fail", authSummary{Auth: []AuthCheck{{"spf", "pass", "x"}, {"dmarc", "fail", "x"}}}, []string{"warning: Sender couldn't be verified"}, false},
		{"spf fail, no signature", authSummary{Auth: []AuthCheck{{"spf", "softfail", "x"}, {"dkim", "none", ""}}}, []string{"warning: Sender couldn't be verified"}, false},
		{"spf fail but signed", authSummary{Auth: []AuthCheck{{"spf", "fail", "x"}, {"dkim", "pass", "x"}}}, nil, false},
		{"one of two signatures fails", authSummary{Auth: []AuthCheck{{"dkim", "fail", "a"}, {"dkim", "pass", "b"}, {"spf", "pass", "x"}}}, nil, true},
		{"broken signature", authSummary{Auth: []AuthCheck{{"dkim", "fail", "a"}, {"spf", "pass", "x"}}}, []string{"info: Invalid signature"}, false},
		{"plain text transit", authSummary{Encrypted: &no}, []string{"info: Not encrypted in transit"}, false},
		{"no results", authSummary{}, nil, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := run(func(r *reportBuilder) { checkAuth(r, c.a, "shop.example") })
			if got := findingTitles(r); !slices.Equal(got, c.want) {
				t.Errorf("findings = %q, want %q", got, c.want)
			}
			if (len(r.Passed) > 0) != c.pass {
				t.Errorf("passed = %q", r.Passed)
			}
		})
	}
}

func TestReportLevel(t *testing.T) {
	r := run(func(r *reportBuilder) {
		r.add("links", SeverityInfo, "a", "")
		r.add("links", SeverityWarning, "b", "")
	})
	if r.Level != SeverityWarning || r.Findings[0].Title != "b" {
		t.Errorf("one warning: %+v", r)
	}
	// Warnings about different things add up to danger.
	r = run(func(r *reportBuilder) {
		r.add("auth", SeverityWarning, "a", "")
		r.add("links", SeverityWarning, "b", "")
	})
	if r.Level != SeverityDanger {
		t.Errorf("two areas: %s", r.Level)
	}
	if r := run(func(*reportBuilder) {}); r.Level != "ok" || r.Findings == nil || r.Passed == nil {
		t.Errorf("empty: %+v", r)
	}
}

func TestCheckSecurity(t *testing.T) {
	f := newFakeGmail()
	// You've written to Ann at paypal.com before.
	f.add("s1", 500, "Hi Ann", "SENT")
	f.messages["s1"].Payload.Headers = append(f.messages["s1"].Payload.Headers,
		&gmail.MessagePartHeader{Name: "To", Value: "Ann <ann@paypal.com>"})
	f.add("m1", 1000, "Your account is locked", "INBOX")
	setRaw(t, f, "m1", enmime.Builder().From("PayPal", "security@paypa1.com").To("", "me@example.com").
		Subject("Your account is locked").
		HTML([]byte(`<p>Sign in at <a href="http://203.0.113.9/login">https://www.paypal.com/signin</a></p>`)).
		AddAttachment([]byte("MZ"), "application/octet-stream", "statement.pdf.exe"))
	f.messages["m1"].Payload.Headers = append(f.messages["m1"].Payload.Headers,
		&gmail.MessagePartHeader{Name: "Authentication-Results", Value: "mx.google.com; spf=fail smtp.mailfrom=paypa1.com; dmarc=fail header.from=paypa1.com"})
	m, _ := newTestService(t, f)
	ctx := context.Background()

	r, err := m.CheckSecurity(ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	if r.Level != SeverityDanger || r.Skipped != "" {
		t.Fatalf("report = %+v", r)
	}
	got := strings.Join(findingTitles(r), "\n")
	for _, want := range []string{
		"danger: Sender's address imitates paypal.com",
		"danger: Attachment disguised as a document",
		"warning: Sender couldn't be verified",
		"warning: Links don't go where they say",
		"warning: Links go to a bare IP address",
		"info: First message from this sender",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in\n%s", want, got)
		}
	}

	// The headers are fetched once, then the result is cached.
	calls := f.getCalls.Load()
	if _, err := m.CheckSecurity(ctx, "m1"); err != nil {
		t.Fatal(err)
	}
	if f.getCalls.Load() != calls {
		t.Errorf("second check asked Gmail again")
	}

	// Your own mail isn't checked.
	r, err = m.CheckSecurity(ctx, "s1")
	if err != nil || r.Skipped == "" || r.Level != "ok" {
		t.Errorf("sent mail: %+v, %v", r, err)
	}
}
