package mail

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"google.golang.org/api/people/v1"
)

// People (optional): your Google contacts, beside Mail and Calendar. They're
// kept on this computer, for the People list, the contact card of a sender
// and recipient suggestions, and refreshed from Google when People is
// opened and every few hours. "Other contacts" (people you've emailed, as
// Google keeps them) are listed too, read-only.

const (
	// EventPeopleChanged is pushed when the contacts saved here changed.
	EventPeopleChanged = "people:changed"

	personFields      = "names,emailAddresses,phoneNumbers,organizations,addresses,birthdays,biographies,urls,metadata"
	otherPersonFields = "names,emailAddresses,phoneNumbers,metadata"
	// The fields the app edits; the others are kept as they are.
	editedPersonFields = "names,emailAddresses,phoneNumbers,organizations,birthdays,biographies"

	metaPeopleRefresh = "people_refreshed"
	peopleFreshFor    = time.Minute     // asked again no sooner than this
	peopleStaleAfter  = 6 * time.Hour   // refreshed in the background after this
	peopleRefreshTime = 2 * time.Minute // the longest a background refresh may take

	maxActivity = 8 // messages and events shown for a person
)

// peopleScopes are added to the sign-in while People is on: your contacts,
// to read and change, and the people you've emailed, to read.
var peopleScopes = []string{people.ContactsScope, people.ContactsOtherReadonlyScope}

// ErrPeopleOffline means Google couldn't be reached; the contacts saved on
// this computer are shown meanwhile.
var ErrPeopleOffline = errors.New("can't reach Google Contacts right now; showing the contacts saved on this computer")

func init() {
	application.RegisterEvent[int64](EventPeopleChanged)
}

// peopleAccount is the People part of the app. It shares the Google sign-in
// with account.
type peopleAccount struct {
	m   *account
	cal *calAccount // for the events you share with someone

	refresh   sync.Mutex // one refresh at a time
	mu        sync.Mutex
	refreshed time.Time // the last refresh from Google
}

func newPeopleAccount(m *account, cal *calAccount) *peopleAccount {
	return &peopleAccount{m: m, cal: cal}
}

// Labeled is an address, phone number or website, with what kind it is
// ("home", "work", "mobile"…, as Google gives it).
type Labeled struct {
	Value string `json:"value"`
	Type  string `json:"type"`
}

// Person is a contact.
type Person struct {
	Account string `json:"account"` // whose contact it is
	// ResourceName is Google's name for the contact: people/… for your
	// contacts, otherContacts/… for the others.
	ResourceName string `json:"resourceName"`
	Etag         string `json:"etag"`
	// Other marks people you've emailed who aren't in your contacts; they
	// can't be changed, only added to your contacts.
	Other      bool      `json:"other"`
	Name       string    `json:"name"` // as shown, "" if there's none
	GivenName  string    `json:"givenName"`
	FamilyName string    `json:"familyName"`
	Emails     []Labeled `json:"emails"`
	Phones     []Labeled `json:"phones"`
	Addresses  []Labeled `json:"addresses"`
	Websites   []Labeled `json:"websites"`
	Company    string    `json:"company"`
	JobTitle   string    `json:"jobTitle"`
	// Birthday is YYYY-MM-DD, or --MM-DD when the year isn't known.
	Birthday string `json:"birthday"`
	Notes    string `json:"notes"`
}

// PersonInput is a contact as the editor sends it.
type PersonInput struct {
	// Account is where a new contact goes ("" for the first account).
	Account string `json:"account"`
	// ResourceName is "" for a new contact.
	ResourceName string    `json:"resourceName"`
	GivenName    string    `json:"givenName"`
	FamilyName   string    `json:"familyName"`
	Emails       []Labeled `json:"emails"`
	Phones       []Labeled `json:"phones"`
	Company      string    `json:"company"`
	JobTitle     string    `json:"jobTitle"`
	Birthday     string    `json:"birthday"`
	Notes        string    `json:"notes"`
}

// PersonActivity is what you have to do with someone: recent mail and
// coming events.
type PersonActivity struct {
	Messages []MessageSummary `json:"messages"`
	Events   []CalEvent       `json:"events"`
}

