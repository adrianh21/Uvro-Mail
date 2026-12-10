package mail

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// MailService is what the app talks to: it holds your Gmail accounts, sends
// each request to the account it's about and puts the accounts' mail
// together for the combined views (the inbox of all accounts).

const (
	// EventAccounts is pushed when an account is added, removed, signs in or
	// out, or its name changes.
	EventAccounts = "accounts:changed"

	accountsFileName = "accounts.json"
)

func init() {
	application.RegisterEvent[[]AccountInfo](EventAccounts)
}

// AccountInfo describes one of your accounts.
type AccountInfo struct {
	Key   string `json:"key"` // what its IDs start with ("1", "2"…)
	Email string `json:"email"`
	Name  string `json:"name"` // your name, as Gmail shows it ("" if unknown)
	// SignedIn is false when its sign-in couldn't be restored (revoked, or
	// offline when the app started): sign in again to use it.
	SignedIn bool `json:"signedIn"`
}

// Status reports whether credentials exist and which accounts are signed in.
type Status struct {
	HasCredentials  bool   `json:"hasCredentials"`
	CredentialsPath string `json:"credentialsPath"`
	// SignedIn is set when at least one account is.
	SignedIn bool          `json:"signedIn"`
	Accounts []AccountInfo `json:"accounts"`
}

// MailService holds the accounts.
type MailService struct {
	mu       sync.Mutex
	accounts []*account // in the order they were added
	adding   sync.Mutex // one sign-in at a time

	notifier     notifier
	stopNotifier func() error

	prefs prefs

	syncMu   sync.Mutex
	lastSync SyncStatus // what was last pushed
}

// prefs are the preferences that hold for every account, so an account added
// later gets them too.
type prefs struct {
	mu             sync.Mutex
	contactPhotos  bool
	autoSecurityAI bool
	aiNewSenders   bool
	calendarOn     bool
	reminders      bool
	visibility     map[string]bool // tagged calendar IDs
	peopleOn       bool
}

func NewService() *MailService { return &MailService{} }

// ServiceStartup opens every account's cache and restores its sign-in.
// Failures to restore are non-fatal: the account shows as signed out.
func (s *MailService) ServiceStartup(ctx context.Context, opts application.ServiceOptions) error {
	s.notifier, s.stopNotifier = startNotifications(ctx, opts)
	saved, err := loadAccountList()
	if err != nil {
		if !errors.Is(err, errNoAccountList) {
			log.Printf("accounts: %v", err)
		}
		saved = []savedAccount{{Key: firstAccountKey}}
	}
	accounts := make([]*account, len(saved))
	for i, e := range saved {
		accounts[i] = s.newAccount(e.Key)
		accounts[i].onChange = nil // until they're all open
	}
	// Restoring a sign-in asks Gmail who it is: do the accounts together.
	errs := make([]error, len(accounts))
	var wg sync.WaitGroup
	for i, a := range accounts {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs[i] = a.open(ctx)
		}()
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			for _, a := range accounts {
				if a.store != nil {
					a.store.Close()
				}
			}
			return fmt.Errorf("account %s: %w", saved[i].Email, err)
		}
	}
	s.mu.Lock()
	s.accounts = accounts
	s.mu.Unlock()
	for _, a := range accounts {
		a.onChange = s.accountsChanged
	}
	if err := saveAccountList(s.infos()); err != nil {
		log.Printf("accounts: %v", err)
	}
	return nil
}

// ServiceShutdown stops every account's background work, sends what's still
// queued and closes the caches.
func (s *MailService) ServiceShutdown() error {
	var errs []error
	for _, a := range s.all() {
		errs = append(errs, a.shutdown())
	}
	if s.stopNotifier != nil {
		if err := s.stopNotifier(); err != nil {
			log.Printf("stop notifications: %v", err)
		}
	}
	return errors.Join(errs...)
}

