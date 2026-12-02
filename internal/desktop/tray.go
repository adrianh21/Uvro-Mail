// Package desktop holds window behavior that isn't about mail: keeping the
// app running in the notification area when its window is closed.
package desktop

import (
	"sync"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// TrayService keeps Uvro Mail running in the notification area when its
// window is closed, if the user turned that on. The tray icon is only there
// while the setting is on.
type TrayService struct {
	icon []byte

	mu       sync.Mutex
	app      *application.App
	window   *application.WebviewWindow
	tray     *application.SystemTray
	enabled  bool
	quitting atomic.Bool
}

// NewTrayService returns the service; icon is a PNG for the tray.
func NewTrayService(icon []byte) *TrayService {
	return &TrayService{icon: icon}
}

// Attach makes closing the window hide it while close-to-tray is on. It's
// a function rather than a method so it isn't offered to the frontend.
func Attach(t *TrayService, app *application.App, window *application.WebviewWindow) {
	t.mu.Lock()
	t.app, t.window = app, window
	t.mu.Unlock()
	window.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if t.quitting.Load() || !t.closeToTray() {
			return
		}
		e.Cancel()
		window.Hide()
	})
}

// SetCloseToTray turns close-to-tray on or off, adding or removing the
// tray icon.
func (t *TrayService) SetCloseToTray(on bool) {
	// The tray is created and destroyed outside the lock: both wait for the
	// main thread, which may be in the close hook waiting for the lock.
	t.mu.Lock()
	t.enabled = on
	old := t.tray
	if !on {
		t.tray = nil
	}
	create := on && old == nil && t.app != nil
	t.mu.Unlock()

	if !on && old != nil {
		old.Destroy()
	}
	if !create {
		return
	}
	tray := t.newTray()
	t.mu.Lock()
	if t.enabled && t.tray == nil {
		t.tray, tray = tray, nil
	}
	t.mu.Unlock()
	if tray != nil { // turned off, or added twice, meanwhile
		tray.Destroy()
	}
}

// ShowWindow brings the window back, wherever it went.
func (t *TrayService) ShowWindow() {
	t.mu.Lock()
	w := t.window
	t.mu.Unlock()
	if w == nil {
		return
	}
	w.Show()
	if w.IsMinimised() {
		w.UnMinimise()
	}
	w.Focus()
}

func (t *TrayService) closeToTray() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	// Without a tray icon there'd be no way back to a hidden window.
	return t.enabled && t.tray != nil
}

func (t *TrayService) newTray() *application.SystemTray {
	menu := application.NewMenu()
	menu.Add("Open Uvro Mail").OnClick(func(*application.Context) { t.ShowWindow() })
	menu.AddSeparator()
	menu.Add("Quit Uvro Mail").OnClick(func(*application.Context) { t.quit() })

	tray := t.app.SystemTray.New()
	if len(t.icon) > 0 {
		tray.SetIcon(t.icon)
	}
	tray.SetTooltip("Uvro Mail")
	tray.SetMenu(menu)
	tray.OnClick(t.ShowWindow)
	return tray
}

func (t *TrayService) quit() {
	t.quitting.Store(true)
	t.mu.Lock()
	app := t.app
	t.mu.Unlock()
	app.Quit()
}
