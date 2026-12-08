package mail

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// The calendar's copy on this computer: the events of the days looked at or
// synced, so Calendar opens at once, works offline and can remind you of
// events while it isn't shown.

const (
	metaCalendars    = "calendar_list"
	metaCalSettings  = "calendar_settings"
	keepPastCalendar = 120 * 24 * time.Hour // older events are dropped
)

// eventSpan is when an event starts and ends, in Unix milliseconds. All-day
// events start and end at midnight on this computer.
func eventSpan(e CalEvent) (start, end int64, err error) {
	parse := func(s string) (time.Time, error) {
		if e.AllDay {
			return time.ParseInLocation(calendarDateShape, s, time.Local)
		}
		return time.Parse(time.RFC3339, s)
	}
	s, err1 := parse(e.Start)
	en, err2 := parse(e.End)
	if err := errors.Join(err1, err2); err != nil {
		return 0, 0, err
	}
	return s.UnixMilli(), max(en.UnixMilli(), s.UnixMilli()), nil
}

type sqlExecer interface {
	Exec(query string, args ...any) (sql.Result, error)
}

// putCalEvents replaces the saved events of calendars in [from, to) with
// events, as Google has them now.
func (s *Store) putCalEvents(calendarIDs []string, from, to int64, events []CalEvent) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, id := range calendarIDs {
		// What overlaps the range, and events with no length inside it.
		if _, err := tx.Exec(`DELETE FROM cal_events WHERE calendar_id = ?
			AND ((start_ms < ? AND end_ms > ?) OR (start_ms = end_ms AND start_ms >= ? AND start_ms < ?))`,
			id, to, from, from, to); err != nil {
			return err
		}
	}
	for _, e := range events {
		if err := putCalEvent(tx, e); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// putCalEvent saves one event: a single event or an occurrence, not the
// rules of a series.
func putCalEvent(db sqlExecer, e CalEvent) error {
	if len(e.Recurrence) > 0 {
		return nil
	}
	start, end, err := eventSpan(e)
	if err != nil {
		return nil // nowhere to place it
	}
	data, err := json.Marshal(e)
	if err != nil {
		return err
	}
	_, err = db.Exec(`INSERT OR REPLACE INTO cal_events(calendar_id, id, start_ms, end_ms, data) VALUES(?, ?, ?, ?, ?)`,
		e.CalendarID, e.ID, start, end, string(data))
	return err
}

// calEvents returns the saved events of calendars in [from, to).
func (s *Store) calEvents(calendarIDs []string, from, to int64) ([]CalEvent, error) {
	return s.queryCalEvents(calendarIDs, `((start_ms < ? AND end_ms > ?) OR (start_ms = end_ms AND start_ms >= ? AND start_ms < ?))`,
		to, from, from, to)
}

// calEventsStarting returns the saved events of calendars that start in
// [from, to).
func (s *Store) calEventsStarting(calendarIDs []string, from, to int64) ([]CalEvent, error) {
	return s.queryCalEvents(calendarIDs, `start_ms >= ? AND start_ms < ?`, from, to)
}

func (s *Store) queryCalEvents(calendarIDs []string, where string, args ...any) ([]CalEvent, error) {
	out := []CalEvent{}
	if len(calendarIDs) == 0 {
		return out, nil
	}
	q := `SELECT data FROM cal_events WHERE calendar_id IN (?` + strings.Repeat(", ?", len(calendarIDs)-1) + `) AND ` +
		where + ` ORDER BY start_ms, id`
	all := make([]any, 0, len(calendarIDs)+len(args))
	for _, id := range calendarIDs {
		all = append(all, id)
	}
	rows, err := s.db.Query(q, append(all, args...)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var data string
		if err := rows.Scan(&data); err != nil {
			return nil, err
		}
		var e CalEvent
		if json.Unmarshal([]byte(data), &e) == nil {
			out = append(out, e)
		}
	}
	return out, rows.Err()
}

// dropCalEvent forgets a deleted event. With series it forgets the series'
// occurrences too, those starting from fromMs on.
func (s *Store) dropCalEvent(calendarID, id string, series bool, fromMs int64) error {
	if !series {
		_, err := s.db.Exec(`DELETE FROM cal_events WHERE calendar_id = ? AND id = ?`, calendarID, id)
		return err
	}
	_, err := s.db.Exec(`DELETE FROM cal_events WHERE calendar_id = ? AND (id = ? OR id LIKE ? ESCAPE '\') AND start_ms >= ?`,
		calendarID, id, likePrefix(id)+"\\_%", fromMs)
	return err
}

// likePrefix escapes s for the start of a LIKE pattern.
func likePrefix(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}

// pruneCalEvents drops the events of calendars no longer in keep (nil keeps
// every calendar) and those that ended before.
func (s *Store) pruneCalEvents(keep []string, before int64) error {
	if _, err := s.db.Exec(`DELETE FROM cal_events WHERE end_ms < ?`, before); err != nil {
		return err
	}
	if keep == nil {
		return nil
	}
	if len(keep) == 0 {
		_, err := s.db.Exec(`DELETE FROM cal_events`)
		return err
	}
	args := make([]any, len(keep))
	for i, id := range keep {
		args[i] = id
	}
	_, err := s.db.Exec(`DELETE FROM cal_events WHERE calendar_id NOT IN (?`+strings.Repeat(", ?", len(keep)-1)+`)`, args...)
	return err
}

// clearCalendar forgets everything saved of the calendar.
func (s *Store) clearCalendar() error {
	for _, q := range []string{`DELETE FROM cal_events`, `DELETE FROM meta WHERE key IN ('` + metaCalendars + `', '` + metaCalSettings + `')`} {
		if _, err := s.db.Exec(q); err != nil {
			return err
		}
	}
	return nil
}

// saveJSON keeps v under key in the cache's meta table.
func (s *Store) saveJSON(key string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return s.setMeta(key, string(data))
}

// loadJSON reads what saveJSON kept; false if there's nothing.
func (s *Store) loadJSON(key string, v any) bool {
	data, ok, err := s.getMeta(key)
	return err == nil && ok && json.Unmarshal([]byte(data), v) == nil
}
