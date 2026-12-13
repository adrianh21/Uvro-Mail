package mail

import (
	"context"
	"encoding/base64"
	"errors"
	"slices"
	"strings"
	"testing"

	"google.golang.org/api/calendar/v3"
)

func calendarIDs(t *testing.T, c *calAccount) []string {
	t.Helper()
	list, err := c.Calendars(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ids := make([]string, len(list))
	for i, cal := range list {
		ids[i] = cal.ID
	}
	return ids
}

func TestCreateAndDeleteCalendar(t *testing.T) {
	f := newFakeCalendar()
	seedCalendars(f)
	c := newCalendarService(t, f)
	ctx := context.Background()

	if _, err := c.CreateCalendar(ctx, "  "); err == nil {
		t.Fatal("a calendar without a name was made")
	}
	made, err := c.CreateCalendar(ctx, "  Trips ")
	if err != nil {
		t.Fatal(err)
	}
	if made.Name != "Trips" || !made.Owner || !made.CanWrite || made.ID == "" {
		t.Fatalf("made = %+v", made)
	}
	// In your time zone.
	if got := f.made[0]; got["summary"] != "Trips" || got["timeZone"] != "Europe/Amsterdam" {
		t.Errorf("sent = %v", got)
	}
	if ids := calendarIDs(t, c); !slices.Contains(ids, made.ID) {
		t.Fatalf("calendars = %v", ids)
	}
	// Your calendars are owned; the list marks which.
	list, _ := c.Calendars(ctx)
	for _, cal := range list {
		if want := cal.ID == "me" || cal.ID == made.ID; cal.Owner != want {
			t.Errorf("%s owner = %v", cal.ID, cal.Owner)
		}
	}

	f.add(made.ID, &calendar.Event{Id: "trip1", Summary: "Rome"})
	if err := c.DeleteCalendar(ctx, made.ID); err != nil {
		t.Fatal(err)
	}
	if ids := calendarIDs(t, c); slices.Contains(ids, made.ID) || !slices.Contains(f.deleted, made.ID) {
		t.Fatalf("after delete: calendars %v, deleted %v", ids, f.deleted)
	}

	if err := c.DeleteCalendar(ctx, "me"); err == nil || !strings.Contains(err.Error(), "main calendar") {
		t.Errorf("deleting your main calendar: %v", err)
	}
	if err := c.DeleteCalendar(ctx, "team"); err == nil || !strings.Contains(err.Error(), "only the owner") {
		t.Errorf("deleting someone else's calendar: %v", err)
	}
	if err := c.DeleteCalendar(ctx, "gone"); err == nil {
		t.Error("deleting a calendar that isn't listed")
	}
}

func TestSubscribeCalendar(t *testing.T) {
	f := newFakeCalendar()
	seedCalendars(f)
	f.known = map[string]*calendar.CalendarListEntry{
		"friend@example.com":                         {Id: "friend@example.com", Summary: "Friend", AccessRole: "reader", BackgroundColor: "#f4511e"},
		"en.usa#holiday@group.v.calendar.google.com": {Id: "en.usa#holiday@group.v.calendar.google.com", Summary: "Holidays in United States", AccessRole: "reader"},
	}
	// One that's on the list but hidden in Google Calendar.
	f.list = append(f.list, &calendar.CalendarListEntry{Id: "old@example.com", Summary: "Old", AccessRole: "reader", Hidden: true})
	c := newCalendarService(t, f)
	ctx := context.Background()

	got, err := c.SubscribeCalendar(ctx, "https://calendar.google.com/calendar/embed?src=friend%40example.com&ctz=Europe%2FAmsterdam")
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != "friend@example.com" || got.Name != "Friend" || got.Owner || got.CanWrite {
		t.Fatalf("subscribed = %+v", got)
	}
	if _, err := c.SubscribeCalendar(ctx, "friend@example.com"); err == nil || !strings.Contains(err.Error(), "already") {
		t.Errorf("subscribing twice: %v", err)
	}
	if _, err := c.SubscribeCalendar(ctx, "en.usa#holiday@group.v.calendar.google.com"); err != nil {
		t.Fatal(err)
	}
	if _, err := c.SubscribeCalendar(ctx, "old@example.com"); err != nil {
		t.Fatal(err)
	}
	if ids := calendarIDs(t, c); !slices.Contains(ids, "old@example.com") || !slices.Contains(ids, "en.usa#holiday@group.v.calendar.google.com") {
		t.Fatalf("calendars = %v (the hidden one should show again)", ids)
	}
	if _, err := c.SubscribeCalendar(ctx, "nobody@example.com"); err == nil || !strings.Contains(err.Error(), "isn't shared with you") {
		t.Errorf("unknown calendar: %v", err)
	}
	if _, err := c.SubscribeCalendar(ctx, "webcal://example.com/team.ics"); !errors.Is(err, errNotGoogleCalendar) {
		t.Errorf("ics link: %v", err)
	}

	if err := c.UnsubscribeCalendar(ctx, "friend@example.com"); err != nil {
		t.Fatal(err)
	}
	if ids := calendarIDs(t, c); slices.Contains(ids, "friend@example.com") || slices.Contains(f.deleted, "friend@example.com") {
		t.Fatalf("after unsubscribing: %v (and the calendar itself must not be deleted: %v)", ids, f.deleted)
	}
	if err := c.UnsubscribeCalendar(ctx, "me"); err == nil {
		t.Error("your main calendar was taken off the list")
	}
}

// A sign-in from before calendars could be managed is asked to sign in
// again; reading calendars still works.
func TestManagingCalendarsNeedsAccess(t *testing.T) {
	f := newFakeCalendar()
	seedCalendars(f)
	f.noManage = true
	f.known = map[string]*calendar.CalendarListEntry{"friend@example.com": {Id: "friend@example.com", AccessRole: "reader"}}
	c := newCalendarService(t, f)
	ctx := context.Background()

	if _, err := c.CreateCalendar(ctx, "Trips"); !errors.Is(err, ErrNeedsCalendarAccess) {
		t.Errorf("create: %v", err)
	}
	if _, err := c.SubscribeCalendar(ctx, "friend@example.com"); !errors.Is(err, ErrNeedsCalendarAccess) {
		t.Errorf("subscribe: %v", err)
	}
	if err := c.UnsubscribeCalendar(ctx, "holidays"); !errors.Is(err, ErrNeedsCalendarAccess) {
		t.Errorf("unsubscribe: %v", err)
	}
	if ids := calendarIDs(t, c); len(ids) != 3 {
		t.Errorf("calendars = %v", ids)
	}
}

func TestCalendarIDFrom(t *testing.T) {
	cid := base64.RawStdEncoding.EncodeToString([]byte("abc123@group.calendar.google.com"))
	for in, want := range map[string]string{
		" friend@example.com ":                                                                                      "friend@example.com",
		"en.usa#holiday@group.v.calendar.google.com":                                                                "en.usa#holiday@group.v.calendar.google.com",
		"https://calendar.google.com/calendar/embed?src=team%40example.com":                                         "team@example.com",
		"https://calendar.google.com/calendar/u/0?cid=" + cid:                                                       "abc123@group.calendar.google.com",
		"https://calendar.google.com/calendar/r?cid=friend@example.com":                                             "friend@example.com",
		"https://calendar.google.com/calendar/ical/en.usa%23holiday%40group.v.calendar.google.com/public/basic.ics": "en.usa#holiday@group.v.calendar.google.com",
		"webcal://example.com/team.ics":                                                                             "",
		"https://outlook.office365.com/owa/x.ics":                                                                   "",
		"just a name": "",
		"":            "",
	} {
		got, err := calendarIDFrom(in)
		if want == "" && err == nil {
			t.Errorf("%q was taken as %q", in, got)
		}
		if want != "" && (err != nil || got != want) {
			t.Errorf("%q = %q, %v; want %q", in, got, err, want)
		}
	}
}
