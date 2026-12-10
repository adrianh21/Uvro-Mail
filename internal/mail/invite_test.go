package mail

import (
	"context"
	"encoding/base64"
	"strings"
	"testing"
	"time"

	"google.golang.org/api/calendar/v3"
	"google.golang.org/api/gmail/v1"
)

func ics(lines ...string) string {
	return strings.Join(append(append([]string{"BEGIN:VCALENDAR", "VERSION:2.0"}, lines...), "END:VCALENDAR"), "\r\n")
}

func TestParseInvite(t *testing.T) {
	outlookZone := []string{
		"BEGIN:VTIMEZONE", "TZID:W. Europe Standard Time",
		"BEGIN:STANDARD", "DTSTART:16010101T030000", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100",
		"RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10", "END:STANDARD",
		"BEGIN:DAYLIGHT", "DTSTART:16010101T020000", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200",
		"RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3", "END:DAYLIGHT",
		"END:VTIMEZONE",
	}
	cases := []struct {
		name string
		text string
		want Invite
	}{
		{"google", ics("PRODID:-//Google Inc//Google Calendar 70.9054//EN", "METHOD:REQUEST",
			"BEGIN:VEVENT", "DTSTART:20261208T140000Z", "DTEND:20261208T150000Z",
			"ORGANIZER;CN=Boss Person:mailto:boss@example.com", "UID:abc123@google.com",
			"ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=",
			" TRUE;CN=me@example.com;X-NUM-GUESTS=0:mailto:me@example.com",
			`SUMMARY:Planning\, Q1`, "LOCATION:Room 4",
			"BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:This is an event reminder", "TRIGGER:-P0DT0H10M0S", "END:VALARM",
			"END:VEVENT"),
			Invite{Method: "REQUEST", UID: "abc123@google.com", Title: "Planning, Q1", Location: "Room 4",
				Start: "2026-12-08T14:00:00Z", End: "2026-12-08T15:00:00Z", Organizer: "Boss Person", OrganizerEmail: "boss@example.com"}},
		{"outlook summer", ics(append(append([]string{"METHOD:REQUEST"}, outlookZone...),
			"BEGIN:VEVENT", "ORGANIZER:MAILTO:ana@corp.test", "UID:040000008200E00074C5B7101A82E008",
			"DTSTART;TZID=W. Europe Standard Time:20260710T100000", "DTEND;TZID=W. Europe Standard Time:20260710T113000",
			"SUMMARY;LANGUAGE=en-US:Review", "RRULE:FREQ=WEEKLY;BYDAY=FR", "END:VEVENT")...),
			Invite{Method: "REQUEST", UID: "040000008200E00074C5B7101A82E008", Title: "Review", Repeats: true,
				Start: "2026-07-10T10:00:00+02:00", End: "2026-07-10T11:30:00+02:00", Organizer: "ana@corp.test", OrganizerEmail: "ana@corp.test"}},
		{"outlook winter", ics(append(append([]string{"METHOD:REQUEST"}, outlookZone...),
			"BEGIN:VEVENT", "UID:w1", "DTSTART;TZID=W. Europe Standard Time:20261207T100000", "DURATION:PT1H30M",
			"SUMMARY:Review", "END:VEVENT")...),
			Invite{Method: "REQUEST", UID: "w1", Title: "Review", Start: "2026-12-07T10:00:00+01:00", End: "2026-12-07T11:30:00+01:00"}},
		{"named zone", ics("METHOD:REQUEST", "BEGIN:VEVENT", "UID:ny", `DTSTART;TZID="America/New_York":20261207T100000`,
			"DTEND;TZID=America/New_York:20261207T110000", "END:VEVENT"),
			Invite{Method: "REQUEST", UID: "ny", Start: "2026-12-07T10:00:00-05:00", End: "2026-12-07T11:00:00-05:00"}},
		{"all day", ics("METHOD:PUBLISH", "BEGIN:VEVENT", "UID:d", "DTSTART;VALUE=DATE:20261224", "SUMMARY:Holiday", "END:VEVENT"),
			Invite{Method: "PUBLISH", UID: "d", Title: "Holiday", AllDay: true, Start: "2026-12-24", End: "2026-12-25"}},
		{"cancel one", ics("METHOD:CANCEL", "BEGIN:VEVENT", "UID:rep", "RECURRENCE-ID;TZID=America/New_York:20261210T090000",
			"DTSTART;TZID=America/New_York:20261210T090000", "DTEND;TZID=America/New_York:20261210T093000",
			"STATUS:CANCELLED", "SUMMARY:Standup", "END:VEVENT"),
			Invite{Method: "CANCEL", UID: "rep", RecurrenceID: "2026-12-10T09:00:00-05:00", Title: "Standup",
				Start: "2026-12-10T09:00:00-05:00", End: "2026-12-10T09:30:00-05:00"}},
		{"reply", ics("METHOD:REPLY", "BEGIN:VEVENT", "UID:abc", "DTSTART:20261208T140000Z", "DTEND:20261208T150000Z",
			"ATTENDEE;PARTSTAT=ACCEPTED;CN=Ana Ruiz:mailto:ana@corp.test", "SUMMARY:Accepted: Planning", "END:VEVENT"),
			Invite{Method: "REPLY", UID: "abc", Title: "Accepted: Planning", Start: "2026-12-08T14:00:00Z", End: "2026-12-08T15:00:00Z",
				ReplyFrom: "Ana Ruiz", Reply: "accepted"}},
		{"cancelled without method", ics("BEGIN:VEVENT", "UID:x", "DTSTART:20261208T140000Z", "STATUS:CANCELLED", "END:VEVENT"),
			Invite{Method: "CANCEL", UID: "x", Start: "2026-12-08T14:00:00Z", End: "2026-12-08T14:00:00Z"}},
		{"series and a change", ics("METHOD:REQUEST",
			"BEGIN:VEVENT", "UID:s", "RECURRENCE-ID:20261210T090000Z", "DTSTART:20261210T100000Z", "SUMMARY:Moved", "END:VEVENT",
			"BEGIN:VEVENT", "UID:s", "DTSTART:20261203T090000Z", "DTEND:20261203T091500Z", "RRULE:FREQ=WEEKLY", "SUMMARY:Sync", "END:VEVENT"),
			Invite{Method: "REQUEST", UID: "s", Title: "Sync", Repeats: true, Start: "2026-12-03T09:00:00Z", End: "2026-12-03T09:15:00Z"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := parseInvite(c.text)
			if got == nil {
				t.Fatal("no invite")
			}
			if *got != c.want {
				t.Errorf("got  %+v\nwant %+v", *got, c.want)
			}
		})
	}
	if parseInvite(ics("METHOD:REQUEST", "BEGIN:VEVENT", "SUMMARY:No UID", "END:VEVENT")) != nil {
		t.Error("an event without a UID isn't an invitation")
	}
	if parseInvite("not a calendar") != nil {
		t.Error("garbage is no invitation")
	}
}

