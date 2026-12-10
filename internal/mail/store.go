package mail

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"

	_ "modernc.org/sqlite" // pure-Go SQLite driver (includes FTS5)
)

const schemaVersion = 6

// Every statement is idempotent, so applying the schema also migrates
// older caches (v2 added the labels table, v3 the AI results cache, v4 the
// recipients of sent mail, v5 the set-aside marks of a resync, v6 the
// indexes the recipient search groups by). Contact photos and the
// calendar's events need no new version: an older app leaves their tables
// alone.
const schema = `
CREATE TABLE IF NOT EXISTS labels (
	id         TEXT PRIMARY KEY,
	name       TEXT NOT NULL,
	type       TEXT NOT NULL,
	background TEXT NOT NULL DEFAULT '',
	text_color TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS ai_results (
	message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	kind       TEXT NOT NULL,
	result     TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	PRIMARY KEY (message_id, kind)
) WITHOUT ROWID;

-- Contact photos by address; data is NULL until downloaded, empty if it
-- couldn't be.
CREATE TABLE IF NOT EXISTS contact_photos (
	email        TEXT PRIMARY KEY,
	url          TEXT NOT NULL,
	content_type TEXT NOT NULL DEFAULT '',
	data         BLOB
);

-- The calendar's events (occurrences of repeating ones), as JSON, by when
-- they start and end (Unix milliseconds).
CREATE TABLE IF NOT EXISTS cal_events (
	calendar_id TEXT NOT NULL,
	id          TEXT NOT NULL,
	start_ms    INTEGER NOT NULL,
	end_ms      INTEGER NOT NULL,
	data        TEXT NOT NULL,
	PRIMARY KEY (calendar_id, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS cal_events_start ON cal_events(start_ms);

-- Google contacts (and "other contacts", people you've emailed), as JSON,
-- with their addresses for finding a person by email.
CREATE TABLE IF NOT EXISTS people (
	resource_name TEXT PRIMARY KEY,
	other         INTEGER NOT NULL,
	sort_key      TEXT NOT NULL,
	data          TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS people_emails (
	email         TEXT NOT NULL,
	resource_name TEXT NOT NULL,
	name          TEXT NOT NULL,
	other         INTEGER NOT NULL,
	PRIMARY KEY (email, resource_name)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS meta (
	key   TEXT PRIMARY KEY,
	value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
	id         TEXT PRIMARY KEY,
	thread_id  TEXT NOT NULL,
	from_name  TEXT NOT NULL,
	from_email TEXT NOT NULL,
	subject    TEXT NOT NULL,
	snippet    TEXT NOT NULL,
	date       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_date ON messages(date DESC, id DESC);
CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id);
-- The recipient search groups senders and recipients by address.
CREATE INDEX IF NOT EXISTS messages_from ON messages(from_email, from_name);

CREATE TABLE IF NOT EXISTS message_labels (
	message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	label_id   TEXT NOT NULL,
	PRIMARY KEY (message_id, label_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS message_labels_label ON message_labels(label_id, message_id);

-- Marks that only exist on this computer (snoozes, mutes, dismissed
-- follow-ups, unsubscribes) are set aside here while a resync replaces the
-- messages they point at, then put back by RestoreFlags.
CREATE TABLE IF NOT EXISTS saved_flags (
	message_id TEXT NOT NULL,
	kind       TEXT NOT NULL,
	result     TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	PRIMARY KEY (message_id, kind)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS message_recipients (
	message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
	email      TEXT NOT NULL,
	name       TEXT NOT NULL,
	PRIMARY KEY (message_id, email)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS message_recipients_email ON message_recipients(email, name);

CREATE TABLE IF NOT EXISTS message_bodies (
	id          TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
	detail_json TEXT NOT NULL,
	fetched_at  INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
	subject, from_name, from_email, snippet,
	content='messages', content_rowid='rowid',
	tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
	INSERT INTO messages_fts(rowid, subject, from_name, from_email, snippet)
	VALUES (new.rowid, new.subject, new.from_name, new.from_email, new.snippet);
END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
	INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_email, snippet)
	VALUES ('delete', old.rowid, old.subject, old.from_name, old.from_email, old.snippet);
END;
CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
	INSERT INTO messages_fts(messages_fts, rowid, subject, from_name, from_email, snippet)
	VALUES ('delete', old.rowid, old.subject, old.from_name, old.from_email, old.snippet);
	INSERT INTO messages_fts(rowid, subject, from_name, from_email, snippet)
	VALUES (new.rowid, new.subject, new.from_name, new.from_email, new.snippet);
END;
`

