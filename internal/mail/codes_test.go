package mail

import (
	"context"
	"strings"
	"testing"

	"github.com/jhillyerd/enmime/v2"
)

func TestFindCode(t *testing.T) {
	cases := []struct {
		name, subject, text, want string
	}{
		// Real-world shapes.
		{"code after colon", "Your verification code", "Hi,\n\nYour verification code is: 482910\n\nIt expires in 10 minutes.", "482910"},
		{"code on its own line", "Verify your email", "Here is your verification code\n\n739204\n\nIf you didn't ask for this, ignore this email.", "739204"},
		{"code before the words", "G-123456 is your Google verification code", "", "G-123456"},
		{"seven digits", "Microsoft account security code", "Please use the following security code for the Microsoft account ab***@example.com.\n\nSecurity code: 4815162\n\nThanks,\nThe Microsoft account team", "4815162"},
		{"one-time password", "Your one-time password", "Your one-time password: 0042 \nDo not share it.", "0042"},
		{"split digits", "Sign in to Example", "Your login code is 123 456. It's valid for 5 minutes.", "123456"},
		{"letters and digits", "Confirm your account", "Enter this code to confirm: X7K9P2Q", "X7K9P2Q"},
		{"code without space", "Code", "Code:556677", "556677"},
		{"other language", "Tu código", "Tu código de verificación es 908172.", "908172"},
		{"subject only", "Your Example code is 314159", "Open the app to continue.", "314159"},
		{"expiry minutes ignored", "Security code", "Code: 271828\nThis code expires in 15 minutes at 10:30.", "271828"},

		// Not one-time codes.
		{"promo code", "Big sale", "Use code SAVE2024 at checkout for 20% off.", ""},
		{"promo word before code", "Thanks", "Your promo code 778899 is waiting.", ""},
		{"order number", "Your order", "Thanks for your order #123456. Your tracking code will follow.", ""},
		{"postal code", "Delivery", "Postal code 90210 is outside the delivery area.", ""},
		{"year", "Your 2025 code of conduct", "Please read the 2025 code of conduct.", ""},
		{"price", "Code", "Your code costs $1999.", ""},
		{"phone number", "Call us for a code", "Call 555-123-4567 to get your code.", ""},
		{"url", "Verify", "Verify here: https://example.com/verify/123456", ""},
		{"no code word", "Receipt", "Receipt 556677 for 3 items.", ""},
		{"two codes", "Your codes", "Backup codes: 111111 222222", ""},
		{"capital words only", "VERIFICATION CODE", "PLEASE VERIFY NOW", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := findCode(MessageDetail{Subject: c.subject, Text: c.text, Labels: []string{"INBOX"}})
			if got != c.want {
				t.Errorf("findCode = %q, want %q", got, c.want)
			}
		})
	}
}

func TestFindCodeHTMLAndLabels(t *testing.T) {
	d := MessageDetail{
		Subject: "Sign in",
		HTML:    `<table><tr><td>Your sign-in code</td></tr><tr><td style="font-size:32px"><b>618&nbsp;034</b></td></tr></table>`,
		Labels:  []string{"INBOX"},
	}
	if got := findCode(d); got != "618034" {
		t.Errorf("html = %q", got)
	}
	d.Labels = []string{"SENT"}
	if got := findCode(d); got != "" {
		t.Errorf("sent mail = %q", got)
	}
}

func TestNotificationOffersCode(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "Your verification code", "INBOX")
	setRaw(t, f, "m1", enmime.Builder().From("Example", "no-reply@example.com").To("", "me@example.com").
		Subject("Your verification code").Text([]byte("Your verification code is: 482910")))
	f.add("m2", 2000, "Hello", "INBOX")
	setRaw(t, f, "m2", enmime.Builder().From("Ann", "ann@example.com").To("", "me@example.com").
		Subject("Hello").Text([]byte("See you at 10.")))
	// A phishing message with a code gets a plain notification.
	f.add("m3", 3000, "Your account is locked", "INBOX")
	setRaw(t, f, "m3", enmime.Builder().From("PayPal", "security@paypa1.com").To("", "me@example.com").
		Subject("Your account is locked").Text([]byte("Your verification code is 556677")).
		AddAttachment([]byte("MZ"), "application/octet-stream", "statement.pdf.exe"))
	m, _ := newTestService(t, f)
	if d, err := m.GetMessage(context.Background(), "m3"); err != nil || d.Code != "556677" {
		t.Fatalf("phishing code = %q, %v", d.Code, err)
	}
	n := &fakeNotifier{}
	m.notifier = n

	for _, id := range []string{"m1", "m2", "m3"} {
		if err := m.ShowNotification("Sender", "Subject", id); err != nil {
			t.Fatal(err)
		}
	}
	if got := n.got[0]; got.CategoryID != codeCategory || got.Data["code"] != "482910" ||
		!strings.HasPrefix(got.Body, "Code 482910 · Subject") || got.Data["messageId"] != "m1" {
		t.Errorf("code notification = %+v", got)
	}
	for i, got := range n.got[1:] {
		if got.CategoryID != "" || got.Data["code"] != nil || got.Body != "Subject" {
			t.Errorf("notification %d = %+v", i+2, got)
		}
	}
}
