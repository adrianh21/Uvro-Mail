package mail

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"
	"google.golang.org/api/calendar/v3"
	"google.golang.org/api/googleapi"
)

// Google Calendar (optional): your calendars and their events, to read and
// change from the app. It needs access to your calendars, asked for only
// when you turn it on.

// calendarScopes are added to the sign-in while the calendar is on: edit
// events (not delete calendars or share them), see which calendars you have,
// and read the Calendar settings the views follow.
var calendarScopes = []string{
	calendar.CalendarEventsScope,
	calendar.CalendarCalendarlistReadonlyScope,
	calendar.CalendarSettingsReadonlyScope,
}

// ErrCalendarAPIOff means the Calendar API isn't turned on in the user's
// Google Cloud project.
var ErrCalendarAPIOff = errors.New("turn on the Google Calendar API in your Google Cloud project (APIs & Services → Library → Google Calendar API), then try again")

const (
	calendarLists     = 4    // calendars read at once
	eventsPageSize    = 2500 // the API's largest page
	maxCalendarSpan   = 400 * 24 * time.Hour
	calendarDateShape = "2006-01-02"
)

// CalendarService is the calendar half of the app. It shares the Google
// sign-in with MailService.
type CalendarService struct {
	m *MailService
}

func NewCalendarService(m *MailService) *CalendarService { return &CalendarService{m: m} }

// Calendar is one of your calendars.
type Calendar struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Color     string `json:"color"`
	TextColor string `json:"textColor"`
	Primary   bool   `json:"primary"`
	// CanWrite tells whether events can be added to it.
	CanWrite bool `json:"canWrite"`
	// Selected is whether Google Calendar shows it.
	Selected bool   `json:"selected"`
	TimeZone string `json:"timeZone"`
}

// CalendarSettings are the Google Calendar settings the views follow.
type CalendarSettings struct {
	TimeZone  string `json:"timeZone"`
	WeekStart int    `json:"weekStart"` // 0 Sunday, 1 Monday, 6 Saturday
	Use24h    bool   `json:"use24h"`
}

// Attendee is a guest of an event.
type Attendee struct {
	Email     string `json:"email"`
	Name      string `json:"name"`
	Response  string `json:"response"` // needsAction, accepted, tentative, declined
	Self      bool   `json:"self"`
	Organizer bool   `json:"organizer"`
	Optional  bool   `json:"optional"`
	Resource  bool   `json:"resource"` // a room
}

// CalEvent is an event, or one occurrence of a repeating one.
type CalEvent struct {
	ID         string `json:"id"`
	CalendarID string `json:"calendarId"`
	Title      string `json:"title"`
	// Start and End are RFC 3339 times, or dates (YYYY-MM-DD) for all-day
	// events, whose End is the day after the last one.
	Start       string     `json:"start"`
	End         string     `json:"end"`
	AllDay      bool       `json:"allDay"`
	TimeZone    string     `json:"timeZone"`
	Location    string     `json:"location"`
	Description string     `json:"description"` // may be HTML
	Link        string     `json:"link"`        // in Google Calendar
	Meet        string     `json:"meet"`        // video call
	Organizer   string     `json:"organizer"`   // name or address
	Attendees   []Attendee `json:"attendees"`
	Status      string     `json:"status"` // confirmed, tentative
	// MyResponse is your answer when you're a guest, "" otherwise.
	MyResponse string `json:"myResponse"`
	// RecurringEventID is the series an occurrence belongs to.
	RecurringEventID string   `json:"recurringEventId"`
	Recurrence       []string `json:"recurrence"` // the series' rules (RRULE…)
	Color            string   `json:"color"`      // the event's own color, "" for the calendar's
	CanEdit          bool     `json:"canEdit"`
	Busy             bool     `json:"busy"`
	Kind             string   `json:"kind"` // default, outOfOffice, focusTime, birthday…
}

