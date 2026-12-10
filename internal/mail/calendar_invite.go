package mail

import (
	"context"
	"errors"
	"slices"
	"time"

	"google.golang.org/api/calendar/v3"
)

// A meeting invitation in mail is answered on its event in Google Calendar,
// which adds the invitations you get to your primary calendar.

// The most other events an invitation says it overlaps.
const maxConflicts = 3

// InviteMatch is an invitation's event in your calendar.
type InviteMatch struct {
	// Event is nil when the invitation isn't in your calendar.
	Event *CalEvent `json:"event"`
	// Conflicts are the titles of your other events at the same time.
	Conflicts []string `json:"conflicts"`
}

// FindInvite finds a mail's invitation in your primary calendar, and the
// events it overlaps.
func (c *CalendarService) FindInvite(ctx context.Context, inv Invite) (InviteMatch, error) {
	if inv.UID == "" {
		return InviteMatch{}, errors.New("the invitation has no event")
	}
	cal, err := c.client()
	if err != nil {
		return InviteMatch{}, err
	}
	calendarID, err := c.primaryCalendar(ctx)
	if err != nil {
		return InviteMatch{}, err
	}
	found, err := c.inviteEvent(ctx, cal, calendarID, inv)
	if err != nil {
		return InviteMatch{}, calendarErr("look up the invitation", err)
	}
	out := InviteMatch{Conflicts: []string{}}
	from, to, ok := inviteSpan(inv)
	if found != nil {
		e := c.output(ctx, calendarID, found)
		out.Event = &e
		if s, en, err := eventSpan(e); err == nil && !e.AllDay {
			from, to, ok = s, en, true
		} else {
			ok = false
		}
	}
	if ok && !inv.AllDay {
		out.Conflicts = c.conflicts(out.Event, from, to)
	}
	return out, nil
}

// primaryCalendar is your primary calendar's ID.
func (c *CalendarService) primaryCalendar(ctx context.Context) (string, error) {
	c.mu.Lock()
	id := c.primary
	c.mu.Unlock()
	if id != "" {
		return id, nil
	}
	if _, err := c.loadCalendars(ctx); err != nil {
		return "", err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.primary == "" {
		return "", errors.New("Google Calendar has no primary calendar for this account")
	}
	return c.primary, nil
}

// inviteEvent is the event, or the occurrence, an invitation is about; nil
// when it isn't in the calendar.
func (c *CalendarService) inviteEvent(ctx context.Context, cal *calendar.Service, calendarID string, inv Invite) (*calendar.Event, error) {
	list, err := cal.Events.List(calendarID).ICalUID(inv.UID).Context(ctx).Do()
	if err != nil {
		return nil, err
	}
	var series *calendar.Event
	for _, e := range list.Items {
		if e.Status == "cancelled" {
			continue
		}
		if inv.RecurrenceID == "" {
			if e.RecurringEventId == "" {
				return e, nil
			}
			continue
		}
		if e.RecurringEventId == "" {
			series = e
			continue
		}
		if sameStart(e.OriginalStartTime, inv.RecurrenceID) {
			return e, nil
		}
	}
	if inv.RecurrenceID == "" || series == nil {
		return nil, nil
	}
	// An occurrence that wasn't changed: ask for it by when it starts.
	inst, err := cal.Events.Instances(calendarID, series.Id).OriginalStart(inv.RecurrenceID).Context(ctx).Do()
	if err != nil {
		return nil, err
	}
	for _, e := range inst.Items {
		if e.Status != "cancelled" {
			return e, nil
		}
	}
	return nil, nil
}

// sameStart tells whether a start is the time or date s.
func sameStart(d *calendar.EventDateTime, s string) bool {
	if d == nil {
		return false
	}
	if d.Date != "" || len(s) == len(calendarDateShape) {
		return d.Date == s || (len(d.DateTime) >= 10 && d.DateTime[:10] == s)
	}
	a, err1 := time.Parse(time.RFC3339, d.DateTime)
	b, err2 := time.Parse(time.RFC3339, s)
	return err1 == nil && err2 == nil && a.Equal(b)
}

// inviteSpan is when an invitation's event is, in Unix milliseconds.
func inviteSpan(inv Invite) (from, to int64, ok bool) {
	if inv.Start == "" {
		return 0, 0, false
	}
	s, e, err := eventSpan(CalEvent{Start: inv.Start, End: inv.End, AllDay: inv.AllDay})
	return s, e, err == nil && e > s
}

// conflicts are the titles of the shown calendars' busy events that overlap
// [from, to), other than the invitation's own.
func (c *CalendarService) conflicts(own *CalEvent, from, to int64) []string {
	out := []string{}
	ids := c.savedShownCalendars()
	if len(ids) == 0 || c.m.store == nil {
		return out
	}
	events, err := c.m.store.calEvents(ids, from, to)
	if err != nil {
		return out
	}
	for _, e := range events {
		if own != nil && (e.ID == own.ID || (own.RecurringEventID == "" && e.RecurringEventID == own.ID)) {
			continue
		}
		if e.AllDay || !e.Busy || e.MyResponse == "declined" || e.Status == "cancelled" {
			continue
		}
		s, en, err := eventSpan(e)
		if err != nil || s >= to || en <= from {
			continue
		}
		title := e.Title
		if title == "" {
			title = "(No title)"
		}
		if !slices.Contains(out, title) {
			out = append(out, title)
		}
		if len(out) == maxConflicts {
			break
		}
	}
	return out
}
