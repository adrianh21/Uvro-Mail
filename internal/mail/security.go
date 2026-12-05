package mail

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	netmail "net/mail"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"golang.org/x/net/html"
	"golang.org/x/net/idna"
	"golang.org/x/net/publicsuffix"
)

// Severity of a security finding. Info is shown only in Message details;
// warnings and dangers also put a banner over the message.
const (
	SeverityInfo    = "info"
	SeverityWarning = "warning"
	SeverityDanger  = "danger"
)

// SecurityFinding is one thing the checks noticed about a message.
type SecurityFinding struct {
	// Check is the area: "sender", "auth", "links" or "attachments".
	Check    string `json:"check"`
	Severity string `json:"severity"`
	Title    string `json:"title"`
	Detail   string `json:"detail"`
}

// SecurityReport is the result of the local security checks on a message.
// Nothing leaves the computer for them except, once per message, a request
// to Gmail for the message's headers.
type SecurityReport struct {
	// Level is the overall verdict: "ok", "info", "warning" or "danger".
	Level    string            `json:"level"`
	Findings []SecurityFinding `json:"findings"`
	// Passed lists, in plain words, the checks that found nothing wrong.
	Passed []string `json:"passed"`
	// Skipped says why the message wasn't checked (e.g. you sent it).
	Skipped string `json:"skipped,omitempty"`
}

// authSummary is what the security checks need from Gmail's headers,
// cached so opening a message again doesn't ask Gmail again.
type authSummary struct {
	Auth      []AuthCheck `json:"auth"`
	Encrypted *bool       `json:"encrypted"`
}

const authCacheKind = "auth"

// CheckSecurity runs the local security checks on a message: sender
// verification, look-alike addresses, misleading links and risky
// attachments.
func (m *MailService) CheckSecurity(ctx context.Context, id string) (SecurityReport, error) {
	if m.store == nil {
		return SecurityReport{}, errNotSignedIn
	}
	d, err := m.GetMessage(ctx, id)
	if err != nil {
		return SecurityReport{}, err
	}
	if slices.Contains(d.Labels, "SENT") || slices.Contains(d.Labels, "DRAFT") {
		return SecurityReport{Level: "ok", Findings: []SecurityFinding{}, Passed: []string{}, Skipped: "This is mail you sent."}, nil
	}

	var r reportBuilder
	auth, authErr := m.messageAuth(ctx, id)
	if authErr != nil {
		log.Printf("security checks for %s: %v", id, authErr)
		r.add("auth", SeverityInfo, "Sender checks unavailable", "Gmail's sender verification couldn't be loaded: "+authErr.Error())
	} else {
		checkAuth(&r, auth, domainOf(d.FromEmail))
	}

	wroteTo, received, err := m.store.SenderHistory(d.FromEmail, id)
	if err != nil {
		return SecurityReport{}, err
	}
	known, err := m.knownDomains()
	if err != nil {
		return SecurityReport{}, err
	}
	m.mu.Lock()
	me := m.email
	m.mu.Unlock()
	checkSender(&r, d, me, wroteTo, received, known)
	checkPressure(&r, d, !wroteTo && received == 0)
	checkLinks(&r, d.HTML)
	checkAttachments(&r, d.Attachments)
	report := r.report()
	m.noteLocalAlert(id, report.Level)
	return report, nil
}

// messageAuth returns Gmail's authentication results for a message.
func (m *MailService) messageAuth(ctx context.Context, id string) (authSummary, error) {
	if s, err := m.cachedAI(authCacheKind, id); err == nil && s != "" {
		var a authSummary
		if json.Unmarshal([]byte(s), &a) == nil {
			return a, nil
		}
	}
	info, err := m.GetMessageInfo(ctx, id)
	if err != nil {
		return authSummary{}, err
	}
	a := authSummary{Auth: info.Auth, Encrypted: info.Encrypted}
	m.cacheAI(authCacheKind, id, a)
	return a, nil
}

// knownDomains is cached for a few minutes: it reads the whole cache.
var knownDomainsCache struct {
	sync.Mutex
	at      time.Time
	store   *Store
	domains map[string]bool
}