// EventInput is an event to create or change.
type EventInput struct {
	CalendarID string `json:"calendarId"`
	ID         string `json:"id"` // "" makes a new event
	Title      string `json:"title"`
	AllDay     bool   `json:"allDay"`
	Start      string `json:"start"` // as in CalEvent
	End        string `json:"end"`
	TimeZone   string `json:"timeZone"`
	Location   string `json:"location"`
	// Description is left alone when nil, so editing an event whose
	// description is HTML doesn't flatten it.
	Description *string  `json:"description"`
	Attendees   []string `json:"attendees"` // addresses
	Meet        bool     `json:"meet"`      // add a Google Meet call
	// Recurrence replaces the series' rules when not nil (empty: no longer
	// repeats). Only for new events and whole series.
	Recurrence []string `json:"recurrence"`
	// Series applies a change to an occurrence to the whole series.
	Series bool `json:"series"`
	// Notify emails the guests about the change.
	Notify bool `json:"notify"`
}

// Google's event colors (colorId 1–11), as Google Calendar shows them.
var eventColors = map[string]string{
	"1": "#7986cb", "2": "#33b679", "3": "#8e24aa", "4": "#e67c73", "5": "#f6bf26", "6": "#f4511e",
	"7": "#039be5", "8": "#616161", "9": "#3f51b5", "10": "#0b8043", "11": "#d50000",
}

// SetCalendar turns the calendar on or off (the setting lives with the
// app's preferences).
func (c *CalendarService) SetCalendar(on bool) { c.m.calendarOn.Store(on) }

// Enable turns the calendar on, asking Google for access to your calendars
// first if this sign-in doesn't have it.
func (c *CalendarService) Enable(ctx context.Context) error {
	_, err := c.Calendars(ctx)
	if insufficientScope(err) {
		if err = c.m.signIn(ctx, calendarScopes...); err == nil {
			_, err = c.Calendars(ctx)
		}
	}
	if err != nil {
		return err
	}
	c.m.calendarOn.Store(true)
	return nil
}

func (c *CalendarService) client() (*calendar.Service, error) {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	if c.m.cal == nil {
		return nil, errNotSignedIn
	}
	return c.m.cal, nil
}

// calendarErr turns API errors into ones the app explains.
func calendarErr(what string, err error) error {
	switch {
	case err == nil:
		return nil
	case apiDisabled(err):
		return ErrCalendarAPIOff
	case insufficientScope(err):
		return err // Enable asks for access
	case isNotFound(err):
		return fmt.Errorf("%s: it no longer exists (deleted, or you lost access)", what)
	}
	return fmt.Errorf("%s: %w", what, err)
}

// Calendars returns your calendars, your own first.
func (c *CalendarService) Calendars(ctx context.Context) ([]Calendar, error) {
	cal, err := c.client()
	if err != nil {
		return nil, err
	}
	out := []Calendar{}
	err = cal.CalendarList.List().Context(ctx).Pages(ctx, func(l *calendar.CalendarList) error {
		for _, e := range l.Items {
			if e.Deleted || e.Hidden {
				continue
			}
			name := cmp.Or(e.SummaryOverride, e.Summary, e.Id)
			out = append(out, Calendar{
				ID: e.Id, Name: name, Color: e.BackgroundColor, TextColor: e.ForegroundColor,
				Primary: e.Primary, CanWrite: e.AccessRole == "owner" || e.AccessRole == "writer",
				Selected: e.Selected, TimeZone: e.TimeZone,
			})
		}
		return nil
	})
	if err != nil {
		return nil, calendarErr("load calendars", err)
	}
	slices.SortStableFunc(out, func(a, b Calendar) int {
		switch {
		case a.Primary != b.Primary:
			if a.Primary {
				return -1
			}
			return 1
		case a.CanWrite != b.CanWrite:
			if a.CanWrite {
				return -1
			}
			return 1
		}
		return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
	})
	return out, nil
}

