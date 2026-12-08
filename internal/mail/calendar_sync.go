package mail

import (
	"context"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/wailsapp/wails/v3/pkg/services/notifications"
)

// While the calendar is on, the events of the shown calendars around today
// are kept on this computer, and their reminders pop up as notifications,
// whether Calendar is open or not.

const (
	calendarSyncEvery = 15 * time.Minute
	calendarSyncPast  = 14 * 24 * time.Hour
	calendarSyncAhead = 60 * 24 * time.Hour
	reminderCheck     = 30 * time.Second
	// A reminder missed by more than this (the computer was asleep) is
	// skipped rather than shown late.
	reminderGrace = 5 * time.Minute
	firedKeep     = 48 * time.Hour
)

// run keeps the calendar's copy fresh and shows reminders until ctx ends.
func (c *CalendarService) run(ctx context.Context) {
	syncTick := time.NewTicker(calendarSyncEvery)
	defer syncTick.Stop()
	remindTick := time.NewTicker(reminderCheck)
	defer remindTick.Stop()
	c.syncCalendar(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-syncTick.C:
			c.syncCalendar(ctx)
		case <-c.poke:
			c.syncCalendar(ctx)
		case now := <-remindTick.C:
			c.remind(now)
		}
	}
}

// syncCalendar saves the shown calendars' events of the weeks around today.
func (c *CalendarService) syncCalendar(ctx context.Context) {
	if !c.m.calendarOn.Load() || c.m.store == nil {
		return
	}
	ids, err := c.shownCalendars(ctx)
	if err == nil && len(ids) > 0 {
		day := startOfLocalDay(time.Now())
		_, err = c.Events(ctx, ids, day.Add(-calendarSyncPast).UnixMilli(), day.Add(calendarSyncAhead).UnixMilli())
	}
	if err != nil && ctx.Err() == nil && !errors.Is(err, ErrCalendarOffline) && !errors.Is(err, errNotSignedIn) {
		log.Printf("calendar: sync: %v", err)
	}
	if err := c.m.store.pruneCalEvents(nil, time.Now().Add(-keepPastCalendar).UnixMilli()); err != nil {
		log.Printf("calendar: prune: %v", err)
	}
}

func startOfLocalDay(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.Local)
}

// shownCalendars are the calendars the app shows: as set in the app, else
// as in Google Calendar.
func (c *CalendarService) shownCalendars(ctx context.Context) ([]string, error) {
	list, err := c.Calendars(ctx)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	vis := c.visibility
	c.mu.Unlock()
	var ids []string
	for _, cal := range list {
		on, set := vis[cal.ID]
		if !set {
			on = cal.Selected || cal.Primary
		}
		if on {
			ids = append(ids, cal.ID)
		}
	}
	return ids, nil
}

// savedShownCalendars is shownCalendars from the copy on this computer, for
// the reminders, which must not wait for Google.
func (c *CalendarService) savedShownCalendars() []string {
	var list []Calendar
	if c.m.store == nil || !c.m.store.loadJSON(metaCalendars, &list) {
		return nil
	}
	c.mu.Lock()
	vis := c.visibility
	c.mu.Unlock()
	var ids []string
	for _, cal := range list {
		on, set := vis[cal.ID]
		if (set && on) || (!set && (cal.Selected || cal.Primary)) {
			ids = append(ids, cal.ID)
		}
	}
	return ids
}

// reminder is one reminder that's due.
type reminder struct {
	event   CalEvent
	start   time.Time
	minutes int
}