// Meta keys.
const (
	metaAccount         = "account_email"
	metaHistoryID       = "history_id"        // set once a full sync has completed
	metaFullSyncHistory = "full_sync_history" // history id captured when a full sync started (for resume)
	metaLastSync        = "last_sync_unix_ms"
)

// storedMessage is a message summary plus its full label set.
type storedMessage struct {
	MessageSummary
	Labels     []string
	Recipients []Contact // sent mail only; nil leaves stored recipients alone
}

// Store is the local SQLite mail cache.
type Store struct {
	db *sql.DB
}

// StorePath is where an account's cache lives: %LOCALAPPDATA%\UvroMail\mail.db
// for the first account (as before there were several), mail-N.db for the
// others. It's a cache, so not roaming.
func StorePath(key string) (string, error) {
	base, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	name := "mail.db"
	if key != firstAccountKey {
		name = "mail-" + key + ".db"
	}
	return filepath.Join(base, appDirName, name), nil
}

// OpenStore opens (creating if needed) the cache at path. Use ":memory:" in tests.
func OpenStore(path string) (*Store, error) {
	if path != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return nil, err
		}
	}
	dsn := path + "?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// One connection: SQLite serializes writes anyway, this avoids SQLITE_BUSY
	// and keeps :memory: databases shared.
	db.SetMaxOpenConns(1)

	var version int
	if err := db.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		db.Close()
		return nil, fmt.Errorf("open cache: %w", err)
	}
	if version > schemaVersion {
		db.Close()
		return nil, fmt.Errorf("cache schema v%d is newer than this app (v%d)", version, schemaVersion)
	}
	if _, err := db.Exec(schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("create cache schema: %w", err)
	}
	if _, err := db.Exec(fmt.Sprintf(`PRAGMA user_version = %d`, schemaVersion)); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db}, nil
}

func (s *Store) Close() error { return s.db.Close() }

// --- meta ---

