package mail

import (
	"bytes"
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jhillyerd/enmime/v2"
)

// setRaw builds a MIME message and stores it as the raw form of a fake message.
func setRaw(t *testing.T, f *fakeGmail, id string, b enmime.MailBuilder) {
	t.Helper()
	part, err := b.Build()
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	if err := part.Encode(&buf); err != nil {
		t.Fatal(err)
	}
	f.messages[id].Raw = base64.URLEncoding.EncodeToString(buf.Bytes())
}

var pngBytes = []byte("\x89PNG\r\n\x1a\nfake-image")

func TestForwardDraftIncludesInlineImages(t *testing.T) {
	f := newFakeGmail()
	f.add("orig", 1000, "Photo", "INBOX")
	setRaw(t, f, "orig", enmime.Builder().From("Ann", "ann@example.com").To("", "me@example.com").
		Subject("Photo").Text([]byte("See below.")).
		HTML([]byte(`<p>See below.</p><img src="cid:logo@x">`)).
		AddInline(pngBytes, "image/png", "", "logo@x").
		AddAttachment([]byte("doc"), "application/pdf", "report.pdf"))
	m, _ := newTestService(t, f)

	d, err := m.ForwardDraft(context.Background(), "orig")
	if err != nil {
		t.Fatal(err)
	}
	if len(d.Attachments) != 2 {
		t.Fatalf("attachments = %+v", d.Attachments)
	}
	if d.Attachments[0].Filename != "report.pdf" {
		t.Errorf("first attachment = %q", d.Attachments[0].Filename)
	}
	img := d.Attachments[1]
	if img.ContentType != "image/png" || !strings.HasPrefix(img.Filename, "image-1.") || img.Data != base64.StdEncoding.EncodeToString(pngBytes) {
		t.Errorf("inline image = %+v", img)
	}
	// The forward can be built and sent with them.
	if _, err := buildRawMessage("me@example.com", Draft{To: "bob@example.com", Subject: d.Subject, HTML: d.HTML, Attachments: d.Attachments}, true); err != nil {
		t.Fatal(err)
	}
}

func TestSaveAttachment(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "Files", "INBOX")
	setRaw(t, f, "m1", enmime.Builder().From("Ann", "ann@example.com").To("", "me@example.com").
		Subject("Files").Text([]byte("two files")).
		AddAttachment([]byte("first"), "text/plain", "a.txt").
		AddAttachment([]byte("second"), "text/csv", `..\..\evil:name.csv`))
	m, _ := newTestService(t, f)
	dir := t.TempDir()
	var offered string
	m.choosePath = func(name string) (string, error) {
		offered = name
		return filepath.Join(dir, name), nil
	}
	ctx := context.Background()

	path, err := m.SaveAttachment(ctx, "m1", 1)
	if err != nil {
		t.Fatal(err)
	}
	if offered != "evil_name.csv" || filepath.Dir(path) != dir {
		t.Fatalf("offered %q, saved to %q", offered, path)
	}
	if got, _ := os.ReadFile(path); string(got) != "second" {
		t.Fatalf("saved content = %q", got)
	}
	if _, ok := savedFiles.Load(filepath.Clean(path)); !ok {
		t.Error("saved path not remembered")
	}
	if err := m.ShowSavedFile(filepath.Join(dir, "other.txt")); err == nil {
		t.Error("revealing a file we didn't save should fail")
	}

	// Cancelled dialog: nothing written, no error.
	m.choosePath = func(string) (string, error) { return "", nil }
	if path, err := m.SaveAttachment(ctx, "m1", 0); err != nil || path != "" {
		t.Fatalf("cancel: %q, %v", path, err)
	}
	if _, err := m.SaveAttachment(ctx, "m1", 5); err == nil {
		t.Fatal("expected an error for a missing attachment")
	}
}

func TestSafeFilename(t *testing.T) {
	for in, want := range map[string]string{
		"report.pdf":          "report.pdf",
		`C:\Windows\evil.exe`: "evil.exe",
		"../../etc/passwd":    "passwd",
		"a<b>c:d|e?f*g\".txt": "a_b_c_d_e_f_g_.txt",
		"  spaced name.  ":    "spaced name",
		"con.txt":             "_con.txt",
		"":                    "attachment-3.csv",
		"tab\there.txt":       "tab_here.txt",
	} {
		if got := safeFilename(in, "text/csv", 2); got != want {
			t.Errorf("safeFilename(%q) = %q, want %q", in, got, want)
		}
	}
	long := strings.Repeat("é", 150) + ".pdf"
	if got := safeFilename(long, "", 0); len(got) > 200 || !strings.HasSuffix(got, ".pdf") || !strings.Contains(got, "é") {
		t.Errorf("long name = %q (%d bytes)", got, len(got))
	}
}
