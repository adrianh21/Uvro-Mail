package mail

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"html"
	"log"
	netmail "net/mail"
	"slices"
	"strings"

	"github.com/jhillyerd/enmime/v2"
	"google.golang.org/api/gmail/v1"
)

// Inline (cid:) images larger than this, in total, are left out of the HTML.
const maxInlineImageBytes = 8 << 20

// Attachment describes a file attached to a message (download comes later).
type Attachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Size        int    `json:"size"`
}

// MessageDetail is a fully parsed message for the reading pane.
type MessageDetail struct {
	ID        string `json:"id"`
	ThreadID  string `json:"threadId"`
	Subject   string `json:"subject"`
	FromName  string `json:"fromName"`
	FromEmail string `json:"fromEmail"`
	To        string `json:"to"`
	Cc        string `json:"cc"`
	Date      int64  `json:"date"` // unix milliseconds
	Unread    bool   `json:"unread"`
	Starred   bool   `json:"starred"`
	// HTML is the message body as UNSANITIZED HTML. Plain-text-only messages are
	// converted to escaped HTML. The frontend must sanitize and sandbox it.
	HTML        string       `json:"html"`
	Attachments []Attachment `json:"attachments"`
}

// GetMessage returns a parsed message, from the cache when possible.
func (m *MailService) GetMessage(ctx context.Context, id string) (MessageDetail, error) {
	if d, ok, err := m.store.GetBody(id); err == nil && ok {
		return d, nil
	}
	d, err := m.fetchMessage(ctx, id)
	if err != nil {
		return MessageDetail{}, err
	}
	if err := m.store.PutBody(d); err != nil {
		log.Printf("cache message body %s: %v", id, err)
	}
	return d, nil
}

// fetchMessage downloads one message and parses its MIME structure.
func (m *MailService) fetchMessage(ctx context.Context, id string) (MessageDetail, error) {
	gm, err := m.client()
	if err != nil {
		return MessageDetail{}, err
	}
	msg, err := gm.Users.Messages.Get("me", id).Format("raw").Context(ctx).Do()
	if err != nil {
		return MessageDetail{}, fmt.Errorf("get message: %w", err)
	}
	raw, err := decodeBase64URL(msg.Raw)
	if err != nil {
		return MessageDetail{}, fmt.Errorf("decode message: %w", err)
	}
	env, err := enmime.ReadEnvelope(bytes.NewReader(raw))
	if err != nil {
		return MessageDetail{}, fmt.Errorf("parse message: %w", err)
	}
	return buildDetail(msg, env), nil
}

// MarkRead removes the UNREAD label.
func (m *MailService) MarkRead(ctx context.Context, id string) error {
	if err := m.modifyLabels(ctx, id, nil, []string{"UNREAD"}); err != nil {
		return err
	}
	// Update the cache now; the next history sync confirms it.
	_, err := m.store.ChangeLabels(id, nil, []string{"UNREAD"})
	return err
}

func (m *MailService) modifyLabels(ctx context.Context, id string, add, remove []string) error {
	gm, err := m.client()
	if err != nil {
		return err
	}
	_, err = gm.Users.Messages.Modify("me", id, &gmail.ModifyMessageRequest{
		AddLabelIds:    add,
		RemoveLabelIds: remove,
	}).Context(ctx).Do()
	if err != nil {
		return fmt.Errorf("update labels: %w", err)
	}
	return nil
}

func buildDetail(msg *gmail.Message, env *enmime.Envelope) MessageDetail {
	d := MessageDetail{
		ID:       msg.Id,
		ThreadID: msg.ThreadId,
		Subject:  env.GetHeader("Subject"),
		To:       env.GetHeader("To"),
		Cc:       env.GetHeader("Cc"),
		Date:     msg.InternalDate,
		Unread:   slices.Contains(msg.LabelIds, "UNREAD"),
		Starred:  slices.Contains(msg.LabelIds, "STARRED"),
	}

	from := env.GetHeader("From")
	if addr, err := netmail.ParseAddress(from); err == nil {
		d.FromName, d.FromEmail = addr.Name, addr.Address
	} else {
		d.FromName = from
	}
	if d.FromName == "" {
		d.FromName = d.FromEmail
	}

	if env.HTML != "" {
		d.HTML = inlineCIDImages(env.HTML, env)
	} else {
		d.HTML = textToHTML(env.Text)
	}

	for _, p := range env.Attachments {
		d.Attachments = append(d.Attachments, Attachment{
			Filename:    p.FileName,
			ContentType: p.ContentType,
			Size:        len(p.Content),
		})
	}
	return d
}

// inlineCIDImages replaces cid: references with data: URIs so embedded images
// render without any network access.
func inlineCIDImages(body string, env *enmime.Envelope) string {
	budget := maxInlineImageBytes
	parts := slices.Concat(env.Inlines, env.OtherParts, env.Attachments)
	for _, p := range parts {
		if p.ContentID == "" || !strings.HasPrefix(p.ContentType, "image/") {
			continue
		}
		if len(p.Content) > budget {
			continue
		}
		ref := "cid:" + p.ContentID
		if !strings.Contains(body, ref) {
			continue
		}
		budget -= len(p.Content)
		dataURI := "data:" + p.ContentType + ";base64," + base64.StdEncoding.EncodeToString(p.Content)
		body = strings.ReplaceAll(body, ref, dataURI)
	}
	return body
}

func textToHTML(text string) string {
	return `<pre style="white-space:pre-wrap;word-wrap:break-word;font:14px/1.5 system-ui,sans-serif;margin:0">` +
		html.EscapeString(text) + `</pre>`
}

// Gmail returns base64url, sometimes with and sometimes without padding.
func decodeBase64URL(s string) ([]byte, error) {
	return base64.RawURLEncoding.DecodeString(strings.TrimRight(s, "="))
}
