package mail

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/jhillyerd/enmime/v2"
	"google.golang.org/api/gmail/v1"
)

func TestGetMessageInfo(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "Invoice", "INBOX")
	f.messages["m1"].SizeEstimate = 12345
	f.messages["m1"].Payload.Headers = []*gmail.MessagePartHeader{
		{Name: "Delivered-To", Value: "me@example.com"},
		{Name: "Received", Value: "by 2002:a05:6a10:1234 with SMTP id abc;\r\n        Mon, 30 Nov 2026 09:00:01 -0800 (PST)"},
		{Name: "Received", Value: "from mail.shop.example (mail.shop.example. [192.0.2.1])\r\n        by mx.google.com with ESMTPS id x1si123.2026.11.30.09.00.00\r\n        for <me@example.com>\r\n        (version=TLS1_3 cipher=TLS_AES_256_GCM_SHA384 bits=256/256);\r\n        Mon, 30 Nov 2026 09:00:00 -0800 (PST)"},
		{Name: "Authentication-Results", Value: "mx.google.com;\r\n       dkim=pass header.i=@shop.example header.s=s1 header.b=AbCd;\r\n       dkim=pass header.i=@esp.example header.s=k2 header.b=EfGh;\r\n       spf=pass (google.com: domain of bounce@mail.shop.example designates 192.0.2.1 as permitted sender; see docs) smtp.mailfrom=bounce@mail.shop.example;\r\n       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=shop.example"},
		// Added by the sender before it reached Gmail: not to be believed.
		{Name: "Authentication-Results", Value: "evil.example; dkim=pass header.d=bank.example; spf=pass smtp.mailfrom=bank.example"},
		{Name: "From", Value: "Shop <orders@shop.example>"},
		{Name: "Subject", Value: "=?utf-8?q?Your_invoice_=E2=80=94_November?="},
	}
	m, _ := newTestService(t, f)

	info, err := m.GetMessageInfo(context.Background(), "m1")
	if err != nil {
		t.Fatal(err)
	}
	if info.Size != 12345 || len(info.Headers) != 7 {
		t.Fatalf("size %d, %d headers", info.Size, len(info.Headers))
	}
	if got := info.Headers[6].Value; got != "Your invoice — November" {
		t.Errorf("decoded subject = %q", got)
	}
	if got := info.Headers[1].Value; got != "by 2002:a05:6a10:1234 with SMTP id abc; Mon, 30 Nov 2026 09:00:01 -0800 (PST)" {
		t.Errorf("unfolded = %q", got)
	}
	if info.MailedBy != "mail.shop.example" {
		t.Errorf("mailed by %q", info.MailedBy)
	}
	if len(info.SignedBy) != 2 || info.SignedBy[0] != "shop.example" || info.SignedBy[1] != "esp.example" {
		t.Errorf("signed by %v", info.SignedBy)
	}
	if info.Encrypted == nil || !*info.Encrypted {
		t.Errorf("encrypted = %v", info.Encrypted)
	}
	want := []AuthCheck{
		{"dkim", "pass", "shop.example"},
		{"dkim", "pass", "esp.example"},
		{"spf", "pass", "mail.shop.example"},
		{"dmarc", "pass", "shop.example"},
	}
	if len(info.Auth) != len(want) {
		t.Fatalf("auth = %+v", info.Auth)
	}
	for i := range want {
		if info.Auth[i] != want[i] {
			t.Errorf("auth[%d] = %+v, want %+v", i, info.Auth[i], want[i])
		}
	}
}

func TestGetMessageInfoSentMail(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "Hello", "SENT")
	f.messages["m1"].Payload.Headers = append(f.messages["m1"].Payload.Headers,
		// Only a forged result and no Gmail Received line.
		&gmail.MessagePartHeader{Name: "Authentication-Results", Value: "evil.example; spf=pass smtp.mailfrom=x@bank.example"},
		&gmail.MessagePartHeader{Name: "Received", Value: "from evil by evil.example with ESMTPS; Mon, 30 Nov 2026"},
	)
	m, _ := newTestService(t, f)
	info, err := m.GetMessageInfo(context.Background(), "m1")
	if err != nil {
		t.Fatal(err)
	}
	if info.MailedBy != "" || len(info.SignedBy) != 0 || len(info.Auth) != 0 || info.Encrypted != nil {
		t.Errorf("info = %+v", info)
	}
}

func TestReceivedOverTLS(t *testing.T) {
	for v, want := range map[string]bool{
		"from a by mx.google.com with ESMTPS id 1":                     true,
		"from a by mx.google.com with ESMTPSA id 1":                    true,
		"from a (helo with ESMTPS) by mx.google.com with SMTP id 1":    false,
		"from a by mx.google.com with SMTP id 1 (version=TLS1_3 fake)": false,
		"from a by mx.google.com id 1":                                 false,
	} {
		if got := receivedOverTLS(v); got != want {
			t.Errorf("%q: %v", v, got)
		}
	}
}

func TestSaveOriginal(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "Files", "INBOX")
	setRaw(t, f, "m1", enmime.Builder().From("Ann", "ann@example.com").To("", "me@example.com").
		Subject("Q3: plan/review?").Text([]byte("hello")))
	m, _ := newTestService(t, f)
	dir := t.TempDir()
	var offered string
	m.choosePath = func(name string) (string, error) {
		offered = name
		return filepath.Join(dir, name), nil
	}
	path, err := m.SaveOriginal(context.Background(), "m1")
	if err != nil {
		t.Fatal(err)
	}
	if offered != "Q3_ plan_review_.eml" {
		t.Errorf("offered %q", offered)
	}
	got, _ := os.ReadFile(path)
	raw, _ := decodeBase64URL(f.messages["m1"].Raw)
	if string(got) != string(raw) {
		t.Error("saved file differs from the original")
	}
	if _, ok := savedFiles.Load(filepath.Clean(path)); !ok {
		t.Error("saved path not remembered")
	}
}
