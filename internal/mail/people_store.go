package mail

import (
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
)

// The contacts saved on this computer (see people.go).

// replacePeople saves the contacts loaded from Google in place of the ones
// saved before.
func (s *Store) replacePeople(list []Person) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, q := range []string{`DELETE FROM people`, `DELETE FROM people_emails`} {
		if _, err := tx.Exec(q); err != nil {
			return err
		}
	}
	for _, p := range list {
		if err := insertPerson(tx, p); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// putPerson saves one contact, in place of the one saved before.
func (s *Store) putPerson(p Person) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := deletePerson(tx, p.ResourceName); err != nil {
		return err
	}
	if err := insertPerson(tx, p); err != nil {
		return err
	}
	return tx.Commit()
}

// dropPerson forgets a contact.
func (s *Store) dropPerson(resourceName string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := deletePerson(tx, resourceName); err != nil {
		return err
	}
	return tx.Commit()
}

// clearPeople forgets every contact.
func (s *Store) clearPeople() error {
	_, err := s.db.Exec(`DELETE FROM people; DELETE FROM people_emails`)
	return err
}

func deletePerson(tx *sql.Tx, resourceName string) error {
	if _, err := tx.Exec(`DELETE FROM people WHERE resource_name = ?`, resourceName); err != nil {
		return err
	}
	_, err := tx.Exec(`DELETE FROM people_emails WHERE resource_name = ?`, resourceName)
	return err
}

func insertPerson(tx *sql.Tx, p Person) error {
	data, err := json.Marshal(p)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT OR REPLACE INTO people(resource_name, other, sort_key, data) VALUES (?, ?, ?, ?)`,
		p.ResourceName, p.Other, p.sortKey(), string(data)); err != nil {
		return err
	}
	for _, e := range p.Emails {
		key := strings.ToLower(strings.TrimSpace(e.Value))
		if key == "" {
			continue
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO people_emails(email, resource_name, name, other) VALUES (?, ?, ?, ?)`,
			key, p.ResourceName, p.Name, p.Other); err != nil {
			return err
		}
	}
	return nil
}

// listPeople is every saved contact: yours by name, then the others.
func (s *Store) listPeople() ([]Person, error) {
	rows, err := s.db.Query(`SELECT data FROM people ORDER BY other, sort_key = '', sort_key, resource_name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Person{}
	for rows.Next() {
		var data string
		if err := rows.Scan(&data); err != nil {
			return nil, err
		}
		var p Person
		if json.Unmarshal([]byte(data), &p) == nil {
			out = append(out, p)
		}
	}
	return out, rows.Err()
}

// personByEmail is the saved contact with an address, one of yours first.
func (s *Store) personByEmail(email string) (*Person, error) {
	var data string
	err := s.db.QueryRow(`SELECT p.data FROM people_emails e JOIN people p ON p.resource_name = e.resource_name
		WHERE e.email = ? ORDER BY e.other, e.resource_name LIMIT 1`, strings.ToLower(strings.TrimSpace(email))).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var p Person
	if err := json.Unmarshal([]byte(data), &p); err != nil {
		return nil, err
	}
	return &p, nil
}

// contactNames are the names of your contacts (not the others), by address.
func (s *Store) contactNames() (map[string]string, error) {
	rows, err := s.db.Query(`SELECT email, name FROM people_emails WHERE other = 0 ORDER BY resource_name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var email, name string
		if err := rows.Scan(&email, &name); err != nil {
			return nil, err
		}
		if _, ok := out[email]; !ok {
			out[email] = name
		}
	}
	return out, rows.Err()
}

// eventsWith are the saved events of calendarIDs between fromMs and toMs
// with any of the addresses as a guest, at most limit of them.
func (s *Store) eventsWith(calendarIDs, emails []string, fromMs, toMs int64, limit int) ([]CalEvent, error) {
	out := []CalEvent{}
	if len(emails) == 0 {
		return out, nil
	}
	// The addresses are in the event's JSON: narrow down by them, then check.
	var found []string
	args := []any{toMs, fromMs}
	want := map[string]bool{}
	for _, e := range emails {
		e = strings.ToLower(e)
		want[e] = true
		found = append(found, `instr(lower(data), ?) > 0`)
		args = append(args, e)
	}
	events, err := s.queryCalEvents(calendarIDs, `start_ms < ? AND end_ms > ? AND (`+strings.Join(found, " OR ")+`)`, args...)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, e := range events {
		if e.Status == "cancelled" || !slices.ContainsFunc(e.Attendees, func(a Attendee) bool {
			return !a.Self && want[strings.ToLower(a.Email)]
		}) {
			continue
		}
		// The same event on two calendars shows once.
		key := e.Title + "|" + e.Start
		if seen[key] {
			continue
		}
		seen[key] = true
		if out = append(out, e); len(out) == limit {
			break
		}
	}
	return out, nil
}
