package mail

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"math"
	"net/url"
	"strings"

	"google.golang.org/api/calendar/v3"
	"google.golang.org/api/googleapi"
)

// Managing calendars: making new ones, deleting your own, adding other
// people's and public calendars to your list and taking them off it. This
// needs the full calendar scope; a sign-in from before it was asked for
// gets ErrNeedsCalendarAccess, and signing in again asks for it.

// ErrNeedsCalendarAccess means this sign-in can't change your calendars;
// signing in again asks for that.
var ErrNeedsCalendarAccess = errors.New("sign in again to allow Uvro Mail to add and remove calendars")

func manageErr(what string, err error) error {
	if insufficientScope(err) {
		return ErrNeedsCalendarAccess
	}
	return calendarErr(what, err)
}

// CreateCalendar makes a new calendar of yours, in your time zone.
func (c *calAccount) CreateCalendar(ctx context.Context, name string) (Calendar, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Calendar{}, errors.New("enter a name for the calendar")
	}
	cal, err := c.client()
	if err != nil {
		return Calendar{}, err
	}
	tz := ""
	if s, err := c.Settings(ctx); err == nil {
		tz = s.TimeZone
	}
	made, err := cal.Calendars.Insert(&calendar.Calendar{Summary: name, TimeZone: tz}).Context(ctx).Do()
	if err != nil {
		return Calendar{}, manageErr("create the calendar", err)
	}
	return c.listedAfterChange(ctx, made.Id, name)
}

// SubscribeCalendar adds someone else's or a public calendar to your
// list: by its address (a person's email, or the calendar ID Google
// Calendar shows under Integrate calendar), or a calendar.google.com link
// to it.
func (c *calAccount) SubscribeCalendar(ctx context.Context, address string) (Calendar, error) {
	id, err := calendarIDFrom(address)
	if err != nil {
		return Calendar{}, err
	}
	list, err := c.loadCalendars(ctx)
	if err != nil {
		return Calendar{}, err
	}
	for _, have := range list {
		if strings.EqualFold(have.ID, id) {
			return Calendar{}, fmt.Errorf("%s is already in your calendars", have.Name)
		}
	}
	cal, err := c.client()
	if err != nil {
		return Calendar{}, err
	}
	entry, err := cal.CalendarList.Insert(&calendar.CalendarListEntry{Id: id, Selected: true}).Context(ctx).Do()
	switch {
	case err == nil:
	case insufficientScope(err):
		return Calendar{}, ErrNeedsCalendarAccess
	case isNotFound(err) || apiStatus(err) == 403:
		return Calendar{}, fmt.Errorf("couldn't add %s: there's no such calendar, or it isn't shared with you (ask its owner to share it, or check the address)", id)
	default:
		return Calendar{}, manageErr("add the calendar", err)
	}
	// It was on the list already, hidden in Google Calendar: show it again.
	if entry.Hidden {
		_, err := cal.CalendarList.Patch(entry.Id, &calendar.CalendarListEntry{Hidden: false, ForceSendFields: []string{"Hidden"}}).Context(ctx).Do()
		if err != nil {
			return Calendar{}, manageErr("show the calendar", err)
		}
	}
	return c.listedAfterChange(ctx, entry.Id, entry.Summary)
}

// UnsubscribeCalendar takes a calendar off your list. The calendar itself,
// and its events, stay as they are.
func (c *calAccount) UnsubscribeCalendar(ctx context.Context, id string) error {
	if _, err := c.ownedCalendar(ctx, id, false); err != nil {
		return err
	}
	cal, err := c.client()
	if err != nil {
		return err
	}
	if err := cal.CalendarList.Delete(id).Context(ctx).Do(); err != nil && !isNotFound(err) {
		return manageErr("remove the calendar", err)
	}
	_, err = c.Calendars(ctx)
	c.wake()
	return err
}