// SetPeople turns People on or off (the setting lives with the app's
// preferences). Turning it off forgets the contacts saved here.
func (p *peopleAccount) SetPeople(on bool) {
	was := p.m.peopleOn.Swap(on)
	switch {
	case on && !was:
		if p.stale() {
			go func() {
				ctx, cancel := context.WithTimeout(context.Background(), peopleRefreshTime)
				defer cancel()
				if err := p.Refresh(ctx); err != nil && !errors.Is(err, ErrPeopleOffline) && !errors.Is(err, errNotSignedIn) {
					log.Printf("people: refresh: %v", err)
				}
			}()
		}
	case !on && was:
		if s := p.m.store; s != nil {
			if err := s.clearPeople(); err != nil {
				log.Printf("people: forget contacts: %v", err)
			}
		}
		p.mu.Lock()
		p.refreshed = time.Time{}
		p.mu.Unlock()
	}
}

// Enable turns People on, asking Google for access to your contacts first if
// this sign-in doesn't have it. (One made for contact photos can read them
// but not change them.)
func (p *peopleAccount) Enable(ctx context.Context) error {
	err := p.load(ctx)
	if err == nil && !p.canEdit(ctx) {
		err = errCantEditContacts
	}
	if insufficientScope(err) || errors.Is(err, errCantEditContacts) {
		if err = p.m.signIn(ctx, peopleScopes...); err == nil {
			err = p.load(ctx)
		}
	}
	if err != nil {
		return p.explain(err)
	}
	p.SetPeople(true)
	return nil
}

var errCantEditContacts = errors.New("this sign-in can't change your contacts")

// tokenInfoURL tells which scopes an access token has.
var tokenInfoURL = "https://oauth2.googleapis.com/tokeninfo"

// canEdit tells whether the sign-in may change your contacts. When Google
// can't be asked, it's taken to: saving then explains what's wrong.
func (p *peopleAccount) canEdit(ctx context.Context) bool {
	p.m.mu.Lock()
	tokens := p.m.tokens
	p.m.mu.Unlock()
	if tokens == nil {
		return true
	}
	tok, err := tokens.Token()
	if err != nil {
		return true
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, tokenInfoURL,
		strings.NewReader(url.Values{"access_token": {tok.AccessToken}}.Encode()))
	if err != nil {
		return true
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := tokenInfoClient.Do(req)
	if err != nil {
		return true
	}
	defer resp.Body.Close()
	var info struct {
		Scope string `json:"scope"`
	}
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&info) != nil {
		return true
	}
	return slices.Contains(strings.Fields(info.Scope), people.ContactsScope)
}

var tokenInfoClient = &http.Client{Timeout: 15 * time.Second}

func (p *peopleAccount) client() (*people.Service, error) {
	p.m.mu.Lock()
	defer p.m.mu.Unlock()
	if p.m.pp == nil || p.m.store == nil {
		return nil, errNotSignedIn
	}
	return p.m.pp, nil
}

// explain turns API errors into ones the app explains.
func (p *peopleAccount) explain(err error) error {
	switch {
	case err == nil:
		return nil
	case apiDisabled(err):
		return ErrPeopleAPIOff
	case isOffline(err):
		return ErrPeopleOffline
	case insufficientScope(err):
		return errors.New("Uvro Mail can't see your contacts with this sign-in: turn People off and on again in Settings")
	}
	return err
}

// Contacts are the contacts saved on this computer: yours by name, then the
// people you've emailed.
func (p *peopleAccount) Contacts() ([]Person, error) {
	if p.m.store == nil {
		return nil, errNotSignedIn
	}
	return p.m.store.listPeople()
}

// Refresh loads your contacts from Google again, unless that was just done.
func (p *peopleAccount) Refresh(ctx context.Context) error {
	if !p.m.peopleOn.Load() {
		return nil
	}
	p.mu.Lock()
	fresh := time.Since(p.refreshed) < peopleFreshFor
	p.mu.Unlock()
	if fresh {
		return nil
	}
	return p.explain(p.load(ctx))
}