func (m *MailService) knownDomains() (map[string]bool, error) {
	c := &knownDomainsCache
	c.Lock()
	defer c.Unlock()
	if c.store == m.store && time.Since(c.at) < 5*time.Minute {
		return c.domains, nil
	}
	d, err := m.store.KnownDomains()
	if err != nil {
		return nil, err
	}
	c.at, c.store, c.domains = time.Now(), m.store, d
	return d, nil
}

// SenderHistory reports whether you've written to email and how many other
// messages from it are in the cache (outside spam and trash).
func (s *Store) SenderHistory(email, excludeID string) (wroteTo bool, received int, err error) {
	email = strings.ToLower(email)
	err = s.db.QueryRow(`
		SELECT
			EXISTS (SELECT 1 FROM message_recipients WHERE lower(email) = ?),
			(SELECT COUNT(*) FROM messages m WHERE lower(m.from_email) = ? AND m.id <> ?
				AND NOT EXISTS (SELECT 1 FROM message_labels x
					WHERE x.message_id = m.id AND x.label_id IN ('SPAM', 'TRASH')))`,
		email, email, excludeID).Scan(&wroteTo, &received)
	return wroteTo, received, err
}

// KnownDomains returns the registrable domains you've exchanged mail with:
// those of people you've written to, and of senders with several messages
// outside spam and trash.
func (s *Store) KnownDomains() (map[string]bool, error) {
	rows, err := s.db.Query(`
		SELECT DISTINCT lower(email) FROM message_recipients
		UNION
		SELECT lower(m.from_email) FROM messages m
		WHERE m.from_email <> '' AND NOT EXISTS (SELECT 1 FROM message_labels x
			WHERE x.message_id = m.id AND x.label_id IN ('SPAM', 'TRASH'))
		GROUP BY lower(m.from_email) HAVING COUNT(*) >= 2`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var email string
		if err := rows.Scan(&email); err != nil {
			return nil, err
		}
		if d := registrable(domainOf(email)); d != "" {
			out[d] = true
		}
	}
	return out, rows.Err()
}

// --- the checks ---

type reportBuilder struct {
	findings []SecurityFinding
	passed   []string
}

func (r *reportBuilder) add(check, severity, title, detail string) {
	r.findings = append(r.findings, SecurityFinding{Check: check, Severity: severity, Title: title, Detail: detail})
}

func (r *reportBuilder) pass(s string) { r.passed = append(r.passed, s) }

var severityRank = map[string]int{SeverityInfo: 1, SeverityWarning: 2, SeverityDanger: 3}

func (r *reportBuilder) report() SecurityReport {
	out := SecurityReport{Level: "ok", Findings: r.findings, Passed: r.passed}
	if out.Findings == nil {
		out.Findings = []SecurityFinding{}
	}
	if out.Passed == nil {
		out.Passed = []string{}
	}
	// Most serious first.
	slices.SortStableFunc(out.Findings, func(a, b SecurityFinding) int {
		return severityRank[b.Severity] - severityRank[a.Severity]
	})
	warnAreas := map[string]bool{}
	for _, f := range out.Findings {
		if severityRank[f.Severity] > severityRank[out.Level] {
			out.Level = f.Severity
		}
		if f.Severity == SeverityWarning {
			warnAreas[f.Check] = true
		}
	}
	// Warnings about different things add up: a forged sender with a
	// misleading link is more than either alone.
	if out.Level == SeverityWarning && len(warnAreas) >= 2 {
		out.Level = SeverityDanger
	}
	return out
}

func checkAuth(r *reportBuilder, a authSummary, fromDomain string) {
	if a.Encrypted != nil && !*a.Encrypted {
		r.add("auth", SeverityInfo, "Not encrypted in transit",
			"The message reached Gmail without encryption (TLS), so it could have been read or changed on the way.")
	}
	if len(a.Auth) == 0 {
		return // Gmail didn't record any checks
	}
	result := map[string]string{} // method -> best result
	for _, c := range a.Auth {
		if result[c.Method] != "pass" {
			result[c.Method] = c.Result
		}
	}
	bad := func(res string) bool { return res == "fail" || res == "softfail" || res == "permerror" }
	switch {
	case result["dmarc"] == "fail":
		r.add("auth", SeverityWarning, "Sender couldn't be verified",
			fmt.Sprintf("The message says it's from %s, but it failed DMARC, the check that the From address really belongs to whoever sent it. Forged messages fail it.", fromDomain))
	case bad(result["spf"]) && result["dkim"] != "pass":
		r.add("auth", SeverityWarning, "Sender couldn't be verified",
			"It wasn't sent from a server the sender's domain allows (SPF "+result["spf"]+") and carries no valid signature (DKIM).")
	case result["dkim"] == "fail":
		r.add("auth", SeverityInfo, "Invalid signature",
			"The message's DKIM signature doesn't match its content. Mailing lists that edit messages cause this too.")
	case result["dmarc"] == "pass" || (result["spf"] == "pass" && result["dkim"] == "pass"):
		r.pass("Gmail verified that the message comes from " + fromDomain)
	}
}

