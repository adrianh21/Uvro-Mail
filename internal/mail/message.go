package mail

import (
	"context"
	"encoding/base64"
	"html"
	"log"
	netmail "net/mail"
	"slices"
	"strings"
	"time"

	"github.com/jhillyerd/enmime/v2"
	"google.golang.org/api/gmail/v1"
)

// Inline (cid:) images larger than this, in total, are left out of the HTML.
const maxInlineImageBytes = 8 << 20

// Attachment describes a file attached to a message; its position in
// MessageDetail.Attachments is the index SaveAttachment takes.
type Attachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Size        int    `json:"size"`
}

// MessageDetail is a fully parsed message for the reading pane.
type MessageDetail struct {
	Account   string `json:"account"`
	ID        string `json:"id"`
	ThreadID  string `json:"threadId"`
	Subject   string `json:"subject"`
	FromName  string `json:"fromName"`
	FromEmail string `json:"fromEmail"`
	To        string `json:"to"`
	Cc        string `json:"cc"`
	ReplyTo   string `json:"replyTo"`
	Date      int64  `json:"date"` // unix milliseconds
	Unread    bool   `json:"unread"`
	Starred   bool   `json:"starred"`
	// Labels currently on the message (kept current from the cache).
	Labels []string `json:"labels"`
	// Text is the plain-text body (from the text part, or derived from HTML);
	// used for quoting in replies.
	Text string `json:"text"`
	// HTML is the message body as UNSANITIZED HTML. Plain-text-only messages are
	// converted to escaped HTML. The frontend must sanitize and sandbox it.
	HTML        string       `json:"html"`
	Attachments []Attachment `json:"attachments"`
	// Code is a one-time code (verification, sign-in) found in the message,
	// for a "Copy code" button, or "".
	Code string `json:"code"`
	// Unsubscribe is set when the message is from a mailing list that says
	// how to leave it.
	Unsubscribe *Unsubscribe `json:"unsubscribe"`
	// Unsubscribed is set once you've unsubscribed using this message.
	Unsubscribed bool `json:"unsubscribed"`
	// ListChecked marks bodies whose list headers were read (bodies cached
	// by older versions weren't).
	ListChecked bool `json:"listChecked"`
	// Invite is the meeting invitation the message carries, if any.
	Invite *Invite `json:"invite"`
	// InviteChecked marks bodies read for an invitation (bodies cached by
	// older versions weren't).
	InviteChecked bool `json:"inviteChecked"`
}

// GetMessage returns a parsed message, from the cache when possible.
func (m *account) GetMessage(ctx context.Context, id string) (MessageDetail, error) {
	if d, ok, err := m.store.GetBody(id); err == nil && ok {
		if !d.InviteChecked && mayHaveInvite(d) {
			// Read again for an invitation; what's saved will do offline.
			if fresh, err := m.fetchMessage(ctx, id); err == nil {
				if err := m.store.PutBody(fresh); err != nil {
					log.Printf("cache message body %s: %v", id, err)
				}
				fresh.Unread, fresh.Starred, fresh.Labels = d.Unread, d.Starred, d.Labels
				d = fresh
			}
		}
		if !d.ListChecked {
			m.listUnsubscribe(ctx, &d)
		}
		d.Code = findCode(d)
		d.Unsubscribed = m.unsubscribed(id)
		return d, nil
	}
	d, err := m.fetchMessage(ctx, id)
	if err != nil {
		return MessageDetail{}, err
	}
	if err := m.store.PutBody(d); err != nil {
		log.Printf("cache message body %s: %v", id, err)
	}
	d.Code = findCode(d)
	d.Unsubscribed = m.unsubscribed(id)
	return d, nil
}

// Saved messages read before invitations were looked for are read again
// when they're this recent, or have a calendar file attached.
const inviteRecheckFor = 30 * 24 * time.Hour

// mayHaveInvite tells whether a message saved before invitations were looked
// for is worth reading again for one.
func mayHaveInvite(d MessageDetail) bool {
	if time.Since(time.UnixMilli(d.Date)) < inviteRecheckFor {
		return true
	}
	return slices.ContainsFunc(d.Attachments, func(a Attachment) bool {
		ct := strings.ToLower(a.ContentType)
		return ct == "text/calendar" || ct == "application/ics" || strings.HasSuffix(strings.ToLower(a.Filename), ".ics")
	})
}

func (m *account) unsubscribed(id string) bool {
	got, err := m.store.GetAIResults(kindUnsub, []string{id})
	return err == nil && got[id] == "1"
}

// fetchMessage downloads one message and parses its MIME structure.
func (m *account) fetchMessage(ctx context.Context, id string) (MessageDetail, error) {
	msg, env, err := m.fetchEnvelope(ctx, id)
	if err != nil {
		return MessageDetail{}, err
	}
	return buildDetail(msg, env), nil
}

func buildDetail(msg *gmail.Message, env *enmime.Envelope) MessageDetail {
	d := MessageDetail{
		ID:       msg.Id,
		ThreadID: msg.ThreadId,
		Subject:  env.GetHeader("Subject"),
		To:       env.GetHeader("To"),
		Cc:       env.GetHeader("Cc"),
		ReplyTo:  env.GetHeader("Reply-To"),
		Date:     msg.InternalDate,
		Labels:   msg.LabelIds,
		Text:     env.Text,
		Unread:   slices.Contains(msg.LabelIds, "UNREAD"),
		Starred:  slices.Contains(msg.LabelIds, "STARRED"),

		Unsubscribe: parseListUnsubscribe(env.GetHeader("List-Unsubscribe"), env.GetHeader("List-Unsubscribe-Post")),
		ListChecked: true,

		Invite:        findInvite(env),
		InviteChecked: true,
	}

	from := env.GetHeader("From")
	if addr, err := netmail.ParseAddress(from); err == nil {
		d.FromName, d.FromEmail = addr.Name, addr.Address
	} else if list, lerr := netmail.ParseAddressList(from); lerr == nil && len(list) > 0 {
		// A group, or a stray comma, that still holds addresses: use the
		// first, as mail clients do.
		d.FromName, d.FromEmail = list[0].Name, list[0].Address
	} else {
		d.FromName = from // nothing parses; FromEmail stays empty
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