// Settings returns the Google Calendar settings the views follow.
func (c *CalendarService) Settings(ctx context.Context) (CalendarSettings, error) {
	cal, err := c.client()
	if err != nil {
		return CalendarSettings{}, err
	}
	s := CalendarSettings{}
	err = cal.Settings.List().Context(ctx).Pages(ctx, func(l *calendar.Settings) error {
		for _, x := range l.Items {
			switch x.Id {
			case "timezone":
				s.TimeZone = x.Value
			case "weekStart":
				s.WeekStart, _ = strconv.Atoi(x.Value)
			case "format24HourTime":
				s.Use24h = x.Value == "true"
			}
		}
		return nil
	})
	return s, calendarErr("load calendar settings", err)
}

// Events returns the events of calendars between from and to (Unix
// milliseconds), repeating ones as their occurrences.
func (c *CalendarService) Events(ctx context.Context, calendarIDs []string, from, to int64) ([]CalEvent, error) {
	cal, err := c.client()
	if err != nil {
		return nil, err
	}
	start, end := time.UnixMilli(from), time.UnixMilli(to)
	if !end.After(start) || end.Sub(start) > maxCalendarSpan {
		return nil, errors.New("pick a shorter stretch of time")
	}
	writable, err := c.writable(ctx, cal)
	if err != nil {
		return nil, err
	}

	var mu sync.Mutex
	out := []CalEvent{}
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(calendarLists)
	for _, id := range calendarIDs {
		g.Go(func() error {
			err := cal.Events.List(id).SingleEvents(true).ShowDeleted(false).
				TimeMin(start.Format(time.RFC3339)).TimeMax(end.Format(time.RFC3339)).
				MaxResults(eventsPageSize).Context(gctx).
				Pages(gctx, func(l *calendar.Events) error {
					var got []CalEvent
					for _, e := range l.Items {
						if e.Status == "cancelled" || e.EventType == "workingLocation" {
							continue
						}
						got = append(got, toCalEvent(id, e, writable[id]))
					}
					mu.Lock()
					out = append(out, got...)
					mu.Unlock()
					return nil
				})
			if isNotFound(err) {
				return nil // unsubscribed meanwhile
			}
			return calendarErr("load events", err)
		})
	}
	if err := g.Wait(); err != nil {
		return nil, err
	}
	slices.SortStableFunc(out, func(a, b CalEvent) int { return strings.Compare(a.Start, b.Start) })
	return out, nil
}

// writable tells which calendars you can add events to.
func (c *CalendarService) writable(ctx context.Context, cal *calendar.Service) (map[string]bool, error) {
	out := map[string]bool{}
	err := cal.CalendarList.List().MinAccessRole("writer").Context(ctx).Pages(ctx, func(l *calendar.CalendarList) error {
		for _, e := range l.Items {
			out[e.Id] = true
		}
		return nil
	})
	return out, calendarErr("load calendars", err)
}

// Event returns one event (a series for its rules).
func (c *CalendarService) Event(ctx context.Context, calendarID, eventID string) (CalEvent, error) {
	cal, err := c.client()
	if err != nil {
		return CalEvent{}, err
	}
	e, err := cal.Events.Get(calendarID, eventID).Context(ctx).Do()
	if err != nil {
		return CalEvent{}, calendarErr("load the event", err)
	}
	writable, err := c.writable(ctx, cal)
	if err != nil {
		return CalEvent{}, err
	}
	return toCalEvent(calendarID, e, writable[calendarID]), nil
}