// newAccount makes an account with the app-wide preferences, its calendar
// and contacts.
func (s *MailService) newAccount(key string) *account {
	a := newAccount(key)
	a.notifier = s.notifier
	a.onSyncStatus = func(SyncStatus) { s.pushSync() }
	a.onChange = s.accountsChanged
	a.calA = newCalAccount(a)
	a.peopleA = newPeopleAccount(a, a.calA)
	p := &s.prefs
	p.mu.Lock()
	a.contactPhotos.Store(p.contactPhotos)
	a.autoSecurityAI.Store(p.autoSecurityAI)
	a.aiNewSenders.Store(p.autoSecurityAI && p.aiNewSenders)
	a.calendarOn.Store(p.calendarOn)
	a.calA.reminders.Store(p.reminders)
	if p.visibility != nil {
		a.calA.visibility = visibilityFor(key, p.visibility)
	}
	a.peopleOn.Store(p.peopleOn)
	p.mu.Unlock()
	return a
}

// all is the accounts, in order.
func (s *MailService) all() []*account {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.accounts)
}

// live is the signed-in accounts, in order.
func (s *MailService) live() []*account {
	var out []*account
	for _, a := range s.all() {
		if a.signedIn() {
			out = append(out, a)
		}
	}
	return out
}

// byKey finds an account.
func (s *MailService) byKey(key string) (*account, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, a := range s.accounts {
		if a.key == key {
			return a, nil
		}
	}
	if len(s.accounts) == 0 {
		return nil, errNotSignedIn
	}
	return nil, errors.New("that account was removed")
}

// route finds the account an ID belongs to, and the ID as the account knows
// it.
func (s *MailService) route(id string) (*account, string, error) {
	key, own, ok := splitID(id)
	if !ok {
		return nil, "", fmt.Errorf("unknown ID %q", id)
	}
	a, err := s.byKey(key)
	return a, own, err
}

// sender is the account to send from or work in: the one named, else the
// first signed in.
func (s *MailService) sender(key string) (*account, error) {
	if key != "" {
		return s.byKey(key)
	}
	if live := s.live(); len(live) > 0 {
		return live[0], nil
	}
	return nil, errNotSignedIn
}

// group sorts IDs by account, keeping their order, and strips the tags.
func (s *MailService) group(ids []string) ([]*account, map[*account][]string, error) {
	var order []*account
	byAccount := map[*account][]string{}
	for _, id := range ids {
		a, own, err := s.route(id)
		if err != nil {
			return nil, nil, err
		}
		if _, seen := byAccount[a]; !seen {
			order = append(order, a)
		}
		byAccount[a] = append(byAccount[a], own)
	}
	return order, byAccount, nil
}

// each runs f for the IDs of each account they belong to.
func (s *MailService) each(ids []string, f func(a *account, own []string) error) error {
	order, byAccount, err := s.group(ids)
	if err != nil {
		return err
	}
	for _, a := range order {
		if err := f(a, byAccount[a]); err != nil {
			return s.whose(a, err)
		}
	}
	return nil
}

// whose says which account an error is about, when there are several.
func (s *MailService) whose(a *account, err error) error {
	if err == nil || len(s.all()) < 2 {
		return err
	}
	if email := a.address(); email != "" {
		return fmt.Errorf("%s: %w", email, err)
	}
	return err
}

// infos describes the accounts.
func (s *MailService) infos() []AccountInfo {
	out := []AccountInfo{}
	for _, a := range s.all() {
		info := AccountInfo{Key: a.key, Email: a.address(), SignedIn: a.signedIn()}
		if a.store != nil {
			info.Name, _, _ = a.store.getMeta(metaAccountName)
		}
		out = append(out, info)
	}
	return out
}

// accountsChanged tells the app and keeps the list of accounts.
func (s *MailService) accountsChanged() {
	infos := s.infos()
	if err := saveAccountList(infos); err != nil {
		log.Printf("accounts: %v", err)
	}
	emit[[]AccountInfo](EventAccounts)(infos)
}

// GetStatus reports whether credentials exist and which accounts there are.
func (s *MailService) GetStatus() Status {
	path, _ := CredentialsPath()
	_, statErr := os.Stat(path)
	st := Status{HasCredentials: statErr == nil, CredentialsPath: path, Accounts: s.infos()}
	for _, a := range st.Accounts {
		st.SignedIn = st.SignedIn || a.SignedIn
	}
	return st
}

