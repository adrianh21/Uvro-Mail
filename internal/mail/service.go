// Package mail is the Gmail backend exposed to the frontend as a Wails service.
package mail

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	netmail "net/mail"

	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	aopt "github.com/anthropics/anthropic-sdk-go/v2/option"
	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/oauth2"
	"google.golang.org/api/calendar/v3"
	"google.golang.org/api/gmail/v1"
	"google.golang.org/api/option"
	"google.golang.org/api/people/v1"
)

const (
	defaultPageSize = 50
	maxPageSize     = 5000 // the list reloads every loaded row after a sync
	searchLimit     = 100

	EventSyncStatus  = "sync:status"
	EventMailChanged = "mail:changed"
)

func init() {
	application.RegisterEvent[SyncStatus]("sync:status")
	application.RegisterEvent[int64]("mail:changed")
}

// MessageSummary is one row in a message list.
type MessageSummary struct {
	// Account is whose message it is (with several accounts).
	Account   string `json:"account"`
	ID        string `json:"id"`
	ThreadID  string `json:"threadId"`
	FromName  string `json:"fromName"`
	FromEmail string `json:"fromEmail"`
	Subject   string `json:"subject"`
	Snippet   string `json:"snippet"`
	Date      int64  `json:"date"` // unix milliseconds
	Unread    bool   `json:"unread"`
	Starred   bool   `json:"starred"`
	// To lists the recipients of sent mail (names where known).
	To string `json:"to"`
	// Labels is filled when reading from the cache.
	Labels []string `json:"labels"`
	// Thread is set when the row stands for a conversation; Unread, Starred
	// and Labels are then the whole conversation's.
	Thread *Thread `json:"thread"`
	// Security is "danger" or "warning" when the security checks (or
	// Claude) flagged the message, else "". For a conversation, the worst.
	Security string `json:"security"`
	// Attachments is set when the message has attached files. For a
	// conversation, when any of its messages does.
	Attachments bool `json:"attachments"`
	// Code is a one-time code in the subject or preview, for copying
	// straight from the list.
	Code string `json:"code"`
	// SnoozedUntil is when a snoozed message comes back (unix ms), else 0.
	SnoozedUntil int64 `json:"snoozedUntil"`
	// Muted is set when the conversation is muted: new replies skip the
	// inbox.
	Muted bool `json:"muted"`
	// ScheduledAt is when a scheduled draft will be sent (unix ms), else 0.
	ScheduledAt int64 `json:"scheduledAt"`
}

// InboxPage is a page of messages plus the cursor for the next page.
type InboxPage struct {
	Messages      []MessageSummary `json:"messages"`
	NextPageToken string           `json:"nextPageToken"`
}

// account is one Gmail account: its sign-in, its cache and the background
// work that keeps them current. MailService holds the accounts.
type account struct {
	scheduleMu sync.Mutex
	// key names the account in the IDs the app sees ("1", "2"…); "" in tests.
	key      string
	mu       sync.Mutex
	gm       *gmail.Service
	pp       *people.Service    // contacts, for their photos
	cal      *calendar.Service  // Google Calendar
	tokens   oauth2.TokenSource // the sign-in, to ask Google what it may do
	email    string
	store    *Store
	syncer   *syncer
	syncCtx  context.Context // cancelled on sign-out/shutdown
	stopSync context.CancelFunc
	syncDone chan struct{}
	trigger  chan struct{}
	bg       sync.WaitGroup // the background loops of the current session
	outbox   outbox

	// draftAttachments is what was last saved with each Gmail draft, so an
	// autosave that only changed the text needn't be sent the files again.
	draftAttachments sync.Map

	autoSecurityAI atomic.Bool
	aiNewSenders   atomic.Bool // ask Claude about suspicious new mail
	scanMu         sync.Mutex  // one security scan of new mail at a time

	notifier notifier // shared by the accounts; nil when notifications are unavailable

	aiOpts      []aopt.RequestOption              // test hook: extra Claude client options (base URL)
	aiEndpoints map[string]string                 // test hook: other providers' API roots
	aiHTTP      *http.Client                      // for other providers; nil means http.DefaultClient
	choosePath  func(name string) (string, error) // test hook: replaces the Save dialog

	// envelopes keeps recently opened messages for attachment previews.
	envelopes envelopeCache

	contactPhotos atomic.Bool   // show contact photos (a preference)
	calendarOn    atomic.Bool   // the calendar is turned on (a preference)
	peopleOn      atomic.Bool   // Google contacts are turned on (a preference)
	photoPoke     chan struct{} // wakes the contact photos loop
	// calendarLoop keeps the calendar's copy and reminders going while
	// signed in (set by the calAccount).
	calendarLoop func(context.Context)
	// onSyncStatus is told the account's sync state (MailService pushes all
	// accounts' together); nil pushes it as it is.
	onSyncStatus func(SyncStatus)
	// onChange is told when the account signs in or out, or its name changes.
	onChange func()

	calA    *calAccount    // its calendar
	peopleA *peopleAccount // its contacts
}

func newAccount(key string) *account {
	return &account{key: key, photoPoke: make(chan struct{}, 1)}
}

