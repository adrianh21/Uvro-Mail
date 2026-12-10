package mail

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/oauth2"
	"google.golang.org/api/option"
	"google.golang.org/api/people/v1"
)

// fakeContacts is the part of the People API the app uses.
type fakeContacts struct {
	mu       sync.Mutex
	contacts map[string]*people.Person
	others   []*people.Person
	updated  string // the last updatePersonFields
	next     int
}

func (f *fakeContacts) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	path := strings.TrimPrefix(r.URL.Path, "/v1/")
	send := func(v any) { _ = json.NewEncoder(w).Encode(v) }
	switch {
	case r.Method == http.MethodGet && path == "people/me/connections":
		var list []*people.Person
		for _, c := range f.contacts {
			list = append(list, c)
		}
		slices.SortFunc(list, func(a, b *people.Person) int { return strings.Compare(a.ResourceName, b.ResourceName) })
		send(people.ListConnectionsResponse{Connections: list})
	case r.Method == http.MethodGet && path == "otherContacts":
		send(people.ListOtherContactsResponse{OtherContacts: f.others})
	case r.Method == http.MethodPost && path == "people:createContact":
		var p people.Person
		_ = json.NewDecoder(r.Body).Decode(&p)
		f.next++
		p.ResourceName = "people/new" + string(rune('0'+f.next))
		f.contacts[p.ResourceName] = &p
		send(p)
	case r.Method == http.MethodGet && f.contacts[path] != nil:
		send(f.contacts[path])
	case r.Method == http.MethodPatch && strings.HasSuffix(path, ":updateContact"):
		name := strings.TrimSuffix(path, ":updateContact")
		var p people.Person
		_ = json.NewDecoder(r.Body).Decode(&p)
		p.ResourceName = name
		f.contacts[name] = &p
		f.updated = r.URL.Query().Get("updatePersonFields")
		send(p)
	case r.Method == http.MethodDelete && strings.HasSuffix(path, ":deleteContact"):
		name := strings.TrimSuffix(path, ":deleteContact")
		if f.contacts[name] == nil {
			http.Error(w, `{"error":{"code":404,"message":"not found"}}`, http.StatusNotFound)
			return
		}
		delete(f.contacts, name)
		send(map[string]any{})
	default:
		http.Error(w, `{"error":{"code":404,"message":"no such thing"}}`, http.StatusNotFound)
	}
}

func emailAddr(v string) *people.EmailAddress { return &people.EmailAddress{Value: v} }

func newPeopleServer(t *testing.T, f *fakeContacts) *PeopleService {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	pp, err := people.NewService(context.Background(), option.WithEndpoint(srv.URL+"/"), option.WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatal(err)
	}
	m := &MailService{pp: pp, store: newTestStore(t)}
	m.peopleOn.Store(true)
	return NewPeopleService(m, NewCalendarService(m))
}

func seedPeople() *fakeContacts {
	return &fakeContacts{
		contacts: map[string]*people.Person{
			"people/c1": {
				ResourceName: "people/c1",
				Names:        []*people.Name{{DisplayName: "Zoe Quinn", GivenName: "Zoe", FamilyName: "Quinn"}},
				EmailAddresses: []*people.EmailAddress{
					{Value: "zoe@home.test", Type: "home"},
					{Value: "Zoe@Work.test", Type: "work", Metadata: &people.FieldMetadata{Primary: true}},
				},
				PhoneNumbers:  []*people.PhoneNumber{{Value: "+1 555 0100", Type: "mobile"}},
				Addresses:     []*people.Address{{FormattedValue: "1 Main St", Type: "home"}},
				Organizations: []*people.Organization{{Name: "Acme", Title: "Engineer"}},
				Birthdays:     []*people.Birthday{{Date: &people.Date{Month: 3, Day: 9}}},
				Biographies:   []*people.Biography{{Value: "Met at the conference"}},
			},
			"people/c2": {
				ResourceName:   "people/c2",
				Names:          []*people.Name{{DisplayName: "adam Brown"}},
				EmailAddresses: []*people.EmailAddress{emailAddr("adam@example.com")},
			},
			"people/c3": { // only a phone number
				ResourceName: "people/c3",
				PhoneNumbers: []*people.PhoneNumber{{Value: "555 0199"}},
			},
		},
		others: []*people.Person{
			{ResourceName: "otherContacts/o1", Names: []*people.Name{{DisplayName: "Pat Lee"}}, EmailAddresses: []*people.EmailAddress{emailAddr("pat@example.com")}},
			{ResourceName: "otherContacts/o2", EmailAddresses: []*people.EmailAddress{emailAddr("zoe@work.test")}}, // already yours
			{ResourceName: "otherContacts/o3", Names: []*people.Name{{DisplayName: "No Address"}}},
		},
	}
}

