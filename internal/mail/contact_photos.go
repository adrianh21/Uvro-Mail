package mail

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"google.golang.org/api/googleapi"
	"google.golang.org/api/option"
	"google.golang.org/api/people/v1"
)

// Contact photos (optional): the photos of people in your Google contacts and
// of people you've emailed ("other contacts", which carry their Google
// profile photo), shown in place of initials. It needs read access to your
// contacts, asked for only when you turn it on.
//
// Which address has which photo is refreshed from the People API once a day;
// a photo itself is downloaded the first time it's shown and kept in the
// cache. Photos come from Google's own servers, never from the sender, so
// nobody learns that you opened their mail.

const (
	// EventContactPhotos is pushed when the photos changed and should be
	// asked for again.
	EventContactPhotos = "contact:photos"

	photoSize          = 96        // pixels; avatars are at most 40 CSS px
	maxPhotoBytes      = 256 << 10 // anything bigger isn't an avatar
	photoDownloads     = 4         // at once
	photosPerRequest   = 100
	photoRefreshEvery  = 24 * time.Hour
	metaPhotosRefresh  = "contact_photos_refreshed"
	peopleFields       = "emailAddresses,photos"
	peoplePageSize     = 1000
	photoClientTimeout = 15 * time.Second
)

// contactScopes are added to the sign-in while contact photos are on.
var contactScopes = []string{people.ContactsReadonlyScope, people.ContactsOtherReadonlyScope}

// ErrPeopleAPIOff means the People API isn't turned on in the user's Google
// Cloud project.
var ErrPeopleAPIOff = errors.New("turn on the People API in your Google Cloud project (APIs & Services → Library → People API), then try again")

func init() {
	application.RegisterEvent[int64](EventContactPhotos)
}

// ContactPhoto is a photo for an address.
type ContactPhoto struct {
	Email       string `json:"email"`
	ContentType string `json:"contentType"`
	Data        []byte `json:"data"`
}

// photoClient downloads the photos. It carries no Google sign-in: the photo
// addresses work without one, and the token must never leave for them.
var photoClient = &http.Client{Timeout: photoClientTimeout}

// SetContactPhotos turns contact photos on or off (the setting lives with
// the app's preferences). Turning them off forgets the photos.
func (m *MailService) SetContactPhotos(on bool) error {
	was := m.contactPhotos.Swap(on)
	if !on {
		if was && m.store != nil {
			return m.store.clearPhotos()
		}
		return nil
	}
	m.pokePhotos()
	return nil
}

// EnableContactPhotos turns contact photos on, asking Google for access to
// your contacts first if this sign-in doesn't have it.
func (m *MailService) EnableContactPhotos(ctx context.Context) error {
	err := m.refreshPhotos(ctx)
	if insufficientScope(err) {
		if err = m.signIn(ctx, contactScopes...); err == nil {
			err = m.refreshPhotos(ctx)
		}
	}
	if err != nil {
		return err
	}
	m.contactPhotos.Store(true)
	return nil
}

