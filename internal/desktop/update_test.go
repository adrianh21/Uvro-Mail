package desktop

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/updater"
)

// fakeHost stands in for the Wails app the updater normally talks to.
type fakeHost struct{}

func (fakeHost) Emit(string, ...any) bool                              { return true }
func (fakeHost) OnEvent(string, func(any)) func()                      { return func() {} }
func (fakeHost) OpenWindow(updater.WindowOptions) updater.WindowHandle { return nil }
func (fakeHost) Quit()                                                 {}

// fakeReleases serves a latest release laid out the way
// .github/workflows/release.yml publishes it.
func fakeReleases(t *testing.T, tag string, exe []byte, sums string) *httptest.Server {
	t.Helper()
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/" + releaseRepository + "/releases/latest":
			asset := func(id int, name string, size int) map[string]any {
				return map[string]any{
					"id": id, "name": name, "size": size, "content_type": "application/octet-stream",
					"browser_download_url": srv.URL + "/download/" + name,
				}
			}
			json.NewEncoder(w).Encode(map[string]any{
				"tag_name": tag, "name": "Uvro Mail " + tag, "body": "What's new",
				"assets": []any{
					asset(1, "Uvro-Mail-Setup.exe", 5),
					asset(2, "uvromail-windows-amd64.exe", len(exe)),
					asset(3, "SHA256SUMS", len(sums)),
				},
			})
		case "/download/Uvro-Mail-Setup.exe":
			w.Write([]byte("setup"))
		case "/download/uvromail-windows-amd64.exe":
			w.Write(exe)
		case "/download/SHA256SUMS":
			w.Write([]byte(sums))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func sumsFor(exe []byte) string {
	h := sha256.Sum256(exe)
	return hex.EncodeToString(h[:]) + "  uvromail-windows-amd64.exe\r\n" +
		strings.Repeat("0", 64) + "  Uvro-Mail-Setup.exe\r\n"
}

func newTestUpdates(t *testing.T, version, api string) (*UpdateService, *[]UpdateStatus) {
	t.Helper()
	var seen []UpdateStatus
	u := NewUpdateService(version, NewTrayService(nil))
	err := u.configure(updater.New(fakeHost{}), func(name string, data any) {
		if name == EventUpdateStatus {
			seen = append(seen, data.(UpdateStatus))
		}
	}, api)
	if err != nil {
		t.Fatal(err)
	}
	return u, &seen
}

func TestUpdateDownloadsNewerRelease(t *testing.T) {
	exe := []byte("MZ pretend this is Uvro Mail 0.3.0")
	srv := fakeReleases(t, "v0.3.0", exe, sumsFor(exe))
	u, seen := newTestUpdates(t, "0.2.0", srv.URL)

	s, err := u.CheckForUpdates(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if s.State != "ready" || s.Available != "0.3.0" || s.Notes != "What's new" {
		t.Fatalf("status = %+v", s)
	}
	// It picked the app, not the installer.
	got, err := os.ReadFile(u.updater().DownloadedPath())
	if err != nil || string(got) != string(exe) {
		t.Fatalf("downloaded %q, %v", got, err)
	}
	var states []string
	for _, s := range *seen {
		states = append(states, s.State)
	}
	if strings.Join(states, ",") != "checking,downloading,ready" {
		t.Errorf("states = %v", states)
	}

	// Once downloaded, it waits for a restart instead of checking again.
	if s, _ := u.CheckForUpdates(context.Background()); s.State != "ready" {
		t.Errorf("second check: %+v", s)
	}
}

func TestUpdateUpToDate(t *testing.T) {
	exe := []byte("MZ")
	srv := fakeReleases(t, "v0.2.0", exe, sumsFor(exe))
	u, _ := newTestUpdates(t, "0.2.0", srv.URL)
	s, err := u.CheckForUpdates(context.Background())
	if err != nil || s.State != "up-to-date" || s.Available != "" || s.CheckedAt == 0 {
		t.Fatalf("status = %+v, %v", s, err)
	}
}

func TestUpdateRejectsBadChecksum(t *testing.T) {
	exe := []byte("MZ tampered")
	srv := fakeReleases(t, "v0.3.0", exe, sumsFor([]byte("MZ original")))
	u, _ := newTestUpdates(t, "0.2.0", srv.URL)
	s, err := u.CheckForUpdates(context.Background())
	if err == nil || s.State != "error" || s.Error == "" {
		t.Fatalf("status = %+v, %v", s, err)
	}
	if err := u.RestartToUpdate(context.Background()); err == nil {
		t.Error("restart allowed without a verified update")
	}
}

func TestDevBuildDoesNotUpdate(t *testing.T) {
	u := NewUpdateService("dev", NewTrayService(nil))
	if err := u.configure(updater.New(fakeHost{}), nil, "http://127.0.0.1:1"); err != nil {
		t.Fatal(err)
	}
	s, err := u.CheckForUpdates(context.Background())
	if err != nil || s.Enabled || s.State != "idle" {
		t.Fatalf("status = %+v, %v", s, err)
	}
}
