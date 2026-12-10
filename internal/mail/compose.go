package mail

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"html"
	"mime"
	"net/http"
	netmail "net/mail"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jhillyerd/enmime/v2"
	"google.golang.org/api/gmail/v1"
	"google.golang.org/api/googleapi"
)

// Draft is a message being composed in the UI.
type Draft struct {
	// Account is the account it's sent from ("" for the first).
	Account string `json:"account"`
	// DraftID is the Gmail draft id once the draft has been saved.
	DraftID string `json:"draftId"`
	To      string `json:"to"` // comma- or semicolon-separated addresses
	Cc      string `json:"cc"`
	Bcc     string `json:"bcc"`
	Subject string `json:"subject"`
	// HTML is the rich-text body; Text is its plain-text alternative.
	HTML        string            `json:"html"`
	Text        string            `json:"text"`
	Attachments []DraftAttachment `json:"attachments"`
	// AttachmentsUnchanged says these are the attachments already saved with
	// this draft, so the backend can reuse what it sent last time instead of
	// having the frontend ship every attachment again on each autosave.
	AttachmentsUnchanged bool `json:"attachmentsUnchanged"`
	// Threading, set for replies: the Gmail thread and the RFC 5322
	// Message-ID / References of the message being answered.
	ThreadID   string `json:"threadId"`
	InReplyTo  string `json:"inReplyTo"`
	References string `json:"references"`
	// ScheduledAt is set by OpenDraft when the draft was scheduled to be
	// sent (unix ms); opening it to edit cancels that, as in Gmail.
	ScheduledAt int64 `json:"scheduledAt"`
}

// DraftAttachment is a file attached to a draft. Data is standard base64.
type DraftAttachment struct {
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Data        string `json:"data"`
}

const (
	// maxQuoteBytes caps how much of the original message is quoted.
	maxQuoteBytes = 64 << 10
	// Gmail rejects messages whose attachments exceed 25 MB.
	maxAttachmentBytes = 25 << 20
)

// Send sends a message (or a saved draft) from the signed-in account.
func (m *account) Send(ctx context.Context, d Draft) error {
	gm, from, err := m.clientAndEmail()
	if err != nil {
		return err
	}
	raw, err := buildRawMessage(from, d, true)
	if err != nil {
		return err
	}
	media := []googleapi.MediaOption{googleapi.ContentType("message/rfc822"), googleapi.ChunkSize(0)}
	if d.DraftID != "" {
		_, err = gm.Users.Drafts.Send("me", &gmail.Draft{Id: d.DraftID, Message: &gmail.Message{ThreadId: d.ThreadID}}).
			Media(bytes.NewReader(raw), media...).Context(ctx).Do()
	} else {
		_, err = gm.Users.Messages.Send("me", &gmail.Message{ThreadId: d.ThreadID}).
			Media(bytes.NewReader(raw), media...).Context(ctx).Do()
	}
	if err != nil {
		return fmt.Errorf("send: %w", err)
	}
	m.SyncNow() // pick up the sent message (and the removed draft)
	return nil
}

// SaveDraft creates or updates a Gmail draft and returns its draft id.
// Drafts may be incomplete (no recipients or subject).
func (m *account) SaveDraft(ctx context.Context, d Draft) (string, error) {
	saved, err := m.saveDraft(ctx, d)
	if err != nil {
		return "", err
	}
	return saved.Id, nil
}

// saveDraft is SaveDraft returning Gmail's draft, with its message id.
func (m *account) saveDraft(ctx context.Context, d Draft) (*gmail.Draft, error) {
	gm, from, err := m.clientAndEmail()
	if err != nil {
		return nil, err
	}
	// Only the text changed: reuse the attachments already saved with this
	// draft rather than making the frontend send megabytes of base64 again.
	if d.AttachmentsUnchanged && d.DraftID != "" {
		if saved, ok := m.draftAttachments.Load(d.DraftID); ok {
			d.Attachments = saved.([]DraftAttachment)
		}
	}
	raw, err := buildRawMessage(from, d, false)
	if err != nil {
		return nil, err
	}
	media := []googleapi.MediaOption{googleapi.ContentType("message/rfc822"), googleapi.ChunkSize(0)}
	draft := &gmail.Draft{Message: &gmail.Message{ThreadId: d.ThreadID}}

	if d.DraftID != "" {
		draft.Id = d.DraftID
		saved, err := gm.Users.Drafts.Update("me", d.DraftID, draft).
			Media(bytes.NewReader(raw), media...).Context(ctx).Do()
		if err == nil {
			m.rememberDraftAttachments(saved.Id, d.Attachments)
			return saved, nil
		}
		if !isNotFound(err) {
			return nil, fmt.Errorf("save draft: %w", err)
		}
		// The draft was sent or deleted elsewhere: save it as a new one.
		draft.Id = ""
	}
	saved, err := gm.Users.Drafts.Create("me", draft).
		Media(bytes.NewReader(raw), media...).Context(ctx).Do()
	if err != nil {
		return nil, fmt.Errorf("save draft: %w", err)
	}
	m.rememberDraftAttachments(saved.Id, d.Attachments)
	return saved, nil
}