func (s *Store) getMeta(key string) (string, bool, error) {
	var v string
	err := s.db.QueryRow(`SELECT value FROM meta WHERE key = ?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return v, err == nil, err
}

func (s *Store) setMeta(key, value string) error {
	_, err := s.db.Exec(`INSERT INTO meta(key, value) VALUES(?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}

func (s *Store) deleteMeta(key string) error {
	_, err := s.db.Exec(`DELETE FROM meta WHERE key = ?`, key)
	return err
}

func (s *Store) getMetaUint(key string) (uint64, bool, error) {
	v, ok, err := s.getMeta(key)
	if err != nil || !ok {
		return 0, false, err
	}
	n, err := strconv.ParseUint(v, 10, 64)
	if err != nil {
		return 0, false, nil // corrupt value: treat as missing
	}
	return n, true, nil
}

func (s *Store) setMetaUint(key string, v uint64) error {
	return s.setMeta(key, strconv.FormatUint(v, 10))
}

// Account returns the email address the cache belongs to.
func (s *Store) Account() (string, error) {
	v, _, err := s.getMeta(metaAccount)
	return v, err
}

// EnsureAccount wipes the cache if it belongs to a different account.
func (s *Store) EnsureAccount(email string) error {
	current, err := s.Account()
	if err != nil {
		return err
	}
	if current == email {
		return nil
	}
	if err := s.Reset(); err != nil {
		return err
	}
	return s.setMeta(metaAccount, email)
}

// Reset deletes all cached mail and sync state.
func (s *Store) Reset() error {
	return s.reset(false)
}

// ResetForResync clears the mail cache and sync state so a full sync can
// rebuild it, but keeps what exists only on this computer: which account the
// cache belongs to, scheduled sends (which live in meta and are the only
// record that a draft must go out), and the snooze, mute, follow-up and
// unsubscribe marks on messages (set aside in saved_flags).
func (s *Store) ResetForResync() error {
	return s.reset(true)
}

func (s *Store) reset(keepLocal bool) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM saved_flags`); err != nil {
		return err
	}
	if keepLocal {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO saved_flags(message_id, kind, result, created_at)
			SELECT message_id, kind, result, created_at FROM ai_results WHERE kind IN (?, ?, ?, ?)`,
			kindSnooze, kindMute, kindNudge, kindUnsub); err != nil {
			return err
		}
	}
	for _, q := range []string{
		`DELETE FROM ai_results`,
		`DELETE FROM message_bodies`,
		`DELETE FROM message_labels`,
		`DELETE FROM messages`,
		`DELETE FROM labels`,
	} {
		if _, err := tx.Exec(q); err != nil {
			return err
		}
	}
	if keepLocal {
		if _, err := tx.Exec(`DELETE FROM meta WHERE key <> ? AND key NOT LIKE ?`,
			metaAccount, metaSendAt+"%"); err != nil {
			return err
		}
	} else {
		// Another account (or signing out): its contacts go too.
		for _, q := range []string{`DELETE FROM meta`, `DELETE FROM contact_photos`, `DELETE FROM cal_events`,
			`DELETE FROM people`, `DELETE FROM people_emails`} {
			if _, err := tx.Exec(q); err != nil {
				return err
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO messages_fts(messages_fts) VALUES('rebuild')`)
	return err
}

// RestoreFlags puts back the marks ResetForResync set aside, for the messages
// that have been downloaded again, and clears the set-aside copy. It reports
// whether anything was restored.
func (s *Store) RestoreFlags() (bool, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`INSERT OR REPLACE INTO ai_results(message_id, kind, result, created_at)
		SELECT f.message_id, f.kind, f.result, f.created_at FROM saved_flags f
		WHERE EXISTS (SELECT 1 FROM messages m WHERE m.id = f.message_id)`)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, err
	}
	if _, err := tx.Exec(`DELETE FROM saved_flags`); err != nil {
		return false, err
	}
	return n > 0, tx.Commit()
}

// --- messages ---

// ExistingIDs reports which of ids are already cached.
func (s *Store) ExistingIDs(ids []string) (map[string]bool, error) {
	out := make(map[string]bool, len(ids))
	const chunk = 500
	for start := 0; start < len(ids); start += chunk {
		part := ids[start:min(start+chunk, len(ids))]
		args := make([]any, len(part))
		for i, id := range part {
			args[i] = id
		}
		rows, err := s.db.Query(`SELECT id FROM messages WHERE id IN (?`+strings.Repeat(",?", len(part)-1)+`)`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return nil, err
			}
			out[id] = true
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// UpsertMessage inserts or updates a message and replaces its labels.
func (s *Store) UpsertMessage(m storedMessage) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, err = tx.Exec(`INSERT INTO messages(id, thread_id, from_name, from_email, subject, snippet, date)
		VALUES(?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			thread_id = excluded.thread_id, from_name = excluded.from_name,
			from_email = excluded.from_email, subject = excluded.subject,
			snippet = excluded.snippet, date = excluded.date`,
		m.ID, m.ThreadID, m.FromName, m.FromEmail, m.Subject, m.Snippet, m.Date)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM message_labels WHERE message_id = ?`, m.ID); err != nil {
		return err
	}
	for _, l := range m.Labels {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO message_labels(message_id, label_id) VALUES(?, ?)`, m.ID, l); err != nil {
			return err
		}
	}
	// A downloaded body knows better (see PutBody).
	if _, err := tx.Exec(`INSERT INTO ai_results(message_id, kind, result, created_at)
		SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM message_bodies WHERE id = ?)
		ON CONFLICT(message_id, kind) DO UPDATE SET result = excluded.result, created_at = excluded.created_at`,
		m.ID, kindAttach, flag(m.Attachments), time.Now().UnixMilli(), m.ID); err != nil {
		return err
	}
	if m.Recipients != nil {
		if _, err := tx.Exec(`DELETE FROM message_recipients WHERE message_id = ?`, m.ID); err != nil {
			return err
		}
		for _, r := range m.Recipients {
			if _, err := tx.Exec(`INSERT OR IGNORE INTO message_recipients(message_id, email, name) VALUES(?, ?, ?)`, m.ID, r.Email, r.Name); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

// DeleteMessage removes a message (labels and body cascade).
func (s *Store) DeleteMessage(id string) error {
	_, err := s.db.Exec(`DELETE FROM messages WHERE id = ?`, id)
	return err
}

// ChangeLabels adds/removes labels on a cached message. It reports false if
// the message isn't cached (the caller should fetch it instead).
func (s *Store) ChangeLabels(id string, add, remove []string) (bool, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	var one int
	err = tx.QueryRow(`SELECT 1 FROM messages WHERE id = ?`, id).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	for _, l := range add {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO message_labels(message_id, label_id) VALUES(?, ?)`, id, l); err != nil {
			return false, err
		}
	}
	for _, l := range remove {
		if _, err := tx.Exec(`DELETE FROM message_labels WHERE message_id = ? AND label_id = ?`, id, l); err != nil {
			return false, err
		}
	}
	return true, tx.Commit()
}

