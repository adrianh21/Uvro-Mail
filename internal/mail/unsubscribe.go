package mail

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"
)

// Unsubscribe uses the List-Unsubscribe header (RFC 2369) mailing lists put
// on their mail: a one-click POST (RFC 8058) where offered, otherwise an
// email to the list's unsubscribe address, otherwise its web page.

// Unsubscribe is how a message's mailing list can be left.
type Unsubscribe struct {
	// OneClick is set when URL accepts RFC 8058's one-click POST.
	OneClick bool   `json:"oneClick"`
	URL      string `json:"url"`    // https: (or http:) link, or ""
	Mailto   string `json:"mailto"` // mailto: link, or ""
}

// UnsubscribeResult says how Unsubscribe went about it.
type UnsubscribeResult struct {
	// Method is "oneClick" or "email" when done, or "website" when the
	// list's page must be opened (URL) to finish.
	Method string `json:"method"`
	URL    string `json:"url"`
}

const unsubscribeTimeout = 15 * time.Second

var errUnsubscribeScam = errors.New("this message looks like a scam; unsubscribing would only confirm your address. Report it as spam instead")

// parseListUnsubscribe reads List-Unsubscribe and List-Unsubscribe-Post.
func parseListUnsubscribe(header, post string) *Unsubscribe {
	var u Unsubscribe
	for _, link := range angleBracketed(header) {
		link = strings.TrimSpace(link)
		p, err := url.Parse(link)
		if err != nil {
			continue
		}
		switch strings.ToLower(p.Scheme) {
		case "https", "http":
			if u.URL == "" && p.Host != "" {
				u.URL = link
			}
		case "mailto":
			if u.Mailto == "" && p.Opaque != "" {
				u.Mailto = link
			}
		}
	}
	if u.URL == "" && u.Mailto == "" {
		return nil
	}
	u.OneClick = strings.HasPrefix(strings.ToLower(u.URL), "https:") &&
		strings.Contains(strings.ToLower(post), "list-unsubscribe=one-click")
	return &u
}

// angleBracketed returns the contents of every <…> in a header. RFC 2369
// delimits entries that way precisely so a URL may itself contain a comma,
// which splitting on commas would cut in half.
func angleBracketed(header string) []string {
	var out []string
	for {
		start := strings.IndexByte(header, '<')
		if start < 0 {
			return out
		}
		header = header[start+1:]
		end := strings.IndexByte(header, '>')
		if end < 0 {
			return out
		}
		out = append(out, header[:end])
		header = header[end+1:]
	}
}

// listUnsubscribe fills in Unsubscribe for a body cached before the app
// read it (once per message).
func (m *MailService) listUnsubscribe(ctx context.Context, d *MessageDetail) {
	gm, err := m.client()
	if err != nil {
		return
	}
	meta, err := withQuickRetry(ctx, gm.Users.Messages.Get("me", d.ID).
		Format("metadata").MetadataHeaders("List-Unsubscribe", "List-Unsubscribe-Post").Context(ctx).Do)
	if err != nil {
		log.Printf("list headers of %s: %v", d.ID, err)
		return
	}
	d.Unsubscribe = parseListUnsubscribe(header(meta, "List-Unsubscribe"), header(meta, "List-Unsubscribe-Post"))
	d.ListChecked = true
	_ = m.store.PutBody(*d)
}

// Unsubscribe leaves the mailing list a message came from.
func (m *MailService) Unsubscribe(ctx context.Context, id string) (UnsubscribeResult, error) {
	if m.store == nil {
		return UnsubscribeResult{}, errNotSignedIn
	}
	d, err := m.GetMessage(ctx, id)
	if err != nil {
		return UnsubscribeResult{}, err
	}
	if d.Unsubscribe == nil {
		return UnsubscribeResult{}, errors.New("this message doesn't say how to unsubscribe")
	}
	if m.looksLikeScam(id) {
		return UnsubscribeResult{}, errUnsubscribeScam
	}
	u := d.Unsubscribe
	var res UnsubscribeResult
	switch {
	case u.OneClick:
		if err := postOneClick(ctx, u.URL); err != nil {
			return UnsubscribeResult{}, err
		}
		res = UnsubscribeResult{Method: "oneClick"}
	case u.Mailto != "":
		draft, err := unsubscribeEmail(u.Mailto)
		if err != nil {
			return UnsubscribeResult{}, err
		}
		if err := m.Send(ctx, draft); err != nil {
			return UnsubscribeResult{}, err
		}
		res = UnsubscribeResult{Method: "email"}
	default:
		return UnsubscribeResult{Method: "website", URL: u.URL}, nil
	}
	if err := m.store.PutAIResult(kindUnsub, id, "1"); err != nil {
		log.Printf("unsubscribe %s: %v", id, err)
	}
	return res, nil
}