// DiscardDraft deletes a saved draft.
func (m *account) DiscardDraft(ctx context.Context, draftID string) error {
	if draftID == "" {
		return nil
	}
	gm, err := m.client()
	if err != nil {
		return err
	}
	err = gm.Users.Drafts.Delete("me", draftID).Context(ctx).Do()
	if err != nil && !isNotFound(err) {
		return fmt.Errorf("discard draft: %w", err)
	}
	m.draftAttachments.Delete(draftID)
	m.SyncNow()
	return nil
}

// rememberDraftAttachments keeps what was last saved with a draft, so a later
// autosave that only changed the text doesn't have to send it all again.
func (m *account) rememberDraftAttachments(draftID string, attachments []DraftAttachment) {
	if draftID == "" {
		return
	}
	m.draftAttachments.Store(draftID, attachments)
}

// DiscardDraftMessages deletes the drafts behind messages listed in the
// Drafts view. Drafts are deleted permanently (Gmail has no draft trash).
func (m *account) DiscardDraftMessages(ctx context.Context, messageIDs []string) error {
	gm, err := m.client()
	if err != nil {
		return err
	}
	byMessage, err := listDraftIDs(ctx, gm)
	if err != nil {
		return err
	}
	var errs []error
	for _, mid := range messageIDs {
		id, ok := byMessage[mid]
		if !ok {
			continue // already gone
		}
		if err := gm.Users.Drafts.Delete("me", id).Context(ctx).Do(); err != nil && !isNotFound(err) {
			errs = append(errs, fmt.Errorf("discard draft: %w", err))
			continue
		}
		if err := m.store.DeleteMessage(mid); err != nil {
			errs = append(errs, err)
		}
	}
	m.notifyChanged()
	return errors.Join(errs...)
}

// OpenDraft loads the Gmail draft whose message id is messageID (as listed
// in the Drafts view) so it can be edited.
func (m *account) OpenDraft(ctx context.Context, messageID string) (Draft, error) {
	gm, err := m.client()
	if err != nil {
		return Draft{}, err
	}
	draftID, err := findDraftID(ctx, gm, messageID)
	if err != nil {
		return Draft{}, err
	}
	dr, err := withQuickRetry(ctx, gm.Users.Drafts.Get("me", draftID).Format("raw").Context(ctx).Do)
	if err != nil {
		return Draft{}, fmt.Errorf("load draft: %w", err)
	}
	raw, err := decodeBase64URL(dr.Message.Raw)
	if err != nil {
		return Draft{}, fmt.Errorf("decode draft: %w", err)
	}
	env, err := enmime.ReadEnvelope(bytes.NewReader(raw))
	if err != nil {
		return Draft{}, fmt.Errorf("parse draft: %w", err)
	}
	d := Draft{
		DraftID:    draftID,
		To:         env.GetHeader("To"),
		Cc:         env.GetHeader("Cc"),
		Bcc:        env.GetHeader("Bcc"),
		Subject:    env.GetHeader("Subject"),
		HTML:       env.HTML,
		Text:       env.Text,
		ThreadID:   dr.Message.ThreadId,
		InReplyTo:  env.GetHeader("In-Reply-To"),
		References: env.GetHeader("References"),
	}
	if d.HTML == "" {
		d.HTML = textToParagraphs(env.Text)
	}
	d.Attachments = envelopeAttachments(env)
	if at, err := m.store.cancelSchedule(messageID); err == nil && at > 0 {
		d.ScheduledAt = at
		m.notifyChanged()
	}
	return d, nil
}

func findDraftID(ctx context.Context, gm *gmail.Service, messageID string) (string, error) {
	byMessage, err := listDraftIDs(ctx, gm)
	if err != nil {
		return "", err
	}
	id, ok := byMessage[messageID]
	if !ok {
		return "", errors.New("this draft no longer exists (it may have been sent or deleted)")
	}
	return id, nil
}

