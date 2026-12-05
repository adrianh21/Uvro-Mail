package mail

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

// ListOptions picks the order of a view and narrows it down.
type ListOptions struct {
	// Sort is "newest" (the default), "oldest" or "sender" (A to Z, then
	// newest first).
	Sort string `json:"sort"`
	// Filters keep only messages that match all of them: "unread",
	// "starred" and "suspicious" (flagged by the security checks). In
	// conversations, a thread matches when any of its messages does.
	Filters []string `json:"filters"`

	threads bool   // the rows stand for conversations
	scope   string // for conversations: "SPAM", "TRASH" or "" (everything else)
}

const (
	SortNewest = "newest"
	SortOldest = "oldest"
	SortSender = "sender"
)

var listFilters = map[string]string{
	"unread":     `EXISTS(SELECT 1 FROM message_labels f WHERE f.message_id = %[1]s.id AND f.label_id = 'UNREAD')`,
	"starred":    `EXISTS(SELECT 1 FROM message_labels f WHERE f.message_id = %[1]s.id AND f.label_id = 'STARRED')`,
	"suspicious": `EXISTS(SELECT 1 FROM ai_results f WHERE f.message_id = %[1]s.id AND f.kind = 'alert' AND f.result IN ('warning', 'danger'))`,
}

// senderKey is what "sender" sorts by: the name, else the address.
const senderKey = `lower(CASE WHEN m.from_name <> '' THEN m.from_name ELSE m.from_email END)`

func (o ListOptions) normalized() (ListOptions, error) {
	switch o.Sort {
	case "":
		o.Sort = SortNewest
	case SortNewest, SortOldest, SortSender:
	default:
		return o, fmt.Errorf("unknown sort %q", o.Sort)
	}
	fs := []string{}
	for _, f := range o.Filters {
		if _, ok := listFilters[f]; !ok {
			return o, fmt.Errorf("unknown filter %q", f)
		}
		if !slices.Contains(fs, f) {
			fs = append(fs, f)
		}
	}
	o.Filters = fs
	return o, nil
}

// filterSQL is the condition the filters put on m. For conversations, any
// message of m's thread in the same scope may match.
func (o ListOptions) filterSQL() string {
	conds := []string{"1"}
	inScope := `NOT EXISTS(SELECT 1 FROM message_labels s WHERE s.message_id = t.id AND s.label_id IN ('SPAM', 'TRASH'))`
	if o.scope != "" {
		inScope = `EXISTS(SELECT 1 FROM message_labels s WHERE s.message_id = t.id AND s.label_id = '` + o.scope + `')`
	}
	for _, f := range o.Filters {
		c := fmt.Sprintf(listFilters[f], "m")
		if o.threads {
			c = `EXISTS(SELECT 1 FROM messages t WHERE t.thread_id = m.thread_id AND ` + inScope + ` AND ` + fmt.Sprintf(listFilters[f], "t") + `)`
		}
		conds = append(conds, c)
	}
	return strings.Join(conds, " AND ")
}

// listCursor is where the next page starts: just after this row. It carries
// the order it was made in, so a cursor from another sort can't be read as a
// position in this one.
type listCursor struct {
	Sort string `json:"s,omitempty"`
	Key  string `json:"k,omitempty"` // the sender key, when sorting by sender
	Date int64  `json:"d"`
	ID   string `json:"i"`
}

func (c listCursor) encode() string {
	b, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(b)
}

func decodeCursor(s string) (listCursor, bool) {
	var c listCursor
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || s == "" || json.Unmarshal(b, &c) != nil {
		return listCursor{}, false
	}
	return c, true
}

// orderSQL returns the ORDER BY clause and the condition (with its
// arguments) for rows after c.
func (o ListOptions) orderSQL(c listCursor) (order, after string, args []any) {
	switch o.Sort {
	case SortOldest:
		return `m.date ASC, m.id ASC`,
			`(m.date > ? OR (m.date = ? AND m.id > ?))`, []any{c.Date, c.Date, c.ID}
	case SortSender:
		return senderKey + ` ASC, m.date DESC, m.id DESC`,
			`(` + senderKey + ` > ? OR (` + senderKey + ` = ? AND (m.date < ? OR (m.date = ? AND m.id < ?))))`,
			[]any{c.Key, c.Key, c.Date, c.Date, c.ID}
	}
	return `m.date DESC, m.id DESC`,
		`(m.date < ? OR (m.date = ? AND m.id < ?))`, []any{c.Date, c.Date, c.ID}
}

// cursorAfter is the cursor for the page after msg.
func (o ListOptions) cursorAfter(msg MessageSummary) string {
	c := listCursor{Sort: o.Sort, Date: msg.Date, ID: msg.ID}
	if o.Sort == SortSender {
		name := msg.FromName
		if name == "" {
			name = msg.FromEmail
		}
		c.Key = sqliteLower(name)
	}
	return c.encode()
}

// sqliteLower matches SQLite's built-in lower(), which only folds ASCII.
func sqliteLower(s string) string {
	b := []byte(s)
	for i, ch := range b {
		if 'A' <= ch && ch <= 'Z' {
			b[i] = ch + 'a' - 'A'
		}
	}
	return string(b)
}