// open opens the account's cache and restores its sign-in. A sign-in that
// can't be restored (offline, revoked) leaves it signed out, to sign in again.
func (m *account) open(ctx context.Context) error {
	path, err := StorePath(m.key)
	if err != nil {
		return err
	}
	store, err := OpenStore(path)
	if err != nil {
		return fmt.Errorf("open mail cache: %w", err)
	}
	m.store = store
	if email, err := store.Account(); err == nil && email != "" {
		m.mu.Lock()
		m.email = email
		m.mu.Unlock()
	}

	cfg, err := loadOAuthConfig()
	if err != nil {
		return nil
	}
	tok, err := loadToken(m.key)
	if err != nil {
		return nil
	}
	if err := m.connect(ctx, cfg, tok); err != nil {
		log.Printf("restore session of account %s: %v", m.key, err)
	}
	return nil
}

// shutdown stops background sync, sends what's still queued and closes the
// cache.
func (m *account) shutdown() error {
	// Events need the main thread, which is waiting here.
	m.outbox.mu.Lock()
	m.outbox.quiet = true
	m.outbox.mu.Unlock()
	m.stopSyncLoop()
	if err := m.flushOutbox(); err != nil {
		log.Printf("send on exit: %v", err)
	}
	if m.store != nil {
		return m.store.Close()
	}
	return nil
}

// signedIn tells whether the account is connected to Gmail.
func (m *account) signedIn() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.gm != nil
}

// address is the account's Gmail address, known before it's signed in.
func (m *account) address() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.email
}

// scopesNow are the scopes a sign-in must ask for besides Gmail, so that
// signing in again doesn't drop what the features turned on need.
func (m *account) scopesNow(extra ...string) []string {
	if m.contactPhotos.Load() {
		extra = append(extra, contactScopes...)
	}
	if m.calendarOn.Load() {
		extra = append(extra, calendarScopes...)
	}
	if m.peopleOn.Load() {
		extra = append(extra, peopleScopes...)
	}
	slices.Sort(extra)
	return slices.Compact(extra)
}

// signIn runs the Google sign-in for this account (its address picked in
// advance), asking for the Gmail access, what the features turned on need
// and extra scopes, and starts using the new sign-in.
func (m *account) signIn(ctx context.Context, extra ...string) error {
	cfg, err := loadOAuthConfig(m.scopesNow(extra...)...)
	if err != nil {
		return err
	}
	email := m.address()
	tok, err := runLoopbackFlow(ctx, cfg, signInFor{hint: email, choose: email == ""}, application.Get().Browser.OpenURL)
	if err != nil {
		return err
	}
	if email != "" {
		got, err := profileAddress(ctx, cfg, tok)
		if err != nil {
			return err
		}
		if !strings.EqualFold(got, email) {
			return fmt.Errorf("you signed in as %s; sign in as %s to use this account", got, email)
		}
	}
	return m.useSignIn(ctx, cfg, tok)
}

// useSignIn keeps a new sign-in and starts using it.
func (m *account) useSignIn(ctx context.Context, cfg *oauth2.Config, tok *oauth2.Token) error {
	if err := saveToken(m.key, tok); err != nil {
		return fmt.Errorf("save token to credential store: %w", err)
	}
	return m.connect(ctx, cfg, tok)
}

// signOut sends what's still queued, stops syncing, deletes the local mail
// cache and forgets the sign-in.
func (m *account) signOut() error {
	if err := m.flushOutbox(); err != nil {
		return err
	}
	m.stopSyncLoop()
	clearScheduleFailures()
	m.envelopes.forget()
	m.mu.Lock()
	m.gm, m.pp, m.cal, m.syncer, m.tokens = nil, nil, nil, nil, nil
	m.mu.Unlock()
	if err := m.store.Reset(); err != nil {
		return err
	}
	if err := deleteToken(m.key); err != nil {
		return err
	}
	m.changed()
	return nil
}

// changed tells MailService the account signed in or out or was renamed.
func (m *account) changed() {
	if m.onChange != nil {
		m.onChange()
	}
}

// profileAddress is the Gmail address a sign-in is for.
func profileAddress(ctx context.Context, cfg *oauth2.Config, tok *oauth2.Token) (string, error) {
	gm, err := gmail.NewService(ctx, option.WithHTTPClient(cfg.Client(ctx, tok)))
	if err != nil {
		return "", err
	}
	p, err := gm.Users.GetProfile("me").Context(ctx).Do()
	if err != nil {
		return "", fmt.Errorf("fetch Gmail profile: %w", err)
	}
	return p.EmailAddress, nil
}

// Search finds cached messages by subject, sender or snippet.
func (m *account) Search(query string) ([]MessageSummary, error) {
	return m.store.Search(query, searchLimit)
}

// SyncNow asks the background sync to run right away.
func (m *account) SyncNow() {
	m.mu.Lock()
	trigger := m.trigger
	m.mu.Unlock()
	if trigger == nil {
		return
	}
	select {
	case trigger <- struct{}{}:
	default: // a sync is already queued
	}
}