func toCalEvent(calendarID string, e *calendar.Event, writable bool) CalEvent {
	out := CalEvent{
		ID: e.Id, CalendarID: calendarID, Title: e.Summary, Location: e.Location,
		Description: e.Description, Link: e.HtmlLink, Status: e.Status,
		RecurringEventID: e.RecurringEventId, Recurrence: e.Recurrence, Color: eventColors[e.ColorId],
		Busy: e.Transparency != "transparent", Kind: cmp.Or(e.EventType, "default"),
		Attendees: []Attendee{},
	}
	if e.Start != nil {
		out.Start, out.AllDay, out.TimeZone = cmp.Or(e.Start.DateTime, e.Start.Date), e.Start.Date != "", e.Start.TimeZone
	}
	if e.End != nil {
		out.End = cmp.Or(e.End.DateTime, e.End.Date)
	}
	out.Meet = e.HangoutLink
	if e.ConferenceData != nil {
		for _, p := range e.ConferenceData.EntryPoints {
			if p.EntryPointType == "video" && p.Uri != "" {
				out.Meet = p.Uri
				break
			}
		}
	}
	organizerSelf := e.Organizer == nil || e.Organizer.Self
	if e.Organizer != nil {
		out.Organizer = cmp.Or(e.Organizer.DisplayName, e.Organizer.Email)
	}
	for _, a := range e.Attendees {
		out.Attendees = append(out.Attendees, Attendee{
			Email: a.Email, Name: a.DisplayName, Response: a.ResponseStatus, Self: a.Self,
			Organizer: a.Organizer, Optional: a.Optional, Resource: a.Resource,
		})
		if a.Self && !organizerSelf {
			out.MyResponse = a.ResponseStatus
		}
	}
	// Guests can only change their own answer, unless the organizer lets
	// them edit; birthdays come from contacts.
	out.CanEdit = writable && (organizerSelf || e.GuestsCanModify) && e.EventType != "birthday"
	return out
}

// SaveEvent creates an event or changes one.
func (c *CalendarService) SaveEvent(ctx context.Context, in EventInput) (CalEvent, error) {
	cal, err := c.client()
	if err != nil {
		return CalEvent{}, err
	}
	if strings.TrimSpace(in.CalendarID) == "" {
		return CalEvent{}, errors.New("pick a calendar")
	}
	start, end, err := eventTimes(in)
	if err != nil {
		return CalEvent{}, err
	}
	send := map[bool]string{true: "all", false: "none"}[in.Notify]

	e := &calendar.Event{
		Summary: strings.TrimSpace(in.Title), Location: strings.TrimSpace(in.Location),
		Start: start, End: end,
		ForceSendFields: []string{"Summary", "Location"},
	}
	if in.Description != nil {
		e.Description = *in.Description
		e.ForceSendFields = append(e.ForceSendFields, "Description")
	}
	if in.Recurrence != nil {
		e.Recurrence = in.Recurrence
		e.ForceSendFields = append(e.ForceSendFields, "Recurrence")
	}

	var saved *calendar.Event
	if in.ID == "" {
		e.Attendees = attendeesOf(in.Attendees, nil)
		if in.Meet {
			e.ConferenceData = meetRequest()
		}
		saved, err = cal.Events.Insert(in.CalendarID, e).SendUpdates(send).ConferenceDataVersion(1).Context(ctx).Do()
		if err != nil {
			return CalEvent{}, calendarErr("create the event", err)
		}
		return toCalEvent(in.CalendarID, saved, true), nil
	}

	cur, err := cal.Events.Get(in.CalendarID, in.ID).Context(ctx).Do()
	if err != nil {
		return CalEvent{}, calendarErr("change the event", err)
	}
	target := cur
	if in.Series && cur.RecurringEventId != "" {
		// The series moves by as much as this occurrence did.
		if target, err = cal.Events.Get(in.CalendarID, cur.RecurringEventId).Context(ctx).Do(); err != nil {
			return CalEvent{}, calendarErr("change the series", err)
		}
		if e.Start, e.End, err = shiftSeries(target, cur, start, end); err != nil {
			return CalEvent{}, err
		}
	} else if in.Recurrence != nil && cur.RecurringEventId != "" {
		return CalEvent{}, errors.New("change how it repeats on the whole series")
	}
	e.Attendees = attendeesOf(in.Attendees, target.Attendees)
	e.ForceSendFields = append(e.ForceSendFields, "Attendees")
	if in.Meet && target.ConferenceData == nil && target.HangoutLink == "" {
		e.ConferenceData = meetRequest()
	}
	saved, err = cal.Events.Patch(in.CalendarID, target.Id, e).SendUpdates(send).ConferenceDataVersion(1).Context(ctx).Do()
	if err != nil {
		return CalEvent{}, calendarErr("change the event", err)
	}
	if target != cur {
		// Show the occurrence that was edited, not the series.
		if inst, err := cal.Events.Get(in.CalendarID, cur.Id).Context(ctx).Do(); err == nil {
			saved = inst
		}
	}
	return toCalEvent(in.CalendarID, saved, true), nil
}

