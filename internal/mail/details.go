package mail

import (
	"context"
	"fmt"
	"mime"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Header is one header line of a message, in the order it appears.
type Header struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// AuthCheck is one result from the Authentication-Results header Gmail
// adds when it receives a message, e.g. spf=pass.
type AuthCheck struct {
	Method string `json:"method"` // "spf", "dkim", "dmarc", ...
	Result string `json:"result"` // "pass", "fail", "softfail", "none", ...
	// Domain is what the check was about: the envelope sender's domain for
	// SPF, the signing domain for DKIM, the From domain for DMARC.
	Domain string `json:"domain,omitempty"`
}

// MessageInfo is the technical detail of a message: its headers and what
// Gmail checked when it arrived.
type MessageInfo struct {
	ID       string `json:"id"`
	ThreadID string `json:"threadId"`
	// Size is Gmail's estimate of the message size in bytes.
	Size int64 `json:"size"`
	// MailedBy is the domain the message was sent from (SPF), SignedBy the
	// domains that signed it (DKIM, passing signatures only). Both come
	// from Gmail's own checks and are empty for mail that didn't arrive
	// from outside (sent mail, drafts).
	MailedBy string   `json:"mailedBy,omitempty"`
	SignedBy []string `json:"signedBy,omitempty"`
	// Encrypted says whether the message reached Gmail over TLS; nil when
	// it can't be told (sent mail, drafts).
	Encrypted *bool       `json:"encrypted"`
	Auth      []AuthCheck `json:"auth"`
	// Headers are all of the message's headers in order, unfolded, with
	// encoded words (=?utf-8?...?=) decoded.
	Headers []Header `json:"headers"`
}

// GetMessageInfo returns a message's headers and authentication results.
func (m *MailService) GetMessageInfo(ctx context.Context, id string) (MessageInfo, error) {
	gm, err := m.client()
	if err != nil {
		return MessageInfo{}, err
	}
	// Metadata (all headers, no body) is enough and avoids downloading
	// attachments.
	msg, err := withQuickRetry(ctx, gm.Users.Messages.Get("me", id).Format("metadata").Context(ctx).Do)
	if err != nil {
		return MessageInfo{}, fmt.Errorf("get message: %w", err)
	}
	info := MessageInfo{ID: msg.Id, ThreadID: msg.ThreadId, Size: msg.SizeEstimate, Headers: []Header{}, Auth: []AuthCheck{}}
	if msg.Payload == nil {
		return info, nil
	}
	dec := mime.WordDecoder{}
	for _, h := range msg.Payload.Headers {
		v := unfold(h.Value)
		if d, err := dec.DecodeHeader(v); err == nil {
			v = d
		}
		info.Headers = append(info.Headers, Header{Name: h.Name, Value: v})
	}
	analyzeHeaders(&info)
	return info, nil
}

// SaveOriginal writes the message exactly as Gmail has it (an .eml file)
// where the user chooses. It returns the path, or "" if cancelled.
func (m *MailService) SaveOriginal(ctx context.Context, id string) (string, error) {
	gm, err := m.client()
	if err != nil {
		return "", err
	}
	msg, err := withQuickRetry(ctx, gm.Users.Messages.Get("me", id).Format("raw").Context(ctx).Do)
	if err != nil {
		return "", fmt.Errorf("get message: %w", err)
	}
	raw, err := decodeBase64URL(msg.Raw)
	if err != nil {
		return "", fmt.Errorf("decode message: %w", err)
	}
	subject := ""
	for _, h := range parseRawHeaders(raw) {
		if strings.EqualFold(h.Name, "Subject") {
			if d, err := (&mime.WordDecoder{}).DecodeHeader(h.Value); err == nil {
				subject = d
			} else {
				subject = h.Value
			}
			break
		}
	}
	name := "message"
	if strings.TrimSpace(subject) != "" {
		// A subject isn't a path: keep what comes before a slash.
		name = safeFilename(strings.NewReplacer("/", "_", "\\", "_").Replace(truncateRunes(subject, 80)), "", 0)
	}
	choose := m.choosePath
	if choose == nil {
		choose = promptSavePath
	}
	path, err := choose(name + ".eml")
	if err != nil || path == "" {
		return "", err
	}
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		return "", fmt.Errorf("save message: %w", err)
	}
	savedFiles.Store(filepath.Clean(path), struct{}{})
	return path, nil
}

// gmailAuthServ is the authserv-id Gmail puts on its own
// Authentication-Results and Received headers. Headers claiming other
// servers came with the message and can say anything.
const gmailAuthServ = "mx.google.com"

// analyzeHeaders fills in the authentication and TLS fields from the
// headers Gmail added on arrival (the topmost ones).
func analyzeHeaders(info *MessageInfo) {
	for _, h := range info.Headers {
		if !strings.EqualFold(h.Name, "Authentication-Results") {
			continue
		}
		serv, checks := parseAuthResults(h.Value)
		if !strings.EqualFold(serv, gmailAuthServ) {
			continue
		}
		info.Auth = checks
		for _, c := range checks {
			switch {
			case c.Method == "spf" && c.Domain != "" && info.MailedBy == "":
				info.MailedBy = c.Domain
			case c.Method == "dkim" && c.Result == "pass" && c.Domain != "":
				if !containsFold(info.SignedBy, c.Domain) {
					info.SignedBy = append(info.SignedBy, c.Domain)
				}
			}
		}
		break
	}
	// Gmail writes its own Received headers at the top and its
	// Authentication-Results just below them; everything after that came with
	// the message. A sender can add a Received line of their own saying
	// anything, so stop at the first Authentication-Results header.
	for _, h := range info.Headers {
		if strings.EqualFold(h.Name, "Authentication-Results") {
			break
		}
		if !strings.EqualFold(h.Name, "Received") {
			continue
		}
		if !receivedBy(h.Value, gmailAuthServ) {
			continue
		}
		enc := receivedOverTLS(h.Value)
		info.Encrypted = &enc
		break
	}
}

