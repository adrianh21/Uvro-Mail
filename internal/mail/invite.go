package mail

import (
	"slices"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata" // invitations name time zones; Windows has no zone files

	"github.com/jhillyerd/enmime/v2"
)

// Meeting invitations come as an iCalendar part (text/calendar, often also
// attached as invite.ics). Only what the invitation card shows is read.

// The largest invitation part read.
const maxInviteBytes = 1 << 20

// Invite is the meeting invitation a message carries.
type Invite struct {
	// Account is whose mail carried it.
	Account string `json:"account"`
	// Method is what the message does: REQUEST (an invitation or an update),
	// CANCEL, REPLY (a guest's answer), PUBLISH (just the event) or COUNTER.
	Method string `json:"method"`
	UID    string `json:"uid"`
	// RecurrenceID is the occurrence of a repeating event the message is
	// about (an RFC 3339 time or a date), "" for the whole event.
	RecurrenceID string `json:"recurrenceId"`
	Title        string `json:"title"`
	Location     string `json:"location"`
	// Start and End are RFC 3339 times, or dates (YYYY-MM-DD) for all-day
	// events, whose End is the day after the last one. Empty when the
	// invitation's times can't be read.
	Start   string `json:"start"`
	End     string `json:"end"`
	AllDay  bool   `json:"allDay"`
	Repeats bool   `json:"repeats"`
	// Organizer is the organizer's name, or address when there's no name.
	Organizer      string `json:"organizer"`
	OrganizerEmail string `json:"organizerEmail"`
	// ReplyFrom and Reply are who answered, and how (accepted, tentative,
	// declined), in a REPLY.
	ReplyFrom string `json:"replyFrom"`
	Reply     string `json:"reply"`
}

// findInvite reads the invitation in a message, if it has one.
func findInvite(env *enmime.Envelope) *Invite {
	if env == nil || env.Root == nil {
		return nil
	}
	isCal := func(p *enmime.Part) bool { return strings.EqualFold(p.ContentType, "text/calendar") }
	isICS := func(p *enmime.Part) bool {
		return strings.EqualFold(p.ContentType, "application/ics") || strings.HasSuffix(strings.ToLower(p.FileName), ".ics")
	}
	p := env.Root.BreadthMatchFirst(isCal)
	if p == nil {
		p = env.Root.BreadthMatchFirst(isICS)
	}
	if p == nil || len(p.Content) == 0 || len(p.Content) > maxInviteBytes {
		return nil
	}
	return parseInvite(string(p.Content))
}

// icsLine is one property: NAME;PARAM=value:value.
type icsLine struct {
	name   string
	params map[string]string
	value  string
}

// icsLines unfolds and splits an iCalendar text into properties.
func icsLines(text string) []icsLine {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	var raw []string
	for _, l := range strings.Split(text, "\n") {
		if (strings.HasPrefix(l, " ") || strings.HasPrefix(l, "\t")) && len(raw) > 0 {
			raw[len(raw)-1] += l[1:]
			continue
		}
		raw = append(raw, l)
	}
	var out []icsLine
	for _, l := range raw {
		if l = strings.TrimSpace(l); l == "" {
			continue
		}
		// The value starts at the first colon outside quotes.
		quoted, at := false, -1
		for i, r := range l {
			if r == '"' {
				quoted = !quoted
			} else if r == ':' && !quoted {
				at = i
				break
			}
		}
		if at < 0 {
			continue
		}
		head := strings.Split(l[:at], ";")
		line := icsLine{name: strings.ToUpper(head[0]), params: map[string]string{}, value: l[at+1:]}
		for _, p := range head[1:] {
			if k, v, ok := strings.Cut(p, "="); ok {
				line.params[strings.ToUpper(k)] = strings.Trim(v, `"`)
			}
		}
		out = append(out, line)
	}
	return out
}

// icsText undoes iCalendar's escaping of text values.
func icsText(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			i++
			switch s[i] {
			case 'n', 'N':
				b.WriteByte('\n')
			default:
				b.WriteByte(s[i])
			}
			continue
		}
		b.WriteByte(s[i])
	}
	return strings.TrimSpace(b.String())
}

// icsAddress is the address in a mailto: value.
func icsAddress(v string) string {
	v = strings.TrimSpace(v)
	if len(v) >= 7 && strings.EqualFold(v[:7], "mailto:") {
		v = v[7:]
	}
	return strings.TrimSpace(v)
}

// zoneRule is one part of a VTIMEZONE: from its onset on, clocks are offset
// by offset seconds.
type zoneRule struct {
	offset int
	onset  time.Time // wall clock, as UTC
	month  int       // repeats every year in this month, 0 if not
	week   int       // on the week-th (from the end when negative) weekday
	day    time.Weekday
}