// GetSyncStatus returns the current sync state.
func (m *account) GetSyncStatus() SyncStatus {
	m.mu.Lock()
	s := m.syncer
	m.mu.Unlock()
	if s == nil {
		return SyncStatus{State: "idle"}
	}
	return s.Status()
}

// --- internals ---

func (m *account) connect(ctx context.Context, cfg *oauth2.Config, tok *oauth2.Token) error {
	tokens := newPersistingSource(m.key, cfg, tok)
	httpClient := oauth2.NewClient(context.Background(), tokens)
	gm, err := gmail.NewService(ctx, option.WithHTTPClient(httpClient))
	if err != nil {
		return err
	}
	pp, err := newPeople(ctx, httpClient)
	if err != nil {
		return err
	}
	cal, err := calendar.NewService(ctx, option.WithHTTPClient(httpClient))
	if err != nil {
		return err
	}
	profile, err := gm.Users.GetProfile("me").Context(ctx).Do()
	if err != nil {
		return fmt.Errorf("fetch Gmail profile: %w", err)
	}
	if err := m.store.EnsureAccount(profile.EmailAddress); err != nil {
		return fmt.Errorf("prepare mail cache: %w", err)
	}

	m.stopSyncLoop()
	onStatus := m.onSyncStatus
	if onStatus == nil {
		onStatus = emit[SyncStatus](EventSyncStatus)
	}
	s := newSyncer(gm, m.store, onStatus, func() {
		emit[int64](EventMailChanged)(time.Now().UnixMilli())
	})
	loopCtx, cancel := context.WithCancel(context.Background())
	s.onNew = func(msgs []MessageSummary) {
		msgs = m.muteArrivals(loopCtx, msgs)
		if len(msgs) == 0 {
			return
		}
		m.announceNew(msgs)
		go m.scanNewMail(loopCtx, msgs)
	}
	done := make(chan struct{})
	trigger := make(chan struct{}, 1)

	m.mu.Lock()
	m.gm, m.pp, m.cal, m.email, m.syncer, m.tokens = gm, pp, cal, profile.EmailAddress, s, tokens
	m.syncCtx, m.stopSync, m.syncDone, m.trigger = loopCtx, cancel, done, trigger
	m.mu.Unlock()

	m.bg.Add(7)
	go func() {
		defer m.bg.Done()
		defer close(done)
		s.Run(loopCtx, trigger)
	}()
	go func() { defer m.bg.Done(); m.runSnoozes(loopCtx) }()
	go func() { defer m.bg.Done(); m.runScheduled(loopCtx) }()
	go func() { defer m.bg.Done(); m.refreshAccountName(loopCtx) }()
	go func() { defer m.bg.Done(); s.flagAttachments(loopCtx) }()
	go func() { defer m.bg.Done(); m.runContactPhotos(loopCtx) }()
	go func() {
		defer m.bg.Done()
		if m.calendarLoop != nil {
			m.calendarLoop(loopCtx)
		}
	}()
	m.changed()
	return nil
}

func (m *account) stopSyncLoop() {
	m.mu.Lock()
	cancel, done := m.stopSync, m.syncDone
	m.syncCtx, m.stopSync, m.syncDone, m.trigger = nil, nil, nil, nil
	m.mu.Unlock()
	if cancel != nil {
		cancel()
		<-done
	}
	// Wait for the other loops too, so none of them can still call Gmail or
	// write to the cache after signing out or shutting down.
	m.bg.Wait()
}

func (m *account) client() (*gmail.Service, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.gm == nil {
		return nil, errors.New("not signed in")
	}
	return m.gm, nil
}

// emit returns a function that sends a typed Wails event (no-op outside the app).
func emit[T any](name string) func(T) {
	return func(v T) {
		if app := application.Get(); app != nil {
			app.Event.Emit(name, v)
		}
	}
}

func summarize(msg *gmail.Message) MessageSummary {
	s := MessageSummary{
		ID:       msg.Id,
		ThreadID: msg.ThreadId,
		Snippet:  msg.Snippet,
		Date:     msg.InternalDate,
		Unread:   slices.Contains(msg.LabelIds, "UNREAD"),
		Starred:  slices.Contains(msg.LabelIds, "STARRED"),
	}
	if msg.Payload != nil {
		// Until the body is downloaded, a "mixed" message is taken to have
		// attachments (what Gmail's has:attachment goes by too).
		s.Attachments = strings.EqualFold(msg.Payload.MimeType, "multipart/mixed")
		for _, h := range msg.Payload.Headers {
			switch h.Name {
			case "Subject":
				s.Subject = h.Value
			case "From":
				if addr, err := netmail.ParseAddress(h.Value); err == nil {
					s.FromName, s.FromEmail = addr.Name, addr.Address
				} else if list, lerr := netmail.ParseAddressList(h.Value); lerr == nil && len(list) > 0 {
					s.FromName, s.FromEmail = list[0].Name, list[0].Address
				} else {
					s.FromName = h.Value
				}
			}
		}
	}
	if s.FromName == "" {
		s.FromName = s.FromEmail
	}
	return s
}