// dueReminders are the reminders of events due at now: those whose time
// came in the last reminderGrace, not shown yet.
func (c *CalendarService) dueReminders(now time.Time) []reminder {
	ids := c.savedShownCalendars()
	if len(ids) == 0 {
		return nil
	}
	from := now.Add(-reminderGrace)
	events, err := c.m.store.calEventsStarting(ids, from.UnixMilli(), now.Add(time.Duration(maxReminderLead)*time.Minute+time.Minute).UnixMilli())
	if err != nil {
		log.Printf("calendar: reminders: %v", err)
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, at := range c.fired {
		if now.Sub(at) > firedKeep {
			delete(c.fired, k)
		}
	}
	var due []reminder
	for _, e := range events {
		if e.MyResponse == "declined" || e.Status == "cancelled" {
			continue
		}
		start, _, err := eventSpan(e)
		if err != nil {
			continue
		}
		st := time.UnixMilli(start)
		for _, m := range e.Reminders {
			at := st.Add(-time.Duration(m) * time.Minute)
			key := fmt.Sprintf("%s|%s|%d|%d", e.CalendarID, e.ID, start, m)
			if at.After(now) || now.Sub(at) > reminderGrace || !c.fired[key].IsZero() {
				continue
			}
			c.fired[key] = now
			due = append(due, reminder{event: e, start: st, minutes: m})
		}
	}
	// One notification per event: the latest reminder that's due.
	slices.SortFunc(due, func(a, b reminder) int { return a.minutes - b.minutes })
	seen := map[string]bool{}
	return slices.DeleteFunc(due, func(r reminder) bool {
		k := r.event.CalendarID + "|" + r.event.ID
		dup := seen[k]
		seen[k] = true
		return dup
	})
}

// remind shows the reminders due at now.
func (c *CalendarService) remind(now time.Time) {
	if !c.m.calendarOn.Load() || !c.reminders.Load() || c.m.notifier == nil || c.m.store == nil {
		return
	}
	var settings CalendarSettings
	c.m.store.loadJSON(metaCalSettings, &settings)
	for _, r := range c.dueReminders(now) {
		e := r.event
		err := c.m.notifier.SendNotification(notifications.NotificationOptions{
			ID:    "event-" + e.CalendarID + "-" + e.ID,
			Title: notificationText(e.Title, "(No title)"),
			Body:  notificationText(reminderText(r, now, settings.Use24h), ""),
			Data:  map[string]interface{}{"calendarId": e.CalendarID, "eventId": e.ID, "start": e.Start},
		})
		if err != nil {
			log.Printf("calendar: reminder: %v", err)
		}
	}
}

// reminderText says when an event is and where: "In 10 minutes · 9:00 –
// 9:30 AM · Room 4".
func reminderText(r reminder, now time.Time, use24h bool) string {
	e := r.event
	layout := "3:04 PM"
	if use24h {
		layout = "15:04"
	}
	var parts []string
	if e.AllDay {
		switch days := int(startOfLocalDay(r.start).Sub(startOfLocalDay(now)).Hours() / 24); {
		case days <= 0:
			parts = append(parts, "Today")
		case days == 1:
			parts = append(parts, "Tomorrow")
		default:
			parts = append(parts, r.start.Format("Monday, January 2"))
		}
		parts = append(parts, "All day")
	} else {
		parts = append(parts, untilText(r.start.Sub(now)))
		when := r.start.Local().Format(layout)
		if _, end, err := eventSpan(e); err == nil && end > r.start.UnixMilli() {
			endT := time.UnixMilli(end)
			when += " – " + endT.Format(layout)
		}
		if !sameLocalDay(r.start, now) {
			when = r.start.Format("Mon, Jan 2") + ", " + when
		}
		parts = append(parts, when)
	}
	if loc := strings.TrimSpace(e.Location); loc != "" {
		parts = append(parts, loc)
	}
	return strings.Join(parts, " · ")
}

func sameLocalDay(a, b time.Time) bool {
	return startOfLocalDay(a).Equal(startOfLocalDay(b))
}

// untilText says how long until something starts: "Now", "In 5 minutes",
// "In 1 hour 30 minutes", "Started 2 minutes ago".
func untilText(d time.Duration) string {
	m := int(d.Round(time.Minute).Minutes())
	switch {
	case m == 0:
		return "Now"
	case m < 0:
		return "Started " + amount(-m) + " ago"
	}
	return "In " + amount(m)
}

func amount(minutes int) string {
	unit := func(n int, one string) string {
		if n == 1 {
			return "1 " + one
		}
		return fmt.Sprintf("%d %ss", n, one)
	}
	switch {
	case minutes < 60:
		return unit(minutes, "minute")
	case minutes < 24*60:
		h, m := minutes/60, minutes%60
		if m == 0 {
			return unit(h, "hour")
		}
		return unit(h, "hour") + " " + unit(m, "minute")
	case minutes%(7*24*60) == 0:
		return unit(minutes/(7*24*60), "week")
	}
	return unit((minutes+12*60)/(24*60), "day")
}
