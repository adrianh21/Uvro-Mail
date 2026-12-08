package mail

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"google.golang.org/api/calendar/v3"
)

func TestCalendarRules(t *testing.T) {
	cut := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	got := untilBefore([]string{"RRULE:FREQ=WEEKLY;COUNT=10;BYDAY=MO", "EXDATE:20261116T100000Z"}, cut, false)
	if want := []string{"RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261207T095959Z", "EXDATE:20261116T100000Z"}; !slices.Equal(got, want) {
		t.Fatalf("timed until = %v", got)
	}
	got = untilBefore([]string{"RRULE:FREQ=DAILY;UNTIL=20270101"}, time.Date(2026, 12, 7, 0, 0, 0, 0, time.UTC), true)
	if want := []string{"RRULE:FREQ=DAILY;UNTIL=20261206"}; !slices.Equal(got, want) {
		t.Fatalf("all-day until = %v", got)
	}

	if n, ok := ruleCount([]string{"EXDATE:1", "RRULE:FREQ=DAILY;COUNT=7"}); !ok || n != 7 {
		t.Fatalf("count = %d %v", n, ok)
	}
	if _, ok := ruleCount([]string{"RRULE:FREQ=DAILY"}); ok {
		t.Fatal("found a count that isn't there")
	}
	if got := withCount([]string{"RRULE:FREQ=DAILY;COUNT=7"}, 3); got[0] != "RRULE:FREQ=DAILY;COUNT=3" {
		t.Fatalf("with count = %v", got)
	}

	at := func(s string) *calendar.EventDateTime {
		if len(s) == 10 {
			return &calendar.EventDateTime{Date: s}
		}
		return &calendar.EventDateTime{DateTime: s}
	}
	for _, tc := range []struct {
		rule, from, to, want string
	}{
		{"RRULE:FREQ=WEEKLY;BYDAY=MO", "2026-12-07T10:00:00+01:00", "2026-12-08T09:00:00+01:00", "RRULE:FREQ=WEEKLY;BYDAY=TU"},
		{"RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "2026-12-11", "2026-12-14", "RRULE:FREQ=WEEKLY;BYDAY=TH,FR,SA,SU,MO"},
		{"RRULE:FREQ=MONTHLY;BYDAY=2MO", "2026-12-14", "2026-12-13", "RRULE:FREQ=MONTHLY;BYDAY=2SU"},
		{"RRULE:FREQ=MONTHLY;BYMONTHDAY=7", "2026-12-07", "2026-12-09", "RRULE:FREQ=MONTHLY;BYMONTHDAY=9"},
		{"RRULE:FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=7", "2026-12-07", "2027-01-02", "RRULE:FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=2"},
		{"RRULE:FREQ=DAILY", "2026-12-07", "2026-12-09", "RRULE:FREQ=DAILY"},
		{"RRULE:FREQ=WEEKLY;BYDAY=MO", "2026-12-07T08:00:00Z", "2026-12-07T15:00:00Z", "RRULE:FREQ=WEEKLY;BYDAY=MO"},
	} {
		got, changed := shiftRuleDays([]string{tc.rule}, at(tc.from), at(tc.to))
		if got[0] != tc.want || changed != (tc.want != tc.rule) {
			t.Errorf("shift %s from %s to %s = %v (changed %v), want %s", tc.rule, tc.from, tc.to, got, changed, tc.want)
		}
	}
}

// weeklySeries adds a weekly series on Mondays from 2 November 2026 with
// count occurrences (0: no end), and its occurrences up to 7 December.
func weeklySeries(f *fakeCalendar, count int) {
	rule := "RRULE:FREQ=WEEKLY;BYDAY=MO"
	if count > 0 {
		rule += ";COUNT=" + strconv.Itoa(count)
	}
	f.list = []*calendar.CalendarListEntry{{Id: "me", AccessRole: "owner", Primary: true}}
	f.add("me", &calendar.Event{Id: "w", Summary: "Weekly", Recurrence: []string{rule}, Location: "Room 2",
		Organizer:   &calendar.EventOrganizer{Self: true, Email: "me@example.com"},
		Attendees:   []*calendar.EventAttendee{{Email: "ana@example.com", ResponseStatus: "accepted"}},
		HangoutLink: "https://meet.google.com/abc",
		Start:       &calendar.EventDateTime{DateTime: "2026-11-02T10:00:00Z", TimeZone: "UTC"}, End: &calendar.EventDateTime{DateTime: "2026-11-02T11:00:00Z", TimeZone: "UTC"}})
	for d := time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC); !d.After(time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)); d = d.AddDate(0, 0, 7) {
		f.add("me", &calendar.Event{Id: "w_" + d.Format("20060102"), RecurringEventId: "w", Summary: "Weekly",
			OriginalStartTime: &calendar.EventDateTime{DateTime: d.Format(time.RFC3339)},
			Start:             &calendar.EventDateTime{DateTime: d.Format(time.RFC3339)}, End: &calendar.EventDateTime{DateTime: d.Add(time.Hour).Format(time.RFC3339)}})
	}
}