// parseInvite reads the first event of an iCalendar text.
func parseInvite(text string) *Invite {
	lines := icsLines(text)
	inv := &Invite{}
	zones := map[string][]zoneRule{}
	var (
		stack                    []string
		zoneID                   string
		rule                     zoneRule
		events                   [][]icsLine
		current                  []icsLine
		inEvent, inAlarm, inZone bool
		inZoneRule               bool
	)
	for _, l := range lines {
		switch l.name {
		case "BEGIN":
			stack = append(stack, strings.ToUpper(l.value))
			switch strings.ToUpper(l.value) {
			case "VEVENT":
				inEvent, current = true, nil
			case "VALARM":
				inAlarm = true
			case "VTIMEZONE":
				inZone, zoneID = true, ""
			case "STANDARD", "DAYLIGHT":
				inZoneRule, rule = inZone, zoneRule{}
			}
			continue
		case "END":
			if len(stack) > 0 {
				stack = stack[:len(stack)-1]
			}
			switch strings.ToUpper(l.value) {
			case "VEVENT":
				if inEvent {
					events = append(events, current)
				}
				inEvent = false
			case "VALARM":
				inAlarm = false
			case "VTIMEZONE":
				inZone = false
			case "STANDARD", "DAYLIGHT":
				if inZoneRule && zoneID != "" {
					zones[zoneID] = append(zones[zoneID], rule)
				}
				inZoneRule = false
			}
			continue
		}
		switch {
		case inEvent && !inAlarm:
			current = append(current, l)
		case inZoneRule:
			switch l.name {
			case "TZOFFSETTO":
				rule.offset = parseOffset(l.value)
			case "DTSTART":
				rule.onset, _ = time.Parse("20060102T150405", strings.TrimSuffix(l.value, "Z"))
			case "RRULE":
				rule.month, rule.week, rule.day = yearlyRule(l.value)
			}
		case inZone && l.name == "TZID":
			zoneID = l.value
		case len(stack) == 1 && l.name == "METHOD":
			inv.Method = strings.ToUpper(strings.TrimSpace(l.value))
		}
	}
	if len(events) == 0 {
		return nil
	}
	// The whole event rather than one changed occurrence, when it has both.
	ev := events[0]
	for _, e := range events {
		if !slices.ContainsFunc(e, func(l icsLine) bool { return l.name == "RECURRENCE-ID" }) {
			ev = e
			break
		}
	}

	var start, end time.Time
	var startOK, endOK bool
	var duration string
	for _, l := range ev {
		switch l.name {
		case "UID":
			inv.UID = strings.TrimSpace(l.value)
		case "SUMMARY":
			inv.Title = icsText(l.value)
		case "LOCATION":
			inv.Location = icsText(l.value)
		case "DTSTART":
			start, inv.AllDay, startOK = icsTime(l, zones)
		case "DTEND":
			end, _, endOK = icsTime(l, zones)
		case "DURATION":
			duration = l.value
		case "RRULE", "RDATE":
			inv.Repeats = true
		case "RECURRENCE-ID":
			if t, allDay, ok := icsTime(l, zones); ok {
				inv.RecurrenceID = formatInviteTime(t, allDay)
			}
		case "STATUS":
			if strings.EqualFold(strings.TrimSpace(l.value), "CANCELLED") {
				inv.Method = "CANCEL"
			}
		case "ORGANIZER":
			inv.OrganizerEmail = icsAddress(l.value)
			inv.Organizer = icsText(l.params["CN"])
			if inv.Organizer == "" {
				inv.Organizer = inv.OrganizerEmail
			}
		case "ATTENDEE":
			if inv.ReplyFrom == "" {
				inv.ReplyFrom = icsText(l.params["CN"])
				if inv.ReplyFrom == "" {
					inv.ReplyFrom = icsAddress(l.value)
				}
				inv.Reply = partStat(l.params["PARTSTAT"])
			}
		}
	}
	if inv.Method == "" {
		inv.Method = "PUBLISH"
	}
	if inv.Method != "REPLY" {
		inv.ReplyFrom, inv.Reply = "", ""
	}
	if inv.UID == "" {
		return nil
	}
	if startOK {
		if !endOK {
			end, endOK = start, true
			if d, ok := icsDuration(duration); ok {
				end = start.Add(d)
			} else if inv.AllDay {
				end = start.AddDate(0, 0, 1)
			}
		}
		if inv.AllDay && !end.After(start) {
			end = start.AddDate(0, 0, 1)
		}
		inv.Start = formatInviteTime(start, inv.AllDay)
		inv.End = formatInviteTime(end, inv.AllDay)
	}
	return inv
}

func partStat(s string) string {
	switch strings.ToUpper(s) {
	case "ACCEPTED":
		return "accepted"
	case "TENTATIVE":
		return "tentative"
	case "DECLINED":
		return "declined"
	}
	return ""
}

func formatInviteTime(t time.Time, allDay bool) string {
	if allDay {
		return t.Format(calendarDateShape)
	}
	return t.Format(time.RFC3339)
}