// ChangeLabelsBatch is ChangeLabels for many messages in one transaction, so
// a bulk action doesn't open one per message. Messages that aren't cached are
// skipped, as they are by the cache's other writes.
func (s *Store) ChangeLabelsBatch(ids, add, remove []string) error {
	if len(ids) == 0 || (len(add) == 0 && len(remove) == 0) {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	const chunk = 500
	for start := 0; start < len(ids); start += chunk {
		part := ids[start:min(start+chunk, len(ids))]
		in := `IN (?` + strings.Repeat(",?", len(part)-1) + `)`
		for _, l := range add {
			args := make([]any, 0, len(part)+1)
			args = append(args, l)
			for _, id := range part {
				args = append(args, id)
			}
			if _, err := tx.Exec(`INSERT OR IGNORE INTO message_labels(message_id, label_id)
				SELECT m.id, ? FROM messages m WHERE m.id `+in, args...); err != nil {
				return err
			}
		}
		for _, l := range remove {
			args := make([]any, 0, len(part)+1)
			args = append(args, l)
			for _, id := range part {
				args = append(args, id)
			}
			if _, err := tx.Exec(`DELETE FROM message_labels WHERE label_id = ? AND message_id `+in, args...); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

const summaryColumns = `m.id, m.thread_id, m.from_name, m.from_email, m.subject, m.snippet, m.date,
	EXISTS(SELECT 1 FROM message_labels x WHERE x.message_id = m.id AND x.label_id = 'UNREAD'),
	EXISTS(SELECT 1 FROM message_labels x WHERE x.message_id = m.id AND x.label_id = 'STARRED'),
	COALESCE((SELECT group_concat(x.label_id, ' ') FROM message_labels x WHERE x.message_id = m.id), ''),
	COALESCE((SELECT group_concat(CASE WHEN r.name <> '' THEN r.name ELSE r.email END, ', ')
		FROM message_recipients r WHERE r.message_id = m.id), ''),
	COALESCE((SELECT a.result FROM ai_results a WHERE a.message_id = m.id AND a.kind = 'alert'), ''),
	EXISTS(SELECT 1 FROM ai_results a WHERE a.message_id = m.id AND a.kind = 'attach' AND a.result = '1'),
	COALESCE((SELECT CAST(a.result AS INTEGER) FROM ai_results a WHERE a.message_id = m.id AND a.kind = 'snooze'), 0),
	EXISTS(SELECT 1 FROM messages t JOIN ai_results a ON a.message_id = t.id AND a.kind = 'mute' WHERE t.thread_id = m.thread_id),
	COALESCE((SELECT CAST(s.value AS INTEGER) FROM meta s WHERE s.key = 'sendat:' || m.id), 0)`

// Per-message flags kept with the AI results, so the cache needs no new
// columns.
const (
	kindAttach = "attach" // "1" if the message has attachments, else "0"
	kindSnooze = "snooze" // when a snoozed message comes back, unix ms
	kindMute   = "mute"   // "1" on the messages of a muted conversation
	kindNudge  = "nudge"  // "dismissed" when a follow-up nudge was put away
	kindUnsub  = "unsub"  // "1" once you've unsubscribed from its list
)

func flag(b bool) string {
	if b {
		return "1"
	}
	return "0"
}

func scanSummaries(rows *sql.Rows) ([]MessageSummary, error) {
	defer rows.Close()
	out := []MessageSummary{}
	for rows.Next() {
		var m MessageSummary
		var labels string
		if err := rows.Scan(&m.ID, &m.ThreadID, &m.FromName, &m.FromEmail, &m.Subject, &m.Snippet, &m.Date, &m.Unread, &m.Starred, &labels, &m.To, &m.Security, &m.Attachments, &m.SnoozedUntil, &m.Muted, &m.ScheduledAt); err != nil {
			return nil, err
		}
		m.Labels = strings.Fields(labels)
		// Gmail sends previews HTML-escaped ("don&#39;t").
		m.Snippet = html.UnescapeString(m.Snippet)
		if m.Security != SeverityDanger {
			m.Code = findCode(MessageDetail{Subject: m.Subject, Text: m.Snippet, Labels: m.Labels})
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// ViewAllMail lists every cached message except spam and trash.
const ViewAllMail = "ALL"

const notSpamOrTrash = `NOT EXISTS (SELECT 1 FROM message_labels x
	WHERE x.message_id = m.id AND x.label_id IN ('SPAM', 'TRASH'))`

// ListByLabel pages through messages with a label (or ViewAllMail), newest
// first. Like Gmail, label views hide spam and trash unless you're viewing
// those labels. cursor is "" for the first page, otherwise the value
// returned previously.
func (s *Store) ListByLabel(label, cursor string, limit int) ([]MessageSummary, string, error) {
	return s.listByLabel(label, cursor, limit, ListOptions{}, "1")
}

// listByLabel is ListByLabel in the order and with the filters of opts,
// and an extra condition on m.
func (s *Store) listByLabel(label, cursor string, limit int, opts ListOptions, where string, whereArgs ...any) ([]MessageSummary, string, error) {
	opts, err := opts.normalized()
	if err != nil {
		return nil, "", err
	}
	after, hasCursor := decodeCursor(cursor)
	if hasCursor && after.Sort != opts.Sort {
		// Made in another order (or before the order was recorded in it), so
		// it says nothing about where this page starts: begin at the top
		// rather than skip or repeat rows.
		hasCursor = false
	}
	order, afterCond, afterArgs := opts.orderSQL(after)
	if !hasCursor {
		afterCond, afterArgs = "1", nil
	}
	from := `FROM messages m JOIN message_labels l ON l.message_id = m.id AND l.label_id = ?`
	args := []any{label}
	filter := "1"
	switch label {
	case ViewAllMail:
		from, args, filter = `FROM messages m`, nil, notSpamOrTrash
	case ViewSnoozed:
		from, args, filter = `FROM messages m JOIN ai_results z ON z.message_id = m.id AND z.kind = 'snooze'`, nil, notSpamOrTrash
	case ViewScheduled:
		from, args = `FROM messages m JOIN meta z ON z.key = 'sendat:' || m.id`, nil
	case "SPAM", "TRASH":
	default:
		filter = notSpamOrTrash
	}
	args = append(args, whereArgs...)
	args = append(args, afterArgs...)
	args = append(args, limit+1)
	rows, err := s.db.Query(`SELECT `+summaryColumns+` `+from+`
		WHERE `+filter+` AND `+where+` AND `+opts.filterSQL()+` AND `+afterCond+`
		ORDER BY `+order+`
		LIMIT ?`, args...)
	if err != nil {
		return nil, "", err
	}
	msgs, err := scanSummaries(rows)
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(msgs) > limit {
		msgs = msgs[:limit]
		next = opts.cursorAfter(msgs[len(msgs)-1])
	}
	return msgs, next, nil
}

// Search does a full-text search over subject, sender and snippet, excluding
// spam and trash. Every word must match (as a prefix), newest first.
func (s *Store) Search(query string, limit int) ([]MessageSummary, error) {
	match := ftsQuery(query)
	if match == "" {
		return []MessageSummary{}, nil
	}
	rows, err := s.db.Query(`SELECT `+summaryColumns+`
		FROM messages_fts f
		JOIN messages m ON m.rowid = f.rowid
		WHERE messages_fts MATCH ?
		  AND NOT EXISTS (SELECT 1 FROM message_labels x
		                  WHERE x.message_id = m.id AND x.label_id IN ('SPAM', 'TRASH'))
		ORDER BY m.date DESC, m.id DESC
		LIMIT ?`, match, limit)
	if err != nil {
		return nil, err
	}
	return scanSummaries(rows)
}

// ftsQuery turns free text into a safe FTS5 query: each word becomes a quoted
// prefix term, so user input can never be parsed as FTS syntax.
func ftsQuery(q string) string {
	words := strings.FieldsFunc(q, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && r != '@' && r != '.' && r != '_' && r != '-'
	})
	terms := make([]string, 0, len(words))
	for _, w := range words {
		w = strings.Trim(w, ".-_")
		if w == "" {
			continue
		}
		terms = append(terms, `"`+strings.ReplaceAll(w, `"`, `""`)+`"*`)
	}
	return strings.Join(terms, " ")
}

// --- bodies ---

// HasMessage reports whether a message is in the local cache.
func (s *Store) HasMessage(id string) (bool, error) {
	var ok bool
	err := s.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM messages WHERE id = ?)`, id).Scan(&ok)
	return ok, err
}

// GetBody returns a cached parsed message with current labels applied.
func (s *Store) GetBody(id string) (MessageDetail, bool, error) {
	var raw string
	err := s.db.QueryRow(`SELECT detail_json FROM message_bodies WHERE id = ?`, id).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return MessageDetail{}, false, nil
	}
	if err != nil {
		return MessageDetail{}, false, err
	}
	var d MessageDetail
	if err := json.Unmarshal([]byte(raw), &d); err != nil {
		return MessageDetail{}, false, nil // corrupt entry: refetch
	}
	err = s.db.QueryRow(`SELECT
		EXISTS(SELECT 1 FROM message_labels WHERE message_id = ? AND label_id = 'UNREAD'),
		EXISTS(SELECT 1 FROM message_labels WHERE message_id = ? AND label_id = 'STARRED')`, id, id).
		Scan(&d.Unread, &d.Starred)
	if err != nil {
		return MessageDetail{}, false, err
	}
	d.Labels, err = s.MessageLabels(id)
	return d, err == nil, err
}

// PutBody caches a parsed message. It's a no-op if the message row isn't cached.
func (s *Store) PutBody(d MessageDetail) error {
	b, err := json.Marshal(d)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(`INSERT INTO message_bodies(id, detail_json, fetched_at)
		SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?)
		ON CONFLICT(id) DO UPDATE SET detail_json = excluded.detail_json, fetched_at = excluded.fetched_at`,
		d.ID, string(b), time.Now().UnixMilli(), d.ID)
	if err != nil {
		return err
	}
	return s.PutAIResult(kindAttach, d.ID, flag(len(d.Attachments) > 0))
}

// --- labels ---

// Label is a Gmail label (system or user-created).
type Label struct {
	Account    string `json:"account"` // whose label it is ("" for Gmail's own in the combined list)
	ID         string `json:"id"`
	Name       string `json:"name"`
	Type       string `json:"type"` // "system" | "user"
	Background string `json:"background"`
	TextColor  string `json:"textColor"`
}

// ReplaceLabels stores the full label list. It reports whether anything changed.
func (s *Store) ReplaceLabels(labels []Label) (bool, error) {
	before, err := s.ListLabels()
	if err != nil {
		return false, err
	}
	if labelsEqual(before, labels) {
		return false, nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM labels`); err != nil {
		return false, err
	}
	for _, l := range labels {
		if _, err := tx.Exec(`INSERT INTO labels(id, name, type, background, text_color) VALUES(?, ?, ?, ?, ?)`,
			l.ID, l.Name, l.Type, l.Background, l.TextColor); err != nil {
			return false, err
		}
	}
	return true, tx.Commit()
}

// ListLabels returns all labels sorted by name (case-insensitive).
func (s *Store) ListLabels() ([]Label, error) {
	rows, err := s.db.Query(`SELECT id, name, type, background, text_color FROM labels ORDER BY name COLLATE NOCASE, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Label{}
	for rows.Next() {
		var l Label
		if err := rows.Scan(&l.ID, &l.Name, &l.Type, &l.Background, &l.TextColor); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// MessageLabels returns the labels currently on a cached message.
func (s *Store) MessageLabels(id string) ([]string, error) {
	rows, err := s.db.Query(`SELECT label_id FROM message_labels WHERE message_id = ? ORDER BY label_id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var l string
		if err := rows.Scan(&l); err != nil {
			return nil, err
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

func labelsEqual(a, b []Label) bool {
	if len(a) != len(b) {
		return false
	}
	byID := make(map[string]Label, len(a))
	for _, l := range a {
		byID[l.ID] = l
	}
	for _, l := range b {
		if byID[l.ID] != l {
			return false
		}
	}
	return true
}

// --- AI results ---

// GetAIResults returns cached AI results of one kind (JSON) for the given
// message ids that have one.
func (s *Store) GetAIResults(kind string, ids []string) (map[string]string, error) {
	out := make(map[string]string, len(ids))
	const chunk = 500
	for start := 0; start < len(ids); start += chunk {
		part := ids[start:min(start+chunk, len(ids))]
		args := make([]any, 0, len(part)+1)
		args = append(args, kind)
		for _, id := range part {
			args = append(args, id)
		}
		rows, err := s.db.Query(`SELECT message_id, result FROM ai_results
			WHERE kind = ? AND message_id IN (?`+strings.Repeat(",?", len(part)-1)+`)`, args...)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id, result string
			if err := rows.Scan(&id, &result); err != nil {
				rows.Close()
				return nil, err
			}
			out[id] = result
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// PutAIResult caches an AI result for a message. Messages that are no longer
// cached are skipped (the foreign key would reject them).
func (s *Store) PutAIResult(kind, id, result string) error {
	_, err := s.db.Exec(`INSERT INTO ai_results(message_id, kind, result, created_at)
		SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?)
		ON CONFLICT(message_id, kind) DO UPDATE SET result = excluded.result, created_at = excluded.created_at`,
		id, kind, result, time.Now().UnixMilli(), id)
	return err
}
