package mail

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	netmail "net/mail"
	"regexp"
	"strings"
	"time"

	"github.com/jhillyerd/enmime/v2"
	"google.golang.org/api/gmail/v1"
)

// Draft is a message being composed in the UI.
type Draft struct {
	To      string `json:"to"`  // comma- or semicolon-separated addresses
	Cc      string `json:"cc"`  //
	Bcc     string `json:"bcc"` //
	Subject string `json:"subject"`
	Body    string `json:"body"` // plain text
	// InReplyTo is the Gmail id of the message being replied to ("" for a new
	// message or a forward). It's used to set threading headers.
	InReplyTo string `json:"inReplyTo"`
}

// maxQuoteBytes caps how much of the original message is quoted in a reply.
const maxQuoteBytes = 64 << 10

// Send sends a message from the signed-in account.
func (m *MailService) Send(ctx context.Context, d Draft) error {
	gm, err := m.client()
	if err != nil {
		return err
	}
	m.mu.Lock()
	from := m.email
	m.mu.Unlock()

	raw, threadID, err := buildRawMessage(ctx, gm, from, d)
	if err != nil {
		return err
	}
	_, err = gm.Users.Messages.Send("me", &gmail.Message{
		Raw:      base64.URLEncoding.EncodeToString(raw),
		ThreadId: threadID,
	}).Context(ctx).Do()
	if err != nil {
		return fmt.Errorf("send: %w", err)
	}
	m.SyncNow() // pick up the sent message
	return nil
}

func buildRawMessage(ctx context.Context, gm *gmail.Service, from string, d Draft) ([]byte, string, error) {
	to, err := parseAddresses(d.To)
	if err != nil {
		return nil, "", fmt.Errorf("To: %w", err)
	}
	cc, err := parseAddresses(d.Cc)
	if err != nil {
		return nil, "", fmt.Errorf("Cc: %w", err)
	}
	bcc, err := parseAddresses(d.Bcc)
	if err != nil {
		return nil, "", fmt.Errorf("Bcc: %w", err)
	}
	if len(to)+len(cc)+len(bcc) == 0 {
		return nil, "", errors.New("add at least one recipient")
	}

	b := enmime.Builder().
		From("", from).
		Date(time.Now()).
		Subject(d.Subject).
		Text([]byte(strings.ReplaceAll(d.Body, "\r\n", "\n")))
	if len(to) > 0 {
		b = b.ToAddrs(to)
	}
	if len(cc) > 0 {
		b = b.CCAddrs(cc)
	}
	if len(bcc) > 0 {
		// enmime leaves Bcc out of the encoded headers (it expects SMTP
		// envelope delivery), but Gmail's API reads recipients from the raw
		// message and strips Bcc before delivery, so it must be present.
		b = b.BCCAddrs(bcc).Header("Bcc", addressHeader(bcc))
	}

	threadID := ""
	if d.InReplyTo != "" {
		orig, err := gm.Users.Messages.Get("me", d.InReplyTo).
			Format("metadata").MetadataHeaders("Message-ID", "References").
			Context(ctx).Do()
		if err != nil {
			return nil, "", fmt.Errorf("load original message: %w", err)
		}
		threadID = orig.ThreadId
		msgID, refs := header(orig, "Message-ID"), header(orig, "References")
		if msgID != "" {
			b = b.Header("In-Reply-To", msgID).
				Header("References", strings.TrimSpace(refs+" "+msgID))
		}
	}

	part, err := b.Build()
	if err != nil {
		return nil, "", err
	}
	var buf bytes.Buffer
	if err := part.Encode(&buf); err != nil {
		return nil, "", err
	}
	return buf.Bytes(), threadID, nil
}

// ReplyDraft prepares a reply (or reply-all) with recipients, subject and a
// quoted copy of the original filled in.
func (m *MailService) ReplyDraft(ctx context.Context, id string, replyAll bool) (Draft, error) {
	orig, err := m.messageWithText(ctx, id)
	if err != nil {
		return Draft{}, err
	}
	m.mu.Lock()
	self := strings.ToLower(m.email)
	m.mu.Unlock()
	to, cc := replyRecipients(orig, self, replyAll)
	return Draft{
		To:        to,
		Cc:        cc,
		Subject:   prefixSubject("Re:", orig.Subject),
		Body:      "\n\n" + attribution(orig) + "\n" + quote(orig.Text),
		InReplyTo: id,
	}, nil
}

// ForwardDraft prepares a forward with the original message's text included.
// Attachments are not forwarded yet.
func (m *MailService) ForwardDraft(ctx context.Context, id string) (Draft, error) {
	orig, err := m.messageWithText(ctx, id)
	if err != nil {
		return Draft{}, err
	}
	var hdr strings.Builder
	hdr.WriteString("\n\n---------- Forwarded message ---------\n")
	fmt.Fprintf(&hdr, "From: %s\n", formatAddress(orig.FromName, orig.FromEmail))
	fmt.Fprintf(&hdr, "Date: %s\n", time.UnixMilli(orig.Date).Format("Mon, Jan 2, 2006 at 3:04 PM"))
	fmt.Fprintf(&hdr, "Subject: %s\n", orig.Subject)
	if orig.To != "" {
		fmt.Fprintf(&hdr, "To: %s\n", orig.To)
	}
	if orig.Cc != "" {
		fmt.Fprintf(&hdr, "Cc: %s\n", orig.Cc)
	}
	return Draft{
		Subject: prefixSubject("Fwd:", orig.Subject),
		Body:    hdr.String() + "\n" + truncate(orig.Text, maxQuoteBytes),
	}, nil
}