func names(list []Person) []string {
	var out []string
	for _, p := range list {
		out = append(out, p.ResourceName)
	}
	return out
}

func TestLoadPeople(t *testing.T) {
	ctx := context.Background()
	p := newPeopleServer(t, seedPeople())
	if err := p.Enable(ctx); err != nil {
		t.Fatal(err)
	}
	list, err := p.Contacts()
	if err != nil {
		t.Fatal(err)
	}
	// Yours by name (no name last), then people you've emailed; not ones
	// already yours or without an address.
	want := []string{"people/c2", "people/c1", "people/c3", "otherContacts/o1"}
	if got := names(list); !slices.Equal(got, want) {
		t.Fatalf("contacts = %v, want %v", got, want)
	}
	zoe := list[1]
	if zoe.Name != "Zoe Quinn" || zoe.Emails[0].Value != "Zoe@Work.test" || zoe.Emails[1].Type != "home" ||
		zoe.Phones[0].Value != "+1 555 0100" || zoe.Addresses[0].Value != "1 Main St" ||
		zoe.Company != "Acme" || zoe.JobTitle != "Engineer" || zoe.Birthday != "--03-09" || zoe.Notes != "Met at the conference" {
		t.Fatalf("zoe = %+v", zoe)
	}
	if !list[3].Other || list[0].Other {
		t.Fatal("other contacts not marked")
	}

	got, err := p.ContactFor("ZOE@home.test")
	if err != nil || got == nil || got.ResourceName != "people/c1" {
		t.Fatalf("ContactFor = %+v, %v", got, err)
	}
	if got, _ := p.ContactFor("pat@example.com"); got == nil || !got.Other {
		t.Fatalf("ContactFor other = %+v", got)
	}
	if got, _ := p.ContactFor("nobody@example.com"); got != nil {
		t.Fatalf("ContactFor nobody = %+v", got)
	}

	// Turning People off forgets them.
	p.SetPeople(false)
	if list, _ := p.Contacts(); len(list) != 0 {
		t.Fatalf("after off: %v", names(list))
	}
	if got, _ := p.ContactFor("zoe@home.test"); got != nil {
		t.Fatal("ContactFor while off")
	}
}

func TestRefreshIsThrottled(t *testing.T) {
	ctx := context.Background()
	f := seedPeople()
	p := newPeopleServer(t, f)
	if err := p.Refresh(ctx); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	delete(f.contacts, "people/c2")
	f.mu.Unlock()
	if err := p.Refresh(ctx); err != nil {
		t.Fatal(err)
	}
	if list, _ := p.Contacts(); len(list) != 4 {
		t.Fatalf("refreshed again at once: %v", names(list))
	}
	p.mu.Lock()
	p.refreshed = time.Now().Add(-2 * peopleFreshFor)
	p.mu.Unlock()
	if err := p.Refresh(ctx); err != nil {
		t.Fatal(err)
	}
	if list, _ := p.Contacts(); len(list) != 3 {
		t.Fatalf("not refreshed: %v", names(list))
	}
	if p.stale() {
		t.Fatal("stale right after a refresh")
	}
}

