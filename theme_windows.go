//go:build windows

package main

import "golang.org/x/sys/windows/registry"

// systemPrefersDark reports whether Windows apps are set to dark mode.
func systemPrefersDark() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER,
		`Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`, registry.QUERY_VALUE)
	if err != nil {
		return true
	}
	defer k.Close()
	light, _, err := k.GetIntegerValue("AppsUseLightTheme")
	return err != nil || light == 0
}
