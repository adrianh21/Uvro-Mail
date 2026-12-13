package mail

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
)

// CalendarService and PeopleService are what the app talks to for the
// calendar and contacts: like MailService, they send each request to its
// account and put the accounts' calendars and contacts together.

// CalendarService is the calendars of all your accounts.
type CalendarService struct{ s *MailService }

func NewCalendarService(s *MailService) *CalendarService { return &CalendarService{s: s} }

// PeopleService is the contacts of all your accounts.
type PeopleService struct{ s *MailService }

func NewPeopleService(s *MailService, _ *CalendarService) *PeopleService {
	return &PeopleService{s: s}
}

func tagCalendar(key string, c Calendar) Calendar {
	c.Account, c.ID = key, tagID(key, c.ID)
	return c
}

func tagEvent(key string, e CalEvent) CalEvent {
	if key == "" {
		return e
	}
	e.Account = key
	e.ID, e.CalendarID = tagID(key, e.ID), tagID(key, e.CalendarID)
	e.RecurringEventID = tagID(key, e.RecurringEventID)
	return e
}

func tagEvents(key string, list []CalEvent) []CalEvent {
	out := make([]CalEvent, len(list))
	for i, e := range list {
		out[i] = tagEvent(key, e)
	}
	return out
}

// visibilityFor is the part of the calendars shown or hidden that's about
// one account, as it knows its calendars.
func visibilityFor(key string, shown map[string]bool) map[string]bool {
	out := map[string]bool{}
	for id, on := range shown {
		if k, own, ok := splitID(id); ok && k == key {
			out[own] = on
		}
	}
	return out
}

// event finds the account of an event's calendar and, when the event is
// given, checks it's the same account's.
func (c *CalendarService) event(calendarID, eventID string) (*account, string, string, error) {
	a, cal, err := c.s.route(calendarID)
	if err != nil {
		return nil, "", "", err
	}
	if eventID == "" {
		return a, cal, "", nil
	}
	key, own, ok := splitID(eventID)
	if !ok {
		return nil, "", "", errors.New("unknown event")
	}
	if key != a.key {
		return nil, "", "", errors.New("events can't be moved to another account's calendar")
	}
	return a, cal, own, nil
}

// CreateCalendar makes a new calendar in an account ("" for the first).
func (c *CalendarService) CreateCalendar(ctx context.Context, account, name string) (Calendar, error) {
	a, err := c.s.sender(account)
	if err != nil {
		return Calendar{}, err
	}
	cal, err := a.calA.CreateCalendar(ctx, name)
	if err != nil {
		return Calendar{}, c.s.whose(a, err)
	}
	return tagCalendar(a.key, cal), nil
}

// SubscribeCalendar adds someone else's or a public calendar to an
// account's list, by its address, calendar ID or calendar.google.com link.
func (c *CalendarService) SubscribeCalendar(ctx context.Context, account, address string) (Calendar, error) {
	a, err := c.s.sender(account)
	if err != nil {
		return Calendar{}, err
	}
	cal, err := a.calA.SubscribeCalendar(ctx, address)
	if err != nil {
		return Calendar{}, c.s.whose(a, err)
	}
	return tagCalendar(a.key, cal), nil
}

// UnsubscribeCalendar takes a calendar off its account's list.
func (c *CalendarService) UnsubscribeCalendar(ctx context.Context, calendarID string) error {
	a, own, err := c.s.route(calendarID)
	if err != nil {
		return err
	}
	return c.s.whose(a, a.calA.UnsubscribeCalendar(ctx, own))
}

// RenameCalendar names a calendar: for everyone if it's yours, else just
// for you.
func (c *CalendarService) RenameCalendar(ctx context.Context, calendarID, name string) (Calendar, error) {
	a, own, err := c.s.route(calendarID)
	if err != nil {
		return Calendar{}, err
	}
	cal, err := a.calA.RenameCalendar(ctx, own, name)
	if err != nil {
		return Calendar{}, c.s.whose(a, err)
	}
	return tagCalendar(a.key, cal), nil
}

// SetCalendarColor colors a calendar (#rrggbb), for you.
func (c *CalendarService) SetCalendarColor(ctx context.Context, calendarID, color string) (Calendar, error) {
	a, own, err := c.s.route(calendarID)
	if err != nil {
		return Calendar{}, err
	}
	cal, err := a.calA.SetCalendarColor(ctx, own, color)
	if err != nil {
		return Calendar{}, c.s.whose(a, err)
	}
	return tagCalendar(a.key, cal), nil
}

// DeleteCalendar deletes a calendar you own, with its events.
func (c *CalendarService) DeleteCalendar(ctx context.Context, calendarID string) error {
	a, own, err := c.s.route(calendarID)
	if err != nil {
		return err
	}
	return c.s.whose(a, a.calA.DeleteCalendar(ctx, own))
}