// DeleteCalendar deletes a calendar of yours and all its events, for
// everyone it's shared with.
func (c *calAccount) DeleteCalendar(ctx context.Context, id string) error {
	if _, err := c.ownedCalendar(ctx, id, true); err != nil {
		return err
	}
	cal, err := c.client()
	if err != nil {
		return err
	}
	if err := cal.Calendars.Delete(id).Context(ctx).Do(); err != nil && !isNotFound(err) {
		return manageErr("delete the calendar", err)
	}
	_, err = c.Calendars(ctx)
	c.wake()
	return err
}

// ownedCalendar finds a calendar on your list that can be taken off it
// (not your main one), and with owner set, deleted (one you own).
func (c *calAccount) ownedCalendar(ctx context.Context, id string, owner bool) (Calendar, error) {
	have, err := c.listedCalendar(ctx, id)
	switch {
	case err != nil:
		return Calendar{}, err
	case have.Primary:
		return Calendar{}, errors.New("your main calendar can't be removed or deleted")
	case owner && !have.Owner:
		return Calendar{}, fmt.Errorf("only the owner of %s can delete it; remove it from your calendars instead", have.Name)
	}
	return have, nil
}

// listedAfterChange reloads your calendars (and their copy on this
// computer) after one was added, and returns it.
func (c *calAccount) listedAfterChange(ctx context.Context, id, name string) (Calendar, error) {
	list, err := c.Calendars(ctx)
	c.wake()
	if err != nil {
		return Calendar{}, err
	}
	for _, have := range list {
		if have.ID == id {
			return have, nil
		}
	}
	return Calendar{ID: id, Name: name}, nil
}

// calendarIDFrom finds the calendar ID in what was typed: an ID or
// address, or a calendar.google.com link (?src=… or ?cid=…, or a public
// .ics address).
func calendarIDFrom(s string) (string, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return "", errors.New("enter the calendar's address")
	}
	lower := strings.ToLower(s)
	if strings.HasPrefix(lower, "webcal:") {
		return "", errNotGoogleCalendar
	}
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		u, err := url.Parse(s)
		if err != nil || !strings.EqualFold(u.Hostname(), "calendar.google.com") {
			return "", errNotGoogleCalendar
		}
		q := u.Query()
		switch {
		case q.Get("src") != "":
			s = q.Get("src")
		case q.Get("cid") != "":
			s = decodeCID(q.Get("cid"))
		default:
			// …/calendar/ical/<id>/public/basic.ics
			parts := strings.Split(u.Path, "/")
			for i, p := range parts {
				if p == "ical" && i+1 < len(parts) {
					s, _ = url.PathUnescape(parts[i+1])
				}
			}
		}
		s = strings.TrimSpace(s)
	}
	if !strings.Contains(s, "@") || strings.ContainsAny(s, " \t\r\n/") {
		return "", errors.New("enter a calendar's address, such as name@example.com, or the Calendar ID from its settings in Google Calendar")
	}
	return s, nil
}

var errNotGoogleCalendar = errors.New("Uvro Mail can only add Google calendars. To subscribe to an .ics link, add it in Google Calendar on the web (Other calendars → From URL); it then shows up here")

// decodeCID reads a ?cid= value: a calendar ID, base64-encoded or not.
func decodeCID(v string) string {
	if strings.Contains(v, "@") {
		return v
	}
	for _, enc := range []*base64.Encoding{base64.RawURLEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.StdEncoding} {
		if b, err := enc.DecodeString(v); err == nil && strings.Contains(string(b), "@") {
			return string(b)
		}
	}
	return v
}

// apiStatus is the HTTP status of a Google API error, or 0.
func apiStatus(err error) int {
	var gerr *googleapi.Error
	if errors.As(err, &gerr) {
		return gerr.Code
	}
	return 0
}

