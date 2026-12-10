package mail

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"google.golang.org/api/gmail/v1"
)

// Rules are Gmail filters, so they keep working in Gmail on the web and on
// your phone. Managing filters needs the gmail.settings.basic scope, which
// sign-ins before rules existed didn't ask for.

// ErrNeedsRulesAccess means the sign-in predates rules; signing in again
// grants the permission.
var ErrNeedsRulesAccess = errors.New("sign in again to allow Uvro Mail to manage your Gmail filters")

// Rule is a Gmail filter. The app creates rules for one sender; others made
// in Gmail are listed with their criteria in Query.
type Rule struct {
	Account string `json:"account"` // whose rule it is
	ID      string `json:"id"`
	// From is the sender the rule is for ("" when it matches otherwise).
	From string `json:"from"`
	// Query describes any other criteria, as Gmail search words.
	Query     string   `json:"query"`
	LabelIDs  []string `json:"labelIds"` // user labels to add
	Archive   bool     `json:"archive"`  // skip the inbox
	MarkRead  bool     `json:"markRead"`
	Star      bool     `json:"star"`
	NeverSpam bool     `json:"neverSpam"`
	Trash     bool     `json:"trash"`
	// Forward is the address matching mail is forwarded to, if any (made
	// in Gmail; shown, not changed).
	Forward string `json:"forward"`
}

// CreateRule makes a Gmail filter for mail from r.From. With existing set,
// it's also applied to the matching mail already here.
func (m *account) CreateRule(ctx context.Context, r Rule, existing bool) error {
	gm, err := m.client()
	if err != nil {
		return err
	}
	from := strings.TrimSpace(r.From)
	if from == "" || strings.ContainsAny(from, " \t\r\n") {
		return errors.New("enter a sender's email address or domain")
	}
	add, remove := ruleLabels(r)
	if len(add) == 0 && len(remove) == 0 {
		return errors.New("pick at least one thing to do")
	}
	f := &gmail.Filter{
		Criteria: &gmail.FilterCriteria{From: from},
		Action:   &gmail.FilterAction{AddLabelIds: add, RemoveLabelIds: remove},
	}
	if _, err := gm.Users.Settings.Filters.Create("me", f).Context(ctx).Do(); err != nil {
		if insufficientScope(err) {
			return ErrNeedsRulesAccess
		}
		return fmt.Errorf("create rule: %w", err)
	}
	if existing {
		return m.applyRule(ctx, from, r)
	}
	return nil
}

// ListRules returns your Gmail filters.
func (m *account) ListRules(ctx context.Context) ([]Rule, error) {
	gm, err := m.client()
	if err != nil {
		return nil, err
	}
	resp, err := withQuickRetry(ctx, gm.Users.Settings.Filters.List("me").Context(ctx).Do)
	if err != nil {
		if insufficientScope(err) {
			return nil, ErrNeedsRulesAccess
		}
		return nil, fmt.Errorf("list rules: %w", err)
	}
	out := make([]Rule, 0, len(resp.Filter))
	for _, f := range resp.Filter {
		out = append(out, ruleOf(f))
	}
	return out, nil
}

// DeleteRule deletes a Gmail filter. Mail it already sorted stays where it is.
func (m *account) DeleteRule(ctx context.Context, id string) error {
	gm, err := m.client()
	if err != nil {
		return err
	}
	err = gm.Users.Settings.Filters.Delete("me", id).Context(ctx).Do()
	switch {
	case err == nil, isNotFound(err):
		return nil
	case insufficientScope(err):
		return ErrNeedsRulesAccess
	default:
		return fmt.Errorf("delete rule: %w", err)
	}
}

