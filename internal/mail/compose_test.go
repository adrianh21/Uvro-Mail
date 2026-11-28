package mail

import (
	"bytes"
	"context"
	"encoding/base64"
	"strings"
	"testing"

	"github.com/jhillyerd/enmime/v2"
	"google.golang.org/api/gmail/v1"
)

func parseSent(t *testing.T, m *gmail.Message) *enmime.Envelope {
	t.Helper()
	raw, err := decodeBase64URL(m.Raw)
	if err != nil {
		t.Fatal(err)
	}
	env, err := enmime.ReadEnvelope(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	return env
}

func b64(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

func TestSendRichReplyWithAttachment(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)

	err := m.Send(context.Background(), Draft{
		To:          "Bob <bob@example.com>; carol@example.com",
		Bcc:         "secret@example.com",
		Subject:     "Re: Lunch? 🍜",
		HTML:        "<p>Sounds <strong>good</strong>.</p><blockquote><p>earlier</p></blockquote>",
		Text:        "Sounds good.\n\n> earlier",
		Attachments: []DraftAttachment{{Filename: "menu.pdf", ContentType: "application/pdf", Data: b64("%PDF-1.4 menu")}},
		ThreadID:    "t-orig",
		InReplyTo:   "<abc@mail.example.com>",
		References:  "<root@mail.example.com> <abc@mail.example.com>",
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(f.sent) != 1 {
		t.Fatalf("sent %d messages", len(f.sent))
	}
	if f.sent[0].ThreadId != "t-orig" {
		t.Errorf("threadId = %q", f.sent[0].ThreadId)
	}
	env := parseSent(t, f.sent[0])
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
	if !strings.Contains(env.HTML, "<strong>good</strong>") || !strings.Contains(env.Text, "Sounds good.") {
		t.Errorf("bodies: html=%q text=%q", env.HTML, env.Text)
	}
	if len(env.Attachments) != 1 || env.Attachments[0].FileName != "menu.pdf" || string(env.Attachments[0].Content) != "%PDF-1.4 menu" {
		t.Errorf("attachments = %+v", env.Attachments)
	}
}

func TestSendValidates(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)
	huge := base64.StdEncoding.EncodeToString(make([]byte, maxAttachmentBytes+1))
	for name, d := range map[string]Draft{
		"no recipients": {Subject: "x", Text: "x"},
		"bad address":   {To: "not an address", Text: "x"},
		"too large":     {To: "a@example.com", Attachments: []DraftAttachment{{Filename: "big.bin", Data: huge}}},
		"corrupt data":  {To: "a@example.com", Attachments: []DraftAttachment{{Filename: "x", Data: "%%%"}}},
	} {
		if err := m.Send(context.Background(), d); err == nil {
			t.Errorf("%s: Send should fail", name)
		}
	}
	if len(f.sent) != 0 {
		t.Error("invalid drafts were sent")
	}
}

func TestDraftLifecycle(t *testing.T) {
	f := newFakeGmail()
	m, _ := newTestService(t, f)
	ctx := context.Background()

	// An incomplete draft (no recipients) can be saved.
	id, err := m.SaveDraft(ctx, Draft{Subject: "Plans", HTML: "<p>Hi</p>", Text: "Hi"})
	if err != nil {
		t.Fatal(err)
	}
	env := parseSent(t, f.drafts[id].Message)
	if env.GetHeader("To") != "" {
		t.Errorf("placeholder recipient leaked into draft: %q", env.GetHeader("To"))
	}

	// Updating keeps the same draft id.
	full := Draft{
		DraftID: id, To: "bob@example.com", Bcc: "b2@example.com", Subject: "Plans",
		HTML: "<p>Hi <em>Bob</em></p>", Text: "Hi Bob", ThreadID: "t1",
		InReplyTo: "<x@y>", References: "<x@y>",
		Attachments: []DraftAttachment{{Filename: "a.txt", ContentType: "text/plain", Data: b64("hello")}},
	}
	id2, err := m.SaveDraft(ctx, full)
	if err != nil || id2 != id {
		t.Fatalf("update: id=%q err=%v", id2, err)
	}

	// Reopening restores everything the user typed.
	got, err := m.OpenDraft(ctx, f.drafts[id].Message.Id)
	if err != nil {
		t.Fatal(err)
	}
	if got.DraftID != id || got.To != "<bob@example.com>" || got.Bcc != "<b2@example.com>" || got.Subject != "Plans" ||
		!strings.Contains(got.HTML, "<em>Bob</em>") || got.InReplyTo != "<x@y>" || got.References != "<x@y>" {
		t.Errorf("reopened draft = %+v", got)
	}
	if len(got.Attachments) != 1 || got.Attachments[0].Filename != "a.txt" || got.Attachments[0].Data != b64("hello") {
		t.Errorf("reopened attachments = %+v", got.Attachments)
	}

	// Sending a saved draft sends it and removes the draft.
	got.HTML = "<p>Final</p>"
	if err := m.Send(ctx, got); err != nil {
		t.Fatal(err)
	}
	if len(f.drafts) != 0 || len(f.sent) != 1 || !strings.Contains(parseSent(t, f.sent[0]).HTML, "Final") {
		t.Errorf("drafts=%d sent=%d", len(f.drafts), len(f.sent))
	}

	// A draft deleted elsewhere is re-created on the next save.
	newID, err := m.SaveDraft(ctx, Draft{DraftID: "gone", Text: "x"})
	if err != nil || newID == "gone" || f.drafts[newID] == nil {
		t.Errorf("recreate: id=%q err=%v", newID, err)
	}
	if err := m.DiscardDraft(ctx, newID); err != nil || len(f.drafts) != 0 {
		t.Errorf("discard: err=%v drafts=%d", err, len(f.drafts))
	}
	if _, err := m.OpenDraft(ctx, "missing"); err == nil {
		t.Error("opening a missing draft should fail")
	}

	// Bulk discard by message id (as selected in the Drafts view).
	a, _ := m.SaveDraft(ctx, Draft{Text: "a"})
	b, _ := m.SaveDraft(ctx, Draft{Text: "b"})
	keep, _ := m.SaveDraft(ctx, Draft{Text: "keep"})
	if err := m.DiscardDraftMessages(ctx, []string{f.drafts[a].Message.Id, f.drafts[b].Message.Id, "unknown"}); err != nil {
		t.Fatal(err)
	}
	if len(f.drafts) != 1 || f.drafts[keep] == nil {
		t.Errorf("bulk discard left %d drafts", len(f.drafts))
	}
}

func TestReplyDraftThreadingAndQuote(t *testing.T) {
	f := newFakeGmail()
	f.add("orig", 1000, "Plans", "INBOX")
	f.messages["orig"].Payload.Headers = append(f.messages["orig"].Payload.Headers,
		&gmail.MessagePartHeader{Name: "Message-Id", Value: "<abc@mail.example.com>"},
		&gmail.MessagePartHeader{Name: "References", Value: "<root@mail.example.com>"},
	)
	m, _ := newTestService(t, f)
	m.store.PutBody(MessageDetail{ID: "orig", Subject: "Plans", FromName: "Sender", FromEmail: "s@example.com",
		To: "me@example.com", Date: 1000, HTML: "<p>x</p>", Text: "See you at 5\n<script>alert(1)</script>"})

	d, err := m.ReplyDraft(context.Background(), "orig", false)
	if err != nil {
		t.Fatal(err)
	}
	if d.To != "Sender <s@example.com>" || d.Subject != "Re: Plans" || d.ThreadID != "torig" ||
		d.InReplyTo != "<abc@mail.example.com>" || d.References != "<root@mail.example.com> <abc@mail.example.com>" {
		t.Errorf("reply draft = %+v", d)
	}
	if !strings.Contains(d.HTML, "<blockquote><p>See you at 5<br>&lt;script&gt;") || strings.Contains(d.HTML, "<script>") {
		t.Errorf("quote not escaped/structured: %s", d.HTML)
	}
}

func TestForwardDraftIncludesAttachments(t *testing.T) {
	f := newFakeGmail()
	f.add("orig", 1000, "Report", "INBOX")
	raw, err := enmime.Builder().From("Ann", "ann@example.com").To("", "me@example.com").
		Subject("Report").Text([]byte("Numbers attached.")).
		AddAttachment([]byte("a,b\n1,2"), "text/csv", "data.csv").Build()
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	raw.Encode(&buf)
	f.messages["orig"].Raw = base64.URLEncoding.EncodeToString(buf.Bytes())
	m, _ := newTestService(t, f)

	d, err := m.ForwardDraft(context.Background(), "orig")
	if err != nil {
		t.Fatal(err)
	}
	if d.To != "" || d.ThreadID != "" || d.Subject != "Fwd: Report" ||
		!strings.Contains(d.HTML, "Forwarded message") || !strings.Contains(d.HTML, "Numbers attached.") {
		t.Errorf("forward draft = %+v", d)
	}
	if len(d.Attachments) != 1 || d.Attachments[0].Filename != "data.csv" || d.Attachments[0].Data != b64("a,b\n1,2") {
		t.Errorf("forward attachments = %+v", d.Attachments)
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

func TestSubjectsParagraphsTruncate(t *testing.T) {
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
	if got := textToParagraphs("a\r\nb\n\nc & <d>\n"); got != "<p>a<br>b</p><p>c &amp; &lt;d&gt;</p>" {
		t.Errorf("textToParagraphs = %q", got)
	}
	long := strings.Repeat("é", maxQuoteBytes)
	if q := truncate(long, maxQuoteBytes+1); !strings.HasSuffix(q, "[…]") || !strings.HasPrefix(q, "é") {
		t.Error("truncate broke UTF-8 or missed the marker")
	}
}
