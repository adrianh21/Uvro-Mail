package mail

import (
	"slices"
	"strconv"
	"strings"
	"time"

	"google.golang.org/api/calendar/v3"
)

// How a series repeats is a list of iCalendar lines (RFC 5545): RRULE lines
// with the rule, and EXDATE/RDATE lines with dates left out or added. These
// change the rules when a series is cut in two or moved.

const rrulePrefix = "RRULE:"

// editRules calls edit with the parts of every RRULE line (FREQ=WEEKLY,
// BYDAY=MO, …) and puts back what it returns.
func editRules(rules []string, edit func(parts []string) []string) []string {
	out := make([]string, 0, len(rules))
	for _, line := range rules {
		if !strings.HasPrefix(strings.ToUpper(line), rrulePrefix) {
			out = append(out, line)
			continue
		}
		parts := strings.Split(line[len(rrulePrefix):], ";")
		out = append(out, rrulePrefix+strings.Join(edit(parts), ";"))
	}
	return out
}

func partName(p string) string {
	name, _, _ := strings.Cut(p, "=")
	return strings.ToUpper(name)
}

// untilBefore makes a series end before the occurrence that starts at cut:
// the last one is the one before it.
func untilBefore(rules []string, cut time.Time, allDay bool) []string {
	until := cut.Add(-time.Second).UTC().Format("20060102T150405Z")
	if allDay {
		until = cut.AddDate(0, 0, -1).Format("20060102")
	}
	return editRules(rules, func(parts []string) []string {
		parts = slices.DeleteFunc(parts, func(p string) bool { n := partName(p); return n == "UNTIL" || n == "COUNT" })
		return append(parts, "UNTIL="+until)
	})
}

// ruleCount is how many times a series happens, when its rule says.
func ruleCount(rules []string) (int, bool) {
	for _, line := range rules {
		if !strings.HasPrefix(strings.ToUpper(line), rrulePrefix) {
			continue
		}
		for _, p := range strings.Split(line[len(rrulePrefix):], ";") {
			if _, v, ok := strings.Cut(p, "="); ok && partName(p) == "COUNT" {
				n, err := strconv.Atoi(v)
				return n, err == nil
			}
		}
	}
	return 0, false
}

// withCount sets how many times a series happens.
func withCount(rules []string, n int) []string {
	return editRules(rules, func(parts []string) []string {
		for i, p := range parts {
			if partName(p) == "COUNT" {
				parts[i] = "COUNT=" + strconv.Itoa(n)
			}
		}
		return parts
	})
}

var weekdays = []string{"SU", "MO", "TU", "WE", "TH", "FR", "SA"}

// dayOf is the date of a start, in the offset it's written in.
func dayOf(d *calendar.EventDateTime) (time.Time, bool) {
	t, err := whenOf(d)
	if err != nil {
		return time.Time{}, false
	}
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC), true
}

// shiftRuleDays moves the days a series repeats on (BYDAY, and BYMONTHDAY
// and BYMONTH naming the old day) as far as an occurrence moved from one
// start to another. It tells whether anything changed.
func shiftRuleDays(rules []string, from, to *calendar.EventDateTime) ([]string, bool) {
	a, ok1 := dayOf(from)
	b, ok2 := dayOf(to)
	if !ok1 || !ok2 || a.Equal(b) {
		return rules, false
	}
	delta := int(b.Sub(a).Hours() / 24)
	changed := false
	out := editRules(rules, func(parts []string) []string {
		for i, p := range parts {
			name, value, _ := strings.Cut(p, "=")
			switch strings.ToUpper(name) {
			case "BYDAY":
				days := strings.Split(value, ",")
				for j, d := range days {
					// An optional ordinal (2TU, -1FR), then the weekday.
					k := len(d) - 2
					if k < 0 {
						continue
					}
					w := slices.Index(weekdays, strings.ToUpper(d[k:]))
					if w < 0 {
						continue
					}
					days[j] = d[:k] + weekdays[((w+delta)%7+7)%7]
				}
				parts[i] = name + "=" + strings.Join(days, ",")
			case "BYMONTHDAY":
				if value == strconv.Itoa(a.Day()) {
					parts[i] = name + "=" + strconv.Itoa(b.Day())
				}
			case "BYMONTH":
				if value == strconv.Itoa(int(a.Month())) {
					parts[i] = name + "=" + strconv.Itoa(int(b.Month()))
				}
			}
			if parts[i] != p {
				changed = true
			}
		}
		return parts
	})
	return out, changed
}