// load reads every contact from Google and saves them here.
func (p *peopleAccount) load(ctx context.Context) error {
	p.refresh.Lock()
	defer p.refresh.Unlock()
	pp, err := p.client()
	if err != nil {
		return err
	}
	var list []Person
	err = pp.People.Connections.List("people/me").PersonFields(personFields).PageSize(peoplePageSize).
		Pages(ctx, func(r *people.ListConnectionsResponse) error {
			for _, c := range r.Connections {
				list = append(list, toPerson(c, false))
			}
			return nil
		})
	if err != nil {
		return err
	}
	mine := map[string]bool{}
	for _, c := range list {
		for _, e := range c.Emails {
			mine[strings.ToLower(e.Value)] = true
		}
	}
	err = pp.OtherContacts.List().ReadMask(otherPersonFields).PageSize(peoplePageSize).
		Pages(ctx, func(r *people.ListOtherContactsResponse) error {
			for _, c := range r.OtherContacts {
				o := toPerson(c, true)
				// Only people with an address, and not ones in your contacts.
				if len(o.Emails) == 0 || slices.ContainsFunc(o.Emails, func(e Labeled) bool { return mine[strings.ToLower(e.Value)] }) {
					continue
				}
				list = append(list, o)
			}
			return nil
		})
	if err != nil {
		return err
	}
	if err := p.m.store.replacePeople(list); err != nil {
		return err
	}
	now := time.Now()
	p.mu.Lock()
	p.refreshed = now
	p.mu.Unlock()
	if err := p.m.store.setMeta(metaPeopleRefresh, strconv.FormatInt(now.UnixMilli(), 10)); err != nil {
		log.Printf("people: %v", err)
	}
	emit[int64](EventPeopleChanged)(now.UnixMilli())
	return nil
}

// stale tells whether the saved contacts are old enough to refresh in the
// background.
func (p *peopleAccount) stale() bool {
	s := p.m.store
	if s == nil {
		return false
	}
	v, ok, err := s.getMeta(metaPeopleRefresh)
	if err != nil || !ok {
		return err == nil
	}
	ms, err := strconv.ParseInt(v, 10, 64)
	return err != nil || time.Since(time.UnixMilli(ms)) >= peopleStaleAfter
}

// ContactFor is the saved contact with an address: one of yours rather than
// someone you've emailed. Nil when there's none.
func (p *peopleAccount) ContactFor(email string) (*Person, error) {
	if p.m.store == nil || !p.m.peopleOn.Load() {
		return nil, nil
	}
	return p.m.store.personByEmail(email)
}

// Activity is recent mail with someone's addresses (sent by them, or by you
// to them) and your coming events they're a guest of.
func (p *peopleAccount) Activity(emails []string) (PersonActivity, error) {
	out := PersonActivity{Messages: []MessageSummary{}, Events: []CalEvent{}}
	s := p.m.store
	if s == nil {
		return out, errNotSignedIn
	}
	var keys []string
	for _, e := range emails {
		if e = strings.ToLower(strings.TrimSpace(e)); e != "" && !slices.Contains(keys, e) {
			keys = append(keys, e)
		}
	}
	if len(keys) == 0 {
		return out, nil
	}
	in := "(?" + strings.Repeat(", ?", len(keys)-1) + ")"
	args := make([]any, 0, 2*len(keys))
	for range 2 {
		for _, k := range keys {
			args = append(args, k)
		}
	}
	msgs, _, err := s.listByLabel(ViewAllMail, "", maxActivity, ListOptions{},
		`(lower(m.from_email) IN `+in+` OR m.id IN (SELECT message_id FROM message_recipients WHERE email IN `+in+`))`, args...)
	if err != nil {
		return out, err
	}
	out.Messages = msgs
	if p.m.calendarOn.Load() && p.cal != nil {
		now := time.Now()
		events, err := s.eventsWith(p.cal.savedShownCalendars(), keys, now.UnixMilli(), now.Add(calendarSyncAhead).UnixMilli(), maxActivity)
		if err != nil {
			return out, err
		}
		out.Events = events
	}
	return out, nil
}

var (
	birthdayShape   = regexp.MustCompile(`^(\d{4}|-)-(\d{2})-(\d{2})$`)
	plainEmailShape = regexp.MustCompile(`^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$`)
)

// SaveContact adds a contact, or changes one of yours (only the fields the
// editor has; the others stay).
func (p *peopleAccount) SaveContact(ctx context.Context, in PersonInput) (Person, error) {
	if strings.HasPrefix(in.ResourceName, "otherContacts/") {
		return Person{}, errors.New("add this person to your contacts first")
	}
	in, err := checkPerson(in)
	if err != nil {
		return Person{}, err
	}
	pp, err := p.client()
	if err != nil {
		return Person{}, err
	}
	var saved *people.Person
	if in.ResourceName == "" {
		person := &people.Person{}
		fillPerson(person, in)
		saved, err = pp.People.CreateContact(person).PersonFields(personFields).Context(ctx).Do()
	} else {
		var cur *people.Person
		cur, err = pp.People.Get(in.ResourceName).PersonFields(personFields).Context(ctx).Do()
		if err == nil {
			fillPerson(cur, in)
			saved, err = pp.People.UpdateContact(in.ResourceName, cur).UpdatePersonFields(editedPersonFields).
				PersonFields(personFields).Context(ctx).Do()
		}
	}
	if err != nil {
		return Person{}, p.explain(fmt.Errorf("save the contact: %w", err))
	}
	out := toPerson(saved, false)
	if err := p.m.store.putPerson(out); err != nil {
		log.Printf("people: save contact: %v", err)
	}
	emit[int64](EventPeopleChanged)(time.Now().UnixMilli())
	return out, nil
}