// icsTime reads a DTSTART-like property: a date, a UTC time, a time in a
// named zone, or a floating (local) time.
func icsTime(l icsLine, zones map[string][]zoneRule) (t time.Time, allDay bool, ok bool) {
	v := strings.TrimSpace(l.value)
	if i := strings.IndexByte(v, ','); i >= 0 {
		v = v[:i] // the first of a list
	}
	if strings.EqualFold(l.params["VALUE"], "DATE") || len(v) == 8 {
		d, err := time.Parse("20060102", v)
		return d, true, err == nil
	}
	if strings.HasSuffix(v, "Z") {
		u, err := time.Parse("20060102T150405Z", v)
		return u, false, err == nil
	}
	wall, err := time.Parse("20060102T150405", v)
	if err != nil {
		return time.Time{}, false, false
	}
	tzid := strings.TrimPrefix(l.params["TZID"], "/")
	if tzid == "" {
		return time.Date(wall.Year(), wall.Month(), wall.Day(), wall.Hour(), wall.Minute(), wall.Second(), 0, time.Local), false, true
	}
	if rules := zones[l.params["TZID"]]; len(rules) > 0 {
		off := zoneOffset(rules, wall)
		return wall.Add(-time.Duration(off) * time.Second).In(time.FixedZone("", off)), false, true
	}
	if loc, err := time.LoadLocation(tzid); err == nil {
		return time.Date(wall.Year(), wall.Month(), wall.Day(), wall.Hour(), wall.Minute(), wall.Second(), 0, loc), false, true
	}
	// A zone it doesn't describe: the computer's own is the best guess.
	return time.Date(wall.Year(), wall.Month(), wall.Day(), wall.Hour(), wall.Minute(), wall.Second(), 0, time.Local), false, true
}

// zoneOffset is the offset in seconds a VTIMEZONE gives a wall-clock time:
// that of the part whose latest onset comes before it.
func zoneOffset(rules []zoneRule, wall time.Time) int {
	best, bestAt := rules[0].offset, time.Time{}
	for _, r := range rules {
		for _, year := range []int{wall.Year() - 1, wall.Year()} {
			at := r.onset
			if r.month > 0 {
				if year < r.onset.Year() {
					continue
				}
				at = nthWeekday(year, time.Month(r.month), r.week, r.day, r.onset)
			} else if at.Year() != year {
				continue
			}
			if !at.After(wall) && (bestAt.IsZero() || at.After(bestAt)) {
				best, bestAt = r.offset, at
			}
		}
	}
	return best
}

// nthWeekday is the week-th day (from the end when negative) of a month, at
// the clock time of at.
func nthWeekday(year int, month time.Month, week int, day time.Weekday, at time.Time) time.Time {
	h, m, s := at.Clock()
	if week < 0 {
		last := time.Date(year, month+1, 0, h, m, s, 0, time.UTC)
		back := (int(last.Weekday()) - int(day) + 7) % 7
		return last.AddDate(0, 0, -back+7*(week+1))
	}
	first := time.Date(year, month, 1, h, m, s, 0, time.UTC)
	ahead := (int(day) - int(first.Weekday()) + 7) % 7
	return first.AddDate(0, 0, ahead+7*(max(week, 1)-1))
}

// yearlyRule reads a VTIMEZONE's RRULE: FREQ=YEARLY;BYMONTH=3;BYDAY=2SU.
func yearlyRule(rule string) (month, week int, day time.Weekday) {
	for _, part := range strings.Split(strings.ToUpper(rule), ";") {
		k, v, _ := strings.Cut(part, "=")
		switch k {
		case "BYMONTH":
			month, _ = strconv.Atoi(v)
		case "BYDAY":
			if len(v) < 2 {
				continue
			}
			if d := slices.Index(weekdays, v[len(v)-2:]); d >= 0 {
				day = time.Weekday(d)
			}
			week, _ = strconv.Atoi(v[:len(v)-2])
			if week == 0 {
				week = 1
			}
		}
	}
	return month, week, day
}

// parseOffset reads +0100 or -0530 as seconds.
func parseOffset(s string) int {
	s = strings.TrimSpace(s)
	if len(s) < 5 {
		return 0
	}
	sign := 1
	if s[0] == '-' {
		sign = -1
	}
	h, err1 := strconv.Atoi(s[1:3])
	m, err2 := strconv.Atoi(s[3:5])
	if err1 != nil || err2 != nil {
		return 0
	}
	return sign * (h*3600 + m*60)
}

// icsDuration reads a duration such as PT1H30M or P1D.
func icsDuration(s string) (time.Duration, bool) {
	s = strings.ToUpper(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(s), "+")))
	if !strings.HasPrefix(s, "P") {
		return 0, false
	}
	var total time.Duration
	inTime := false
	n := ""
	for _, r := range s[1:] {
		switch {
		case r >= '0' && r <= '9':
			n += string(r)
			continue
		case r == 'T':
			inTime = true
			continue
		}
		v, err := strconv.Atoi(n)
		if err != nil {
			return 0, false
		}
		n = ""
		switch {
		case r == 'W':
			total += time.Duration(v) * 7 * 24 * time.Hour
		case r == 'D':
			total += time.Duration(v) * 24 * time.Hour
		case r == 'H' && inTime:
			total += time.Duration(v) * time.Hour
		case r == 'M' && inTime:
			total += time.Duration(v) * time.Minute
		case r == 'S' && inTime:
			total += time.Duration(v) * time.Second
		default:
			return 0, false
		}
	}
	return total, n == ""
}
