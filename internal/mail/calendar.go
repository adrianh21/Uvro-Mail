package mail

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/sync/errgroup"
	"google.golang.org/api/calendar/v3"
	"google.golang.org/api/googleapi"
)

// Google Calendar (optional): your calendars and their events, to read and
// change from the app. It needs access to your calendars, asked for only
// when you turn it on.

// calendarScopes are added to the sign-in while the calendar is on: full
// access, so calendars can be made, deleted and added to your list as well
// as their events changed. Sign-ins from before it was asked for had only
// events, the calendar list (read-only) and settings (read-only); they keep
// working, and managing calendars asks to sign in again
// (ErrNeedsCalendarAccess).
var calendarScopes = []string{calendar.CalendarScope}

var (
	// ErrCalendarAPIOff means the Calendar API isn't turned on in the
	// user's Google Cloud project.
	ErrCalendarAPIOff = errors.New("turn on the Google Calendar API in your Google Cloud project (APIs & Services → Library → Google Calendar API), then try again")
	// ErrCalendarOffline means Google couldn't be reached; the copy on this
	// computer is all there is.
	ErrCalendarOffline = errors.New("can't reach Google Calendar right now; showing the events saved on this computer")
)

const (
	calendarLists     = 4    // calendars read at once
	eventsPageSize    = 2500 // the API's largest page
	maxCalendarSpan   = 400 * 24 * time.Hour
	calendarDateShape = "2006-01-02"
	calendarInfoFor   = 5 * time.Minute // how long the list of calendars is trusted
	maxReminders      = 5               // Google's limit
	maxReminderLead   = 4 * 7 * 24 * 60 // minutes, Google's limit

	// EventCalendarOpen asks the app to show an event (a reminder was
	// clicked).
	EventCalendarOpen = "calendar:open"
)

// Which events a change to a repeating event is for.
const (
	ScopeOne       = "one"       // this occurrence
	ScopeFollowing = "following" // this occurrence and the ones after it
	ScopeAll       = "all"       // the whole series
)

func init() {
	application.RegisterEvent[CalendarOpen](EventCalendarOpen)
}

// CalendarOpen is the event a clicked reminder is about.
type CalendarOpen struct {
	CalendarID string `json:"calendarId"`
	EventID    string `json:"eventId"`
	Start      string `json:"start"`
}

// calAccount is the calendar half of the app. It shares the Google
// sign-in with account.
type calAccount struct {
	m *account

	mu         sync.Mutex
	info       map[string]calInfo // by calendar
	infoAt     time.Time
	primary    string          // the primary calendar's ID, once known
	visibility map[string]bool // calendars shown or hidden in the app; nil until known
	fired      map[string]time.Time

	reminders atomic.Bool // remind of events (a preference)
	poke      chan struct{}
}

func newCalAccount(m *account) *calAccount {
	c := &calAccount{m: m, poke: make(chan struct{}, 1), fired: map[string]time.Time{}}
	m.calendarLoop = c.run
	return c
}

// Calendar is one of your calendars.
type Calendar struct {
	Account   string `json:"account"` // whose calendar it is
	ID        string `json:"id"`
	Name      string `json:"name"`
	Color     string `json:"color"`
	TextColor string `json:"textColor"`
	Primary   bool   `json:"primary"`
	// CanWrite tells whether events can be added to it.
	CanWrite bool `json:"canWrite"`
	// Owner is whether it's yours, so it can be deleted.
	Owner bool `json:"owner"`
	// renamed is whether you gave it a name of your own (only you see).
	renamed bool
	// Selected is whether Google Calendar shows it.
	Selected bool   `json:"selected"`
	TimeZone string `json:"timeZone"`
	// DefaultReminders are the minutes before an event its events remind
	// you, unless they have their own.
	DefaultReminders []int `json:"defaultReminders"`
}

