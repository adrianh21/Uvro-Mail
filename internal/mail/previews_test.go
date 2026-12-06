package mail

import (
	"context"
	"testing"

	"github.com/jhillyerd/enmime/v2"
)

func TestAttachmentPreviews(t *testing.T) {
	f := newFakeGmail()
	f.add("m1", 1000, "Files", "INBOX")
	pdf := []byte("%PDF-1.4\nfake pdf")
	svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)
	setRaw(t, f, "m1", enmime.Builder().From("Ann", "ann@example.com").To("", "me@example.com").
		Subject("Files").Text([]byte("files")).
		AddAttachment(pngBytes, "application/octet-stream", "photo.png"). // declared type is ignored
		AddAttachment(pdf, "application/pdf", "report.pdf").
		AddAttachment(svg, "image/svg+xml", "logo.svg").
		AddAttachment([]byte("<html><script>x()</script></html>"), "image/png", "fake.png"))
	m, _ := newTestService(t, f)
	ctx := context.Background()

	thumbs, err := m.ImagePreviews(ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}
	if len(thumbs) != 1 || thumbs[0].Index != 0 || thumbs[0].ContentType != "image/png" || string(thumbs[0].Data) != string(pngBytes) {
		t.Fatalf("thumbnails = %+v", thumbs)
	}

	p, err := m.PreviewAttachment(ctx, "m1", 1)
	if err != nil || p.ContentType != "application/pdf" || string(p.Data) != string(pdf) {
		t.Fatalf("pdf preview = %+v, %v", p, err)
	}
	for _, i := range []int{2, 3} {
		if _, err := m.PreviewAttachment(ctx, "m1", i); err == nil {
			t.Errorf("attachment %d shouldn't be previewable", i)
		}
	}
	if _, err := m.PreviewAttachment(ctx, "m1", 9); err == nil {
		t.Error("missing attachment should fail")
	}

	// Kept: previewing and saving again doesn't download the message again.
	before := f.getCalls.Load()
	if _, err := m.PreviewAttachment(ctx, "m1", 0); err != nil {
		t.Fatal(err)
	}
	if f.getCalls.Load() != before {
		t.Error("message downloaded again")
	}
}
