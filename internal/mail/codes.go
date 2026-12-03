package mail

import (
	"html"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// One-time codes: verification and sign-in emails get a "Copy code" bar.
// Detection is deliberately cautious; showing nothing is better than
// offering an order number or a discount code.

const (
	maxCodeScan    = 6000 // codes come near the top
	codeAfterRange = 80   // "Your code is: 123456"
	codeBeforeMax  = 40   // "123456 is your verification code"
)

var (
	// codeWordRE finds words that announce a code, with the word before
	// them (to tell "promo code" from "security code").
	codeWordRE = regexp.MustCompile(`(?i)(?:\b([\p{L}]+)[\s:-]+)?\b(codes?|passcodes?|otp|one[- ]time (?:password|passcode|pin)|verification|pin|código|codigo|codice|kod|bestätigungscode|sicherheitscode|verificatiecode)\b`)
	// codeCandidateRE finds things that look like codes: 4–8 digits (also
	// "123 456" and "G-123456"), or 6–8 capitals and digits.
	codeCandidateRE = regexp.MustCompile(`\b(?:[A-Z]{1,3}-)?\d{4,8}\b|\b\d{3}[ -]\d{3}\b|\b[A-Z0-9]{6,8}\b`)
	// promoRE marks marketing around a candidate.
	promoRE = regexp.MustCompile(`(?i)\d+\s?%|\boff\b|discount|promo|coupon|voucher|\bsale\b|\bsave\b|checkout`)
	yearRE  = regexp.MustCompile(`^(19|20)\d\d$`)
)

// Words before "code" that mean it isn't a one-time code.
var notOneTime = []string{
	"promo", "promotional", "promotion", "discount", "coupon", "voucher", "gift", "referral", "invite",
	"invitation", "tracking", "postal", "post", "zip", "area", "country", "qr", "error", "status", "reference",
	"source", "sort", "tax", "product", "offer", "dress", "bar", "redeem", "redemption", "discount",
}

// findCode returns the one-time code in a message, or "" if there's none
// (or it's unclear which number is the code).
func findCode(d MessageDetail) string {
	if slices.Contains(d.Labels, "SENT") || slices.Contains(d.Labels, "DRAFT") {
		return ""
	}
	text := d.Subject + "\n" + d.Text
	if strings.TrimSpace(d.Text) == "" && d.HTML != "" {
		text = d.Subject + "\n" + htmlToText(d.HTML)
	}
	if len(text) > maxCodeScan {
		text = text[:maxCodeScan]
		for !utf8.ValidString(text) {
			text = text[:len(text)-1]
		}
	}
	text = strings.NewReplacer(" ", " ", "\r\n", "\n").Replace(text)
	return findCodeIn(text)
}

func findCodeIn(text string) string {
	type span struct{ start, end int }
	var words []span
	for _, m := range codeWordRE.FindAllStringSubmatchIndex(text, -1) {
		if m[2] >= 0 && slices.Contains(notOneTime, strings.ToLower(text[m[2]:m[3]])) {
			continue
		}
		words = append(words, span{m[4], m[5]})
	}
	if len(words) == 0 {
		return ""
	}

	best, bestDist, tie := "", -1, false
	for _, m := range codeCandidateRE.FindAllStringIndex(text, -1) {
		raw := text[m[0]:m[1]]
		if !plausibleCode(text, m[0], m[1]) {
			continue
		}
		dist := -1
		for _, w := range words {
			var d int
			switch {
			case w.end <= m[0] && m[0]-w.end <= codeAfterRange:
				d = m[0] - w.end
			case m[1] <= w.start && w.start-m[1] <= codeBeforeMax:
				d = w.start - m[1] + 10 // codes usually follow the words
			default:
				continue
			}
			if dist < 0 || d < dist {
				dist = d
			}
		}
		if dist < 0 {
			continue
		}
		code := normalizeCode(raw)
		switch {
		case bestDist < 0 || dist < bestDist:
			best, bestDist, tie = code, dist, false
		case dist == bestDist && code != best:
			tie = true
		}
	}
	if tie {
		return ""
	}
	return best
}

// plausibleCode rules out years, amounts, times, dates, phone numbers,
// words in capitals and marketing.
func plausibleCode(text string, start, end int) bool {
	raw := text[start:end]
	digits, letters := 0, 0
	for _, r := range raw {
		switch {
		case unicode.IsDigit(r):
			digits++
		case unicode.IsLetter(r):
			letters++
		}
	}
	if digits == 0 {
		return false // a word in capitals
	}
	if yearRE.MatchString(raw) {
		return false
	}
	before, _ := utf8.DecodeLastRuneInString(text[:start])
	after, _ := utf8.DecodeRuneInString(text[end:])
	if strings.ContainsRune("$€£¥#+@/\\.,=&?", before) || strings.ContainsRune("%/\\", after) {
		return false
	}
	// Part of a longer number: 555-123-4567, 1.234.567, 12:30.
	if strings.ContainsRune("-. :", before) && start >= 2 && isDigitByte(text[start-2]) {
		return false
	}
	if strings.ContainsRune("-.,:", after) && end+1 < len(text) && isDigitByte(text[end+1]) {
		return false
	}
	if after == ' ' && end+1 < len(text) && isDigitByte(text[end+1]) && digits >= 3 {
		return false // "123 456 789"
	}
	lo, hi := max(start-50, 0), min(end+50, len(text))
	return !promoRE.MatchString(text[lo:start]) && !promoRE.MatchString(text[end:hi])
}

func isDigitByte(b byte) bool { return '0' <= b && b <= '9' }

// normalizeCode drops the space or dash in "123 456" so it pastes as typed.
func normalizeCode(raw string) string {
	if len(raw) == 7 && (raw[3] == ' ' || raw[3] == '-') && isDigitByte(raw[0]) {
		return raw[:3] + raw[4:]
	}
	return raw
}

var htmlBlockRE = regexp.MustCompile(`(?i)<(br|/p|/div|/tr|/td|/h\d|/li|/table)[^>]*>`)

// htmlToText is a rough plain-text version of an HTML body, with line breaks
// where blocks end.
func htmlToText(s string) string {
	s = htmlBlockRE.ReplaceAllString(s, "\n")
	s = tagRE.ReplaceAllString(s, " ")
	return html.UnescapeString(s)
}