// calInfo is what events need to know about their calendar.
type calInfo struct {
	writable  bool
	reminders []int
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
	Account    string `json:"account"`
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
	// Reminders are the minutes before the start a popup reminds you: the
	// calendar's default ones when ReminderDefault.
	Reminders       []int `json:"reminders"`
	ReminderDefault bool  `json:"reminderDefault"`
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
	// repeats). Not for a single occurrence.
	Recurrence []string `json:"recurrence"`
	// Reminders replaces the event's popup reminders when not nil.
	Reminders *ReminderInput `json:"reminders"`
	// Scope says which events of a series a change to an occurrence is for:
	// ScopeOne (the default), ScopeFollowing or ScopeAll.
	Scope string `json:"scope"`
	// Notify emails the guests about the change.
	Notify bool `json:"notify"`
}

// ReminderInput is how an event reminds you.
type ReminderInput struct {
	Default bool  `json:"default"` // the calendar's default reminders
	Minutes []int `json:"minutes"` // before the start, when not Default
}

// MoveInput moves or resizes an event: only its times change.
type MoveInput struct {
	CalendarID string `json:"calendarId"`
	ID         string `json:"id"`
	AllDay     bool   `json:"allDay"`
	Start      string `json:"start"`
	End        string `json:"end"`
	TimeZone   string `json:"timeZone"`
	Scope      string `json:"scope"`
	Notify     bool   `json:"notify"`
}

// Google's event colors (colorId 1–11), as Google Calendar shows them.
var eventColors = map[string]string{
	"1": "#7986cb", "2": "#33b679", "3": "#8e24aa", "4": "#e67c73", "5": "#f6bf26", "6": "#f4511e",
	"7": "#039be5", "8": "#616161", "9": "#3f51b5", "10": "#0b8043", "11": "#d50000",
}

// SetCalendar turns the calendar on or off (the setting lives with the
// app's preferences). Turning it off forgets the events saved on this
// computer.
func (c *calAccount) SetCalendar(on bool) {
	was := c.m.calendarOn.Swap(on)
	switch {
	case on && !was:
		c.wake()
	case !on:
		if s := c.m.store; s != nil {
			if err := s.clearCalendar(); err != nil {
				log.Printf("calendar: forget saved events: %v", err)
			}
		}
	}
}

// SetReminders turns event reminders on or off.
func (c *calAccount) SetReminders(on bool) { c.reminders.Store(on) }

// SetVisibility tells which calendars the app shows or hides (those not in
// it follow Google Calendar). Their events are kept on this computer and
// remind you.
func (c *calAccount) SetVisibility(shown map[string]bool) {
	c.mu.Lock()
	c.visibility = shown
	c.mu.Unlock()
	c.wake()
}

func (c *calAccount) wake() {
	select {
	case c.poke <- struct{}{}:
	default:
	}
}

// Enable turns the calendar on, asking Google for access to your calendars
// first if this sign-in doesn't have it.
func (c *calAccount) Enable(ctx context.Context) error {
	_, err := c.loadCalendars(ctx)
	if insufficientScope(err) {
		if err = c.m.signIn(ctx, calendarScopes...); err == nil {
			_, err = c.loadCalendars(ctx)
		}
	}
	if err != nil {
		return err
	}
	c.SetCalendar(true)
	return nil
}

func (c *calAccount) client() (*calendar.Service, error) {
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

// isOffline tells whether a call failed because Google couldn't be reached
// (an HTTP client error, not an answer from Google).
func isOffline(err error) bool {
	var uerr *url.Error
	var gerr *googleapi.Error
	return err != nil && errors.As(err, &uerr) && !errors.As(err, &gerr) &&
		!errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded)
}

// Calendars returns your calendars, your own first; the copy on this
// computer when Google can't be reached.
func (c *calAccount) Calendars(ctx context.Context) ([]Calendar, error) {
	list, err := c.loadCalendars(ctx)
	if err != nil {
		var saved []Calendar
		if isOffline(err) && c.m.store != nil && c.m.store.loadJSON(metaCalendars, &saved) {
			return saved, nil
		}
		return nil, err
	}
	if s := c.m.store; s != nil {
		ids := make([]string, len(list))
		for i, cal := range list {
			ids[i] = cal.ID
		}
		if err := errors.Join(s.saveJSON(metaCalendars, list), s.pruneCalEvents(ids, 0)); err != nil {
			log.Printf("calendar: save calendars: %v", err)
		}
	}
	return list, nil
}