// RenameCalendar names a calendar. One you own is renamed for everyone it's
// shared with; someone else's gets a name only you see.
func (c *calAccount) RenameCalendar(ctx context.Context, id, name string) (Calendar, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return Calendar{}, errors.New("enter a name for the calendar")
	}
	have, err := c.listedCalendar(ctx, id)
	if err != nil {
		return Calendar{}, err
	}
	cal, err := c.client()
	if err != nil {
		return Calendar{}, err
	}
	if have.Owner {
		if _, err := cal.Calendars.Patch(id, &calendar.Calendar{Summary: name}).Context(ctx).Do(); err != nil {
			return Calendar{}, manageErr("rename the calendar", err)
		}
		// A name of your own would still hide the new one.
		if have.renamed {
			unset := &calendar.CalendarListEntry{ForceSendFields: []string{"SummaryOverride"}}
			if _, err := cal.CalendarList.Patch(id, unset).Context(ctx).Do(); err != nil {
				return Calendar{}, manageErr("rename the calendar", err)
			}
		}
	} else {
		entry := &calendar.CalendarListEntry{SummaryOverride: name}
		if _, err := cal.CalendarList.Patch(id, entry).Context(ctx).Do(); err != nil {
			return Calendar{}, manageErr("rename the calendar", err)
		}
	}
	return c.listedAfterChange(ctx, id, name)
}

// SetCalendarColor colors a calendar (#rrggbb) for you; its text is black
// or white, whichever reads better on it.
func (c *calAccount) SetCalendarColor(ctx context.Context, id, color string) (Calendar, error) {
	bg, ok := hexColor(color)
	if !ok {
		return Calendar{}, errors.New("pick a color")
	}
	have, err := c.listedCalendar(ctx, id)
	if err != nil {
		return Calendar{}, err
	}
	cal, err := c.client()
	if err != nil {
		return Calendar{}, err
	}
	entry := &calendar.CalendarListEntry{BackgroundColor: bg, ForegroundColor: textOn(bg)}
	if _, err := cal.CalendarList.Patch(id, entry).ColorRgbFormat(true).Context(ctx).Do(); err != nil {
		return Calendar{}, manageErr("change the calendar's color", err)
	}
	return c.listedAfterChange(ctx, id, have.Name)
}

// listedCalendar finds a calendar on your list.
func (c *calAccount) listedCalendar(ctx context.Context, id string) (Calendar, error) {
	list, err := c.loadCalendars(ctx)
	if err != nil {
		return Calendar{}, err
	}
	for _, have := range list {
		if have.ID == id {
			return have, nil
		}
	}
	return Calendar{}, errors.New("that calendar isn't in your calendars any more")
}

// hexColor reads #rrggbb (or #rgb), lowercased.
func hexColor(s string) (string, bool) {
	s = strings.ToLower(strings.TrimSpace(s))
	if len(s) == 4 && s[0] == '#' {
		s = "#" + strings.Repeat(s[1:2], 2) + strings.Repeat(s[2:3], 2) + strings.Repeat(s[3:4], 2)
	}
	if len(s) != 7 || s[0] != '#' {
		return "", false
	}
	for _, r := range s[1:] {
		if !strings.ContainsRune("0123456789abcdef", r) {
			return "", false
		}
	}
	return s, true
}

// textOn is the text color that reads better on bg (#rrggbb): Google's own
// choice of black or white, by the color's relative luminance.
func textOn(bg string) string {
	var rgb [3]float64
	for i := range rgb {
		var v uint8
		fmt.Sscanf(bg[1+2*i:3+2*i], "%02x", &v)
		x := float64(v) / 255
		if x <= 0.03928 {
			x /= 12.92
		} else {
			x = math.Pow((x+0.055)/1.055, 2.4)
		}
		rgb[i] = x
	}
	l := 0.2126*rgb[0] + 0.7152*rgb[1] + 0.0722*rgb[2]
	// Contrast with white (1.05/(l+0.05)) against black ((l+0.05)/0.05).
	if 1.05/(l+0.05) >= (l+0.05)/0.05 {
		return "#ffffff"
	}
	return "#000000"
}
