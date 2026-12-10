package mail

import (
	"cmp"
	"context"
	netmail "net/mail"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"google.golang.org/api/gmail/v1"
)

const (
	contactSuggestions    = 8
	recipientBackfill     = 500 // sent messages read once to learn who you write to
	metaRecipientBackfill = "backfill:recipients"
)

// Contact is a suggested recipient.
type Contact struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

// Addresses that only ever send automated mail.
var automatedSender = regexp.MustCompile(`^(no|do|donot)[-_.]?(not[-_.]?)?reply|^(mailer-daemon|postmaster|notifications?|bounces?)([-_.+@]|$)`)

// SearchContacts suggests recipients from the local cache: people you've
// written to first, then your Google contacts (with People on), then people
// who have written to you.
func (m *MailService) SearchContacts(query string) ([]Contact, error) {
	if m.store == nil {
		return nil, errNotSignedIn
	}
	return m.store.SearchContacts(query, contactSuggestions)
}

// SearchContacts matches every word of query against the start of a word in
// the name or address.
func (s *Store) SearchContacts(query string, limit int) ([]Contact, error) {
	words := strings.Fields(strings.ToLower(query))
	if len(words) == 0 {
		return []Contact{}, nil
	}
	const (
		fromThem = iota
		fromYou
		inContacts // your Google contacts
		emailed    // Google's "other contacts"
	)
	rows, err := s.db.Query(`
		SELECT r.email, r.name, 1, COUNT(*), MAX(m.date)
		FROM message_recipients r JOIN messages m ON m.id = r.message_id
		GROUP BY r.email, r.name
		UNION ALL
		SELECT m.from_email, m.from_name, 0, COUNT(*), MAX(m.date)
		FROM messages m
		WHERE m.from_email <> '' AND NOT EXISTS (SELECT 1 FROM message_labels x
			WHERE x.message_id = m.id AND x.label_id IN ('SENT', 'DRAFT', 'SPAM', 'TRASH'))
		GROUP BY m.from_email, m.from_name
		UNION ALL
		SELECT email, name, 2 + other, 0, 0 FROM people_emails`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type entry struct {
		Contact
		sent     int   // messages you sent them
		date     int64 // latest contact
		contact  bool  // in your Google contacts
		known    bool  // you've written to them, or they're a contact
		nameSent bool  // the name is one you used yourself
		nameDate int64
		nameMine bool // the name is the one in your contacts
	}
	byEmail := map[string]*entry{}
	for rows.Next() {
		var email, name string
		var kind, n int
		var date int64
		if err := rows.Scan(&email, &name, &kind, &n, &date); err != nil {
			return nil, err
		}
		key := strings.ToLower(email)
		e := byEmail[key]
		if e == nil {
			e = &entry{Contact: Contact{Email: key}}
			byEmail[key] = e
		}
		isSent := kind == fromYou
		switch kind {
		case fromYou:
			e.sent += n
			e.known = true
		case inContacts:
			e.contact, e.known = true, true
		case emailed:
			e.known = true
		}
		e.date = max(e.date, date)
		// Names a sender picks for themselves are shown next to the address,
		// so ignore ones posing as an address, and prefer the name in your
		// contacts, then names you've used.
		if name == "" || strings.Contains(name, "@") || e.nameMine {
			continue
		}
		if kind == inContacts {
			e.Name, e.nameMine = name, true
			continue
		}
		if e.Name == "" || (isSent && !e.nameSent) || (isSent == e.nameSent && date > e.nameDate) {
			e.Name, e.nameSent, e.nameDate = name, isSent, date
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	var found []*entry
	for _, e := range byEmail {
		if !e.known && automatedSender.MatchString(e.Email) {
			continue
		}
		if matchesContact(e.Contact, words) {
			found = append(found, e)
		}
	}
	slices.SortFunc(found, func(a, b *entry) int {
		return cmp.Or(cmp.Compare(b.sent, a.sent), boolCmp(b.contact, a.contact), cmp.Compare(b.date, a.date), cmp.Compare(a.Email, b.Email))
	})
	out := make([]Contact, 0, limit)
	for _, e := range found[:min(limit, len(found))] {
		out = append(out, e.Contact)
	}
	return out, nil
}

// boolCmp orders false before true.
func boolCmp(a, b bool) int {
	switch {
	case a == b:
		return 0
	case a:
		return 1
	}
	return -1
}

func matchesContact(c Contact, words []string) bool {
	parts := strings.FieldsFunc(strings.ToLower(c.Name)+" "+c.Email, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r)
	})
	parts = append(parts, c.Email)
	_, domain, _ := strings.Cut(c.Email, "@")
	parts = append(parts, domain, "@"+domain)
	for _, w := range words {
		if !slices.ContainsFunc(parts, func(p string) bool { return strings.HasPrefix(p, w) }) {
			return false
		}
	}
	return true
}

// sentRecipients lists who a sent message was addressed to (nil for others).
func sentRecipients(msg *gmail.Message) []Contact {
	if !slices.Contains(msg.LabelIds, "SENT") {
		return nil
	}
	out := []Contact{}
	for _, h := range []string{"To", "Cc"} {
		list, err := netmail.ParseAddressList(header(msg, h))
		if err != nil {
			continue
		}
		for _, a := range list {
			out = append(out, Contact{Name: a.Name, Email: strings.ToLower(a.Address)})
		}
	}
	return out
}

// backfillRecipients learns, once per cache, who recent sent mail went to.
// Newer sent messages are picked up by the normal sync.
func (s *syncer) backfillRecipients(ctx context.Context) error {
	s.run.Lock()
	defer s.run.Unlock()
	if _, done, err := s.store.getMeta(metaRecipientBackfill); err != nil || done {
		return err
	}
	if _, synced, err := s.store.getMetaUint(metaHistoryID); err != nil || !synced {
		return err
	}
	ids, err := s.listIDs(ctx, "SENT", recipientBackfill)
	if err != nil {
		return err
	}
	have, err := s.store.withRecipients()
	if err != nil {
		return err
	}
	ids = slices.DeleteFunc(ids, func(id string) bool { return have[id] })
	err = s.fetchAndStore(ctx, ids, "recipients")
	s.setStatus(func(st *SyncStatus) { st.State, st.Phase, st.Done, st.Total = "idle", "", 0, 0 })
	if err != nil {
		return err
	}
	return s.store.setMeta(metaRecipientBackfill, "1")
}

// withRecipients returns the ids of messages whose recipients are stored.
func (s *Store) withRecipients() (map[string]bool, error) {
	rows, err := s.db.Query(`SELECT DISTINCT message_id FROM message_recipients`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}
