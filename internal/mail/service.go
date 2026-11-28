// Package mail is the Gmail backend exposed to the frontend as a Wails service.
package mail

import (
	"context"
	"errors"
	"fmt"
	netmail "net/mail"
	"os"
	"slices"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/oauth2"
	"golang.org/x/sync/errgroup"
	"google.golang.org/api/gmail/v1"
	"google.golang.org/api/option"
)

const (
	inboxPageSize = 50
	// messages.get costs 5 quota units; Gmail allows 250 units/sec per user.
	fetchConcurrency = 8
)

// Status describes the account state for the UI.
type Status struct {
	HasCredentials  bool   `json:"hasCredentials"`
	CredentialsPath string `json:"credentialsPath"`
	SignedIn        bool   `json:"signedIn"`
	Email           string `json:"email"`
}

// MessageSummary is one row in the inbox list.
type MessageSummary struct {
	ID        string `json:"id"`
	ThreadID  string `json:"threadId"`
	FromName  string `json:"fromName"`
	FromEmail string `json:"fromEmail"`
	Subject   string `json:"subject"`
	Snippet   string `json:"snippet"`
	Date      int64  `json:"date"` // unix milliseconds
	Unread    bool   `json:"unread"`
	Starred   bool   `json:"starred"`
}

// InboxPage is a page of inbox messages.
type InboxPage struct {
	Messages      []MessageSummary `json:"messages"`
	NextPageToken string           `json:"nextPageToken"`
}

// MailService talks to the Gmail API on behalf of the signed-in user.
type MailService struct {
	mu    sync.Mutex
	gm    *gmail.Service
	email string
}

func NewService() *MailService { return &MailService{} }

// ServiceStartup restores a saved session, if any. Failures are non-fatal:
// the UI will simply show the sign-in screen.
func (m *MailService) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	cfg, err := loadOAuthConfig()
	if err != nil {
		return nil
	}
	tok, err := loadToken()
	if err != nil {
		return nil
	}
	_ = m.connect(ctx, cfg, tok)
	return nil
}

// GetStatus reports whether credentials exist and whether we're signed in.
func (m *MailService) GetStatus() Status {
	path, _ := CredentialsPath()
	_, statErr := os.Stat(path)

	m.mu.Lock()
	defer m.mu.Unlock()
	return Status{
		HasCredentials:  statErr == nil,
		CredentialsPath: path,
		SignedIn:        m.gm != nil,
		Email:           m.email,
	}
}

// OpenConfigFolder creates (if needed) and opens the folder that holds credentials.json.
func (m *MailService) OpenConfigFolder() error {
	dir, err := ConfigDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return application.Get().Browser.OpenFile(dir)
}

// SignIn opens the system browser for Google sign-in and waits for consent.
func (m *MailService) SignIn(ctx context.Context) (Status, error) {
	cfg, err := loadOAuthConfig()
	if err != nil {
		return m.GetStatus(), err
	}
	tok, err := runLoopbackFlow(ctx, cfg, application.Get().Browser.OpenURL)
	if err != nil {
		return m.GetStatus(), err
	}
	if err := saveToken(tok); err != nil {
		return m.GetStatus(), fmt.Errorf("save token to credential store: %w", err)
	}
	if err := m.connect(ctx, cfg, tok); err != nil {
		return m.GetStatus(), err
	}
	return m.GetStatus(), nil
}

// SignOut forgets the stored token.
func (m *MailService) SignOut() error {
	m.mu.Lock()
	m.gm, m.email = nil, ""
	m.mu.Unlock()
	return deleteToken()
}

// ListInbox returns one page of INBOX messages (newest first).
func (m *MailService) ListInbox(ctx context.Context, pageToken string) (InboxPage, error) {
	gm, err := m.client()
	if err != nil {
		return InboxPage{}, err
	}

	call := gm.Users.Messages.List("me").LabelIds("INBOX").MaxResults(inboxPageSize).Context(ctx)
	if pageToken != "" {
		call = call.PageToken(pageToken)
	}
	list, err := call.Do()
	if err != nil {
		return InboxPage{}, fmt.Errorf("list inbox: %w", err)
	}

	out := make([]MessageSummary, len(list.Messages))
	g, gctx := errgroup.WithContext(ctx)
	g.SetLimit(fetchConcurrency)
	for i, ref := range list.Messages {
		g.Go(func() error {
			msg, err := gm.Users.Messages.Get("me", ref.Id).
				Format("metadata").
				MetadataHeaders("From", "Subject").
				Context(gctx).Do()
			if err != nil {
				return fmt.Errorf("get message %s: %w", ref.Id, err)
			}
			out[i] = summarize(msg)
			return nil
		})
	}
	if err := g.Wait(); err != nil {
		return InboxPage{}, err
	}
	return InboxPage{Messages: out, NextPageToken: list.NextPageToken}, nil
}

// --- internals ---

func (m *MailService) connect(ctx context.Context, cfg *oauth2.Config, tok *oauth2.Token) error {
	httpClient := oauth2.NewClient(context.Background(), newPersistingSource(cfg, tok))
	gm, err := gmail.NewService(ctx, option.WithHTTPClient(httpClient))
	if err != nil {
		return err
	}
	profile, err := gm.Users.GetProfile("me").Context(ctx).Do()
	if err != nil {
		return fmt.Errorf("fetch Gmail profile: %w", err)
	}
	m.mu.Lock()
	m.gm, m.email = gm, profile.EmailAddress
	m.mu.Unlock()
	return nil
}

func (m *MailService) client() (*gmail.Service, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.gm == nil {
		return nil, errors.New("not signed in")
	}
	return m.gm, nil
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
		for _, h := range msg.Payload.Headers {
			switch h.Name {
			case "Subject":
				s.Subject = h.Value
			case "From":
				if addr, err := netmail.ParseAddress(h.Value); err == nil {
					s.FromName, s.FromEmail = addr.Name, addr.Address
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
