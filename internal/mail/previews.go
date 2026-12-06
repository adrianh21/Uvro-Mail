package mail

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"sync"

	"github.com/jhillyerd/enmime/v2"
)

// Attachment previews: thumbnails of image attachments and a look at images
// and PDFs without saving them. What can be shown is decided from the bytes,
// never from the type the sender declared, and SVG is never shown (it can
// carry scripts).

const (
	// maxPreviewBytes is the largest attachment shown in the app.
	maxPreviewBytes = 20 << 20
	// envelopesKept is how many parsed messages are kept for previews and
	// saving, so opening a message's attachments one after another downloads
	// it once.
	envelopesKept = 2
)

// AttachmentPreview is an attachment the app can show.
type AttachmentPreview struct {
	// Index is its place in MessageDetail.Attachments.
	Index int `json:"index"`
	// ContentType is image/png, image/jpeg, image/gif, image/webp, image/bmp
	// or application/pdf, as found in the bytes.
	ContentType string `json:"contentType"`
	Data        []byte `json:"data"`
}

// previewType is the type to show the bytes as, or "" if they can't be.
func previewType(b []byte) string {
	switch t := http.DetectContentType(b); t {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "application/pdf":
		return t
	}
	return ""
}

func isImageType(t string) bool { return t != "" && t != "application/pdf" }

// ImagePreviews returns a message's image attachments, for thumbnails.
func (m *MailService) ImagePreviews(ctx context.Context, messageID string) ([]AttachmentPreview, error) {
	env, err := m.envelope(ctx, messageID)
	if err != nil {
		return nil, err
	}
	var out []AttachmentPreview
	for i, p := range env.Attachments {
		if len(p.Content) > maxPreviewBytes {
			continue
		}
		if t := previewType(p.Content); isImageType(t) {
			out = append(out, AttachmentPreview{Index: i, ContentType: t, Data: p.Content})
		}
	}
	return out, nil
}

// errNoPreview is returned for attachments the app doesn't show.
var errNoPreview = errors.New("this file can't be shown here; save it to open it")

// PreviewAttachment returns one attachment if the app can show it.
func (m *MailService) PreviewAttachment(ctx context.Context, messageID string, index int) (AttachmentPreview, error) {
	env, err := m.envelope(ctx, messageID)
	if err != nil {
		return AttachmentPreview{}, err
	}
	if index < 0 || index >= len(env.Attachments) {
		return AttachmentPreview{}, errors.New("that attachment no longer exists")
	}
	p := env.Attachments[index]
	t := previewType(p.Content)
	if t == "" {
		return AttachmentPreview{}, errNoPreview
	}
	if len(p.Content) > maxPreviewBytes {
		return AttachmentPreview{}, errors.New("this file is too big to show here; save it to open it")
	}
	return AttachmentPreview{Index: index, ContentType: t, Data: p.Content}, nil
}

// envelopeCache keeps the last few parsed messages.
type envelopeCache struct {
	mu   sync.Mutex
	ids  []string
	envs map[string]*enmime.Envelope
}

// envelope is the parsed message, downloaded unless it was just used.
func (m *MailService) envelope(ctx context.Context, id string) (*enmime.Envelope, error) {
	c := &m.envelopes
	c.mu.Lock()
	if env, ok := c.envs[id]; ok {
		c.mu.Unlock()
		return env, nil
	}
	c.mu.Unlock()

	_, env, err := m.fetchEnvelope(ctx, id)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.envs == nil {
		c.envs = map[string]*enmime.Envelope{}
	}
	if _, ok := c.envs[id]; !ok {
		c.ids = append(c.ids, id)
	}
	c.envs[id] = env
	for len(c.ids) > envelopesKept {
		delete(c.envs, c.ids[0])
		c.ids = slices.Delete(c.ids, 0, 1)
	}
	return env, nil
}

// forget drops the kept messages (signing out).
func (c *envelopeCache) forget() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ids, c.envs = nil, nil
}
