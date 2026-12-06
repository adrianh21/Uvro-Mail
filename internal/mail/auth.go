package mail

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/zalando/go-keyring"
	"golang.org/x/oauth2"
	"golang.org/x/oauth2/google"
	"google.golang.org/api/gmail/v1"
)

const (
	keyringService = "UvroMail"
	keyringUser    = "gmail-token"
	appDirName     = "UvroMail"
	credsFileName  = "credentials.json"
	signInTimeout  = 5 * time.Minute
)

// Full Gmail access: read, label, archive, trash and send, plus permanent
// deletion, which emptying Trash and Spam needs. Sign-ins made before this
// only granted gmail.modify; deleting with one of those tokens fails with
// ErrNeedsFullAccess and the app asks to sign in again. Rules (Gmail
// filters) need gmail.settings.basic, which the full-access scope doesn't
// include; older sign-ins get ErrNeedsRulesAccess.
var scopes = []string{gmail.MailGoogleComScope, gmail.GmailSettingsBasicScope}

// ErrNoCredentials means the Google OAuth client file has not been placed yet.
var ErrNoCredentials = errors.New("google OAuth client credentials not found")

// ConfigDir returns %APPDATA%\UvroMail (or the platform equivalent).
func ConfigDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, appDirName), nil
}

// CredentialsPath is where the downloaded "Desktop app" OAuth client JSON goes.
func CredentialsPath() (string, error) {
	dir, err := ConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, credsFileName), nil
}

// loadOAuthConfig reads the OAuth client, asking for the Gmail scopes plus
// extra ones.
func loadOAuthConfig(extra ...string) (*oauth2.Config, error) {
	path, err := CredentialsPath()
	if err != nil {
		return nil, err
	}
	b, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, ErrNoCredentials
	}
	if err != nil {
		return nil, err
	}
	cfg, err := google.ConfigFromJSON(b, append(slices.Clone(scopes), extra...)...)
	if err != nil {
		return nil, fmt.Errorf("parse %s: %w", path, err)
	}
	return cfg, nil
}

// runLoopbackFlow performs the OAuth "installed app" flow: PKCE + a one-shot
// HTTP server on 127.0.0.1 that receives the authorization code.
func runLoopbackFlow(ctx context.Context, cfg *oauth2.Config, openBrowser func(string) error) (*oauth2.Token, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("start loopback listener: %w", err)
	}

	c := *cfg
	c.RedirectURL = fmt.Sprintf("http://127.0.0.1:%d/callback", ln.Addr().(*net.TCPAddr).Port)

	state, err := randomString(24)
	if err != nil {
		ln.Close()
		return nil, err
	}
	verifier := oauth2.GenerateVerifier()
	authURL := c.AuthCodeURL(state,
		oauth2.AccessTypeOffline,
		oauth2.S256ChallengeOption(verifier),
		oauth2.SetAuthURLParam("prompt", "consent"),
	)

	type result struct {
		code string
		err  error
	}
	results := make(chan result, 1)
	deliver := func(r result) {
		select {
		case results <- r:
		default: // already delivered; ignore repeats
		}
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/callback", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		switch {
		case q.Get("state") != state:
			// Not the callback we are waiting for: any page in the browser can
			// reach this port. Say so, and keep waiting for the real one rather
			// than failing the sign-in.
			http.Error(w, "This isn't the sign-in Uvro Mail is waiting for.", http.StatusBadRequest)
		case q.Get("error") != "":
			http.Error(w, "Sign-in was cancelled. You can close this tab.", http.StatusBadRequest)
			deliver(result{err: fmt.Errorf("oauth error: %s", q.Get("error"))})
		default:
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprint(w, `<!doctype html><title>Uvro Mail</title>
<body style="font-family:system-ui;background:#0a0a0a;color:#eee;display:grid;place-items:center;height:100vh;margin:0">
<div><h2>Signed in to Uvro Mail</h2><p>You can close this tab and return to the app.</p></div></body>`)
			deliver(result{code: q.Get("code")})
		}
	})

	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go srv.Serve(ln)
	defer func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		srv.Shutdown(shutdownCtx)
	}()

	if err := openBrowser(authURL); err != nil {
		return nil, fmt.Errorf("open browser: %w", err)
	}

	ctx, cancel := context.WithTimeout(ctx, signInTimeout)
	defer cancel()

	var res result
	select {
	case res = <-results:
	case <-ctx.Done():
		return nil, errors.New("sign-in timed out or was cancelled")
	}
	if res.err != nil {
		return nil, res.err
	}

	tok, err := c.Exchange(ctx, res.code, oauth2.VerifierOption(verifier))
	if err != nil {
		return nil, fmt.Errorf("exchange code: %w", err)
	}
	return tok, nil
}

func randomString(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// --- Token storage (Windows Credential Manager / macOS Keychain / Secret Service) ---

func loadToken() (*oauth2.Token, error) {
	s, err := keyring.Get(keyringService, keyringUser)
	if err != nil {
		return nil, err
	}
	var tok oauth2.Token
	if err := json.Unmarshal([]byte(s), &tok); err != nil {
		return nil, err
	}
	return &tok, nil
}

func saveToken(tok *oauth2.Token) error {
	b, err := json.Marshal(tok)
	if err != nil {
		return err
	}
	return keyring.Set(keyringService, keyringUser, string(b))
}

func deleteToken() error {
	err := keyring.Delete(keyringService, keyringUser)
	if errors.Is(err, keyring.ErrNotFound) {
		return nil
	}
	return err
}

// persistingSource writes refreshed tokens back to the keyring so the newest
// access token survives restarts.
type persistingSource struct {
	base oauth2.TokenSource
	mu   sync.Mutex
	last string
}

func newPersistingSource(cfg *oauth2.Config, tok *oauth2.Token) oauth2.TokenSource {
	// Give the refresh request a deadline of its own. It isn't tied to the
	// caller's context, so without one a network path that blackholes packets
	// would leave every Gmail call waiting for ever.
	ctx := context.WithValue(context.Background(), oauth2.HTTPClient, &http.Client{Timeout: 30 * time.Second})
	return &persistingSource{
		base: cfg.TokenSource(ctx, tok),
		last: tok.AccessToken,
	}
}

func (p *persistingSource) Token() (*oauth2.Token, error) {
	tok, err := p.base.Token()
	if err != nil {
		return nil, err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if tok.AccessToken != p.last {
		p.last = tok.AccessToken
		_ = saveToken(tok) // best effort; the refresh token is what matters
	}
	return tok, nil
}