// loadCalendars asks Google for your calendars, and remembers what their
// events need to know.
func (c *calAccount) loadCalendars(ctx context.Context) ([]Calendar, error) {
	cal, err := c.client()
	if err != nil {
		return nil, err
	}
	out := []Calendar{}
	info := map[string]calInfo{}
	err = cal.CalendarList.List().Context(ctx).Pages(ctx, func(l *calendar.CalendarList) error {
		for _, e := range l.Items {
			if e.Deleted || e.Hidden {
				continue
			}
			c := Calendar{
				ID: e.Id, Name: cmp.Or(e.SummaryOverride, e.Summary, e.Id), Color: e.BackgroundColor,
				TextColor: e.ForegroundColor, Primary: e.Primary,
				CanWrite: e.AccessRole == "owner" || e.AccessRole == "writer", Owner: e.AccessRole == "owner",
				Selected: e.Selected, TimeZone: e.TimeZone, DefaultReminders: popupMinutes(e.DefaultReminders),
				renamed: e.SummaryOverride != "",
			}
			out = append(out, c)
			info[c.ID] = calInfo{writable: c.CanWrite, reminders: c.DefaultReminders}
		}
		return nil
	})
	if err != nil {
		return nil, calendarErr("load calendars", err)
	}
	c.mu.Lock()
	c.info, c.infoAt = info, time.Now()
	for _, cal := range out {
		if cal.Primary {
			c.primary = cal.ID
		}
	}
	c.mu.Unlock()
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

// calendarInfo is what events need to know about each calendar, asked
// again once it's a few minutes old.
func (c *calAccount) calendarInfo(ctx context.Context) (map[string]calInfo, error) {
	c.mu.Lock()
	info, at := c.info, c.infoAt
	c.mu.Unlock()
	if info != nil && time.Since(at) < calendarInfoFor {
		return info, nil
	}
	if _, err := c.loadCalendars(ctx); err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.info, nil
}

func popupMinutes(rs []*calendar.EventReminder) []int {
	out := []int{}
	for _, r := range rs {
		if r.Method == "popup" && !slices.Contains(out, int(r.Minutes)) {
			out = append(out, int(r.Minutes))
		}
	}
	slices.Sort(out)
	return out
}

// Settings returns the Google Calendar settings the views follow; the copy
// on this computer when Google can't be reached.
func (c *calAccount) Settings(ctx context.Context) (CalendarSettings, error) {
	s, err := c.loadSettings(ctx)
	store := c.m.store
	if err != nil {
		var saved CalendarSettings
		if isOffline(err) && store != nil && store.loadJSON(metaCalSettings, &saved) {
			return saved, nil
		}
		return s, err
	}
	if store != nil {
		if err := store.saveJSON(metaCalSettings, s); err != nil {
			log.Printf("calendar: save settings: %v", err)
		}
	}
	return s, nil
}

func (c *calAccount) loadSettings(ctx context.Context) (CalendarSettings, error) {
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
// milliseconds), repeating ones as their occurrences, and keeps them on this
// computer. When Google can't be reached it returns ErrCalendarOffline; the
// saved ones come from CachedEvents.
func (c *calAccount) Events(ctx context.Context, calendarIDs []string, from, to int64) ([]CalEvent, error) {
	out, err := c.loadEvents(ctx, calendarIDs, from, to)
	if isOffline(err) {
		return nil, ErrCalendarOffline
	}
	if err != nil {
		return nil, err
	}
	if s := c.m.store; s != nil {
		if err := s.putCalEvents(calendarIDs, from, to, out); err != nil {
			log.Printf("calendar: save events: %v", err)
		}
	}
	return out, nil
}

// CachedEvents returns the events saved on this computer of calendars
// between from and to, to show while Google is asked.
func (c *calAccount) CachedEvents(calendarIDs []string, from, to int64) ([]CalEvent, error) {
	if c.m.store == nil {
		return []CalEvent{}, nil
	}
	return c.m.store.calEvents(calendarIDs, from, to)
}

func (c *calAccount) loadEvents(ctx context.Context, calendarIDs []string, from, to int64) ([]CalEvent, error) {
	cal, err := c.client()
	if err != nil {
		return nil, err
	}
	start, end := time.UnixMilli(from), time.UnixMilli(to)
	if !end.After(start) || end.Sub(start) > maxCalendarSpan {
		return nil, errors.New("pick a shorter stretch of time")
	}
	info, err := c.calendarInfo(ctx)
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
						got = append(got, toCalEvent(id, e, info[id]))
					}
					mu.Lock()
					out = append(out, got...)
					mu.Unlock()
					return nil
				})
			if isNotFound(err) {
				return nil // unsubscribed meanwhile
			}
			if isOffline(err) {
				return err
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

// Event returns one event (a series for its rules).
func (c *calAccount) Event(ctx context.Context, calendarID, eventID string) (CalEvent, error) {
	cal, err := c.client()
	if err != nil {
		return CalEvent{}, err
	}
	e, err := cal.Events.Get(calendarID, eventID).Context(ctx).Do()
	if err != nil {
		return CalEvent{}, calendarErr("load the event", err)
	}
	return c.output(ctx, calendarID, e), nil
}

// output is an event as the app shows it, also kept on this computer.
func (c *calAccount) output(ctx context.Context, calendarID string, e *calendar.Event) CalEvent {
	info, err := c.calendarInfo(ctx)
	if err != nil {
		info = nil // writable stays false; the next load corrects it
	}
	out := toCalEvent(calendarID, e, info[calendarID])
	if s := c.m.store; s != nil {
		if err := putCalEvent(s.db, out); err != nil {
			log.Printf("calendar: save event: %v", err)
		}
	}
	return out
}

func toCalEvent(calendarID string, e *calendar.Event, info calInfo) CalEvent {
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
	if e.Reminders == nil || e.Reminders.UseDefault {
		out.ReminderDefault, out.Reminders = true, slices.Clone(info.reminders)
	} else {
		out.Reminders = popupMinutes(e.Reminders.Overrides)
	}
	if out.Reminders == nil {
		out.Reminders = []int{}
	}
	// Guests can only change their own answer, unless the organizer lets
	// them edit; birthdays come from contacts.
	out.CanEdit = info.writable && (organizerSelf || e.GuestsCanModify) && e.EventType != "birthday"
	return out
}

func sendUpdates(notify bool) string {
	if notify {
		return "all"
	}
	return "none"
}

// SaveEvent creates an event or changes one.
func (c *calAccount) SaveEvent(ctx context.Context, in EventInput) (CalEvent, error) {
	cal, err := c.client()
	if err != nil {
		return CalEvent{}, err
	}
	if strings.TrimSpace(in.CalendarID) == "" {
		return CalEvent{}, errors.New("pick a calendar")
	}
	start, end, err := eventTimes(in.AllDay, in.Start, in.End, in.TimeZone)
	if err != nil {
		return CalEvent{}, err
	}
	send := sendUpdates(in.Notify)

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
	if in.Reminders != nil {
		if err := checkReminders(in.Reminders); err != nil {
			return CalEvent{}, err
		}
	}

	var saved *calendar.Event
	if in.ID == "" {
		e.Attendees = attendeesOf(in.Attendees, nil)
		e.Reminders = remindersOf(in.Reminders, nil)
		if in.Meet {
			e.ConferenceData = meetRequest()
		}
		saved, err = cal.Events.Insert(in.CalendarID, e).SendUpdates(send).ConferenceDataVersion(1).Context(ctx).Do()
		if err != nil {
			return CalEvent{}, calendarErr("create the event", err)
		}
		return c.output(ctx, in.CalendarID, saved), nil
	}

	cur, err := cal.Events.Get(in.CalendarID, in.ID).Context(ctx).Do()
	if err != nil {
		return CalEvent{}, calendarErr("change the event", err)
	}
	saved, err = c.change(ctx, cal, in.CalendarID, cur, in.Scope, send, e, func(target *calendar.Event) {
		e.Attendees = attendeesOf(in.Attendees, target.Attendees)
		e.ForceSendFields = append(e.ForceSendFields, "Attendees")
		e.Reminders = remindersOf(in.Reminders, target.Reminders)
		if in.Meet && target.ConferenceData == nil && target.HangoutLink == "" {
			e.ConferenceData = meetRequest()
		}
	})
	if err != nil {
		return CalEvent{}, err
	}
	return c.output(ctx, in.CalendarID, saved), nil
}

// MoveEvent moves or resizes an event: the occurrence, the whole series or
// the series from the occurrence on (Scope), keeping everything else.
func (c *calAccount) MoveEvent(ctx context.Context, in MoveInput) (CalEvent, error) {
	cal, err := c.client()
	if err != nil {
		return CalEvent{}, err
	}
	start, end, err := eventTimes(in.AllDay, in.Start, in.End, in.TimeZone)
	if err != nil {
		return CalEvent{}, err
	}
	cur, err := cal.Events.Get(in.CalendarID, in.ID).Context(ctx).Do()
	if err != nil {
		return CalEvent{}, calendarErr("move the event", err)
	}
	e := &calendar.Event{Start: start, End: end}
	saved, err := c.change(ctx, cal, in.CalendarID, cur, in.Scope, sendUpdates(in.Notify), e, func(*calendar.Event) {})
	if err != nil {
		return CalEvent{}, err
	}
	return c.output(ctx, in.CalendarID, saved), nil
}

// change applies patch to an event: to the occurrence cur, its whole
// series, or the series from cur on. fill completes the patch from the event
// that's changed. It returns the occurrence as it is now (for a new series
// started from cur, the new series).
func (c *calAccount) change(ctx context.Context, cal *calendar.Service, calendarID string, cur *calendar.Event,
	scope, send string, patch *calendar.Event, fill func(target *calendar.Event)) (*calendar.Event, error) {
	if cur.RecurringEventId == "" {
		scope = ScopeOne
	}
	if scope == ScopeOne {
		if cur.RecurringEventId != "" && slices.Contains(patch.ForceSendFields, "Recurrence") {
			return nil, errors.New("change how it repeats on the whole series, or this and the following events")
		}
		fill(cur)
		saved, err := cal.Events.Patch(calendarID, cur.Id, patch).SendUpdates(send).ConferenceDataVersion(1).Context(ctx).Do()
		return saved, calendarErr("change the event", err)
	}
	if scope != ScopeAll && scope != ScopeFollowing {
		return nil, fmt.Errorf("unknown change scope %q", scope)
	}

	series, err := cal.Events.Get(calendarID, cur.RecurringEventId).Context(ctx).Do()
	if err != nil {
		return nil, calendarErr("change the series", err)
	}
	if scope == ScopeFollowing {
		first, err := firstOccurrence(series, cur)
		if err != nil {
			return nil, err
		}
		if !first {
			fill(series)
			return c.splitSeries(ctx, cal, calendarID, series, cur, patch, send)
		}
		// From the first one on is the whole series.
	}

	if patch.Start != nil {
		// The series moves by as much as this occurrence did, to other
		// weekdays too.
		requested := patch.Start
		if patch.Start, patch.End, err = shiftSeries(series, cur, patch.Start, patch.End); err != nil {
			return nil, err
		}
		if !slices.Contains(patch.ForceSendFields, "Recurrence") {
			if rules, moved := shiftRuleDays(series.Recurrence, cur.Start, requested); moved {
				patch.Recurrence = rules
				patch.ForceSendFields = append(patch.ForceSendFields, "Recurrence")
			}
		}
	}
	fill(series)
	saved, err := cal.Events.Patch(calendarID, series.Id, patch).SendUpdates(send).ConferenceDataVersion(1).Context(ctx).Do()
	if err != nil {
		return nil, calendarErr("change the series", err)
	}
	// Show the occurrence that was edited, not the series.
	if inst, err := cal.Events.Get(calendarID, cur.Id).Context(ctx).Do(); err == nil && inst.Status != "cancelled" {
		saved = inst
	}
	return saved, nil
}

// splitSeries changes the occurrences of a series from occ on: the series
// ends before occ, and a new one, changed by patch, starts at it.
func (c *calAccount) splitSeries(ctx context.Context, cal *calendar.Service, calendarID string,
	series, occ, patch *calendar.Event, send string) (*calendar.Event, error) {
	cut, err := whenOf(occ.OriginalStartTime)
	if err != nil {
		return nil, fmt.Errorf("change the following events: %w", err)
	}
	next, err := copyAsNew(series)
	if err != nil {
		return nil, err
	}
	applyPatch(next, patch)
	if patch.Start == nil {
		next.Start, next.End = occ.Start, occ.End
	}
	if !slices.Contains(patch.ForceSendFields, "Recurrence") {
		rules := series.Recurrence
		if n, ok := ruleCount(rules); ok {
			before, err := c.countBefore(ctx, cal, calendarID, series.Id, cut)
			if err != nil {
				return nil, err
			}
			rules = withCount(rules, max(n-before, 1))
		}
		next.Recurrence, _ = shiftRuleDays(rules, occ.OriginalStartTime, next.Start)
	}

	created, err := cal.Events.Insert(calendarID, next).SendUpdates(send).ConferenceDataVersion(1).Context(ctx).Do()
	if err != nil {
		return nil, calendarErr("change the following events", err)
	}
	ended := &calendar.Event{
		Recurrence:      untilBefore(series.Recurrence, cut, series.Start.Date != ""),
		ForceSendFields: []string{"Recurrence"},
	}
	if _, err := cal.Events.Patch(calendarID, series.Id, ended).SendUpdates(send).Context(ctx).Do(); err != nil {
		// Without the old series ending, the events would show twice.
		if derr := cal.Events.Delete(calendarID, created.Id).SendUpdates("none").Context(ctx).Do(); derr != nil {
			log.Printf("calendar: undo a new series: %v", derr)
		}
		return nil, calendarErr("change the following events", err)
	}
	if s := c.m.store; s != nil {
		if err := s.dropCalEvent(calendarID, series.Id, true, cut.UnixMilli()); err != nil {
			log.Printf("calendar: forget moved events: %v", err)
		}
	}
	return created, nil
}

// copyAsNew is a series as a new event to create: what Google sets itself
// is left out.
func copyAsNew(e *calendar.Event) (*calendar.Event, error) {
	data, err := json.Marshal(e)
	if err != nil {
		return nil, err
	}
	var out calendar.Event
	if err := json.Unmarshal(data, &out); err != nil {
		return nil, err
	}
	out.Id, out.ICalUID, out.Etag, out.HtmlLink, out.Created, out.Updated = "", "", "", "", "", ""
	out.Sequence, out.RecurringEventId, out.OriginalStartTime = 0, "", nil
	out.Creator, out.Organizer, out.HangoutLink, out.ServerResponse = nil, nil, "", googleapi.ServerResponse{}
	if out.ConferenceData != nil {
		out.ConferenceData.CreateRequest = nil // the same call
	}
	return &out, nil
}

// applyPatch copies the fields patch sets onto e.
func applyPatch(e, patch *calendar.Event) {
	set := func(f string) bool { return slices.Contains(patch.ForceSendFields, f) }
	if set("Summary") {
		e.Summary = patch.Summary
	}
	if set("Location") {
		e.Location = patch.Location
	}
	if set("Description") {
		e.Description = patch.Description
	}
	if set("Recurrence") {
		e.Recurrence = patch.Recurrence
	}
	if set("Attendees") {
		e.Attendees = patch.Attendees
	}
	if patch.Start != nil {
		e.Start, e.End = patch.Start, patch.End
	}
	if patch.Reminders != nil {
		e.Reminders = patch.Reminders
	}
	if patch.ConferenceData != nil {
		e.ConferenceData = patch.ConferenceData
	}
}

// countBefore counts a series' occurrences (cancelled ones too) that start
// before cut.
func (c *calAccount) countBefore(ctx context.Context, cal *calendar.Service, calendarID, seriesID string, cut time.Time) (int, error) {
	n := 0
	err := cal.Events.Instances(calendarID, seriesID).ShowDeleted(true).TimeMax(cut.Format(time.RFC3339)).
		MaxResults(eventsPageSize).Context(ctx).Pages(ctx, func(l *calendar.Events) error {
		n += len(l.Items)
		return nil
	})
	return n, calendarErr("count the earlier events", err)
}

// whenOf parses a start or end: a time, or midnight UTC of a date.
func whenOf(d *calendar.EventDateTime) (time.Time, error) {
	if d == nil {
		return time.Time{}, errors.New("no time")
	}
	if d.Date != "" {
		return time.Parse(calendarDateShape, d.Date)
	}
	return time.Parse(time.RFC3339, d.DateTime)
}

// firstOccurrence tells whether occ is a series' first occurrence.
func firstOccurrence(series, occ *calendar.Event) (bool, error) {
	cut, err1 := whenOf(occ.OriginalStartTime)
	first, err2 := whenOf(series.Start)
	if err := errors.Join(err1, err2); err != nil {
		return false, fmt.Errorf("find the first event of the series: %w", err)
	}
	return !cut.After(first), nil
}

// eventTimes checks and converts a start and end.
func eventTimes(allDay bool, start, end, timeZone string) (*calendar.EventDateTime, *calendar.EventDateTime, error) {
	if allDay {
		s, err1 := time.Parse(calendarDateShape, start)
		e, err2 := time.Parse(calendarDateShape, end)
		if err1 != nil || err2 != nil {
			return nil, nil, errors.New("pick the days")
		}
		if !e.After(s) {
			return nil, nil, errors.New("the event must end after it starts")
		}
		// Clear the times in case it had them.
		return &calendar.EventDateTime{Date: start, NullFields: []string{"DateTime"}},
			&calendar.EventDateTime{Date: end, NullFields: []string{"DateTime"}}, nil
	}
	s, err1 := time.Parse(time.RFC3339, start)
	e, err2 := time.Parse(time.RFC3339, end)
	if err1 != nil || err2 != nil {
		return nil, nil, errors.New("pick the times")
	}
	if !e.After(s) {
		return nil, nil, errors.New("the event must end after it starts")
	}
	return &calendar.EventDateTime{DateTime: start, TimeZone: timeZone, NullFields: []string{"Date"}},
		&calendar.EventDateTime{DateTime: end, TimeZone: timeZone, NullFields: []string{"Date"}}, nil
}

// shiftSeries moves a series' first occurrence by as much as one of its
// occurrences was moved from start to the new times.
func shiftSeries(series, occurrence *calendar.Event, start, end *calendar.EventDateTime) (*calendar.EventDateTime, *calendar.EventDateTime, error) {
	allDay := start.Date != ""
	if (series.Start.Date != "") != allDay {
		return nil, nil, errors.New("a whole series can't switch between all-day and timed; change one occurrence, or this and the following ones")
	}
	was, err1 := whenOf(occurrence.Start)
	now, err2 := whenOf(start)
	nowEnd, err3 := whenOf(end)
	first, err4 := whenOf(series.Start)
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

// checkReminders refuses reminders Google wouldn't take.
func checkReminders(r *ReminderInput) error {
	if r.Default {
		return nil
	}
	if len(r.Minutes) > maxReminders {
		return fmt.Errorf("an event can have up to %d reminders", maxReminders)
	}
	for _, m := range r.Minutes {
		if m < 0 || m > maxReminderLead {
			return errors.New("reminders can be at most four weeks before")
		}
	}
	return nil
}

// remindersOf is how an event reminds you, keeping its email reminders;
// nil leaves them as they are.
func remindersOf(in *ReminderInput, current *calendar.EventReminders) *calendar.EventReminders {
	if in == nil {
		return nil
	}
	if in.Default {
		return &calendar.EventReminders{UseDefault: true, ForceSendFields: []string{"UseDefault"}, NullFields: []string{"Overrides"}}
	}
	out := &calendar.EventReminders{Overrides: []*calendar.EventReminder{}, ForceSendFields: []string{"UseDefault", "Overrides"}}
	seen := map[int]bool{}
	for _, m := range in.Minutes {
		if !seen[m] {
			seen[m] = true
			out.Overrides = append(out.Overrides, &calendar.EventReminder{Method: "popup", Minutes: int64(m), ForceSendFields: []string{"Minutes"}})
		}
	}
	if current != nil && !current.UseDefault {
		for _, r := range current.Overrides {
			if r.Method != "popup" && len(out.Overrides) < maxReminders {
				out.Overrides = append(out.Overrides, r)
			}
		}
	}
	return out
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

// DeleteEvent deletes an event or, for an occurrence of a repeating one,
// the events scope says (ScopeOne, ScopeFollowing or ScopeAll).
func (c *calAccount) DeleteEvent(ctx context.Context, calendarID, eventID, scope string, notify bool) error {
	cal, err := c.client()
	if err != nil {
		return err
	}
	send := sendUpdates(notify)
	series := false
	if scope == ScopeAll || scope == ScopeFollowing {
		cur, err := cal.Events.Get(calendarID, eventID).Context(ctx).Do()
		if err != nil && !isNotFound(err) {
			return calendarErr("delete the event", err)
		}
		if cur != nil && cur.RecurringEventId != "" {
			if scope == ScopeFollowing {
				done, err := c.endSeriesAt(ctx, cal, calendarID, cur, send)
				if done || err != nil {
					return err
				}
			}
			eventID, series = cur.RecurringEventId, true
		}
	}
	err = cal.Events.Delete(calendarID, eventID).SendUpdates(send).Context(ctx).Do()
	if err != nil && !isNotFound(err) && !isGone(err) {
		return calendarErr("delete the event", err)
	}
	if s := c.m.store; s != nil {
		if err := s.dropCalEvent(calendarID, eventID, series, 0); err != nil {
			log.Printf("calendar: forget deleted event: %v", err)
		}
	}
	return nil
}

// endSeriesAt ends a series before its occurrence occ. It does nothing
// (false) when occ is the first one: the whole series goes then.
func (c *calAccount) endSeriesAt(ctx context.Context, cal *calendar.Service, calendarID string, occ *calendar.Event, send string) (bool, error) {
	series, err := cal.Events.Get(calendarID, occ.RecurringEventId).Context(ctx).Do()
	if err != nil {
		return false, calendarErr("delete the following events", err)
	}
	first, err := firstOccurrence(series, occ)
	if err != nil || first {
		return false, err
	}
	cut, err := whenOf(occ.OriginalStartTime)
	if err != nil {
		return false, err
	}
	patch := &calendar.Event{Recurrence: untilBefore(series.Recurrence, cut, series.Start.Date != ""), ForceSendFields: []string{"Recurrence"}}
	if _, err := cal.Events.Patch(calendarID, series.Id, patch).SendUpdates(send).Context(ctx).Do(); err != nil {
		return false, calendarErr("delete the following events", err)
	}
	if s := c.m.store; s != nil {
		if err := s.dropCalEvent(calendarID, series.Id, true, cut.UnixMilli()); err != nil {
			log.Printf("calendar: forget deleted events: %v", err)
		}
	}
	return true, nil
}

// Respond answers an invitation: accepted, tentative or declined. With
// series it answers for every occurrence.
func (c *calAccount) Respond(ctx context.Context, calendarID, eventID, response string, series bool) (CalEvent, error) {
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
	return c.output(ctx, calendarID, saved), nil
}

// isGone tells whether Google says the thing was already deleted.
func isGone(err error) bool {
	var gerr *googleapi.Error
	return errors.As(err, &gerr) && gerr.Code == http.StatusGone
}
