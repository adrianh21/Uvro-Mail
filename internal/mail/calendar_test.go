package mail

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"google.golang.org/api/calendar/v3"
	"google.golang.org/api/option"
)

// fakeCalendar is a small Google Calendar: calendars, settings and events.
type fakeCalendar struct {
	mu        sync.Mutex
	list      []*calendar.CalendarListEntry
	events    map[string]map[string]*calendar.Event // calendar → id → event
	bodies    []map[string]any                      // inserts and patches, as sent
	queries   []string                              // query strings of writes
	deleted   []string
	nextID    int
	disabled  bool
	listedIDs []string
	// Managing calendars: calendars that exist but aren't on the list, and
	// a sign-in without the full calendar scope.
	known    map[string]*calendar.CalendarListEntry
	noManage bool
	made     []map[string]any // calendars created, as sent
}

func newFakeCalendar() *fakeCalendar {
	return &fakeCalendar{events: map[string]map[string]*calendar.Event{}}
}

func (f *fakeCalendar) add(cal string, e *calendar.Event) {
	if f.events[cal] == nil {
		f.events[cal] = map[string]*calendar.Event{}
	}
	f.events[cal][e.Id] = e
}

func (f *fakeCalendar) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.disabled {
		w.WriteHeader(http.StatusForbidden)
		json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": 403,
			"message": "Google Calendar API has not been used in project 1 before or it is disabled."}})
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if f.manage(w, r, parts) {
		return
	}
	switch {
	case r.URL.Path == "/users/me/calendarList":
		items := f.list
		if r.URL.Query().Get("minAccessRole") == "writer" {
			items = nil
			for _, e := range f.list {
				if e.AccessRole == "owner" || e.AccessRole == "writer" {
					items = append(items, e)
				}
			}
		}
		json.NewEncoder(w).Encode(calendar.CalendarList{Items: items})
	case r.URL.Path == "/users/me/settings":
		json.NewEncoder(w).Encode(calendar.Settings{Items: []*calendar.Setting{
			{Id: "weekStart", Value: "1"}, {Id: "format24HourTime", Value: "true"}, {Id: "timezone", Value: "Europe/Amsterdam"},
		}})
	case len(parts) == 5 && parts[0] == "calendars" && parts[4] == "instances":
		// A series' occurrences (with cancelled ones) before timeMax, or
		// the one starting at originalStart.
		max, _ := time.Parse(time.RFC3339, r.URL.Query().Get("timeMax"))
		original := r.URL.Query().Get("originalStart")
		var items []*calendar.Event
		for _, e := range f.events[parts[1]] {
			if e.RecurringEventId == parts[3] {
				if original != "" {
					if sameStart(e.OriginalStartTime, original) {
						items = append(items, e)
					}
				} else if at, err := whenOf(e.OriginalStartTime); err == nil && at.Before(max) {
					items = append(items, e)
				}
			}
		}
		json.NewEncoder(w).Encode(calendar.Events{Items: items})
	case len(parts) == 3 && parts[0] == "calendars" && parts[2] == "events" && r.Method == http.MethodGet:
		f.listedIDs = append(f.listedIDs, parts[1])
		if uid := r.URL.Query().Get("iCalUID"); uid != "" {
			// The event and its changed occurrences.
			var items []*calendar.Event
			for _, e := range f.events[parts[1]] {
				if e.ICalUID == uid {
					items = append(items, e)
				}
			}
			json.NewEncoder(w).Encode(calendar.Events{Items: items})
			return
		}
		if r.URL.Query().Get("singleEvents") != "true" || r.URL.Query().Get("timeMin") == "" {
			http.Error(w, "expected singleEvents and a range", http.StatusBadRequest)
			return
		}
		var items []*calendar.Event
		for _, e := range f.events[parts[1]] {
			items = append(items, e)
		}
		json.NewEncoder(w).Encode(calendar.Events{Items: items})
	case len(parts) == 3 && parts[0] == "calendars" && r.Method == http.MethodPost:
		var body map[string]any
		raw := readJSON(r, &body)
		f.bodies = append(f.bodies, body)
		f.queries = append(f.queries, r.URL.RawQuery)
		var e calendar.Event
		json.Unmarshal(raw, &e)
		f.nextID++
		e.Id = "new" + string(rune('0'+f.nextID))
		e.Organizer = &calendar.EventOrganizer{Self: true}
		f.add(parts[1], &e)
		json.NewEncoder(w).Encode(e)
	case len(parts) == 4 && parts[0] == "calendars":
		e := f.events[parts[1]][parts[3]]
		if e == nil {
			w.WriteHeader(http.StatusNotFound)
			json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": 404, "message": "Not Found"}})
			return
		}
		switch r.Method {
		case http.MethodGet:
			json.NewEncoder(w).Encode(e)
		case http.MethodDelete:
			f.queries = append(f.queries, r.URL.RawQuery)
			f.deleted = append(f.deleted, parts[3])
			delete(f.events[parts[1]], parts[3])
			w.WriteHeader(http.StatusNoContent)
		case http.MethodPatch:
			var body map[string]any
			raw := readJSON(r, &body)
			f.bodies = append(f.bodies, body)
			f.queries = append(f.queries, r.URL.RawQuery)
			var p calendar.Event
			json.Unmarshal(raw, &p)
			if _, ok := body["summary"]; ok {
				e.Summary = p.Summary
			}
			if _, ok := body["location"]; ok {
				e.Location = p.Location
			}
			if _, ok := body["description"]; ok {
				e.Description = p.Description
			}
			if p.Start != nil {
				e.Start, e.End = p.Start, p.End
			}
			if _, ok := body["attendees"]; ok {
				e.Attendees = p.Attendees
			}
			if _, ok := body["recurrence"]; ok {
				e.Recurrence = p.Recurrence
			}
			if p.Reminders != nil {
				e.Reminders = p.Reminders
			}
			json.NewEncoder(w).Encode(e)
		}
	default:
		http.NotFound(w, r)
	}
}