// looksLikeScam is whether the checks (or Claude) think a message is a scam.
func (m *MailService) looksLikeScam(id string) bool {
	if msgs, err := m.store.GetSummaries([]string{id}); err == nil && len(msgs) > 0 && msgs[0].Security == SeverityDanger {
		return true
	}
	ai, err := m.CachedSecurityAI(id)
	return err == nil && ai != nil && ai.Verdict == "dangerous"
}

// postOneClick makes RFC 8058's one-click request: a POST with no cookies,
// not following redirects.
func postOneClick(ctx context.Context, link string) error {
	if p, err := url.Parse(link); err != nil || !publicHost(p.Hostname()) {
		return errors.New("the unsubscribe link doesn't point to a public website")
	}
	ctx, cancel := context.WithTimeout(ctx, unsubscribeTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, link, strings.NewReader("List-Unsubscribe=One-Click"))
	if err != nil {
		return fmt.Errorf("unsubscribe: %w", err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	client := &http.Client{
		Transport:     publicTransport(),
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("unsubscribe: %w", err)
	}
	resp.Body.Close()
	if resp.StatusCode >= 400 {
		return fmt.Errorf("unsubscribe: the list's server answered %s", resp.Status)
	}
	return nil
}

// publicTransport resolves the host itself and refuses to connect to any
// address on this computer or the local network, so a message can't make the
// app post to a service there. Checking the name isn't enough: it can resolve
// to a private address, and it can change between the check and the
// connection.
func publicTransport() *http.Transport {
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	return &http.Transport{
		Proxy: nil, // a proxy could reach the local network on our behalf
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, err
			}
			if len(ips) == 0 {
				return nil, fmt.Errorf("no addresses for %s", host)
			}
			var dialErr error
			for _, ip := range ips {
				if !publicAddr(ip.IP) {
					return nil, fmt.Errorf("%s resolves to %s, which isn't a public website", host, ip.IP)
				}
				conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.IP.String(), port))
				if err == nil {
					return conn, nil
				}
				dialErr = err
			}
			return nil, dialErr
		},
	}
}

// publicAddr reports whether an address is out on the internet, rather than
// on this computer or the local network.
func publicAddr(ip net.IP) bool {
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return false
	}
	addr = addr.Unmap()
	return !(addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() ||
		addr.IsUnspecified() || addr.IsMulticast())
}

// publicHost rejects addresses on this computer or the local network, so
// a message can't make the app post to them.
func publicHost(host string) bool {
	host = strings.ToLower(strings.TrimSuffix(host, "."))
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return false
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		return !(ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() || ip.IsMulticast())
	}
	return strings.Contains(host, ".")
}

// unsubscribeEmail builds the email a mailto: unsubscribe link asks for.
func unsubscribeEmail(link string) (Draft, error) {
	p, err := url.Parse(link)
	if err != nil || !strings.EqualFold(p.Scheme, "mailto") {
		return Draft{}, errors.New("the unsubscribe address isn't valid")
	}
	to, err := url.PathUnescape(p.Opaque)
	if err != nil || !strings.Contains(to, "@") {
		return Draft{}, errors.New("the unsubscribe address isn't valid")
	}
	q := p.Query()
	subject := q.Get("subject")
	if subject == "" {
		subject = "unsubscribe"
	}
	body := q.Get("body")
	if body == "" {
		body = "unsubscribe"
	}
	return Draft{To: to, Subject: subject, Text: body, HTML: textToParagraphs(body)}, nil
}