// OpenConfigFolder creates (if needed) and opens the folder that holds credentials.json.
func (s *MailService) OpenConfigFolder() error {
	dir, err := ConfigDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return application.Get().Browser.OpenFile(dir)
}

// SignIn signs in to an account again (key), or with no key to the first
// account that isn't signed in, adding one when there are none.
func (s *MailService) SignIn(ctx context.Context, key string) (Status, error) {
	if key == "" {
		for _, a := range s.all() {
			if !a.signedIn() {
				key = a.key
				break
			}
		}
	}
	if key == "" {
		return s.AddAccount(ctx)
	}
	a, err := s.byKey(key)
	if err != nil {
		return s.GetStatus(), err
	}
	s.adding.Lock()
	defer s.adding.Unlock()
	err = a.signIn(ctx)
	return s.GetStatus(), err
}

// AddAccount signs in to another Google account and starts syncing it.
func (s *MailService) AddAccount(ctx context.Context) (Status, error) {
	s.adding.Lock()
	defer s.adding.Unlock()
	a, err := s.addAccount(ctx)
	if err != nil || a == nil {
		return s.GetStatus(), err
	}
	s.mu.Lock()
	s.accounts = append(s.accounts, a)
	s.mu.Unlock()
	s.accountsChanged()
	return s.GetStatus(), nil
}

func (s *MailService) addAccount(ctx context.Context) (*account, error) {
	existing := s.all()
	cfg, err := loadOAuthConfig(s.newAccount("").scopesNow()...)
	if err != nil {
		return nil, err
	}
	tok, err := runLoopbackFlow(ctx, cfg, signInFor{choose: len(existing) > 0}, application.Get().Browser.OpenURL)
	if err != nil {
		return nil, err
	}
	email, err := profileAddress(ctx, cfg, tok)
	if err != nil {
		return nil, err
	}
	for _, a := range existing {
		if strings.EqualFold(a.address(), email) {
			if a.signedIn() {
				return nil, fmt.Errorf("%s is already added", email)
			}
			// An account that was signed out: use this sign-in for it.
			return nil, a.useSignIn(ctx, cfg, tok)
		}
	}
	a := s.newAccount(freeKey(existing))
	path, err := StorePath(a.key)
	if err != nil {
		return nil, err
	}
	store, err := OpenStore(path)
	if err != nil {
		return nil, fmt.Errorf("open mail cache: %w", err)
	}
	a.store = store
	if err := store.Reset(); err != nil { // left over from an account removed earlier
		store.Close()
		return nil, err
	}
	if err := a.useSignIn(ctx, cfg, tok); err != nil {
		a.stopSyncLoop()
		store.Close()
		_ = deleteToken(a.key)
		return nil, err
	}
	return a, nil
}

// freeKey is the smallest key no account has.
func freeKey(accounts []*account) string {
	for n := 1; ; n++ {
		key := strconv.Itoa(n)
		if !slices.ContainsFunc(accounts, func(a *account) bool { return a.key == key }) {
			return key
		}
	}
}

// SignOut removes an account: it sends what's still queued, stops syncing,
// deletes its mail cache and forgets its sign-in. Your mail stays in Gmail.
func (s *MailService) SignOut(key string) error {
	a, err := s.byKey(key)
	if err != nil {
		return err
	}
	if err := a.signOut(); err != nil {
		return err
	}
	s.mu.Lock()
	s.accounts = slices.DeleteFunc(s.accounts, func(x *account) bool { return x == a })
	s.mu.Unlock()
	if err := a.store.Close(); err != nil {
		log.Printf("close cache of %s: %v", key, err)
	}
	if key != firstAccountKey { // the first account's file stays, emptied
		removeStoreFiles(key)
	}
	s.pushSync()
	s.accountsChanged()
	return nil
}

func removeStoreFiles(key string) {
	path, err := StorePath(key)
	if err != nil {
		return
	}
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Remove(path + suffix); err != nil && !errors.Is(err, fs.ErrNotExist) {
			log.Printf("remove %s: %v", path+suffix, err)
		}
	}
}

// --- the list of accounts, kept beside credentials.json ---