// ContactPhotos returns the photos there are for emails, downloading the
// ones not shown before.
func (m *MailService) ContactPhotos(ctx context.Context, emails []string) ([]ContactPhoto, error) {
	if !m.contactPhotos.Load() || m.store == nil {
		return []ContactPhoto{}, nil
	}
	if len(emails) > photosPerRequest {
		emails = emails[:photosPerRequest]
	}
	known, err := m.store.photos(emails)
	if err != nil {
		return nil, err
	}

	out := []ContactPhoto{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	slots := make(chan struct{}, photoDownloads)
	for _, p := range known {
		if p.data != nil {
			if len(p.data) > 0 {
				out = append(out, ContactPhoto{Email: p.email, ContentType: p.contentType, Data: p.data})
			}
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			data, typ, err := downloadPhoto(ctx, p.url)
			if err != nil {
				if ctx.Err() != nil {
					return
				}
				log.Printf("contact photo: %v", err)
				data, typ = []byte{}, "" // don't try again until the next refresh
			}
			if err := m.store.putPhoto(p.email, p.url, typ, data); err != nil {
				log.Printf("contact photo: %v", err)
				return
			}
			if len(data) > 0 {
				mu.Lock()
				out = append(out, ContactPhoto{Email: p.email, ContentType: typ, Data: data})
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	return out, nil
}

// pokePhotos asks the background loop to check whether a refresh is due.
func (m *MailService) pokePhotos() {
	select {
	case m.photoPoke <- struct{}{}:
	default:
	}
}

// runContactPhotos refreshes which addresses have photos once a day while
// contact photos are on.
func (m *MailService) runContactPhotos(ctx context.Context) {
	tick := time.NewTicker(time.Hour)
	defer tick.Stop()
	for {
		if m.contactPhotos.Load() && m.photosDue() {
			if err := m.refreshPhotos(ctx); err != nil && ctx.Err() == nil {
				log.Printf("contact photos: %v", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-m.photoPoke:
		}
	}
}

func (m *MailService) photosDue() bool {
	v, ok, err := m.store.getMeta(metaPhotosRefresh)
	if err != nil || !ok {
		return err == nil
	}
	ms, err := strconv.ParseInt(v, 10, 64)
	return err != nil || time.Since(time.UnixMilli(ms)) >= photoRefreshEvery
}

// refreshPhotos reloads which addresses have photos from the People API.
func (m *MailService) refreshPhotos(ctx context.Context) error {
	m.mu.Lock()
	pp := m.pp
	m.mu.Unlock()
	if pp == nil || m.store == nil {
		return errNotSignedIn
	}
	urls := map[string]string{} // address → photo
	add := func(list []*people.Person) {
		for _, p := range list {
			u := photoURL(p.Photos)
			if u == "" {
				continue
			}
			for _, e := range p.EmailAddresses {
				key := strings.ToLower(strings.TrimSpace(e.Value))
				if _, ok := urls[key]; key != "" && !ok {
					urls[key] = u
				}
			}
		}
	}
	// Your own contacts first: the photo you gave someone wins over theirs.
	err := pp.People.Connections.List("people/me").PersonFields(peopleFields).PageSize(peoplePageSize).
		Pages(ctx, func(r *people.ListConnectionsResponse) error { add(r.Connections); return nil })
	if err == nil {
		err = pp.OtherContacts.List().ReadMask(peopleFields).PageSize(peoplePageSize).
			Sources("READ_SOURCE_TYPE_CONTACT", "READ_SOURCE_TYPE_PROFILE").
			Pages(ctx, func(r *people.ListOtherContactsResponse) error { add(r.OtherContacts); return nil })
	}
	if err != nil {
		if peopleAPIOff(err) {
			return ErrPeopleAPIOff
		}
		if insufficientScope(err) {
			return err // EnableContactPhotos asks for access
		}
		return fmt.Errorf("load contact photos: %w", err)
	}
	changed, err := m.store.setPhotoURLs(urls)
	if err != nil {
		return err
	}
	if err := m.store.setMeta(metaPhotosRefresh, strconv.FormatInt(time.Now().UnixMilli(), 10)); err != nil {
		return err
	}
	if changed {
		emit[int64](EventContactPhotos)(time.Now().UnixMilli())
	}
	return nil
}

// photoURL is the address of a person's own photo at avatar size, "" if
// they only have Google's generated one or it isn't on Google's servers.
func photoURL(list []*people.Photo) string {
	var pick *people.Photo
	for _, p := range list {
		if p == nil || p.Default || p.Url == "" {
			continue
		}
		if pick == nil || (p.Metadata != nil && p.Metadata.Primary) {
			pick = p
		}
	}
	if pick == nil {
		return ""
	}
	u, err := url.Parse(pick.Url)
	if err != nil || u.Scheme != "https" || !strings.HasSuffix(strings.ToLower(u.Hostname()), ".googleusercontent.com") {
		return ""
	}
	q := u.Query()
	q.Set("sz", strconv.Itoa(photoSize))
	u.RawQuery = q.Encode()
	return u.String()
}

// downloadPhoto fetches a photo, accepting only small JPEG, PNG, GIF or WebP
// images (decided from the bytes).
func downloadPhoto(ctx context.Context, u string) ([]byte, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, "", err
	}
	resp, err := photoClient.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, "", fmt.Errorf("download: %s", resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxPhotoBytes+1))
	if err != nil {
		return nil, "", err
	}
	if len(data) > maxPhotoBytes {
		return nil, "", errors.New("photo too big")
	}
	switch t := http.DetectContentType(data); t {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
		return data, t, nil
	default:
		return nil, "", fmt.Errorf("not a photo (%s)", t)
	}
}

// peopleAPIOff tells whether the People API is turned off in the Cloud
// project.
func peopleAPIOff(err error) bool {
	var gerr *googleapi.Error
	if !errors.As(err, &gerr) || gerr.Code != http.StatusForbidden {
		return false
	}
	for _, e := range gerr.Errors {
		if e.Reason == "accessNotConfigured" {
			return true
		}
	}
	msg := strings.ToLower(gerr.Message)
	return strings.Contains(msg, "has not been used in project") || strings.Contains(msg, "service_disabled") ||
		(strings.Contains(msg, "people api") && strings.Contains(msg, "disabled"))
}

// newPeople makes the People API client for a sign-in.
func newPeople(ctx context.Context, httpClient *http.Client) (*people.Service, error) {
	return people.NewService(ctx, option.WithHTTPClient(httpClient))
}

// --- cache ---

type storedPhoto struct {
	email, url, contentType string
	data                    []byte // nil: not downloaded yet; empty: none
}

// photos returns what's known about emails' photos.
func (s *Store) photos(emails []string) ([]storedPhoto, error) {
	var out []storedPhoto
	for _, e := range emails {
		key := strings.ToLower(strings.TrimSpace(e))
		if key == "" {
			continue
		}
		var p storedPhoto
		err := s.db.QueryRow(`SELECT email, url, content_type, data FROM contact_photos WHERE email = ?`, key).
			Scan(&p.email, &p.url, &p.contentType, &p.data)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, nil
}

// putPhoto keeps a downloaded photo, unless the address has a different
// photo by now.
func (s *Store) putPhoto(email, url, contentType string, data []byte) error {
	_, err := s.db.Exec(`UPDATE contact_photos SET content_type = ?, data = ? WHERE email = ? AND url = ?`,
		contentType, data, email, url)
	return err
}

// setPhotoURLs replaces which addresses have photos. A photo is downloaded
// again when its address changed, or if it couldn't be before. It reports
// whether anything shown could change.
func (s *Store) setPhotoURLs(urls map[string]string) (bool, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()
	changed := false
	rows, err := tx.Query(`SELECT email, url FROM contact_photos`)
	if err != nil {
		return false, err
	}
	have := map[string]string{}
	for rows.Next() {
		var e, u string
		if err := rows.Scan(&e, &u); err != nil {
			rows.Close()
			return false, err
		}
		have[e] = u
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return false, err
	}
	for e := range have {
		if _, ok := urls[e]; !ok {
			if _, err := tx.Exec(`DELETE FROM contact_photos WHERE email = ?`, e); err != nil {
				return false, err
			}
			changed = true
		}
	}
	for e, u := range urls {
		if have[e] == u {
			continue
		}
		if _, err := tx.Exec(`INSERT INTO contact_photos(email, url) VALUES(?, ?)
			ON CONFLICT(email) DO UPDATE SET url = excluded.url, content_type = '', data = NULL`, e, u); err != nil {
			return false, err
		}
		changed = true
	}
	// Try the ones that failed again.
	res, err := tx.Exec(`UPDATE contact_photos SET data = NULL WHERE length(data) = 0`)
	if err != nil {
		return false, err
	}
	if n, _ := res.RowsAffected(); n > 0 {
		changed = true
	}
	return changed, tx.Commit()
}

func (s *Store) clearPhotos() error {
	_, err := s.db.Exec(`DELETE FROM contact_photos`)
	if err == nil {
		err = s.deleteMeta(metaPhotosRefresh)
	}
	return err
}