func TestICSDuration(t *testing.T) {
	for in, want := range map[string]time.Duration{
		"PT1H30M": 90 * time.Minute, "P1D": 24 * time.Hour, "P1W": 7 * 24 * time.Hour, "-P0DT0H10M0S": 0, "P1DT2H": 26 * time.Hour,
	} {
		got, ok := icsDuration(in)
		if in == "-P0DT0H10M0S" {
			if ok {
				t.Errorf("%s: a negative duration isn't an event's length", in)
			}
			continue
		}
		if !ok || got != want {
			t.Errorf("%s: got %v %v, want %v", in, got, ok, want)
		}
	}
}

func TestBuildDetailInvite(t *testing.T) {
	cal := ics("METHOD:REQUEST", "BEGIN:VEVENT", "UID:abc@google.com", "DTSTART:20261208T140000Z",
		"DTEND:20261208T150000Z", "SUMMARY:Planning", "END:VEVENT")
	raw := `From: Boss <boss@example.com>
To: me@example.com
Subject: Invitation: Planning
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="mix"

--mix
Content-Type: multipart/alternative; boundary="alt"

--alt
Content-Type: text/plain; charset=utf-8

You have been invited.
--alt
Content-Type: text/calendar; charset=utf-8; method=REQUEST

` + strings.ReplaceAll(cal, "\r\n", "\n") + `
--alt--
--mix
Content-Type: application/ics; name="invite.ics"
Content-Disposition: attachment; filename="invite.ics"

` + strings.ReplaceAll(cal, "\r\n", "\n") + `
--mix--
`
	d := buildDetail(&gmail.Message{Id: "m1"}, parse(t, raw))
	if !d.InviteChecked || d.Invite == nil {
		t.Fatalf("no invite: %+v", d)
	}
	if d.Invite.UID != "abc@google.com" || d.Invite.Title != "Planning" || d.Invite.Method != "REQUEST" {
		t.Errorf("invite = %+v", d.Invite)
	}
	plain := buildDetail(&gmail.Message{Id: "m2"}, parse(t, "From: a@b.c\nSubject: hi\nContent-Type: text/plain\n\nhello\n"))
	if plain.Invite != nil || !plain.InviteChecked {
		t.Errorf("a plain message: %+v", plain)
	}
}

