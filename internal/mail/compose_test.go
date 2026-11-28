package mail

import (
	"bytes"
	"context"
	"strings"
	"testing"

	"github.com/jhillyerd/enmime/v2"
	"google.golang.org/api/gmail/v1"
)

func TestSendReplySetsThreadingHeaders(t *testing.T) {
	f := newFakeGmail()
	f.add("orig", 1000, "Lunch?", "INBOX")
	f.messages["orig"].Payload.Headers = append(f.messages["orig"].Payload.Headers,
		&gmail.MessagePartHeader{Name: "Message-Id", Value: "<abc@mail.example.com>"},
		&gmail.MessagePartHeader{Name: "References", Value: "<root@mail.example.com>"},
	)
	m, _ := newTestService(t, f)

	err := m.Send(context.Background(), Draft{
		To:        "Bob <bob@example.com>; carol@example.com",
		Bcc:       "secret@example.com",
		Subject:   "Re: Lunch? 🍜",
		Body:      "Sounds good.\n\n> earlier text",
		InReplyTo: "orig",
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(f.sent) != 1 {
		t.Fatalf("sent %d messages", len(f.sent))
	}
	sent := f.sent[0]
	if sent.ThreadId != "torig" {
		t.Errorf("threadId = %q", sent.ThreadId)
	}
	raw, err := decodeBase64URL(sent.Raw)
	if err != nil {
		t.Fatal(err)
	}
	env, err := enmime.ReadEnvelope(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	checks := map[string]string{
		"From":        "<me@example.com>",
		"To":          `"Bob" <bob@example.com>, <carol@example.com>`,
		"Bcc":         "<secret@example.com>",
		"Subject":     "Re: Lunch? 🍜",
		"In-Reply-To": "<abc@mail.example.com>",
		"References":  "<root@mail.example.com> <abc@mail.example.com>",
	}
	for h, want := range checks {
		if got := env.GetHeader(h); got != want {
			t.Errorf("%s = %q, want %q", h, got, want)
		}
	}
	if !strings.Contains(env.Text, "Sounds good.") || !strings.Contains(env.Text, "> earlier text") {
		t.Errorf("body = %q", env.Text)
	}
}

func TestSendValidatesRecipients(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)
	for _, d := range []Draft{
		{Subject: "no recipients", Body: "x"},
		{To: "not an address", Body: "x"},
	} {
		if err := m.Send(context.Background(), d); err == nil {
			t.Errorf("Send(%+v) should fail", d)
		}
	}
	if len(f.sent) != 0 {
		t.Error("invalid drafts were sent")
	}
}

func TestReplyRecipients(t *testing.T) {
	orig := MessageDetail{
		FromName: "Ann", FromEmail: "ann@example.com",
		To: "Me <ME@example.com>, Bob <bob@example.com>",
		Cc: "carol@example.com, ann@example.com",
	}
	to, cc := replyRecipients(orig, "me@example.com", false)
	if to != "Ann <ann@example.com>" || cc != "" {
		t.Errorf("reply: to=%q cc=%q", to, cc)
	}
	to, cc = replyRecipients(orig, "me@example.com", true)
	if to != "Ann <ann@example.com>" || cc != "Bob <bob@example.com>, carol@example.com" {
		t.Errorf("reply-all: to=%q cc=%q", to, cc)
	}

	withReplyTo := orig
	withReplyTo.ReplyTo = "List <list@example.com>"
	if to, _ := replyRecipients(withReplyTo, "me@example.com", false); to != "List <list@example.com>" {
		t.Errorf("Reply-To ignored: %q", to)
	}

	mine := MessageDetail{FromEmail: "me@example.com", To: "Bob <bob@example.com>"}
	if to, _ := replyRecipients(mine, "me@example.com", false); to != "Bob <bob@example.com>" {
		t.Errorf("reply to own message: %q", to)
	}
}

func TestPrefixSubjectAndQuote(t *testing.T) {
	cases := map[[2]string]string{
		{"Re:", "Hello"}:      "Re: Hello",
		{"Re:", "RE: Hello"}:  "RE: Hello",
		{"Re:", "Fwd: Hello"}: "Re: Fwd: Hello",
		{"Fwd:", "Hello"}:     "Fwd: Hello",
		{"Fwd:", "FW: Hello"}: "FW: Hello",
		{"Fwd:", "Re: Hello"}: "Fwd: Re: Hello",
		{"Re:", "   "}:        "Re:",
	}
	for in, want := range cases {
		if got := prefixSubject(in[0], in[1]); got != want {
			t.Errorf("prefixSubject(%q, %q) = %q, want %q", in[0], in[1], got, want)
		}
	}
	if got := quote("a\r\n> b\n\n"); got != "> a\n>> b" {
		t.Errorf("quote = %q", got)
	}
	long := strings.Repeat("é", maxQuoteBytes) // 2 bytes each
	if q := truncate(long, maxQuoteBytes+1); !strings.HasSuffix(q, "[…]") || !strings.HasPrefix(q, "é") {
		t.Error("truncate broke UTF-8 or missed the marker")
	}
}

func TestReplyAndForwardDrafts(t *testing.T) {
	f := newFakeGmail()
	f.add("orig", 1000, "Plans", "INBOX")
	m, _ := newTestService(t, f)
	// Seed the body cache so no raw download is needed.
	m.store.PutBody(MessageDetail{ID: "orig", Subject: "Plans", FromName: "Sender", FromEmail: "s@example.com",
		To: "me@example.com", Date: 1000, HTML: "<p>See you at 5</p>", Text: "See you at 5"})

	d, err := m.ReplyDraft(context.Background(), "orig", false)
	if err != nil {
		t.Fatal(err)
	}
	if d.To != "Sender <s@example.com>" || d.Subject != "Re: Plans" || d.InReplyTo != "orig" ||
		!strings.Contains(d.Body, "Sender <s@example.com> wrote:\n> See you at 5") {
		t.Errorf("reply draft = %+v", d)
	}

	fw, err := m.ForwardDraft(context.Background(), "orig")
	if err != nil {
		t.Fatal(err)
	}
	if fw.To != "" || fw.InReplyTo != "" || fw.Subject != "Fwd: Plans" ||
		!strings.Contains(fw.Body, "Forwarded message") || !strings.Contains(fw.Body, "See you at 5") {
		t.Errorf("forward draft = %+v", fw)
	}
}