func TestSaveThisAndFollowing(t *testing.T) {
	f := newFakeCalendar()
	weeklySeries(f, 10)
	c := newCalendarService(t, f)
	ctx := context.Background()

	// From the sixth Monday on: a new name, and on Tuesdays.
	got, err := c.SaveEvent(ctx, EventInput{CalendarID: "me", ID: "w_20261207", Title: "Weekly sync", Location: "Room 2",
		Attendees: []string{"ana@example.com"}, Start: "2026-12-08T10:00:00Z", End: "2026-12-08T11:00:00Z", TimeZone: "UTC", Scope: ScopeFollowing})
	if err != nil {
		t.Fatal(err)
	}
	if len(f.bodies) != 2 {
		t.Fatalf("writes = %v", f.bodies)
	}
	created, ended := f.bodies[0], f.bodies[1]
	if created["summary"] != "Weekly sync" || created["id"] != nil || created["recurringEventId"] != nil {
		t.Fatalf("new series = %v", created)
	}
	if r := created["recurrence"].([]any); len(r) != 1 || r[0] != "RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=5" {
		t.Fatalf("new series rules = %v", r)
	}
	if s := created["start"].(map[string]any); s["dateTime"] != "2026-12-08T10:00:00Z" {
		t.Fatalf("new series start = %v", s)
	}
	if a := created["attendees"].([]any); len(a) != 1 || a[0].(map[string]any)["responseStatus"] != "accepted" {
		t.Fatalf("new series guests = %v", a)
	}
	if r := ended["recurrence"].([]any); len(r) != 1 || r[0] != "RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261207T095959Z" {
		t.Fatalf("old series rules = %v", r)
	}
	if got.Title != "Weekly sync" {
		t.Fatalf("saved %+v", got)
	}

	// From the first occurrence on is the whole series.
	f2 := newFakeCalendar()
	weeklySeries(f2, 0)
	c2 := newCalendarService(t, f2)
	if _, err := c2.SaveEvent(ctx, EventInput{CalendarID: "me", ID: "w_20261102", Title: "Renamed",
		Start: "2026-11-02T10:00:00Z", End: "2026-11-02T11:00:00Z", Scope: ScopeFollowing}); err != nil {
		t.Fatal(err)
	}
	if len(f2.bodies) != 1 || f2.events["me"]["w"].Summary != "Renamed" {
		t.Fatalf("writes = %v", f2.bodies)
	}
}

func TestDeleteThisAndFollowing(t *testing.T) {
	f := newFakeCalendar()
	weeklySeries(f, 0)
	c := newCalendarService(t, f)
	ctx := context.Background()
	if err := c.DeleteEvent(ctx, "me", "w_20261130", ScopeFollowing, false); err != nil {
		t.Fatal(err)
	}
	if len(f.deleted) != 0 || f.events["me"]["w"].Recurrence[0] != "RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20261130T095959Z" {
		t.Fatalf("deleted %v, rules %v", f.deleted, f.events["me"]["w"].Recurrence)
	}
	if err := c.DeleteEvent(ctx, "me", "w_20261102", ScopeFollowing, false); err != nil {
		t.Fatal(err)
	}
	if len(f.deleted) != 1 || f.deleted[0] != "w" {
		t.Fatalf("deleted %v", f.deleted)
	}
}

