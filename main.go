package main

import (
	"embed"
	"log"

	"github.com/wailsapp/wails/v3/pkg/application"

	"uvromail/internal/mail"
)

// The built frontend (frontend/dist) is embedded into the binary.
//
//go:embed all:frontend/dist
var assets embed.FS

func main() {
	app := application.New(application.Options{
		Name:        "Uvro Mail",
		Description: "Personal Gmail client",
		Services: []application.Service{
			application.NewService(mail.NewService()),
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

	app.Window.NewWithOptions(application.WebviewWindowOptions{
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

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