func readJSON(r *http.Request, into *map[string]any) []byte {
	var raw json.RawMessage
	json.NewDecoder(r.Body).Decode(&raw)
	json.Unmarshal(raw, into)
	return raw
}

func newCalendarService(t *testing.T, f *fakeCalendar) *calAccount {
	c, _ := newCalendarServer(t, f)
	return c
}

// newCalendarServer is newCalendarService with its server, to take Google
// away, and a cache.
func newCalendarServer(t *testing.T, f *fakeCalendar) (*calAccount, *httptest.Server) {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	cal, err := calendar.NewService(context.Background(), option.WithEndpoint(srv.URL+"/"), option.WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatal(err)
	}
	return newCalAccount(&account{cal: cal, store: newTestStore(t)}), srv
}

func seedCalendars(f *fakeCalendar) {
	f.list = []*calendar.CalendarListEntry{
		{Id: "holidays", Summary: "Holidays", AccessRole: "reader", BackgroundColor: "#0b8043"},
		{Id: "team", Summary: "Team", SummaryOverride: "Work team", AccessRole: "writer", BackgroundColor: "#4285f4", Selected: true},
		{Id: "me", Summary: "me@example.com", AccessRole: "owner", Primary: true, BackgroundColor: "#7986cb", Selected: true},
	}
	f.add("me", &calendar.Event{Id: "e1", Summary: "Standup",
		Start: &calendar.EventDateTime{DateTime: "2026-12-07T09:00:00+01:00"}, End: &calendar.EventDateTime{DateTime: "2026-12-07T09:15:00+01:00"},
		Organizer: &calendar.EventOrganizer{Self: true}, ColorId: "11", Location: "Room 1",
		ConferenceData: &calendar.ConferenceData{EntryPoints: []*calendar.EntryPoint{{EntryPointType: "phone", Uri: "tel:1"}, {EntryPointType: "video", Uri: "https://meet.google.com/abc"}}}})
	f.add("me", &calendar.Event{Id: "e2", Summary: "Holiday trip",
		Start: &calendar.EventDateTime{Date: "2026-12-24"}, End: &calendar.EventDateTime{Date: "2026-12-27"},
		Organizer: &calendar.EventOrganizer{Self: true}, Transparency: "transparent"})
	f.add("me", &calendar.Event{Id: "gone", Status: "cancelled", Start: &calendar.EventDateTime{Date: "2026-12-01"}, End: &calendar.EventDateTime{Date: "2026-12-02"}})
	f.add("me", &calendar.Event{Id: "office", EventType: "workingLocation", Start: &calendar.EventDateTime{Date: "2026-12-01"}, End: &calendar.EventDateTime{Date: "2026-12-02"}})
	f.add("team", &calendar.Event{Id: "inv", Summary: "Planning",
		Start: &calendar.EventDateTime{DateTime: "2026-12-08T14:00:00Z"}, End: &calendar.EventDateTime{DateTime: "2026-12-08T15:00:00Z"},
		Organizer: &calendar.EventOrganizer{Email: "boss@example.com", DisplayName: "Boss"},
		Attendees: []*calendar.EventAttendee{
			{Email: "boss@example.com", Organizer: true, ResponseStatus: "accepted"},
			{Email: "me@example.com", Self: true, ResponseStatus: "needsAction"},
			{Email: "room@resource.calendar.google.com", Resource: true, ResponseStatus: "accepted"},
		}})
}