func TestMoveEvent(t *testing.T) {
	f := newFakeCalendar()
	seedCalendars(f)
	c := newCalendarService(t, f)
	ctx := context.Background()

	got, err := c.MoveEvent(ctx, MoveInput{CalendarID: "me", ID: "e1", Start: "2026-12-07T11:00:00+01:00", End: "2026-12-07T12:00:00+01:00", TimeZone: "Europe/Amsterdam"})
	if err != nil {
		t.Fatal(err)
	}
	body := f.bodies[0]
	for _, k := range []string{"summary", "location", "attendees", "description", "recurrence"} {
		if _, ok := body[k]; ok {
			t.Fatalf("moving sent %s: %v", k, body)
		}
	}
	if got.Start != "2026-12-07T11:00:00+01:00" || got.Location != "Room 1" || got.Title != "Standup" {
		t.Fatalf("moved %+v", got)
	}

	// A whole weekly series moved from Monday to Wednesday repeats on
	// Wednesdays.
	f2 := newFakeCalendar()
	weeklySeries(f2, 0)
	c2 := newCalendarService(t, f2)
	if _, err := c2.MoveEvent(ctx, MoveInput{CalendarID: "me", ID: "w_20261207", Start: "2026-12-09T09:00:00Z", End: "2026-12-09T10:00:00Z", Scope: ScopeAll}); err != nil {
		t.Fatal(err)
	}
	s := f2.events["me"]["w"]
	if s.Start.DateTime != "2026-11-04T09:00:00Z" || s.Recurrence[0] != "RRULE:FREQ=WEEKLY;BYDAY=WE" || s.Summary != "Weekly" {
		t.Fatalf("series = %v %v %q", s.Start, s.Recurrence, s.Summary)
	}

	if _, err := c.MoveEvent(ctx, MoveInput{CalendarID: "me", ID: "e1", Start: "2026-12-07T11:00:00Z", End: "2026-12-07T10:00:00Z"}); err == nil {
		t.Fatal("moved an event to end before it starts")
	}
}

func TestEventReminders(t *testing.T) {
	f := newFakeCalendar()
	seedCalendars(f)
	f.list[2].DefaultReminders = []*calendar.EventReminder{{Method: "email", Minutes: 60}, {Method: "popup", Minutes: 10}}
	f.events["me"]["e1"].Reminders = &calendar.EventReminders{Overrides: []*calendar.EventReminder{{Method: "email", Minutes: 1440}, {Method: "popup", Minutes: 30}}}
	c := newCalendarService(t, f)
	ctx := context.Background()

	cals, _ := c.Calendars(ctx)
	if !slices.Equal(cals[0].DefaultReminders, []int{10}) {
		t.Fatalf("default reminders = %v", cals[0].DefaultReminders)
	}
	evs, err := c.Events(ctx, []string{"me"}, 1796000000000, 1799000000000)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range evs {
		switch e.ID {
		case "e1":
			if e.ReminderDefault || !slices.Equal(e.Reminders, []int{30}) {
				t.Fatalf("own reminders = %v %v", e.ReminderDefault, e.Reminders)
			}
		case "e2":
			if !e.ReminderDefault || !slices.Equal(e.Reminders, []int{10}) {
				t.Fatalf("default reminders = %v %v", e.ReminderDefault, e.Reminders)
			}
		}
	}

	// Popups replaced, the email reminder kept.
	if _, err := c.SaveEvent(ctx, EventInput{CalendarID: "me", ID: "e1", Title: "Standup", Start: "2026-12-07T09:00:00+01:00", End: "2026-12-07T09:15:00+01:00",
		Reminders: &ReminderInput{Minutes: []int{5, 5, 60}}}); err != nil {
		t.Fatal(err)
	}
	r := f.bodies[0]["reminders"].(map[string]any)
	o := r["overrides"].([]any)
	if r["useDefault"] != false || len(o) != 3 || o[0].(map[string]any)["minutes"] != 5.0 || o[2].(map[string]any)["method"] != "email" {
		t.Fatalf("reminders sent = %v", r)
	}
	if _, err := c.SaveEvent(ctx, EventInput{CalendarID: "me", ID: "e1", Title: "Standup", Start: "2026-12-07T09:00:00+01:00", End: "2026-12-07T09:15:00+01:00",
		Reminders: &ReminderInput{Minutes: []int{1, 2, 3, 4, 5, 6}}}); err == nil {
		t.Fatal("took six reminders")
	}
	if _, err := c.SaveEvent(ctx, EventInput{CalendarID: "me", ID: "e1", Title: "Standup", Start: "2026-12-07T09:00:00+01:00", End: "2026-12-07T09:15:00+01:00",
		Reminders: &ReminderInput{Default: true}}); err != nil {
		t.Fatal(err)
	}
	if r := f.bodies[1]["reminders"].(map[string]any); r["useDefault"] != true {
		t.Fatalf("default reminders sent = %v", r)
	}
}