// eventTimes checks and converts an input's start and end.
func eventTimes(in EventInput) (start, end *calendar.EventDateTime, err error) {
	if in.AllDay {
		s, err1 := time.Parse(calendarDateShape, in.Start)
		e, err2 := time.Parse(calendarDateShape, in.End)
		if err1 != nil || err2 != nil {
			return nil, nil, errors.New("pick the days")
		}
		if !e.After(s) {
			return nil, nil, errors.New("the event must end after it starts")
		}
		// Clear the times in case it had them.
		return &calendar.EventDateTime{Date: in.Start, NullFields: []string{"DateTime"}},
			&calendar.EventDateTime{Date: in.End, NullFields: []string{"DateTime"}}, nil
	}
	s, err1 := time.Parse(time.RFC3339, in.Start)
	e, err2 := time.Parse(time.RFC3339, in.End)
	if err1 != nil || err2 != nil {
		return nil, nil, errors.New("pick the times")
	}
	if !e.After(s) {
		return nil, nil, errors.New("the event must end after it starts")
	}
	return &calendar.EventDateTime{DateTime: in.Start, TimeZone: in.TimeZone, NullFields: []string{"Date"}},
		&calendar.EventDateTime{DateTime: in.End, TimeZone: in.TimeZone, NullFields: []string{"Date"}}, nil
}

// shiftSeries moves a series' first occurrence by as much as one of its
// occurrences was moved from start to the new times.
func shiftSeries(series, occurrence *calendar.Event, start, end *calendar.EventDateTime) (*calendar.EventDateTime, *calendar.EventDateTime, error) {
	allDay := start.Date != ""
	if (series.Start.Date != "") != allDay {
		return nil, nil, errors.New("a whole series can't switch between all-day and timed; change one occurrence instead")
	}
	parse := func(d *calendar.EventDateTime) (time.Time, error) {
		if allDay {
			return time.Parse(calendarDateShape, d.Date)
		}
		return time.Parse(time.RFC3339, d.DateTime)
	}
	was, err1 := parse(occurrence.Start)
	now, err2 := parse(start)
	nowEnd, err3 := parse(end)
	first, err4 := parse(series.Start)
	if err := errors.Join(err1, err2, err3, err4); err != nil {
		return nil, nil, fmt.Errorf("move the series: %w", err)
	}
	newStart := first.Add(now.Sub(was))
	newEnd := newStart.Add(nowEnd.Sub(now))
	if allDay {
		return &calendar.EventDateTime{Date: newStart.Format(calendarDateShape)},
			&calendar.EventDateTime{Date: newEnd.Format(calendarDateShape)}, nil
	}
	tz := cmp.Or(start.TimeZone, series.Start.TimeZone)
	return &calendar.EventDateTime{DateTime: newStart.Format(time.RFC3339), TimeZone: tz},
		&calendar.EventDateTime{DateTime: newEnd.Format(time.RFC3339), TimeZone: tz}, nil
}