// DeleteContact deletes one of your contacts from Google.
func (p *peopleAccount) DeleteContact(ctx context.Context, resourceName string) error {
	if !strings.HasPrefix(resourceName, "people/") {
		return errors.New("only your own contacts can be deleted")
	}
	pp, err := p.client()
	if err != nil {
		return err
	}
	if _, err := pp.People.DeleteContact(resourceName).Context(ctx).Do(); err != nil && !isNotFound(err) {
		return p.explain(fmt.Errorf("delete the contact: %w", err))
	}
	if err := p.m.store.dropPerson(resourceName); err != nil {
		log.Printf("people: delete contact: %v", err)
	}
	emit[int64](EventPeopleChanged)(time.Now().UnixMilli())
	return nil
}

// checkPerson tidies a contact from the editor and says what's wrong with it.
func checkPerson(in PersonInput) (PersonInput, error) {
	in.GivenName = strings.TrimSpace(in.GivenName)
	in.FamilyName = strings.TrimSpace(in.FamilyName)
	in.Company = strings.TrimSpace(in.Company)
	in.JobTitle = strings.TrimSpace(in.JobTitle)
	in.Notes = strings.TrimSpace(in.Notes)
	in.Birthday = strings.TrimSpace(in.Birthday)
	tidy := func(list []Labeled) []Labeled {
		out := []Labeled{}
		for _, l := range list {
			l.Value, l.Type = strings.TrimSpace(l.Value), strings.TrimSpace(strings.ToLower(l.Type))
			if l.Value != "" {
				out = append(out, l)
			}
		}
		return out
	}
	in.Emails, in.Phones = tidy(in.Emails), tidy(in.Phones)
	for _, e := range in.Emails {
		if !plainEmailShape.MatchString(e.Value) {
			return in, fmt.Errorf("%q isn't an email address", e.Value)
		}
	}
	if in.Birthday != "" {
		m := birthdayShape.FindStringSubmatch(in.Birthday)
		if m == nil {
			return in, errors.New("the birthday isn't a date")
		}
		month, _ := strconv.Atoi(m[2])
		day, _ := strconv.Atoi(m[3])
		if month < 1 || month > 12 || day < 1 || day > 31 {
			return in, errors.New("the birthday isn't a date")
		}
	}
	if in.GivenName == "" && in.FamilyName == "" && in.Company == "" && len(in.Emails) == 0 && len(in.Phones) == 0 {
		return in, errors.New("give the contact a name, an email address or a phone number")
	}
	return in, nil
}

// fillPerson puts the editor's fields into a Google contact, keeping what
// the editor doesn't show (other names' details, departments…).
func fillPerson(p *people.Person, in PersonInput) {
	if len(p.Names) == 0 {
		p.Names = []*people.Name{{}}
	}
	n := p.Names[0]
	n.GivenName, n.FamilyName = in.GivenName, in.FamilyName
	n.UnstructuredName, n.DisplayName = "", ""
	if in.GivenName == "" && in.FamilyName == "" {
		p.Names = nil
	}

	var emails []*people.EmailAddress
	for _, e := range in.Emails {
		emails = append(emails, &people.EmailAddress{Value: e.Value, Type: e.Type})
	}
	p.EmailAddresses = emails
	var phones []*people.PhoneNumber
	for _, ph := range in.Phones {
		phones = append(phones, &people.PhoneNumber{Value: ph.Value, Type: ph.Type})
	}
	p.PhoneNumbers = phones

	switch {
	case in.Company == "" && in.JobTitle == "":
		if len(p.Organizations) > 0 {
			p.Organizations = p.Organizations[1:]
		}
	case len(p.Organizations) == 0:
		p.Organizations = []*people.Organization{{Name: in.Company, Title: in.JobTitle}}
	default:
		p.Organizations[0].Name, p.Organizations[0].Title = in.Company, in.JobTitle
	}

	p.Birthdays = nil
	if m := birthdayShape.FindStringSubmatch(in.Birthday); m != nil {
		d := &people.Date{}
		d.Year, _ = strconv.ParseInt(m[1], 10, 64) // "-": no year
		d.Month, _ = strconv.ParseInt(m[2], 10, 64)
		d.Day, _ = strconv.ParseInt(m[3], 10, 64)
		p.Birthdays = []*people.Birthday{{Date: d}}
	}

	p.Biographies = nil
	if in.Notes != "" {
		p.Biographies = []*people.Biography{{Value: in.Notes, ContentType: "TEXT_PLAIN"}}
	}
}