func TestCalendarsAndEvents(t *testing.T) {
	f := newFakeCalendar()
	seedCalendars(f)
	c := newCalendarService(t, f)
	ctx := context.Background()

	cals, err := c.Calendars(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(cals) != 3 || cals[0].ID != "me" || cals[1].Name != "Work team" || !cals[1].CanWrite || cals[2].CanWrite {
		t.Fatalf("calendars = %+v", cals)
	}

	s, err := c.Settings(ctx)
	if err != nil || s.WeekStart != 1 || !s.Use24h || s.TimeZone != "Europe/Amsterdam" {
		t.Fatalf("settings = %+v, %v", s, err)
	}

	evs, err := c.Events(ctx, []string{"me", "team"}, 1796000000000, 1799000000000)
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]CalEvent{}
	for _, e := range evs {
		byID[e.ID] = e
	}
	if len(evs) != 3 || byID["gone"].ID != "" || byID["office"].ID != "" {
		t.Fatalf("events = %+v", evs)
	}
	if e := byID["e1"]; e.Meet != "https://meet.google.com/abc" || e.Color != "#d50000" || !e.CanEdit || !e.Busy || e.AllDay || e.CalendarID != "me" {
		t.Fatalf("standup = %+v", e)
	}
	if e := byID["e2"]; !e.AllDay || e.Start != "2026-12-24" || e.End != "2026-12-27" || e.Busy {
		t.Fatalf("trip = %+v", e)
	}
	if e := byID["inv"]; e.CanEdit || e.MyResponse != "needsAction" || e.Organizer != "Boss" || len(e.Attendees) != 3 {
		t.Fatalf("invitation = %+v", e)
	}
}

func TestSaveEvent(t *testing.T) {
	f := newFakeCalendar()
	seedCalendars(f)
	c := newCalendarService(t, f)
	ctx := context.Background()

	if _, err := c.SaveEvent(ctx, EventInput{CalendarID: "me", Title: "x", Start: "2026-12-07T10:00:00Z", End: "2026-12-07T09:00:00Z"}); err == nil {
		t.Fatal("saved an event ending before it starts")
	}

	desc := "Agenda"
	got, err := c.SaveEvent(ctx, EventInput{CalendarID: "me", Title: " Lunch ", Start: "2026-12-07T12:00:00+01:00", End: "2026-12-07T13:00:00+01:00",
		TimeZone: "Europe/Amsterdam", Description: &desc, Attendees: []string{"ana@example.com", "ANA@example.com", " "}, Meet: true, Notify: true})
	if err != nil {
		t.Fatal(err)
	}
	if got.Title != "Lunch" || got.ID == "" {
		t.Fatalf("created %+v", got)
	}
	body, q := f.bodies[0], f.queries[0]
	if _, ok := body["conferenceData"]; !ok || !strings.Contains(q, "conferenceDataVersion=1") || !strings.Contains(q, "sendUpdates=all") {
		t.Fatalf("insert body %v query %s", body, q)
	}
	if a := body["attendees"].([]any); len(a) != 1 {
		t.Fatalf("attendees %v", a)
	}

	// Changing an event: the location is cleared, the (HTML) description
	// left alone, the guests' answers kept.
	f.events["me"]["e1"].Description = "<b>keep</b>"
	f.events["me"]["e1"].Attendees = []*calendar.EventAttendee{{Email: "ana@example.com", ResponseStatus: "accepted"}}
	got, err = c.SaveEvent(ctx, EventInput{CalendarID: "me", ID: "e1", Title: "Standup", Start: "2026-12-07T09:30:00+01:00", End: "2026-12-07T09:45:00+01:00",
		Attendees: []string{"ana@example.com", "ben@example.com"}})
	if err != nil {
		t.Fatal(err)
	}
	patch := f.bodies[1]
	if v, ok := patch["location"]; !ok || v != "" {
		t.Fatalf("location not cleared: %v", patch)
	}
	if _, ok := patch["description"]; ok {
		t.Fatalf("description sent: %v", patch)
	}
	if got.Description != "<b>keep</b>" || len(got.Attendees) != 2 || got.Attendees[0].Response != "accepted" || !strings.Contains(f.queries[1], "sendUpdates=none") {
		t.Fatalf("changed %+v (query %s)", got, f.queries[1])
	}

	// Switching to all-day clears the times.
	if _, err := c.SaveEvent(ctx, EventInput{CalendarID: "me", ID: "e1", Title: "Standup", AllDay: true, Start: "2026-12-07", End: "2026-12-08"}); err != nil {
		t.Fatal(err)
	}
	start := f.bodies[2]["start"].(map[string]any)
	if v, ok := start["dateTime"]; !ok || v != nil || start["date"] != "2026-12-07" {
		t.Fatalf("all-day start = %v", start)
	}
}

