package mail

import (
	"net"
	"testing"
)

// RFC 2369 delimits entries with <...> so a URL may contain a comma; splitting
// the header on commas cut such a URL in half and lost the unsubscribe link.
func TestParseListUnsubscribeKeepsCommasInURLs(t *testing.T) {
	u := parseListUnsubscribe("<https://list.example/u?id=1,2>, <mailto:leave@list.example>", "")
	if u == nil || u.URL != "https://list.example/u?id=1,2" || u.Mailto != "mailto:leave@list.example" {
		t.Errorf("parsed = %+v", u)
	}
	if u := parseListUnsubscribe("<https://list.example/u>", "List-Unsubscribe=One-Click"); u == nil || !u.OneClick {
		t.Errorf("one-click = %+v", u)
	}
	if u := parseListUnsubscribe("no brackets here", ""); u != nil {
		t.Errorf("junk = %+v", u)
	}
}

// A name that resolves to a private address must not be dialled: checking the
// name alone let a message post to a service on this computer or the LAN.
func TestPublicAddrRejectsLocalAddresses(t *testing.T) {
	for ip, want := range map[string]bool{
		"127.0.0.1": false, "10.1.2.3": false, "192.168.0.5": false, "172.16.0.1": false,
		"169.254.1.1": false, "::1": false, "fe80::1": false, "::ffff:127.0.0.1": false,
		"0.0.0.0": false, "93.184.216.34": true, "2606:2800:220:1::1": true,
	} {
		if got := publicAddr(net.ParseIP(ip)); got != want {
			t.Errorf("publicAddr(%s) = %v, want %v", ip, got, want)
		}
	}
}

func TestPublicHostRejectsLocalNames(t *testing.T) {
	for host, want := range map[string]bool{
		"localhost": false, "printer.local": false, "box.localhost": false,
		"127.0.0.1": false, "10.0.0.1": false, "example.com": true,
	} {
		if got := publicHost(host); got != want {
			t.Errorf("publicHost(%q) = %v, want %v", host, got, want)
		}
	}
}

// A From header nothing can parse leaves no address to compare against, so it
// must not be reported as a name showing a different address.
func TestCheckSenderWithoutAnAddress(t *testing.T) {
	r := &reportBuilder{}
	checkSender(r, MessageDetail{FromName: "John Doe <john@example.com>,", FromEmail: ""}, "me@example.com", false, 0, map[string]bool{})
	for _, f := range r.findings {
		if f.Title == "Sender's name shows a different address" {
			t.Errorf("unparsable From flagged: %+v", f)
		}
	}

	// A real mismatch is still reported.
	r = &reportBuilder{}
	checkSender(r, MessageDetail{FromName: "PayPal <service@paypal.com>", FromEmail: "evil@example.biz"}, "me@example.com", false, 0, map[string]bool{})
	found := false
	for _, f := range r.findings {
		if f.Title == "Sender's name shows a different address" {
			found = true
		}
	}
	if !found {
		t.Error("a genuine name/address mismatch went unreported")
	}
}

// A Received line the sender added below Gmail's own headers says nothing
// about the last hop.
func TestAnalyzeHeadersIgnoresForgedReceived(t *testing.T) {
	info := &MessageInfo{Headers: []Header{
		{Name: "Received", Value: "by 2002:a05:6a10:1234 with SMTP id abc; Mon, 30 Nov 2026 09:00:01 -0800"},
		{Name: "Authentication-Results", Value: "mx.google.com; spf=pass"},
		{Name: "Received", Value: "from evil by mx.google.com with ESMTPS id x; Mon, 30 Nov 2026 09:00:00 -0800"},
	}}
	analyzeHeaders(info)
	if info.Encrypted != nil {
		t.Errorf("a forged Received line set encrypted = %v", *info.Encrypted)
	}
}

func TestCleanHeaderValue(t *testing.T) {
	if got := cleanHeaderValue("a\r\nBcc: x@y.z"); got != "a  Bcc: x@y.z" {
		t.Errorf("cleaned = %q", got)
	}
	if got := cleanHeaderValue("plain"); got != "plain" {
		t.Errorf("cleaned = %q", got)
	}
}

// With no address there is nothing to write to, and "<>" is not an address.
func TestFormatAddressWithoutAnAddress(t *testing.T) {
	if got := formatAddress("John Doe <john@example.com>,", ""); got != "John Doe <john@example.com>," {
		t.Errorf("formatAddress = %q", got)
	}
	if got := formatAddress("Ann", "ann@example.com"); got != "Ann <ann@example.com>" {
		t.Errorf("formatAddress = %q", got)
	}
	if got := formatAddress("", "ann@example.com"); got != "ann@example.com" {
		t.Errorf("formatAddress = %q", got)
	}
}

// A link that says one site and opens another is still reported when the real
// host is a platform that merely hosts anyone's pages.
func TestCheckLinksReportsMismatchOnHostingPlatforms(t *testing.T) {
	for _, host := range []string{"linkedin.com", "google.com", "substack.com", "eventbrite.com"} {
		r := &reportBuilder{}
		checkLinks(r, "<a href='https://www."+host+"/x'>www.paypal.com/login</a>")
		reported := false
		for _, f := range r.findings {
			if f.Title == "Links don't go where they say" {
				reported = true
			}
		}
		if !reported {
			t.Errorf("a link showing paypal.com but opening %s went unreported", host)
		}
	}
	// A real click tracker is still exempt.
	r := &reportBuilder{}
	checkLinks(r, "<a href='https://u123.sendgrid.net/ls/click?upn=x'>www.shop.example/sale</a>")
	for _, f := range r.findings {
		if f.Title == "Links don't go where they say" {
			t.Errorf("a click-tracker link was reported: %+v", f)
		}
	}
}