func ruleLabels(r Rule) (add, remove []string) {
	for _, l := range r.LabelIDs {
		if l != "" && !isSystemLabel(l) {
			add = append(add, l)
		}
	}
	if r.Star {
		add = append(add, "STARRED")
	}
	if r.Trash {
		add = append(add, "TRASH")
	}
	if r.Archive {
		remove = append(remove, "INBOX")
	}
	if r.MarkRead {
		remove = append(remove, "UNREAD")
	}
	if r.NeverSpam {
		remove = append(remove, "SPAM")
	}
	return add, remove
}

func isSystemLabel(id string) bool {
	return id == strings.ToUpper(id) && !strings.HasPrefix(id, "Label_")
}

func ruleOf(f *gmail.Filter) Rule {
	r := Rule{ID: f.Id}
	if c := f.Criteria; c != nil {
		r.From = c.From
		var q []string
		add := func(k, v string) {
			if v != "" {
				q = append(q, k+v)
			}
		}
		add("to:", c.To)
		add("subject:", c.Subject)
		add("", c.Query)
		if c.NegatedQuery != "" {
			q = append(q, "-("+c.NegatedQuery+")")
		}
		if c.HasAttachment {
			q = append(q, "has:attachment")
		}
		r.Query = strings.Join(q, " ")
	}
	if a := f.Action; a != nil {
		for _, l := range a.AddLabelIds {
			switch l {
			case "STARRED":
				r.Star = true
			case "TRASH":
				r.Trash = true
			default:
				if !isSystemLabel(l) {
					r.LabelIDs = append(r.LabelIDs, l)
				}
			}
		}
		r.Archive = slices.Contains(a.RemoveLabelIds, "INBOX")
		r.MarkRead = slices.Contains(a.RemoveLabelIds, "UNREAD")
		r.NeverSpam = slices.Contains(a.RemoveLabelIds, "SPAM")
		r.Forward = a.Forward
	}
	if r.LabelIDs == nil {
		r.LabelIDs = []string{}
	}
	return r
}

// applyRule does what a new rule does to the mail already cached.
func (m *account) applyRule(ctx context.Context, from string, r Rule) error {
	ids, spam, err := m.store.fromSender(from)
	if err != nil {
		return err
	}
	if r.NeverSpam && len(spam) > 0 {
		if err := m.ModifyLabels(ctx, spam, []string{"INBOX"}, []string{"SPAM"}); err != nil {
			return err
		}
		ids = append(ids, spam...)
	}
	if len(ids) == 0 {
		return nil
	}
	if r.Trash {
		return m.Trash(ctx, ids)
	}
	add, remove := ruleLabels(Rule{LabelIDs: r.LabelIDs, Star: r.Star, Archive: r.Archive, MarkRead: r.MarkRead})
	if len(add) == 0 && len(remove) == 0 {
		return nil
	}
	return m.ModifyLabels(ctx, ids, add, remove)
}

// fromSender returns cached mail from an address (or, for "@domain" or
// "domain", anyone there): outside spam and trash, and in spam.
func (s *Store) fromSender(from string) (ids, spam []string, err error) {
	from = strings.ToLower(strings.TrimSpace(from))
	cond, arg := `lower(m.from_email) = ?`, from
	if strings.HasPrefix(from, "@") || !strings.Contains(from, "@") {
		cond, arg = `lower(m.from_email) LIKE ? ESCAPE '\'`, "%@"+likeEscape(strings.TrimPrefix(from, "@"))
	}
	rows, err := s.db.Query(`SELECT m.id,
		EXISTS(SELECT 1 FROM message_labels x WHERE x.message_id = m.id AND x.label_id = 'SPAM'),
		EXISTS(SELECT 1 FROM message_labels x WHERE x.message_id = m.id AND x.label_id = 'TRASH')
		FROM messages m WHERE `+cond, arg)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		var inSpam, inTrash bool
		if err := rows.Scan(&id, &inSpam, &inTrash); err != nil {
			return nil, nil, err
		}
		switch {
		case inTrash:
		case inSpam:
			spam = append(spam, id)
		default:
			ids = append(ids, id)
		}
	}
	return ids, spam, rows.Err()
}

func likeEscape(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}
