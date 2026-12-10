package main

import (
	"embed"
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"

	"uvromail/internal/desktop"
	"uvromail/internal/mail"
)

// The built frontend (frontend/dist) is embedded into the binary.
//
//go:embed all:frontend/dist
var assets embed.FS

//go:embed build/appicon.png
var trayIcon []byte

// version is set by release builds (-ldflags "-X main.version=1.2.3").
// Local builds stay "dev" and don't update themselves.
var version = "dev"

func main() {
	tray := desktop.NewTrayService(trayIcon)
	updates := desktop.NewUpdateService(version, tray)
	mailService := mail.NewService()
	calendarService := mail.NewCalendarService(mailService)
	app := application.New(application.Options{
		Name:        "Uvro Mail",
		Description: "Personal Gmail client",
		Services: []application.Service{
			application.NewService(mailService),
			application.NewService(calendarService),
			application.NewService(mail.NewPeopleService(mailService, calendarService)),
			application.NewService(tray),
			application.NewService(updates),
		},
		// Starting the app again (say from the Start menu while it's in the
		// tray) brings back the running one instead of opening a second
		// copy on the same mail cache.
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID:               "com.uvromail.app",
			OnSecondInstanceLaunch: func(application.SecondInstanceData) { tray.ShowWindow() },
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	// Shown before the page paints; matches the app background for the
	// Windows light/dark setting (the "system" theme default).
	background := application.NewRGB(255, 255, 255)
	if systemPrefersDark() {
		background = application.NewRGB(10, 10, 10)
	}

	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     "Uvro Mail",
		Width:     1280,
		Height:    800,
		MinWidth:  800,
		MinHeight: 500,
		// The app draws its own title bar (frontend/src/components/title-bar.tsx).
		// Windows still provides resize edges, the shadow and rounded corners.
		Frameless:        true,
		BackgroundColour: background,
		URL:              "/",
	})
	desktop.Attach(tray, app, window)
	desktop.StartUpdates(updates, app)

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