// messageWithText returns a message whose plain-text body is available,
// re-downloading it if it was cached before text was stored.
func (m *MailService) messageWithText(ctx context.Context, id string) (MessageDetail, error) {
	d, err := m.GetMessage(ctx, id)
	if err != nil {
		return d, err
	}
	if d.Text == "" && d.HTML != "" {
		fresh, err := m.fetchMessage(ctx, id)
		if err != nil {
			return d, err
		}
		_ = m.store.PutBody(fresh)
		d = fresh
	}
	return d, nil
}

// replyRecipients works out To and Cc for a reply, never including ourselves.
func replyRecipients(orig MessageDetail, self string, replyAll bool) (to, cc string) {
	sender := orig.ReplyTo
	if sender == "" {
		sender = formatAddress(orig.FromName, orig.FromEmail)
	}
	sentByMe := strings.EqualFold(orig.FromEmail, self)

	var toList []*netmail.Address
	if sentByMe {
		// Replying to our own message: write to its original recipients.
		toList, _ = netmail.ParseAddressList(orig.To)
	} else {
		toList, _ = netmail.ParseAddressList(sender)
		if len(toList) == 0 {
			toList = []*netmail.Address{{Name: orig.FromName, Address: orig.FromEmail}}
		}
	}

	seen := map[string]bool{self: true}
	toList = uniqueAddresses(toList, seen)
	if !replyAll {
		return joinAddresses(toList), ""
	}
	var ccList []*netmail.Address
	for _, field := range []string{orig.To, orig.Cc} {
		if list, err := netmail.ParseAddressList(field); err == nil {
			ccList = append(ccList, list...)
		}
	}
	return joinAddresses(toList), joinAddresses(uniqueAddresses(ccList, seen))
}

func uniqueAddresses(list []*netmail.Address, seen map[string]bool) []*netmail.Address {
	var out []*netmail.Address
	for _, a := range list {
		key := strings.ToLower(a.Address)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, a)
	}
	return out
}

func joinAddresses(list []*netmail.Address) string {
	parts := make([]string, len(list))
	for i, a := range list {
		parts[i] = formatAddress(a.Name, a.Address)
	}
	return strings.Join(parts, ", ")
}

// formatAddress renders "Name <addr>" readably (no RFC 2047 encoding; the
// builder encodes when sending).
func formatAddress(name, addr string) string {
	if name == "" || name == addr {
		return addr
	}
	if strings.ContainsAny(name, `,;<>"@`) {
		name = `"` + strings.ReplaceAll(name, `"`, `'`) + `"`
	}
	return name + " <" + addr + ">"
}

// addressHeader encodes addresses for a header (RFC 2047 for non-ASCII names).
func addressHeader(list []netmail.Address) string {
	parts := make([]string, len(list))
	for i := range list {
		parts[i] = list[i].String()
	}
	return strings.Join(parts, ", ")
}

// parseAddresses accepts comma/semicolon/newline separated addresses.
func parseAddresses(s string) ([]netmail.Address, error) {
	s = strings.NewReplacer(";", ",", "\n", ",", "\r", "").Replace(s)
	s = strings.Trim(strings.TrimSpace(s), ",")
	if s == "" {
		return nil, nil
	}
	list, err := netmail.ParseAddressList(s)
	if err != nil {
		return nil, fmt.Errorf("couldn't read the address list (%v)", err)
	}
	out := make([]netmail.Address, len(list))
	for i, a := range list {
		out[i] = *a
	}
	return out, nil
}

var (
	replyPrefix   = regexp.MustCompile(`(?i)^(re|aw)s*:`)
	forwardPrefix = regexp.MustCompile(`(?i)^(fwd?|wg)s*:`)
)

// prefixSubject adds "Re:" or "Fwd:" unless the subject already has it.
func prefixSubject(prefix, subject string) string {
	s := strings.TrimSpace(subject)
	existing := replyPrefix
	if prefix == "Fwd:" {
		existing = forwardPrefix
	}
	switch {
	case existing.MatchString(s):
		return s
	case s == "":
		return prefix
	default:
		return prefix + " " + s
	}
}

func attribution(orig MessageDetail) string {
	when := time.UnixMilli(orig.Date).Format("Mon, Jan 2, 2006 at 3:04 PM")
	return fmt.Sprintf("On %s, %s wrote:", when, formatAddress(orig.FromName, orig.FromEmail))
}

func quote(text string) string {
	text = strings.TrimRight(truncate(strings.ReplaceAll(text, "\r\n", "\n"), maxQuoteBytes), "\n")
	lines := strings.Split(text, "\n")
	for i, l := range lines {
		if strings.HasPrefix(l, ">") {
			lines[i] = ">" + l
		} else {
			lines[i] = "> " + l
		}
	}
	return strings.Join(lines, "\n")
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	// Don't cut a UTF-8 sequence in half.
	for n > 0 && n < len(s) && s[n]&0xC0 == 0x80 {
		n--
	}
	return s[:n] + "\n[…]"
}

func header(msg *gmail.Message, name string) string {
	if msg.Payload == nil {
		return ""
	}
	for _, h := range msg.Payload.Headers {
		if strings.EqualFold(h.Name, name) {
			return h.Value
		}
	}
	return ""
}