func TestCalendarOfflineCopy(t *testing.T) {
	f := newFakeCalendar()
	seedCalendars(f)
	c, srv := newCalendarServer(t, f)
	ctx := context.Background()
	ids := []string{"me", "team"}
	const from, to = 1796000000000, 1799000000000

	if _, err := c.Calendars(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Settings(ctx); err != nil {
		t.Fatal(err)
	}
	live, err := c.Events(ctx, ids, from, to)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := c.CachedEvents(ids, from, to)
	if err != nil || len(saved) != len(live) {
		t.Fatalf("saved %d of %d events: %v", len(saved), len(live), err)
	}

	// An event deleted in Google goes from the copy on the next load.
	delete(f.events["me"], "e2")
	if _, err := c.Events(ctx, ids, from, to); err != nil {
		t.Fatal(err)
	}
	if saved, _ := c.CachedEvents(ids, from, to); len(saved) != len(live)-1 {
		t.Fatalf("saved %d events after a deletion", len(saved))
	}

	// Offline: the saved calendars and settings, and a clear error for events.
	srv.Close()
	cals, err := c.Calendars(ctx)
	if err != nil || len(cals) != 3 {
		t.Fatalf("offline calendars = %v, %v", cals, err)
	}
	if s, err := c.Settings(ctx); err != nil || s.TimeZone != "Europe/Amsterdam" {
		t.Fatalf("offline settings = %v, %v", s, err)
	}
	c.mu.Lock()
	c.infoAt = time.Time{} // ask Google again
	c.mu.Unlock()
	if _, err := c.Events(ctx, ids, from, to); !errors.Is(err, ErrCalendarOffline) {
		t.Fatalf("offline events: %v", err)
	}

	// Turning the calendar off forgets it all.
	c.SetCalendar(false)
	if saved, _ := c.CachedEvents(ids, from, to); len(saved) != 0 {
		t.Fatalf("kept %d events", len(saved))
	}
}

func TestDueReminders(t *testing.T) {
	store := newTestStore(t)
	n := &fakeNotifier{}
	m := &MailService{store: store, notifier: n}
	c := NewCalendarService(m)
	c.SetCalendar(true)
	c.SetReminders(true)
	now := time.Date(2026, 12, 7, 8, 50, 0, 0, time.Local)

	if err := store.saveJSON(metaCalendars, []Calendar{{ID: "me", Primary: true}, {ID: "hidden"}}); err != nil {
		t.Fatal(err)
	}
	at := func(h, m int) string { return time.Date(2026, 12, 7, h, m, 0, 0, time.Local).Format(time.RFC3339) }
	for _, e := range []CalEvent{
		{ID: "soon", CalendarID: "me", Title: "Standup", Start: at(9, 0), End: at(9, 15), Location: "Room 4", Reminders: []int{10, 60}},
		{ID: "missed", CalendarID: "me", Title: "Missed", Start: at(9, 0), End: at(9, 30), Reminders: []int{30}},
		{ID: "no", CalendarID: "me", Title: "Declined", Start: at(9, 0), End: at(9, 30), MyResponse: "declined", Reminders: []int{10}},
		{ID: "other", CalendarID: "hidden", Title: "Hidden", Start: at(9, 0), End: at(9, 30), Reminders: []int{10}},
		{ID: "later", CalendarID: "me", Title: "Later", Start: at(10, 0), End: at(10, 30), Reminders: []int{10}},
	} {
		if err := putCalEvent(store.db, e); err != nil {
			t.Fatal(err)
		}
	}

	c.remind(now)
	if len(n.got) != 1 || n.got[0].Title != "Standup" || !strings.HasPrefix(n.got[0].Body, "In 10 minutes · ") ||
		!strings.HasSuffix(n.got[0].Body, " · Room 4") || n.got[0].Data["eventId"] != "soon" {
		t.Fatalf("notifications = %+v", n.got)
	}
	c.remind(now.Add(time.Minute))
	if len(n.got) != 1 {
		t.Fatalf("reminded twice: %+v", n.got)
	}
	c.SetReminders(false)
	c.remind(now.Add(70 * time.Minute))
	if len(n.got) != 1 {
		t.Fatalf("reminded while reminders are off: %+v", n.got)
	}
}

func TestUntilText(t *testing.T) {
	for d, want := range map[time.Duration]string{
		0:                        "Now",
		20 * time.Second:         "Now",
		time.Minute:              "In 1 minute",
		10 * time.Minute:         "In 10 minutes",
		90 * time.Minute:         "In 1 hour 30 minutes",
		2 * time.Hour:            "In 2 hours",
		24 * time.Hour:           "In 1 day",
		7 * 24 * time.Hour:       "In 1 week",
		-2 * time.Minute:         "Started 2 minutes ago",
		36*time.Hour + time.Hour: "In 2 days",
	} {
		if got := untilText(d); got != want {
			t.Errorf("untilText(%v) = %q, want %q", d, got, want)
		}
	}
}
