package mail

import "strings"

// With several accounts, every ID the app sees says whose it is:
// "<account>:<id>" (Gmail, Calendar and People IDs never contain a colon).
// Gmail's own labels (INBOX, UNREAD, CATEGORY_…) stay as they are, so the app
// can test for them; your labels ("Label_…") are tagged like the rest. An
// account in tests has no key and its IDs stay plain.

const (
	idSep           = ":"
	firstAccountKey = "1"
)

// q tags one of the account's IDs.
func (m *account) q(id string) string { return tagID(m.key, id) }

func tagID(key, id string) string {
	if key == "" || id == "" {
		return id
	}
	return key + idSep + id
}

func tagIDs(key string, ids []string) []string {
	if key == "" || ids == nil {
		return ids
	}
	out := make([]string, len(ids))
	for i, id := range ids {
		out[i] = tagID(key, id)
	}
	return out
}

// splitID is a tagged ID's account and the account's own ID; ok is false for
// an untagged one.
func splitID(id string) (key, own string, ok bool) {
	key, own, ok = strings.Cut(id, idSep)
	if !ok || key == "" {
		return "", id, false
	}
	return key, own, true
}

// isUserLabel tells your labels from Gmail's own.
func isUserLabel(id string) bool { return strings.HasPrefix(id, "Label_") }

func tagLabel(key, id string) string {
	if isUserLabel(id) {
		return tagID(key, id)
	}
	return id
}

func tagLabels(key string, ids []string) []string {
	if key == "" || ids == nil {
		return ids
	}
	out := make([]string, len(ids))
	for i, id := range ids {
		out[i] = tagLabel(key, id)
	}
	return out
}

// ownLabel is a label as its account knows it: Gmail's own as they are,
// yours without the tag.
func ownLabel(id string) string {
	if _, own, ok := splitID(id); ok {
		return own
	}
	return id
}

func ownLabels(ids []string) []string {
	if ids == nil {
		return nil
	}
	out := make([]string, len(ids))
	for i, id := range ids {
		out[i] = ownLabel(id)
	}
	return out
}

func tagThread(key string, t *Thread) *Thread {
	if t == nil || key == "" {
		return t
	}
	c := *t
	c.IDs = tagIDs(key, t.IDs)
	c.UnreadIDs = tagIDs(key, t.UnreadIDs)
	c.ReplyTo = tagID(key, t.ReplyTo)
	return &c
}

func tagSummary(key string, s MessageSummary) MessageSummary {
	if key == "" {
		return s
	}
	s.Account = key
	s.ID = tagID(key, s.ID)
	s.ThreadID = tagID(key, s.ThreadID)
	s.Labels = tagLabels(key, s.Labels)
	s.Thread = tagThread(key, s.Thread)
	return s
}

func tagSummaries(key string, list []MessageSummary) []MessageSummary {
	if key == "" || list == nil {
		return list
	}
	out := make([]MessageSummary, len(list))
	for i, s := range list {
		out[i] = tagSummary(key, s)
	}
	return out
}

func tagDetail(key string, d MessageDetail) MessageDetail {
	if key == "" {
		return d
	}
	d.Account = key
	d.ID = tagID(key, d.ID)
	d.ThreadID = tagID(key, d.ThreadID)
	d.Labels = tagLabels(key, d.Labels)
	if d.Invite != nil {
		inv := *d.Invite
		inv.Account = key
		d.Invite = &inv
	}
	return d
}

func tagDraft(key string, d Draft) Draft {
	if key == "" {
		return d
	}
	d.Account = key
	d.DraftID = tagID(key, d.DraftID)
	d.ThreadID = tagID(key, d.ThreadID)
	return d
}

// ownDraft is a draft as its account knows it.
func ownDraft(d Draft) Draft {
	d.Account = ""
	if _, own, ok := splitID(d.DraftID); ok {
		d.DraftID = own
	}
	if _, own, ok := splitID(d.ThreadID); ok {
		d.ThreadID = own
	}
	return d
}

func tagLabelList(key string, list []Label) []Label {
	if key == "" || list == nil {
		return list
	}
	out := make([]Label, len(list))
	for i, l := range list {
		l.ID = tagLabel(key, l.ID)
		l.Account = key
		out[i] = l
	}
	return out
}

// announceNew tells the app about new mail in the inbox.
func (m *account) announceNew(msgs []MessageSummary) {
	emit[[]MessageSummary](EventNewMail)(tagSummaries(m.key, msgs))
}