// SetCalendar turns the calendar on or off.
func (c *CalendarService) SetCalendar(on bool) {
	c.s.setPref(func(p *prefs) { p.calendarOn = on })
	for _, a := range c.s.all() {
		a.calA.SetCalendar(on)
	}
}

// SetReminders turns event reminders on or off.
func (c *CalendarService) SetReminders(on bool) {
	c.s.setPref(func(p *prefs) { p.reminders = on })
	for _, a := range c.s.all() {
		a.calA.SetReminders(on)
	}
}

// SetVisibility says which calendars are shown (by tagged ID).
func (c *CalendarService) SetVisibility(shown map[string]bool) {
	c.s.setPref(func(p *prefs) { p.visibility = shown })
	for _, a := range c.s.all() {
		a.calA.SetVisibility(visibilityFor(a.key, shown))
	}
}

// Enable turns on the calendar, signing in to an account again where its
// sign-in doesn't allow it.
func (c *CalendarService) Enable(ctx context.Context) error {
	c.s.adding.Lock()
	defer c.s.adding.Unlock()
	for _, a := range c.s.live() {
		if err := a.calA.Enable(ctx); err != nil {
			return c.s.whose(a, err)
		}
	}
	c.s.setPref(func(p *prefs) { p.calendarOn = true })
	for _, a := range c.s.all() {
		a.calA.SetCalendar(true)
	}
	return nil
}

// Calendars lists every account's calendars.
func (c *CalendarService) Calendars(ctx context.Context) ([]Calendar, error) {
	out := []Calendar{}
	for _, a := range c.s.live() {
		list, err := a.calA.Calendars(ctx)
		if err != nil {
			return nil, c.s.whose(a, err)
		}
		for _, cal := range list {
			out = append(out, tagCalendar(a.key, cal))
		}
	}
	return out, nil
}

// Settings are the calendar settings of the first account.
func (c *CalendarService) Settings(ctx context.Context) (CalendarSettings, error) {
	a, err := c.s.sender("")
	if err != nil {
		return CalendarSettings{}, err
	}
	return a.calA.Settings(ctx)
}

// eachCalendar runs f for the calendars of each account.
func (c *CalendarService) eachCalendar(calendarIDs []string, f func(a *account, own []string) ([]CalEvent, error)) ([]CalEvent, error) {
	out := []CalEvent{}
	err := c.s.each(calendarIDs, func(a *account, own []string) error {
		list, err := f(a, own)
		out = append(out, tagEvents(a.key, list)...)
		return err
	})
	return out, err
}

// Events loads the events of calendars between two times.
func (c *CalendarService) Events(ctx context.Context, calendarIDs []string, from, to int64) ([]CalEvent, error) {
	return c.eachCalendar(calendarIDs, func(a *account, own []string) ([]CalEvent, error) {
		return a.calA.Events(ctx, own, from, to)
	})
}

// CachedEvents is Events from the copy on this computer.
func (c *CalendarService) CachedEvents(calendarIDs []string, from, to int64) ([]CalEvent, error) {
	return c.eachCalendar(calendarIDs, func(a *account, own []string) ([]CalEvent, error) {
		return a.calA.CachedEvents(own, from, to)
	})
}

// Event loads one event.
func (c *CalendarService) Event(ctx context.Context, calendarID, eventID string) (CalEvent, error) {
	a, cal, ev, err := c.event(calendarID, eventID)
	if err != nil {
		return CalEvent{}, err
	}
	e, err := a.calA.Event(ctx, cal, ev)
	return tagEvent(a.key, e), err
}

// SaveEvent creates or changes an event.
func (c *CalendarService) SaveEvent(ctx context.Context, in EventInput) (CalEvent, error) {
	a, cal, ev, err := c.event(in.CalendarID, in.ID)
	if err != nil {
		return CalEvent{}, err
	}
	in.CalendarID, in.ID = cal, ev
	e, err := a.calA.SaveEvent(ctx, in)
	return tagEvent(a.key, e), err
}

// MoveEvent changes an event's times.
func (c *CalendarService) MoveEvent(ctx context.Context, in MoveInput) (CalEvent, error) {
	a, cal, ev, err := c.event(in.CalendarID, in.ID)
	if err != nil {
		return CalEvent{}, err
	}
	in.CalendarID, in.ID = cal, ev
	e, err := a.calA.MoveEvent(ctx, in)
	return tagEvent(a.key, e), err
}

// DeleteEvent deletes an event.
func (c *CalendarService) DeleteEvent(ctx context.Context, calendarID, eventID, scope string, notify bool) error {
	a, cal, ev, err := c.event(calendarID, eventID)
	if err != nil {
		return err
	}
	return a.calA.DeleteEvent(ctx, cal, ev, scope, notify)
}

