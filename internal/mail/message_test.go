package mail

import (
	"bytes"
	"encoding/base64"
	"strings"
	"testing"

	"github.com/jhillyerd/enmime/v2"
	"google.golang.org/api/gmail/v1"
)

func parse(t *testing.T, raw string) *enmime.Envelope {
	t.Helper()
	env, err := enmime.ReadEnvelope(bytes.NewReader([]byte(strings.ReplaceAll(raw, "\n", "\r\n"))))
	if err != nil {
		t.Fatal(err)
	}
	return env
}

func TestBuildDetailHTMLWithInlineImageAndAttachment(t *testing.T) {
	png := base64.StdEncoding.EncodeToString([]byte("\x89PNG fake"))
	raw := `From: =?UTF-8?Q?J=C3=BCrgen?= <jurgen@example.com>
To: me@example.com
Subject: =?UTF-8?B?SGVsbG8g8J+Riw==?=
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="mix"

--mix
Content-Type: multipart/related; boundary="rel"

--rel
Content-Type: text/html; charset=utf-8

<p>Hi <img src="cid:logo@x"></p>
--rel
Content-Type: image/png
Content-ID: <logo@x>
Content-Transfer-Encoding: base64
Content-Disposition: inline

` + png + `
--rel--
--mix
Content-Type: application/pdf
Content-Disposition: attachment; filename="invoice.pdf"
Content-Transfer-Encoding: base64

` + base64.StdEncoding.EncodeToString([]byte("%PDF-1.4")) + `
--mix--
`
	msg := &gmail.Message{Id: "m1", ThreadId: "t1", InternalDate: 1700000000000, LabelIds: []string{"INBOX", "UNREAD"}}
	d := buildDetail(msg, parse(t, raw))

	if d.FromName != "Jürgen" || d.FromEmail != "jurgen@example.com" {
		t.Errorf("from = %q <%q>", d.FromName, d.FromEmail)
	}
	if d.Subject != "Hello 👋" {
		t.Errorf("subject = %q", d.Subject)
	}
	if !d.Unread || d.Starred {
		t.Errorf("unread=%v starred=%v", d.Unread, d.Starred)
	}
	if strings.Contains(d.HTML, "cid:") || !strings.Contains(d.HTML, "data:image/png;base64,") {
		t.Errorf("inline image not rewritten: %s", d.HTML)
	}
	if len(d.Attachments) != 1 || d.Attachments[0].Filename != "invoice.pdf" || d.Attachments[0].Size != 8 {
		t.Errorf("attachments = %+v", d.Attachments)
	}
}

func TestBuildDetailPlainTextIsEscaped(t *testing.T) {
	raw := `From: bob@example.com
Subject: plain
Content-Type: text/plain; charset=utf-8

Use <b>tags</b> & stuff
`
	d := buildDetail(&gmail.Message{Id: "m2"}, parse(t, raw))
	if d.FromName != "bob@example.com" {
		t.Errorf("fromName = %q", d.FromName)
	}
	if !strings.Contains(d.HTML, "&lt;b&gt;tags&lt;/b&gt; &amp; stuff") {
		t.Errorf("text not escaped: %s", d.HTML)
	}
}

func TestDecodeBase64URL(t *testing.T) {
	for _, in := range []string{"aGk_", "aGk-Pw==", "aGk-Pw"} {
		if _, err := decodeBase64URL(in); err != nil {
			t.Errorf("%q: %v", in, err)
		}
	}
}
