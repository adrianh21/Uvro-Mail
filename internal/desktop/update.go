package desktop

import (
	"context"
	"errors"
	"log"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/github"
)

// Releases are published here by .github/workflows/release.yml.
const releaseRepository = "adrianh21/Uvro-Mail"

// releasePublicKey pins the key that release signatures are verified against
// (ed25519, PEM-encoded). While it is empty, a release that carries only a
// SHA256SUMS digest still installs, and that digest is published next to the
// binary it describes - so anyone who can publish a release can replace both.
// Set this to the public half of the release signing key and sign SHA256SUMS
// in the release workflow.
var releasePublicKey []byte

const (
	firstCheckDelay = 30 * time.Second
	checkInterval   = 6 * time.Hour
)

// EventUpdateStatus carries an UpdateStatus whenever it changes.
const EventUpdateStatus = "update:status"

func init() {
	application.RegisterEvent[UpdateStatus](EventUpdateStatus)
}

// UpdateStatus describes where updating stands.
type UpdateStatus struct {
	// Version is the running version, or "dev" for a local build.
	Version string `json:"version"`
	// Enabled is false for local builds, which don't update themselves.
	Enabled bool `json:"enabled"`
	// State is "idle", "checking", "up-to-date", "downloading", "ready",
	// "restarting" or "error".
	State string `json:"state"`
	// Available is the version found by the last check, if newer.
	Available string `json:"available,omitempty"`
	// Notes are that release's notes (Markdown).
	Notes string `json:"notes,omitempty"`
	// Error is why the last check or download failed.
	Error string `json:"error,omitempty"`
	// CheckedAt is when the last check finished (Unix ms), or 0.
	CheckedAt int64 `json:"checkedAt"`
}

// UpdateService checks GitHub releases for a newer Uvro Mail, downloads it
// in the background and swaps it in when the user restarts.
type UpdateService struct {
	tray *TrayService

	busy sync.Mutex // one check/download at a time
	// restarting is set once a restart has begun. Only one may: each starts
	// a helper that swaps the program file once Uvro Mail exits, and two of
	// them racing on the same files can leave no program behind.
	restarting atomic.Bool
	// restart is the updater's Restart (replaced in tests).
	restart func(context.Context) error

	mu     sync.Mutex
	up     *updater.Updater
	emit   func(name string, data any)
	status UpdateStatus
}

// NewUpdateService returns the service for the given version ("dev" turns
// updating off). tray is told when a restart is quitting the app, so
// close-to-tray doesn't keep it running.
func NewUpdateService(version string, tray *TrayService) *UpdateService {
	return &UpdateService{
		tray:   tray,
		status: UpdateStatus{Version: version, Enabled: version != "dev" && version != "", State: "idle"},
	}
}

// StartUpdates configures the updater and checks shortly after startup and
// then every few hours. It's a function rather than a method so it isn't
// offered to the frontend.
func StartUpdates(u *UpdateService, app *application.App) {
	emit := func(name string, data any) { app.Event.Emit(name, data) }
	if err := u.configure(app.Updater, emit, ""); err != nil {
		log.Printf("updates: %v", err)
		return
	}
	if !u.Status().Enabled {
		return
	}
	go func() {
		time.Sleep(firstCheckDelay)
		for {
			if _, err := u.CheckForUpdates(context.Background()); err != nil {
				log.Printf("updates: %v", err)
			}
			time.Sleep(checkInterval)
		}
	}()
}

// configure sets up up to check GitHub releases (githubAPI overrides
// https://api.github.com, for tests). Updating is turned off if that fails.
func (u *UpdateService) configure(up *updater.Updater, emit func(string, any), githubAPI string) error {
	u.mu.Lock()
	u.up, u.emit = up, emit
	enabled, version := u.status.Enabled, u.status.Version
	u.mu.Unlock()
	if !enabled {
		return nil
	}
	provider, err := github.New(github.Config{
		Repository:    releaseRepository,
		BaseURL:       githubAPI,
		ChecksumAsset: "SHA256SUMS",
	})
	if err == nil {
		err = up.Init(updater.Config{
			CurrentVersion: version,
			Providers:      []updater.Provider{provider},
			PublicKey:      releasePublicKey,
		})
	}
	if err == nil && len(releasePublicKey) == 0 {
		log.Printf("updates: no signing key is pinned, so releases are only checked against a checksum published beside them")
	}
	if err != nil {
		u.update(func(s *UpdateStatus) { s.Enabled = false })
	}
	return err
}

// Status returns where updating stands.
func (u *UpdateService) Status() UpdateStatus {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.status
}

// CheckForUpdates looks for a newer release and, if there is one,
// downloads it so it's ready to install on restart.
func (u *UpdateService) CheckForUpdates(ctx context.Context) (UpdateStatus, error) {
	if !u.Status().Enabled {
		return u.Status(), nil
	}
	if !u.busy.TryLock() {
		return u.Status(), nil // already checking or downloading
	}
	defer u.busy.Unlock()
	if s := u.Status().State; s == "ready" || s == "restarting" {
		return u.Status(), nil // already downloaded; waiting for a restart
	}
	up := u.updater()

	u.update(func(s *UpdateStatus) { s.State, s.Error = "checking", "" })
	ctx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	rel, err := up.Check(ctx)
	now := time.Now().UnixMilli()
	if err != nil {
		return u.fail(err)
	}
	if rel == nil {
		return u.update(func(s *UpdateStatus) {
			s.State, s.Available, s.Notes, s.CheckedAt = "up-to-date", "", "", now
		}), nil
	}
	u.update(func(s *UpdateStatus) {
		s.State, s.Available, s.Notes, s.CheckedAt = "downloading", rel.Version, rel.Notes, now
	})
	if err := up.DownloadAndInstall(ctx); err != nil {
		return u.fail(err)
	}
	return u.update(func(s *UpdateStatus) { s.State = "ready" }), nil
}

// RestartToUpdate quits and relaunches Uvro Mail on the downloaded version.
// Asking again while a restart is under way does nothing.
func (u *UpdateService) RestartToUpdate(ctx context.Context) error {
	if u.Status().State != "ready" {
		if u.restarting.Load() {
			return nil
		}
		return errors.New("no update is ready to install")
	}
	if !u.restarting.CompareAndSwap(false, true) {
		return nil
	}
	u.update(func(s *UpdateStatus) { s.State = "restarting" })
	// Quitting must not be turned into hiding in the tray.
	u.tray.quitting.Store(true)
	restart := u.restart
	if restart == nil {
		restart = u.updater().Restart
	}
	if err := restart(ctx); err != nil {
		u.tray.quitting.Store(false)
		u.update(func(s *UpdateStatus) { s.State = "ready" })
		u.restarting.Store(false)
		return err
	}
	return nil
}

func (u *UpdateService) updater() *updater.Updater {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.up
}

func (u *UpdateService) fail(err error) (UpdateStatus, error) {
	return u.update(func(s *UpdateStatus) {
		s.State, s.Error, s.CheckedAt = "error", err.Error(), time.Now().UnixMilli()
	}), err
}

// update changes the status and tells the frontend.
func (u *UpdateService) update(change func(*UpdateStatus)) UpdateStatus {
	u.mu.Lock()
	change(&u.status)
	s, emit := u.status, u.emit
	u.mu.Unlock()
	if emit != nil {
		emit(EventUpdateStatus, s)
	}
	return s
}