type savedAccount struct {
	Key   string `json:"key"`
	Email string `json:"email"`
}

var errNoAccountList = errors.New("no list of accounts")

// accountListPath is a test seam.
var accountListPath = func() (string, error) {
	dir, err := ConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, accountsFileName), nil
}

// loadAccountList reads the accounts. Before there were several, the one
// account lived in the first account's cache and sign-in, so with no list
// that one is used.
func loadAccountList() ([]savedAccount, error) {
	path, err := accountListPath()
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return []savedAccount{{Key: firstAccountKey}}, errNoAccountList
	}
	if err != nil {
		return nil, err
	}
	var list []savedAccount
	if err := json.Unmarshal(b, &list); err != nil {
		return nil, fmt.Errorf("read %s: %w", path, err)
	}
	return slices.DeleteFunc(list, func(a savedAccount) bool {
		_, err := strconv.Atoi(a.Key)
		return err != nil
	}), nil
}

func saveAccountList(infos []AccountInfo) error {
	path, err := accountListPath()
	if err != nil {
		return err
	}
	list := make([]savedAccount, len(infos))
	for i, a := range infos {
		list[i] = savedAccount{Key: a.Key, Email: a.Email}
	}
	b, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// --- sync status of all the accounts together ---

func (s *MailService) pushSync() {
	st := s.GetSyncStatus()
	s.syncMu.Lock()
	same := st == s.lastSync
	s.lastSync = st
	s.syncMu.Unlock()
	if !same {
		emit[SyncStatus](EventSyncStatus)(st)
	}
}

// GetSyncStatus is the accounts' sync state together: syncing while any of
// them is, else the first error, else idle. LastSync is the least recent.
func (s *MailService) GetSyncStatus() SyncStatus {
	out := SyncStatus{State: "idle"}
	var errs []string
	for _, a := range s.live() {
		st := a.GetSyncStatus()
		switch st.State {
		case "syncing":
			out.State = "syncing"
			if st.Phase == "initial" || out.Phase == "" {
				out.Phase = st.Phase
			}
			out.Done += st.Done
			out.Total += st.Total
		case "error":
			msg := st.Error
			if len(s.all()) > 1 {
				msg = a.address() + ": " + msg
			}
			errs = append(errs, msg)
		}
		if st.LastSync != 0 && (out.LastSync == 0 || st.LastSync < out.LastSync) {
			out.LastSync = st.LastSync
		}
	}
	if out.State == "idle" && len(errs) > 0 {
		out.State, out.Error = "error", strings.Join(errs, "; ")
	}
	return out
}

// SyncNow asks every account's background sync to run right away.
func (s *MailService) SyncNow() {
	for _, a := range s.live() {
		a.SyncNow()
	}
}

// --- preferences for every account ---

func (s *MailService) setPref(f func(p *prefs)) {
	s.prefs.mu.Lock()
	f(&s.prefs)
	s.prefs.mu.Unlock()
}

// SetAutoSecurityAI turns on asking Claude about suspicious new mail.
func (s *MailService) SetAutoSecurityAI(on, newSenders bool) {
	s.setPref(func(p *prefs) { p.autoSecurityAI, p.aiNewSenders = on, newSenders })
	for _, a := range s.all() {
		a.SetAutoSecurityAI(on, newSenders)
	}
}

// SetContactPhotos turns contact photos on or off.
func (s *MailService) SetContactPhotos(on bool) error {
	s.setPref(func(p *prefs) { p.contactPhotos = on })
	var errs []error
	for _, a := range s.all() {
		errs = append(errs, s.whose(a, a.SetContactPhotos(on)))
	}
	return errors.Join(errs...)
}

// EnableContactPhotos turns on contact photos, signing in to an account
// again where its sign-in doesn't allow them.
func (s *MailService) EnableContactPhotos(ctx context.Context) error {
	s.adding.Lock()
	defer s.adding.Unlock()
	for _, a := range s.live() {
		if err := a.EnableContactPhotos(ctx); err != nil {
			return s.whose(a, err)
		}
	}
	s.setPref(func(p *prefs) { p.contactPhotos = true })
	return nil
}