func TestSaveOccurrenceAsSeries(t *testing.T) {
	f := newFakeCalendar()
	f.list = []*calendar.CalendarListEntry{{Id: "me", AccessRole: "owner", Primary: true}}
	f.add("me", &calendar.Event{Id: "series", Summary: "Weekly", Recurrence: []string{"RRULE:FREQ=WEEKLY"},
		Start: &calendar.EventDateTime{DateTime: "2026-11-02T10:00:00Z", TimeZone: "UTC"}, End: &calendar.EventDateTime{DateTime: "2026-11-02T11:00:00Z"}})
	f.add("me", &calendar.Event{Id: "series_20261207", RecurringEventId: "series", Summary: "Weekly",
		Start: &calendar.EventDateTime{DateTime: "2026-12-07T10:00:00Z"}, End: &calendar.EventDateTime{DateTime: "2026-12-07T11:00:00Z"}})
	c := newCalendarService(t, f)

	// One hour later and 30 minutes longer, for every occurrence.
	if _, err := c.SaveEvent(context.Background(), EventInput{CalendarID: "me", ID: "series_20261207", Title: "Weekly sync",
		Start: "2026-12-07T11:00:00Z", End: "2026-12-07T12:30:00Z", Scope: ScopeAll}); err != nil {
		t.Fatal(err)
	}
	s := f.events["me"]["series"]
	if s.Summary != "Weekly sync" || s.Start.DateTime != "2026-11-02T11:00:00Z" || s.End.DateTime != "2026-11-02T12:30:00Z" {
		t.Fatalf("series = %+v %+v %+v", s.Summary, s.Start, s.End)
	}

	// Rules can't be changed on one occurrence.
	if _, err := c.SaveEvent(context.Background(), EventInput{CalendarID: "me", ID: "series_20261207", Title: "x",
		Start: "2026-12-07T11:00:00Z", End: "2026-12-07T12:00:00Z", Recurrence: []string{}}); err == nil {
		t.Fatal("changed the rules on one occurrence")
	}
}

func TestRespondAndDelete(t *testing.T) {
	f := newFakeCalendar()
	seedCalendars(f)
	c := newCalendarService(t, f)
	ctx := context.Background()

	got, err := c.Respond(ctx, "team", "inv", "accepted", false)
	if err != nil {
		t.Fatal(err)
	}
	if got.MyResponse != "accepted" || len(got.Attendees) != 3 || !strings.Contains(f.queries[0], "sendUpdates=all") {
		t.Fatalf("answered %+v", got)
	}
	if _, err := c.Respond(ctx, "me", "e1", "accepted", false); err == nil {
		t.Fatal("answered an event you aren't a guest of")
	}
	if _, err := c.Respond(ctx, "team", "inv", "sure", false); err == nil {
		t.Fatal("accepted a made-up answer")
	}

	f.add("me", &calendar.Event{Id: "s", Recurrence: []string{"RRULE:FREQ=DAILY"}})
	f.add("me", &calendar.Event{Id: "s_1", RecurringEventId: "s"})
	if err := c.DeleteEvent(ctx, "me", "s_1", ScopeAll, false); err != nil {
		t.Fatal(err)
	}
	if len(f.deleted) != 1 || f.deleted[0] != "s" {
		t.Fatalf("deleted %v", f.deleted)
	}
	if err := c.DeleteEvent(ctx, "me", "already-gone", ScopeOne, false); err != nil {
		t.Fatalf("deleting a deleted event: %v", err)
	}
}

func TestCalendarAPIOff(t *testing.T) {
	f := newFakeCalendar()
	f.disabled = true
	c := newCalendarService(t, f)
	if _, err := c.Calendars(context.Background()); !errors.Is(err, ErrCalendarAPIOff) {
		t.Fatalf("err = %v", err)
	}
	if err := c.Enable(context.Background()); !errors.Is(err, ErrCalendarAPIOff) || c.m.calendarOn.Load() {
		t.Fatalf("enable: %v", err)
	}
}