// Respond answers an invitation.
func (c *CalendarService) Respond(ctx context.Context, calendarID, eventID, response string, series bool) (CalEvent, error) {
	a, cal, ev, err := c.event(calendarID, eventID)
	if err != nil {
		return CalEvent{}, err
	}
	e, err := a.calA.Respond(ctx, cal, ev, response, series)
	return tagEvent(a.key, e), err
}

// FindInvite finds a mail's invitation in the calendar of the account the
// mail came to.
func (c *CalendarService) FindInvite(ctx context.Context, inv Invite) (InviteMatch, error) {
	a, err := c.s.sender(inv.Account)
	if err != nil {
		return InviteMatch{}, err
	}
	inv.Account = ""
	m, err := a.calA.FindInvite(ctx, inv)
	if m.Event != nil {
		e := tagEvent(a.key, *m.Event)
		m.Event = &e
	}
	return m, err
}

// --- people ---

func tagPerson(key string, p Person) Person {
	p.Account, p.ResourceName = key, tagID(key, p.ResourceName)
	return p
}

// SetPeople turns Google contacts on or off.
func (p *PeopleService) SetPeople(on bool) {
	p.s.setPref(func(pr *prefs) { pr.peopleOn = on })
	for _, a := range p.s.all() {
		a.peopleA.SetPeople(on)
	}
}

// Enable turns on Google contacts, signing in to an account again where its
// sign-in doesn't allow them.
func (p *PeopleService) Enable(ctx context.Context) error {
	p.s.adding.Lock()
	defer p.s.adding.Unlock()
	for _, a := range p.s.live() {
		if err := a.peopleA.Enable(ctx); err != nil {
			return p.s.whose(a, err)
		}
	}
	p.s.setPref(func(pr *prefs) { pr.peopleOn = true })
	for _, a := range p.s.all() {
		a.peopleA.SetPeople(true)
	}
	return nil
}

// Contacts lists every account's contacts, by name.
func (p *PeopleService) Contacts() ([]Person, error) {
	out := []Person{}
	for _, a := range p.s.live() {
		list, err := a.peopleA.Contacts()
		if err != nil {
			return nil, p.s.whose(a, err)
		}
		for _, x := range list {
			out = append(out, tagPerson(a.key, x))
		}
	}
	slices.SortStableFunc(out, func(x, y Person) int {
		kx, ky := x.sortKey(), y.sortKey()
		if (kx == "") != (ky == "") {
			if kx == "" {
				return 1
			}
			return -1
		}
		return strings.Compare(kx, ky)
	})
	return out, nil
}

// Refresh loads every account's contacts from Google again.
func (p *PeopleService) Refresh(ctx context.Context) error {
	var errs []error
	for _, a := range p.s.live() {
		errs = append(errs, p.s.whose(a, a.peopleA.Refresh(ctx)))
	}
	return errors.Join(errs...)
}

// ContactFor finds the contact with an address, in any account.
func (p *PeopleService) ContactFor(email string) (*Person, error) {
	for _, a := range p.s.live() {
		found, err := a.peopleA.ContactFor(email)
		if err != nil {
			return nil, p.s.whose(a, err)
		}
		if found != nil {
			x := tagPerson(a.key, *found)
			return &x, nil
		}
	}
	return nil, nil
}

// Activity is recent mail with someone and your coming events with them,
// in every account.
func (p *PeopleService) Activity(emails []string) (PersonActivity, error) {
	out := PersonActivity{Messages: []MessageSummary{}, Events: []CalEvent{}}
	live := p.s.live()
	for _, a := range live {
		got, err := a.peopleA.Activity(emails)
		if err != nil {
			return out, p.s.whose(a, err)
		}
		out.Messages = append(out.Messages, tagSummaries(a.key, got.Messages)...)
		out.Events = append(out.Events, tagEvents(a.key, got.Events)...)
	}
	if len(live) > 1 {
		newestFirst(out.Messages)
		slices.SortStableFunc(out.Events, func(x, y CalEvent) int { return cmp.Compare(x.Start, y.Start) })
	}
	return out, nil
}

// SaveContact creates (in in.Account) or changes a contact.
func (p *PeopleService) SaveContact(ctx context.Context, in PersonInput) (Person, error) {
	var a *account
	var err error
	if in.ResourceName != "" {
		a, in.ResourceName, err = p.s.route(in.ResourceName)
	} else {
		a, err = p.s.sender(in.Account)
	}
	if err != nil {
		return Person{}, err
	}
	in.Account = ""
	x, err := a.peopleA.SaveContact(ctx, in)
	return tagPerson(a.key, x), err
}

// DeleteContact deletes a contact.
func (p *PeopleService) DeleteContact(ctx context.Context, resourceName string) error {
	a, own, err := p.s.route(resourceName)
	if err != nil {
		return err
	}
	return a.peopleA.DeleteContact(ctx, own)
}