// toPerson is a Google contact as the app shows it.
func toPerson(c *people.Person, other bool) Person {
	out := Person{ResourceName: c.ResourceName, Etag: c.Etag, Other: other,
		Emails: []Labeled{}, Phones: []Labeled{}, Addresses: []Labeled{}, Websites: []Labeled{}}
	if n := primary(c.Names, func(n *people.Name) *people.FieldMetadata { return n.Metadata }); n != nil {
		out.Name = strings.TrimSpace(cmp.Or(n.DisplayName, strings.TrimSpace(n.GivenName+" "+n.FamilyName), n.UnstructuredName))
		out.GivenName, out.FamilyName = n.GivenName, n.FamilyName
	}
	for _, e := range sortedPrimary(c.EmailAddresses, func(e *people.EmailAddress) *people.FieldMetadata { return e.Metadata }) {
		if v := strings.TrimSpace(e.Value); v != "" {
			out.Emails = append(out.Emails, Labeled{Value: v, Type: cmp.Or(e.FormattedType, e.Type)})
		}
	}
	for _, ph := range sortedPrimary(c.PhoneNumbers, func(p *people.PhoneNumber) *people.FieldMetadata { return p.Metadata }) {
		if v := strings.TrimSpace(ph.Value); v != "" {
			out.Phones = append(out.Phones, Labeled{Value: v, Type: cmp.Or(ph.FormattedType, ph.Type)})
		}
	}
	for _, a := range c.Addresses {
		if v := strings.TrimSpace(a.FormattedValue); v != "" {
			out.Addresses = append(out.Addresses, Labeled{Value: v, Type: cmp.Or(a.FormattedType, a.Type)})
		}
	}
	for _, u := range c.Urls {
		if v := strings.TrimSpace(u.Value); v != "" {
			out.Websites = append(out.Websites, Labeled{Value: v, Type: cmp.Or(u.FormattedType, u.Type)})
		}
	}
	if o := primary(c.Organizations, func(o *people.Organization) *people.FieldMetadata { return o.Metadata }); o != nil {
		out.Company, out.JobTitle = strings.TrimSpace(o.Name), strings.TrimSpace(o.Title)
	}
	for _, b := range c.Birthdays {
		if b.Date != nil && b.Date.Month > 0 && b.Date.Day > 0 {
			year := "-"
			if b.Date.Year > 0 {
				year = fmt.Sprintf("%04d", b.Date.Year)
			}
			out.Birthday = fmt.Sprintf("%s-%02d-%02d", year, b.Date.Month, b.Date.Day)
			break
		}
	}
	if b := primary(c.Biographies, func(b *people.Biography) *people.FieldMetadata { return b.Metadata }); b != nil {
		out.Notes = strings.TrimSpace(b.Value)
	}
	return out
}

// primary is the entry Google marks primary, else the first.
func primary[T any](list []*T, meta func(*T) *people.FieldMetadata) *T {
	for _, v := range list {
		if m := meta(v); m != nil && m.Primary {
			return v
		}
	}
	if len(list) > 0 {
		return list[0]
	}
	return nil
}

// sortedPrimary is list with the primary entry first.
func sortedPrimary[T any](list []*T, meta func(*T) *people.FieldMetadata) []*T {
	out := slices.Clone(list)
	slices.SortStableFunc(out, func(a, b *T) int {
		pa, pb := meta(a) != nil && meta(a).Primary, meta(b) != nil && meta(b).Primary
		switch {
		case pa && !pb:
			return -1
		case pb && !pa:
			return 1
		}
		return 0
	})
	return out
}

// sortKey orders people by name, or company or address when they have
// none; "" (only a phone number) puts them last.
func (p Person) sortKey() string {
	key := cmp.Or(p.Name, p.Company)
	if key == "" && len(p.Emails) > 0 {
		key = p.Emails[0].Value
	}
	return strings.ToLower(key)
}