var emailInText = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)

// firstMessageTitle marks mail from someone new, which the automatic AI
// check can be set to review.
const firstMessageTitle = "First message from this sender"

// Reserved names (RFC 2606) that aren't on the public suffix list but are
// used for testing and local mail.
var reservedTLDs = map[string]bool{"example": true, "test": true, "localhost": true, "local": true}

func checkSender(r *reportBuilder, d MessageDetail, me string, wroteTo bool, received int, known map[string]bool) {
	from := strings.ToLower(d.FromEmail)
	fromDomain := domainOf(from)
	fromReg := registrable(fromDomain)
	before := len(r.findings)

	// alert@emkgm.qfp: no such domain ending exists, so nobody can be
	// written to there.
	if fromDomain != "" && net.ParseIP(fromDomain) == nil {
		if suffix, icann := publicsuffix.PublicSuffix(fromDomain); !icann && !strings.Contains(suffix, ".") && !reservedTLDs[suffix] {
			r.add("sender", SeverityDanger, "Sender's address can't be real",
				fmt.Sprintf("It came from %s, but .%s isn't a real domain ending, so nobody can be reached there. Forged mail uses made-up addresses.", from, suffix))
		}
	}
	// "adrianh21" <alert@elsewhere.example> to adrianh21@gmail.com.
	if me = strings.ToLower(me); me != "" && from != me {
		local, _, _ := strings.Cut(me, "@")
		name, mine := lettersAndDigits(d.FromName), lettersAndDigits(local)
		if len(mine) >= 4 && (name == mine || (len(mine) >= 6 && strings.Contains(name, mine))) {
			r.add("sender", SeverityWarning, "Sender uses your name",
				fmt.Sprintf("The sender calls itself “%s”, like your own address, but the message came from %s. Scams do this to look like a notice about your account.", d.FromName, from))
		}
	}

	// "PayPal <service@paypal.com>" <evil@example.biz>. With no address to
	// compare against (a From header nothing could parse) there is nothing to
	// say, and the raw header would read as a name showing another address.
	if from != "" {
		if shown := emailInText.FindString(d.FromName); shown != "" && !strings.EqualFold(shown, from) {
			r.add("sender", SeverityDanger, "Sender's name shows a different address",
				fmt.Sprintf("The sender's name says %s, but the message came from %s.", shown, from))
		}
	}
	if strings.Contains(fromDomain, "xn--") {
		r.add("sender", SeverityWarning, "Sender's address uses look-alike characters",
			fmt.Sprintf("%s is written with characters from other alphabets that can look like ordinary letters.", unicodeDomain(fromDomain)))
	}
	if fromReg != "" && !known[fromReg] {
		if like := lookalikeOf(fromReg, known); like != "" {
			r.add("sender", SeverityDanger, "Sender's address imitates "+like,
				fmt.Sprintf("The message came from %s, which looks like %s, a domain you've exchanged mail with, but isn't.", unicodeDomain(fromReg), like))
		}
	}

	firstTime := !wroteTo && received == 0
	if firstTime {
		r.add("sender", SeverityInfo, firstMessageTitle,
			"You haven't written to "+from+" and have no other mail from them.")
	}
	if rt := replyToAddress(d.ReplyTo); rt != "" && !strings.EqualFold(rt, from) {
		if rtReg := registrable(domainOf(rt)); rtReg != "" && rtReg != fromReg {
			sev := SeverityInfo
			if firstTime {
				sev = SeverityWarning
			}
			r.add("sender", sev, "Replies go to a different address",
				fmt.Sprintf("Replying sends your message to %s, not to %s.", rt, from))
		}
	}

	if len(r.findings) == before {
		switch {
		case wroteTo:
			r.pass("You've written to this sender before")
		case received > 0:
			r.pass(fmt.Sprintf("You have %s from this sender", plural(received, "other message")))
		}
	}
}