func TestSaveContact(t *testing.T) {
	ctx := context.Background()
	f := seedPeople()
	p := newPeopleServer(t, f)
	if err := p.Enable(ctx); err != nil {
		t.Fatal(err)
	}

	// Changing keeps what the editor doesn't show.
	saved, err := p.SaveContact(ctx, PersonInput{
		ResourceName: "people/c1", GivenName: " Zoe ", FamilyName: "Quinn-Smith",
		Emails:  []Labeled{{Value: "zoe@work.test", Type: "Work"}, {Value: " "}},
		Phones:  []Labeled{},
		Company: "Acme", JobTitle: "Lead",
		Birthday: "1990-03-09",
	})
	if err != nil {
		t.Fatal(err)
	}
	if saved.Name != "Zoe Quinn-Smith" || len(saved.Emails) != 1 || saved.Emails[0].Type != "work" || len(saved.Phones) != 0 ||
		saved.Addresses[0].Value != "1 Main St" || saved.JobTitle != "Lead" || saved.Birthday != "1990-03-09" || saved.Notes != "" {
		t.Fatalf("saved = %+v", saved)
	}
	if f.updated != editedPersonFields {
		t.Fatalf("updatePersonFields = %q", f.updated)
	}
	if got, _ := p.ContactFor("zoe@home.test"); got != nil {
		t.Fatal("the removed address still finds her")
	}

	// A new one.
	made, err := p.SaveContact(ctx, PersonInput{GivenName: "Kim", Emails: []Labeled{{Value: "kim@example.com"}}, Birthday: "--12-01"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(made.ResourceName, "people/new") || made.Name != "Kim" || made.Birthday != "--12-01" {
		t.Fatalf("made = %+v", made)
	}
	if got, _ := p.ContactFor("kim@example.com"); got == nil || got.ResourceName != made.ResourceName {
		t.Fatal("new contact not saved here")
	}

	for _, bad := range []PersonInput{
		{},
		{GivenName: "X", Emails: []Labeled{{Value: "not an address"}}},
		{GivenName: "X", Birthday: "1990-13-01"},
		{GivenName: "X", Birthday: "yesterday"},
		{ResourceName: "otherContacts/o1", GivenName: "Pat"},
	} {
		if _, err := p.SaveContact(ctx, bad); err == nil {
			t.Errorf("SaveContact(%+v) = nil error", bad)
		}
	}
}

func TestDeleteContact(t *testing.T) {
	ctx := context.Background()
	f := seedPeople()
	p := newPeopleServer(t, f)
	if err := p.Enable(ctx); err != nil {
		t.Fatal(err)
	}
	if err := p.DeleteContact(ctx, "people/c2"); err != nil {
		t.Fatal(err)
	}
	if f.contacts["people/c2"] != nil {
		t.Fatal("not deleted from Google")
	}
	if got, _ := p.ContactFor("adam@example.com"); got != nil {
		t.Fatal("still saved here")
	}
	// Already gone counts as deleted.
	if err := p.DeleteContact(ctx, "people/c2"); err != nil {
		t.Fatal(err)
	}
	if err := p.DeleteContact(ctx, "otherContacts/o1"); err == nil {
		t.Fatal("deleted an other contact")
	}
}

func TestSearchContactsWithPeople(t *testing.T) {
	ctx := context.Background()
	p := newPeopleServer(t, seedPeople())
	if err := p.Enable(ctx); err != nil {
		t.Fatal(err)
	}
	s := p.m.store
	mustUpsert(t, s,
		storedMessage{MessageSummary: MessageSummary{ID: "1", ThreadID: "1", FromName: "Zed", FromEmail: "zoe@home.test", Date: 10}, Labels: []string{"INBOX"}},
		storedMessage{MessageSummary: MessageSummary{ID: "2", ThreadID: "2", FromName: "Zack", FromEmail: "zack@example.com", Date: 90}, Labels: []string{"INBOX"}},
		storedMessage{MessageSummary: MessageSummary{ID: "3", ThreadID: "3", FromName: "Me", FromEmail: "me@example.com", Date: 50},
			Labels: []string{"SENT"}, Recipients: []Contact{{Name: "Zara", Email: "zara@example.com"}}},
	)
	got, err := s.SearchContacts("z", 8)
	if err != nil {
		t.Fatal(err)
	}
	var list []string
	for _, c := range got {
		list = append(list, c.Name+" <"+c.Email+">")
	}
	// Written to first, then your contacts (by the name you gave them), then
	// people who wrote to you.
	want := []string{"Zara <zara@example.com>", "Zoe Quinn <zoe@home.test>", "Zoe Quinn <zoe@work.test>", "Zack <zack@example.com>"}
	if !slices.Equal(list, want) {
		t.Fatalf("got %v, want %v", list, want)
	}
	if got, _ := s.SearchContacts("pat", 8); len(got) != 1 || got[0].Name != "Pat Lee" {
		t.Fatalf("other contacts not suggested: %v", got)
	}
}

func TestPersonActivity(t *testing.T) {
	ctx := context.Background()
	p := newPeopleServer(t, seedPeople())
	s := p.m.store
	mustUpsert(t, s,
		storedMessage{MessageSummary: MessageSummary{ID: "a", ThreadID: "a", FromEmail: "Zoe@Home.test", Date: 10}, Labels: []string{"INBOX"}},
		storedMessage{MessageSummary: MessageSummary{ID: "b", ThreadID: "b", FromEmail: "me@example.com", Date: 30},
			Labels: []string{"SENT"}, Recipients: []Contact{{Email: "zoe@work.test"}}},
		storedMessage{MessageSummary: MessageSummary{ID: "c", ThreadID: "c", FromEmail: "zoe@home.test", Date: 20}, Labels: []string{"SPAM"}},
		storedMessage{MessageSummary: MessageSummary{ID: "d", ThreadID: "d", FromEmail: "adam@example.com", Date: 40}, Labels: []string{"INBOX"}},
	)
	got, err := p.Activity([]string{"zoe@home.test", "ZOE@work.test", " "})
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, m := range got.Messages {
		ids = append(ids, m.ID)
	}
	if !slices.Equal(ids, []string{"b", "a"}) {
		t.Fatalf("messages = %v", ids)
	}
	if len(got.Events) != 0 {
		t.Fatal("events while Calendar is off")
	}

	// Coming events she's a guest of, on calendars you show.
	p.m.calendarOn.Store(true)
	if err := s.saveJSON(metaCalendars, []Calendar{{ID: "me", Primary: true}, {ID: "hidden"}}); err != nil {
		t.Fatal(err)
	}
	at := func(h int) string { return time.Now().Add(time.Duration(h) * time.Hour).Format(time.RFC3339) }
	guests := []Attendee{{Email: "me@example.com", Self: true}, {Email: "zoe@work.test"}}
	events := []CalEvent{
		{ID: "e1", CalendarID: "me", Title: "Lunch", Start: at(24), End: at(25), Attendees: guests},
		{ID: "e2", CalendarID: "me", Title: "Past", Start: at(-5), End: at(-4), Attendees: guests},
		{ID: "e3", CalendarID: "me", Title: "Others", Start: at(2), End: at(3), Attendees: []Attendee{{Email: "adam@example.com"}}},
		{ID: "e4", CalendarID: "hidden", Title: "Hidden", Start: at(2), End: at(3), Attendees: guests},
		{ID: "e5", CalendarID: "me", Title: "Call", Start: at(1), End: at(2), Attendees: guests},
		{ID: "e6", CalendarID: "me", Title: "Called off", Start: at(1), End: at(2), Attendees: guests, Status: "cancelled"},
	}
	for _, cal := range []string{"me", "hidden"} {
		var mine []CalEvent
		for _, e := range events {
			if e.CalendarID == cal {
				mine = append(mine, e)
			}
		}
		if err := s.putCalEvents([]string{cal}, time.Now().Add(-48*time.Hour).UnixMilli(), time.Now().Add(48*time.Hour).UnixMilli(), mine); err != nil {
			t.Fatal(err)
		}
	}
	got, err = p.Activity([]string{"zoe@work.test"})
	if err != nil {
		t.Fatal(err)
	}
	var titles []string
	for _, e := range got.Events {
		titles = append(titles, e.Title)
	}
	if !slices.Equal(titles, []string{"Call", "Lunch"}) {
		t.Fatalf("events = %v", titles)
	}
	_ = ctx
}

func TestPeopleAPIOff(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"code":403,"message":"People API has not been used in project 1 before or it is disabled.","errors":[{"reason":"accessNotConfigured"}]}}`))
	}))
	t.Cleanup(srv.Close)
	pp, err := people.NewService(context.Background(), option.WithEndpoint(srv.URL+"/"), option.WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatal(err)
	}
	p := NewPeopleService(&MailService{pp: pp, store: newTestStore(t)}, nil)
	if err := p.Enable(context.Background()); !errors.Is(err, ErrPeopleAPIOff) {
		t.Fatalf("Enable = %v", err)
	}
	if p.m.peopleOn.Load() {
		t.Fatal("turned on anyway")
	}
}

func TestCanEditContacts(t *testing.T) {
	scope := ""
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.FormValue("access_token") != "tok" {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(map[string]string{"scope": scope})
	}))
	t.Cleanup(srv.Close)
	old := tokenInfoURL
	tokenInfoURL = srv.URL
	t.Cleanup(func() { tokenInfoURL = old })

	p := NewPeopleService(&MailService{tokens: oauth2.StaticTokenSource(&oauth2.Token{AccessToken: "tok"})}, nil)
	ctx := context.Background()
	scope = "https://www.googleapis.com/auth/gmail.modify " + people.ContactsReadonlyScope
	if p.canEdit(ctx) {
		t.Fatal("a read-only sign-in can edit")
	}
	scope = "https://www.googleapis.com/auth/gmail.modify " + people.ContactsScope
	if !p.canEdit(ctx) {
		t.Fatal("a sign-in with contacts can't edit")
	}
	// Google can't be asked: saving will tell.
	status = http.StatusInternalServerError
	if !p.canEdit(ctx) {
		t.Fatal("an unanswered check blocks People")
	}
}