// manage serves the calls that change the list of calendars; it reports
// whether it answered.
func (f *fakeCalendar) manage(w http.ResponseWriter, r *http.Request, parts []string) bool {
	listEntry := len(parts) == 4 && parts[2] == "calendarList"
	create := r.URL.Path == "/calendars" && r.Method == http.MethodPost
	subscribe := r.URL.Path == "/users/me/calendarList" && r.Method == http.MethodPost
	deleteCal := len(parts) == 2 && parts[0] == "calendars" && r.Method == http.MethodDelete
	patchCal := len(parts) == 2 && parts[0] == "calendars" && r.Method == http.MethodPatch
	if !listEntry && !create && !subscribe && !deleteCal && !patchCal {
		return false
	}
	if f.noManage {
		w.WriteHeader(http.StatusForbidden)
		json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": 403,
			"message": "Request had insufficient authentication scopes.",
			"errors":  []any{map[string]any{"reason": "insufficientPermissions", "message": "Insufficient Permission"}}}})
		return true
	}
	notFound := func() {
		w.WriteHeader(http.StatusNotFound)
		json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": 404, "message": "Not Found"}})
	}
	find := func(id string) int {
		for i, e := range f.list {
			if e.Id == id {
				return i
			}
		}
		return -1
	}
	switch {
	case create:
		var body map[string]any
		raw := readJSON(r, &body)
		f.made = append(f.made, body)
		var c calendar.Calendar
		json.Unmarshal(raw, &c)
		f.nextID++
		c.Id = fmt.Sprintf("made%d@group.calendar.google.com", f.nextID)
		f.list = append(f.list, &calendar.CalendarListEntry{Id: c.Id, Summary: c.Summary, AccessRole: "owner", TimeZone: c.TimeZone, BackgroundColor: "#9e69af"})
		json.NewEncoder(w).Encode(c)
	case subscribe:
		var body map[string]any
		raw := readJSON(r, &body)
		var e calendar.CalendarListEntry
		json.Unmarshal(raw, &e)
		if i := find(e.Id); i >= 0 {
			// Already on the list (here: hidden in Google Calendar).
			json.NewEncoder(w).Encode(f.list[i])
			return true
		}
		known := f.known[e.Id]
		if known == nil {
			notFound()
			return true
		}
		entry := *known
		entry.Selected = e.Selected
		f.list = append(f.list, &entry)
		json.NewEncoder(w).Encode(entry)
	case listEntry && r.Method == http.MethodDelete:
		i := find(parts[3])
		if i < 0 {
			notFound()
			return true
		}
		f.list = append(f.list[:i], f.list[i+1:]...)
		w.WriteHeader(http.StatusNoContent)
	case listEntry && r.Method == http.MethodPatch:
		i := find(parts[3])
		if i < 0 {
			notFound()
			return true
		}
		var body map[string]any
		raw := readJSON(r, &body)
		f.bodies = append(f.bodies, body)
		f.queries = append(f.queries, r.URL.RawQuery)
		var p calendar.CalendarListEntry
		json.Unmarshal(raw, &p)
		if _, ok := body["hidden"]; ok {
			f.list[i].Hidden = p.Hidden
		}
		if _, ok := body["summaryOverride"]; ok {
			f.list[i].SummaryOverride = p.SummaryOverride
		}
		if p.BackgroundColor != "" {
			f.list[i].BackgroundColor, f.list[i].ForegroundColor = p.BackgroundColor, p.ForegroundColor
		}
		json.NewEncoder(w).Encode(f.list[i])
	case patchCal:
		i := find(parts[1])
		if i < 0 || f.list[i].AccessRole != "owner" {
			w.WriteHeader(http.StatusForbidden)
			json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": 403, "message": "Forbidden"}})
			return true
		}
		var body map[string]any
		raw := readJSON(r, &body)
		f.bodies = append(f.bodies, body)
		var c calendar.Calendar
		json.Unmarshal(raw, &c)
		f.list[i].Summary = c.Summary
		json.NewEncoder(w).Encode(calendar.Calendar{Id: parts[1], Summary: c.Summary})
	case deleteCal:
		i := find(parts[1])
		if i < 0 {
			notFound()
			return true
		}
		f.deleted = append(f.deleted, parts[1])
		f.list = append(f.list[:i], f.list[i+1:]...)
		delete(f.events, parts[1])
		w.WriteHeader(http.StatusNoContent)
	default:
		return false
	}
	return true
}