func lettersAndDigits(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// pressureRE finds threats to an account and demands to act, which scams
// use to rush people.
var pressureRE = regexp.MustCompile(`(?i)\b(?:account (?:is |has been |was |will be )?(?:suspended|disabled|locked|closed|terminated|deactivated|on hold|restricted)|(?:will be|are being|is being) (?:permanently )?(?:deleted|removed|erased)|permanently deleted|verify your (?:account|identity|payment|billing)|confirm your (?:account|identity|payment|billing)|update your (?:payment|billing) (?:details|information|method)|unusual (?:sign-?in|login|activity)|action required|immediate action|final (?:notice|warning)|storage (?:is )?(?:full|running out|almost full))\b`)

// checkPressure flags threats and deadlines in mail from someone new.
func checkPressure(r *reportBuilder, d MessageDetail, firstTime bool) {
	if !firstTime {
		return // your bank telling you about your account is normal
	}
	text := d.Text
	if strings.TrimSpace(text) == "" {
		text = htmlToText(d.HTML)
	}
	if len(text) > 4000 {
		text = text[:4000]
	}
	phrase := pressureRE.FindString(d.Subject + "\n" + text)
	if phrase == "" {
		return
	}
	r.add("content", SeverityWarning, "Pressures you to act",
		fmt.Sprintf("It says “%s”. Scams threaten your account or set deadlines to rush you into clicking.", strings.Join(strings.Fields(phrase), " ")))
}

func replyToAddress(v string) string {
	if v == "" {
		return ""
	}
	if a, err := netmail.ParseAddressList(v); err == nil && len(a) > 0 {
		return strings.ToLower(a[0].Address)
	}
	return strings.ToLower(emailInText.FindString(v))
}

// Services that rewrite links to count clicks; a link shown as one site
// going through them first is normal. Only redirect hosts belong here. A
// platform that hosts anyone's pages or posts is not an exemption: a link
// that says one site and opens another one there would go unreported.
var linkTrackers = map[string]bool{
	"sendgrid.net": true, "list-manage.com": true, "mailchimp.com": true, "mcsv.net": true,
	"hubspotlinks.com": true, "hubspotemail.net": true, "hs-analytics.net": true, "mandrillapp.com": true,
	"mailgun.org": true, "sparkpostmail.com": true, "exacttarget.com": true, "rs6.net": true,
	"awstrack.me": true, "convertkit-mail.com": true, "convertkit-mail2.com": true, "ck.page": true,
	"klclick.com": true, "klclick1.com": true, "klclick2.com": true, "klclick3.com": true,
	"mlsend.com": true, "sendibt3.com": true, "urldefense.com": true, "mimecast.com": true,
	"mktoweb.com": true, "mkt.com": true,
}

var linkShorteners = map[string]bool{
	"bit.ly": true, "tinyurl.com": true, "t.co": true, "goo.gl": true, "ow.ly": true, "is.gd": true,
	"buff.ly": true, "rebrand.ly": true, "cutt.ly": true, "shorturl.at": true, "rb.gy": true,
	"tiny.cc": true, "t.ly": true, "bl.ink": true, "s.id": true,
}

// A link's text that is itself a web address, e.g. "www.bank.com/login".
var hostInText = regexp.MustCompile(`^(?:https?://)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?:[/:?#]\S*)?$`)

func checkLinks(r *reportBuilder, body string) {
	links := extractLinks(body)
	var mismatched, hidden, numeric, punycode, shortened []string
	for _, l := range links {
		u, err := url.Parse(l.href)
		if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
			continue
		}
		host := strings.ToLower(u.Hostname())
		hostReg := registrable(host)
		if hostReg == "" {
			hostReg = host // an IP address
		}
		switch {
		case u.User != nil:
			hidden = append(hidden, fmt.Sprintf("%q opens %s", u.User.Username()+"@…", host))
		case net.ParseIP(host) != nil:
			numeric = append(numeric, host)
		case strings.Contains(host, "xn--"):
			punycode = append(punycode, unicodeDomain(host))
		case linkShorteners[host]:
			shortened = append(shortened, host)
		}
		if m := hostInText.FindStringSubmatch(strings.ToLower(l.text)); m != nil && hostReg != "" {
			shown := m[1]
			if shownReg := registrable(shown); shownReg != "" && shownReg != hostReg && !linkTrackers[hostReg] {
				mismatched = append(mismatched, fmt.Sprintf("shows %s but opens %s", shown, host))
			}
		}
	}
	if len(hidden) > 0 {
		r.add("links", SeverityDanger, "A link hides where it goes",
			"The address starts with text that looks like a site but actually opens another: "+examples(hidden)+".")
	}
	if len(mismatched) > 0 {
		r.add("links", SeverityWarning, "Links don't go where they say",
			"A link "+examples(mismatched)+".")
	}
	if len(punycode) > 0 {
		r.add("links", SeverityWarning, "Links use look-alike characters",
			"These addresses use characters from other alphabets that can look like ordinary letters: "+examples(punycode)+".")
	}
	if len(numeric) > 0 {
		r.add("links", SeverityWarning, "Links go to a bare IP address",
			"Real companies link to their names, not to numbers like "+examples(numeric)+".")
	}
	if len(shortened) > 0 {
		r.add("links", SeverityInfo, "Shortened links",
			"Links through "+examples(shortened)+" hide where they finally go.")
	}
	if n := len(links); n > 0 && len(hidden)+len(mismatched)+len(punycode)+len(numeric) == 0 {
		r.pass(fmt.Sprintf("%s checked: none are disguised", plural(n, "link")))
	}
}