// listDraftIDs maps draft message ids to draft ids.
func listDraftIDs(ctx context.Context, gm *gmail.Service) (map[string]string, error) {
	out := map[string]string{}
	pageToken := ""
	for {
		call := gm.Users.Drafts.List("me").MaxResults(500).Context(ctx)
		if pageToken != "" {
			call = call.PageToken(pageToken)
		}
		resp, err := call.Do()
		if err != nil {
			return nil, fmt.Errorf("list drafts: %w", err)
		}
		for _, d := range resp.Drafts {
			if d.Message != nil {
				out[d.Message.Id] = d.Id
			}
		}
		if resp.NextPageToken == "" {
			return out, nil
		}
		pageToken = resp.NextPageToken
	}
}

// buildRawMessage encodes a draft as an RFC 5322 message. requireRecipients
// is false for saving drafts, which may be incomplete.
func buildRawMessage(from string, d Draft, requireRecipients bool) ([]byte, error) {
	to, err := parseAddresses(d.To)
	if err != nil {
		return nil, fmt.Errorf("To: %w", err)
	}
	cc, err := parseAddresses(d.Cc)
	if err != nil {
		return nil, fmt.Errorf("Cc: %w", err)
	}
	bcc, err := parseAddresses(d.Bcc)
	if err != nil {
		return nil, fmt.Errorf("Bcc: %w", err)
	}
	noRecipients := len(to)+len(cc)+len(bcc) == 0
	if noRecipients && requireRecipients {
		return nil, errors.New("add at least one recipient")
	}

	text := strings.ReplaceAll(d.Text, "\r\n", "\n")
	b := enmime.Builder().
		From("", from).
		Date(time.Now()).
		Subject(cleanHeaderValue(d.Subject)).
		Text([]byte(text))
	if strings.TrimSpace(d.HTML) != "" {
		b = b.HTML([]byte(wrapHTML(d.HTML)))
	}
	switch {
	case len(to) > 0:
		b = b.ToAddrs(to)
	case noRecipients:
		// enmime refuses to build without a recipient; use a placeholder
		// and remove the header below (drafts only).
		b = b.To("", "draft@invalid")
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
	if d.InReplyTo != "" {
		b = b.Header("In-Reply-To", cleanHeaderValue(d.InReplyTo))
	}
	if d.References != "" {
		b = b.Header("References", cleanHeaderValue(d.References))
	}

	total := 0
	for _, a := range d.Attachments {
		data, err := base64.StdEncoding.DecodeString(a.Data)
		if err != nil {
			return nil, fmt.Errorf("attachment %q is corrupt: %w", a.Filename, err)
		}
		total += len(data)
		if total > maxAttachmentBytes {
			return nil, errors.New("attachments are larger than Gmail's 25 MB limit")
		}
		ct := a.ContentType
		if ct == "" {
			ct = http.DetectContentType(data)
		}
		b = b.AddAttachment(data, ct, a.Filename)
	}

	part, err := b.Build()
	if err != nil {
		return nil, err
	}
	if noRecipients {
		part.Header.Del("To")
	}
	var buf bytes.Buffer
	if err := part.Encode(&buf); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// cleanHeaderValue drops the characters that would end a header and start
// another one in the encoded message. The threading headers come from Gmail's
// metadata, which can hold folded values.
func cleanHeaderValue(v string) string {
	return strings.Map(func(r rune) rune {
		if r == '\r' || r == '\n' || r == 0 {
			return ' '
		}
		return r
	}, v)
}

// wrapHTML gives the editor's HTML fragment a minimal document so mail
// clients render it with sensible defaults.
func wrapHTML(fragment string) string {
	return `<!DOCTYPE html><html><head><meta charset="utf-8"></head>` +
		`<body style="font-family:Arial,Helvetica,sans-serif;font-size:14px">` + fragment + `</body></html>`
}

// ReplyDraft prepares a reply (or reply-all) with recipients, subject,
// threading headers and a quoted copy of the original filled in.
func (m *account) ReplyDraft(ctx context.Context, id string, replyAll bool) (Draft, error) {
	gm, self, err := m.clientAndEmail()
	if err != nil {
		return Draft{}, err
	}
	orig, err := m.messageWithText(ctx, id)
	if err != nil {
		return Draft{}, err
	}
	meta, err := withQuickRetry(ctx, gm.Users.Messages.Get("me", id).
		Format("metadata").MetadataHeaders("Message-ID", "References").
		Context(ctx).Do)
	if err != nil {
		return Draft{}, fmt.Errorf("load original message: %w", err)
	}
	msgID, refs := header(meta, "Message-ID"), header(meta, "References")

	to, cc := replyRecipients(orig, strings.ToLower(self), replyAll)
	d := Draft{
		To:       to,
		Cc:       cc,
		Subject:  prefixSubject("Re:", orig.Subject),
		HTML:     "<p></p><p>" + html.EscapeString(attribution(orig)) + "</p><blockquote>" + textToParagraphs(truncate(orig.Text, maxQuoteBytes)) + "</blockquote>",
		ThreadID: meta.ThreadId,
	}
	if msgID != "" {
		d.InReplyTo = msgID
		d.References = strings.TrimSpace(refs + " " + msgID)
	}
	return d, nil
}

// ForwardDraft prepares a forward that includes the original text and its
// attachments.
func (m *account) ForwardDraft(ctx context.Context, id string) (Draft, error) {
	msg, env, err := m.fetchEnvelope(ctx, id)
	if err != nil {
		return Draft{}, fmt.Errorf("load original message: %w", err)
	}
	orig := buildDetail(msg, env)

	var hdr strings.Builder
	hdr.WriteString("<p></p><p>---------- Forwarded message ---------<br>")
	line := func(k, v string) {
		if v != "" {
			fmt.Fprintf(&hdr, "%s: %s<br>", k, html.EscapeString(v))
		}
	}
	line("From", formatAddress(orig.FromName, orig.FromEmail))
	line("Date", time.UnixMilli(orig.Date).Format("Mon, Jan 2, 2006 at 3:04 PM"))
	line("Subject", orig.Subject)
	line("To", orig.To)
	line("Cc", orig.Cc)
	hdr.WriteString("</p>")

	return Draft{
		Subject:     prefixSubject("Fwd:", orig.Subject),
		HTML:        hdr.String() + textToParagraphs(truncate(orig.Text, maxQuoteBytes)),
		Attachments: envelopeAttachments(env),
	}, nil
}

// envelopeAttachments returns a message's attachments plus its inline images
// (pictures embedded in the body with cid: links). The forward's body is
// rebuilt from the plain text, so inline images travel as attachments
// instead of being lost.
func envelopeAttachments(env *enmime.Envelope) []DraftAttachment {
	out := []DraftAttachment{}
	add := func(p *enmime.Part, name string) {
		out = append(out, DraftAttachment{
			Filename:    name,
			ContentType: p.ContentType,
			Data:        base64.StdEncoding.EncodeToString(p.Content),
		})
	}
	for i, p := range env.Attachments {
		add(p, safeFilename(p.FileName, p.ContentType, i))
	}
	n := 0
	for _, p := range slices.Concat(env.Inlines, env.OtherParts) {
		if !strings.HasPrefix(p.ContentType, "image/") || len(p.Content) == 0 {
			continue
		}
		n++
		name := p.FileName
		if name == "" {
			name = fmt.Sprintf("image-%d", n)
			if exts, _ := mime.ExtensionsByType(p.ContentType); len(exts) > 0 {
				name += exts[0]
			}
		}
		add(p, safeFilename(name, p.ContentType, n-1))
	}
	return out
}

// textToParagraphs converts plain text to escaped HTML paragraphs, keeping
// line breaks.
func textToParagraphs(text string) string {
	text = strings.TrimRight(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	if text == "" {
		return "<p></p>"
	}
	var b strings.Builder
	for _, para := range strings.Split(text, "\n\n") {
		b.WriteString("<p>")
		b.WriteString(strings.ReplaceAll(html.EscapeString(para), "\n", "<br>"))
		b.WriteString("</p>")
	}
	return b.String()
}

// messageWithText returns a message whose plain-text body is available,
// re-downloading it if it was cached before text was stored.
func (m *account) messageWithText(ctx context.Context, id string) (MessageDetail, error) {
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

func (m *account) clientAndEmail() (*gmail.Service, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.gm == nil {
		return nil, "", errors.New("not signed in")
	}
	return m.gm, m.email, nil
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
		if len(toList) == 0 && orig.FromEmail != "" {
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
	if addr == "" {
		return name // nothing to address it to; never emit "<>"
	}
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
	replyPrefix   = regexp.MustCompile(`(?i)^(re|aw)\s*:`)
	forwardPrefix = regexp.MustCompile(`(?i)^(fwd?|wg)\s*:`)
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