func TestFindInvite(t *testing.T) {
	f := newFakeCalendar()
	seedCalendars(f)
	f.add("me", &calendar.Event{Id: "inv2", ICalUID: "abc@google.com", Summary: "Budget",
		Start: &calendar.EventDateTime{DateTime: "2026-12-08T14:30:00Z"}, End: &calendar.EventDateTime{DateTime: "2026-12-08T15:30:00Z"},
		Organizer: &calendar.EventOrganizer{Email: "boss@example.com"},
		Attendees: []*calendar.EventAttendee{{Email: "me@example.com", Self: true, ResponseStatus: "needsAction"}}})
	// A series, a changed occurrence and an unchanged one.
	f.add("me", &calendar.Event{Id: "ser", ICalUID: "rep@x", Summary: "Sync", Recurrence: []string{"RRULE:FREQ=WEEKLY"},
		Start: &calendar.EventDateTime{DateTime: "2026-12-03T09:00:00Z"}, End: &calendar.EventDateTime{DateTime: "2026-12-03T09:15:00Z"}})
	f.add("me", &calendar.Event{Id: "ser_20261210T090000Z", ICalUID: "rep@x", RecurringEventId: "ser", Summary: "Sync (moved)",
		OriginalStartTime: &calendar.EventDateTime{DateTime: "2026-12-10T09:00:00Z"},
		Start:             &calendar.EventDateTime{DateTime: "2026-12-10T10:00:00Z"}, End: &calendar.EventDateTime{DateTime: "2026-12-10T10:15:00Z"}})
	f.add("me", &calendar.Event{Id: "ser_20261217T090000Z", RecurringEventId: "ser", Summary: "Sync",
		OriginalStartTime: &calendar.EventDateTime{DateTime: "2026-12-17T09:00:00Z"},
		Start:             &calendar.EventDateTime{DateTime: "2026-12-17T09:00:00Z"}, End: &calendar.EventDateTime{DateTime: "2026-12-17T09:15:00Z"}})
	c := newCalendarService(t, f)
	ctx := context.Background()

	// What's saved on this computer tells the conflicts: Planning (team)
	// overlaps; the invitation's own event doesn't count.
	if _, err := c.Calendars(ctx); err != nil {
		t.Fatal(err)
	}
	day := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	if _, err := c.Events(ctx, []string{"me", "team"}, day.UnixMilli(), day.AddDate(0, 0, 1).UnixMilli()); err != nil {
		t.Fatal(err)
	}

	got, err := c.FindInvite(ctx, Invite{Method: "REQUEST", UID: "abc@google.com", Start: "2026-12-08T14:00:00Z", End: "2026-12-08T15:00:00Z"})
	if err != nil {
		t.Fatal(err)
	}
	if got.Event == nil || got.Event.ID != "inv2" || got.Event.CalendarID != "me" || got.Event.MyResponse != "needsAction" {
		t.Fatalf("event = %+v", got.Event)
	}
	if len(got.Conflicts) != 1 || got.Conflicts[0] != "Planning" {
		t.Errorf("conflicts = %q, want [Planning]", got.Conflicts)
	}

	for _, c2 := range []struct{ rid, want string }{{"", "ser"}, {"2026-12-10T09:00:00Z", "ser_20261210T090000Z"}, {"2026-12-17T09:00:00Z", "ser_20261217T090000Z"}} {
		got, err := c.FindInvite(ctx, Invite{Method: "REQUEST", UID: "rep@x", RecurrenceID: c2.rid})
		if err != nil {
			t.Fatal(err)
		}
		if got.Event == nil || got.Event.ID != c2.want {
			t.Errorf("occurrence %q: got %+v, want %s", c2.rid, got.Event, c2.want)
		}
	}

	none, err := c.FindInvite(ctx, Invite{Method: "REQUEST", UID: "nope"})
	if err != nil || none.Event != nil || none.Conflicts == nil {
		t.Errorf("not in the calendar: %+v, %v", none, err)
	}
}

// Messages saved before invitations were looked for are read again for one
// when they're recent or have a calendar file, once.
func TestSavedMessageGetsInvite(t *testing.T) {
	f := newFakeGmail()
	now := time.Now().UnixMilli()
	f.add("recent", now, "Invitation: Planning", "INBOX")
	f.add("old", 1000, "Invitation: Long ago", "INBOX")
	f.add("oldics", 2000, "Invitation: With a file", "INBOX")
	raw := "From: Boss <boss@example.com>\r\nSubject: Invitation\r\nContent-Type: text/calendar; method=REQUEST\r\n\r\n" +
		ics("METHOD:REQUEST", "BEGIN:VEVENT", "UID:p@x", "DTSTART:20261208T140000Z", "SUMMARY:Planning", "END:VEVENT")
	for _, id := range []string{"recent", "old", "oldics"} {
		f.messages[id].Raw = base64.URLEncoding.EncodeToString([]byte(raw))
	}
	m, _ := newTestService(t, f)
	ctx := context.Background()
	for _, d := range []MessageDetail{
		{ID: "recent", Date: now, ListChecked: true},
		{ID: "old", Date: 1000, ListChecked: true},
		{ID: "oldics", Date: 2000, ListChecked: true, Attachments: []Attachment{{Filename: "invite.ics", ContentType: "application/ics"}}},
	} {
		if err := m.store.PutBody(d); err != nil {
			t.Fatal(err)
		}
	}

	for id, want := range map[string]bool{"recent": true, "old": false, "oldics": true} {
		before := f.getCalls.Load()
		d, err := m.GetMessage(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if (d.Invite != nil) != want || (f.getCalls.Load() > before) != want {
			t.Errorf("%s: invite %v, read again %v; want %v", id, d.Invite != nil, f.getCalls.Load() > before, want)
		}
		before = f.getCalls.Load()
		again, _ := m.GetMessage(ctx, id)
		if f.getCalls.Load() != before || (again.Invite != nil) != want {
			t.Errorf("%s: read again a second time, or lost the invite", id)
		}
	}
}