type link struct{ href, text string }

func extractLinks(body string) []link {
	if body == "" {
		return nil
	}
	doc, err := html.Parse(strings.NewReader(body))
	if err != nil {
		return nil
	}
	var out []link
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode && n.Data == "a" {
			for _, a := range n.Attr {
				if a.Key == "href" && strings.TrimSpace(a.Val) != "" {
					out = append(out, link{href: strings.TrimSpace(a.Val), text: strings.Join(strings.Fields(nodeText(n)), " ")})
					break
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	return out
}

func nodeText(n *html.Node) string {
	if n.Type == html.TextNode {
		return n.Data
	}
	var b strings.Builder
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		b.WriteString(nodeText(c))
		b.WriteByte(' ')
	}
	return b.String()
}

var (
	runnableExts = map[string]bool{
		"exe": true, "scr": true, "com": true, "bat": true, "cmd": true, "pif": true, "msi": true, "msix": true,
		"appx": true, "js": true, "jse": true, "vbs": true, "vbe": true, "wsf": true, "wsh": true, "hta": true,
		"ps1": true, "psm1": true, "lnk": true, "jar": true, "reg": true, "cpl": true, "msc": true, "inf": true,
		"dll": true, "sct": true, "url": true, "application": true, "appref-ms": true,
	}
	riskyExts = map[string]string{
		"html":  "opens as a web page, which can imitate a sign-in page",
		"htm":   "opens as a web page, which can imitate a sign-in page",
		"shtml": "opens as a web page, which can imitate a sign-in page",
		"svg":   "is an image that can contain links and scripts",
		"iso":   "is a disk image that can hide programs",
		"img":   "is a disk image that can hide programs",
		"vhd":   "is a disk image that can hide programs",
		"vhdx":  "is a disk image that can hide programs",
		"one":   "is a OneNote file, a common way to hide programs",
		"docm":  "is an Office file with macros, which can run code",
		"dotm":  "is an Office file with macros, which can run code",
		"xlsm":  "is an Office file with macros, which can run code",
		"xltm":  "is an Office file with macros, which can run code",
		"xlam":  "is an Office file with macros, which can run code",
		"pptm":  "is an Office file with macros, which can run code",
		"ppam":  "is an Office file with macros, which can run code",
	}
	archiveExts = map[string]bool{"zip": true, "rar": true, "7z": true, "gz": true, "tar": true, "tgz": true, "cab": true}
	// Extensions a disguised program pretends to be.
	documentExts = map[string]bool{
		"pdf": true, "doc": true, "docx": true, "xls": true, "xlsx": true, "ppt": true, "pptx": true,
		"txt": true, "jpg": true, "jpeg": true, "png": true, "gif": true, "csv": true, "rtf": true, "mp3": true, "mp4": true,
	}
)

func checkAttachments(r *reportBuilder, atts []Attachment) {
	var archives []string
	flagged := 0
	for _, a := range atts {
		name := strings.TrimSpace(a.Filename)
		if name == "" {
			continue
		}
		lower := strings.ToLower(strings.TrimRight(name, ". "))
		ext := strings.TrimPrefix(path.Ext(lower), ".")
		inner := strings.TrimPrefix(path.Ext(strings.TrimSuffix(lower, "."+ext)), ".")
		switch {
		case runnableExts[ext] && documentExts[inner]:
			flagged++
			r.add("attachments", SeverityDanger, "Attachment disguised as a document",
				fmt.Sprintf("%s looks like a .%s file but is a program (.%s). Don't open it.", name, inner, ext))
		case runnableExts[ext]:
			flagged++
			r.add("attachments", SeverityDanger, "Attachment is a program",
				fmt.Sprintf("%s can run code on your computer when opened.", name))
		case riskyExts[ext] != "":
			flagged++
			r.add("attachments", SeverityWarning, "Risky attachment",
				fmt.Sprintf("%s %s.", name, riskyExts[ext]))
		case archiveExts[ext]:
			archives = append(archives, name)
		}
	}
	if len(archives) > 0 {
		r.add("attachments", SeverityInfo, "Compressed attachment",
			examples(archives)+" can contain programs, and Uvro Mail can't see inside. Be wary if you weren't expecting it.")
	}
	if n := len(atts); n > 0 && flagged == 0 && len(archives) == 0 {
		r.pass(fmt.Sprintf("%s look like ordinary files", plural(n, "attachment")))
	}
}

// --- domains ---

// registrable returns the part of a host name someone registers, e.g.
// "mail.shop.example.co.uk" -> "example.co.uk".
func registrable(host string) string {
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	if host == "" || net.ParseIP(host) != nil {
		return ""
	}
	d, err := publicsuffix.EffectiveTLDPlusOne(host)
	if err != nil {
		return ""
	}
	return d
}

func unicodeDomain(d string) string {
	if u, err := idna.ToUnicode(d); err == nil {
		return u
	}
	return d
}

// lookalikeOf returns the known domain that domain imitates, if any: the
// same after swapping look-alike characters (paypa1.com, arnazon.com), or
// one letter off (gooogle.com).
func lookalikeOf(domain string, known map[string]bool) string {
	name, tld, _ := strings.Cut(domain, ".")
	skel := skeleton(unicodeDomain(domain))
	best := ""
	for k := range known {
		if k == domain {
			return ""
		}
		kName, kTLD, _ := strings.Cut(k, ".")
		if len(kName) < 5 {
			continue // short names are one letter off from too much
		}
		if skeleton(k) == skel || (tld == kTLD && editDistance(name, kName) == 1) {
			if best == "" || k < best {
				best = k
			}
		}
	}
	return best
}

var confusables = strings.NewReplacer(
	"rn", "m", "vv", "w", "cl", "d",
	"0", "o", "1", "l", "i", "l", "|", "l", "3", "e", "5", "s",
	// Cyrillic and Greek letters that look Latin.
	"а", "a", "е", "e", "о", "o", "р", "p", "с", "c", "у", "y", "х", "x", "і", "l", "ӏ", "l",
	"ԁ", "d", "ɡ", "g", "ο", "o", "α", "a", "ν", "v", "κ", "k", "т", "t", "м", "m", "н", "h",
)

func skeleton(s string) string {
	return confusables.Replace(strings.ToLower(s))
}

func editDistance(a, b string) int {
	ra, rb := []rune(a), []rune(b)
	prev := make([]int, len(rb)+1)
	cur := make([]int, len(rb)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(ra); i++ {
		cur[0] = i
		for j := 1; j <= len(rb); j++ {
			cost := 1
			if ra[i-1] == rb[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev, cur = cur, prev
	}
	return prev[len(rb)]
}

// examples lists up to three items.
func examples(items []string) string {
	items = slices.Compact(items)
	if len(items) > 3 {
		return strings.Join(items[:3], ", ") + fmt.Sprintf(" and %d more", len(items)-3)
	}
	return strings.Join(items, ", ")
}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return fmt.Sprintf("%d %ss", n, word)
}