// attendeesOf is the guest list for addresses, keeping what's known about
// the guests who stay (their answers, rooms, the organizer).
func attendeesOf(emails []string, current []*calendar.EventAttendee) []*calendar.EventAttendee {
	out := []*calendar.EventAttendee{}
	byEmail := map[string]*calendar.EventAttendee{}
	for _, a := range current {
		byEmail[strings.ToLower(a.Email)] = a
	}
	seen := map[string]bool{}
	for _, raw := range emails {
		e := strings.TrimSpace(raw)
		key := strings.ToLower(e)
		if e == "" || seen[key] {
			continue
		}
		seen[key] = true
		if a, ok := byEmail[key]; ok {
			out = append(out, a)
		} else {
			out = append(out, &calendar.EventAttendee{Email: e})
		}
	}
	// You (as organizer) and rooms aren't in the address list but stay.
	for _, a := range current {
		if (a.Self || a.Organizer || a.Resource) && !seen[strings.ToLower(a.Email)] {
			out = append(out, a)
		}
	}
	return out
}

func meetRequest() *calendar.ConferenceData {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return &calendar.ConferenceData{CreateRequest: &calendar.CreateConferenceRequest{
		RequestId:             hex.EncodeToString(b),
		ConferenceSolutionKey: &calendar.ConferenceSolutionKey{Type: "hangoutsMeet"},
	}}
}

// DeleteEvent deletes an event, an occurrence of a repeating one, or (with
// series) the whole series.
func (c *CalendarService) DeleteEvent(ctx context.Context, calendarID, eventID string, series, notify bool) error {
	cal, err := c.client()
	if err != nil {
		return err
	}
	if series {
		e, err := cal.Events.Get(calendarID, eventID).Context(ctx).Do()
		if err != nil && !isNotFound(err) {
			return calendarErr("delete the event", err)
		}
		if e != nil && e.RecurringEventId != "" {
			eventID = e.RecurringEventId
		}
	}
	err = cal.Events.Delete(calendarID, eventID).SendUpdates(map[bool]string{true: "all", false: "none"}[notify]).Context(ctx).Do()
	if isNotFound(err) || isGone(err) {
		return nil
	}
	return calendarErr("delete the event", err)
}

// Respond answers an invitation: accepted, tentative or declined. With
// series it answers for every occurrence.
func (c *CalendarService) Respond(ctx context.Context, calendarID, eventID, response string, series bool) (CalEvent, error) {
	switch response {
	case "accepted", "tentative", "declined":
	default:
		return CalEvent{}, errors.New("answer yes, maybe or no")
	}
	cal, err := c.client()
	if err != nil {
		return CalEvent{}, err
	}
	cur, err := cal.Events.Get(calendarID, eventID).Context(ctx).Do()
	if err != nil {
		return CalEvent{}, calendarErr("answer the invitation", err)
	}
	target := cur
	if series && cur.RecurringEventId != "" {
		if target, err = cal.Events.Get(calendarID, cur.RecurringEventId).Context(ctx).Do(); err != nil {
			return CalEvent{}, calendarErr("answer the invitation", err)
		}
	}
	found := false
	for _, a := range target.Attendees {
		if a.Self {
			a.ResponseStatus, found = response, true
		}
	}
	if !found {
		return CalEvent{}, errors.New("you aren't a guest of this event")
	}
	patch := &calendar.Event{Attendees: target.Attendees}
	saved, err := cal.Events.Patch(calendarID, target.Id, patch).SendUpdates("all").Context(ctx).Do()
	if err != nil {
		return CalEvent{}, calendarErr("answer the invitation", err)
	}
	if target != cur {
		if inst, err := cal.Events.Get(calendarID, cur.Id).Context(ctx).Do(); err == nil {
			saved = inst
		}
	}
	return toCalEvent(calendarID, saved, true), nil
}

// isGone tells whether Google says the thing was already deleted.
func isGone(err error) bool {
	var gerr *googleapi.Error
	return errors.As(err, &gerr) && gerr.Code == http.StatusGone
}