// parseAuthResults splits an RFC 8601 Authentication-Results value into its
// authserv-id and results.
func parseAuthResults(v string) (string, []AuthCheck) {
	parts := splitOutsideComments(stripComments(v), ';')
	if len(parts) == 0 {
		return "", nil
	}
	serv := strings.Fields(parts[0])
	if len(serv) == 0 {
		return "", nil
	}
	var checks []AuthCheck
	for _, p := range parts[1:] {
		fields := strings.Fields(p)
		if len(fields) == 0 {
			continue
		}
		method, result, ok := strings.Cut(fields[0], "=")
		if !ok {
			continue // "none"
		}
		c := AuthCheck{Method: strings.ToLower(method), Result: strings.ToLower(result)}
		props := map[string]string{}
		for _, f := range fields[1:] {
			if k, v, ok := strings.Cut(f, "="); ok {
				props[strings.ToLower(k)] = strings.Trim(v, `"`)
			}
		}
		switch c.Method {
		case "spf":
			c.Domain = domainOf(firstNonEmpty(props["smtp.mailfrom"], props["smtp.helo"]))
		case "dkim":
			c.Domain = domainOf(firstNonEmpty(props["header.d"], props["header.i"]))
		case "dmarc":
			c.Domain = domainOf(props["header.from"])
		}
		checks = append(checks, c)
	}
	return serv[0], checks
}

var receivedByRe = regexp.MustCompile(`(?i)\bby\s+([^\s;]+)`)

func receivedBy(v, host string) bool {
	m := receivedByRe.FindStringSubmatch(stripComments(v))
	return m != nil && strings.EqualFold(m[1], host)
}

// receivedOverTLS reads the "with" protocol of a Received header: ESMTPS
// and friends (RFC 3848) mean the hop used TLS.
var receivedWithRe = regexp.MustCompile(`(?i)\bwith\s+([a-z0-9]+)`)

func receivedOverTLS(v string) bool {
	m := receivedWithRe.FindStringSubmatch(stripComments(v))
	if m == nil {
		return false
	}
	switch strings.ToUpper(m[1]) {
	case "ESMTPS", "ESMTPSA", "UTF8SMTPS", "UTF8SMTPSA", "LMTPS", "LMTPSA":
		return true
	}
	return false
}

// stripComments removes (parenthesized comments), which may nest and
// contain quoted characters.
func stripComments(s string) string {
	var b strings.Builder
	depth := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == '\\' && depth > 0 && i+1 < len(s):
			i++
		case c == '(':
			depth++
		case c == ')' && depth > 0:
			depth--
			if depth == 0 {
				b.WriteByte(' ')
			}
		case depth == 0:
			b.WriteByte(c)
		}
	}
	return b.String()
}

// splitOutsideComments splits on sep, ignoring separators inside quotes.
func splitOutsideComments(s string, sep byte) []string {
	var parts []string
	quoted, start := false, 0
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '"':
			quoted = !quoted
		case sep:
			if !quoted {
				parts = append(parts, strings.TrimSpace(s[start:i]))
				start = i + 1
			}
		}
	}
	return append(parts, strings.TrimSpace(s[start:]))
}

// unfold joins a folded header value onto one line.
func unfold(v string) string {
	if !strings.ContainsAny(v, "\r\n") {
		return v
	}
	return strings.Join(strings.Fields(v), " ")
}

// parseRawHeaders reads the header block of a raw message.
func parseRawHeaders(raw []byte) []Header {
	s := string(raw)
	if i := strings.Index(s, "\r\n\r\n"); i >= 0 {
		s = s[:i]
	} else if i := strings.Index(s, "\n\n"); i >= 0 {
		s = s[:i]
	}
	var out []Header
	for _, line := range strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n") {
		if line == "" {
			continue
		}
		if (line[0] == ' ' || line[0] == '\t') && len(out) > 0 {
			out[len(out)-1].Value += " " + strings.TrimSpace(line)
			continue
		}
		if name, value, ok := strings.Cut(line, ":"); ok {
			out = append(out, Header{Name: name, Value: strings.TrimSpace(value)})
		}
	}
	return out
}

func domainOf(s string) string {
	if _, d, ok := strings.Cut(s, "@"); ok {
		s = d
	}
	return strings.ToLower(strings.Trim(s, "<>. "))
}

func firstNonEmpty(vs ...string) string {
	for _, v := range vs {
		if v != "" {
			return v
		}
	}
	return ""
}

func containsFold(list []string, s string) bool {
	for _, v := range list {
		if strings.EqualFold(v, s) {
			return true
		}
	}
	return false
}

func truncateRunes(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}
