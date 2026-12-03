package mail

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"mime"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/jhillyerd/enmime/v2"
	"github.com/wailsapp/wails/v3/pkg/application"
	"google.golang.org/api/gmail/v1"
)

// savedFiles remembers where attachments were saved this session, so the UI
// can only ask to reveal folders the user picked themselves.
var savedFiles sync.Map // path -> struct{}

// SaveAttachment downloads attachment number index of a message and writes
// it where the user chooses in a Save dialog. It returns the saved path, or
// "" if the dialog was cancelled. Attachments are never opened or run.
func (m *MailService) SaveAttachment(ctx context.Context, messageID string, index int) (string, error) {
	_, env, err := m.fetchEnvelope(ctx, messageID)
	if err != nil {
		return "", err
	}
	if index < 0 || index >= len(env.Attachments) {
		return "", errors.New("that attachment no longer exists")
	}
	part := env.Attachments[index]
	name := safeFilename(part.FileName, part.ContentType, index)

	choose := m.choosePath
	if choose == nil {
		choose = promptSavePath
	}
	path, err := choose(name)
	if err != nil || path == "" {
		return "", err
	}
	if err := os.WriteFile(path, part.Content, 0o644); err != nil {
		return "", fmt.Errorf("save attachment: %w", err)
	}
	savedFiles.Store(filepath.Clean(path), struct{}{})
	return path, nil
}

// ShowSavedFile opens the folder containing a file saved by SaveAttachment.
func (m *MailService) ShowSavedFile(path string) error {
	path = filepath.Clean(path)
	if _, ok := savedFiles.Load(path); !ok {
		return errors.New("unknown file")
	}
	return application.Get().Browser.OpenFile(filepath.Dir(path))
}

func promptSavePath(name string) (string, error) {
	d := application.Get().Dialog.SaveFile().SetFilename(name).CanCreateDirectories(true)
	if home, err := os.UserHomeDir(); err == nil {
		if dir := filepath.Join(home, "Downloads"); isDir(dir) {
			d.SetDirectory(dir)
		}
	}
	return d.PromptForSingleSelection()
}

func isDir(path string) bool {
	st, err := os.Stat(path)
	return err == nil && st.IsDir()
}

// fetchEnvelope downloads a message in raw form and parses it.
func (m *MailService) fetchEnvelope(ctx context.Context, id string) (*gmail.Message, *enmime.Envelope, error) {
	gm, err := m.client()
	if err != nil {
		return nil, nil, err
	}
	msg, err := withQuickRetry(ctx, gm.Users.Messages.Get("me", id).Format("raw").Context(ctx).Do)
	if err != nil {
		return nil, nil, fmt.Errorf("get message: %w", err)
	}
	raw, err := decodeBase64URL(msg.Raw)
	if err != nil {
		return nil, nil, fmt.Errorf("decode message: %w", err)
	}
	env, err := enmime.ReadEnvelope(bytes.NewReader(raw))
	if err != nil {
		return nil, nil, fmt.Errorf("parse message: %w", err)
	}
	return msg, env, nil
}

// safeFilename turns a sender-supplied attachment name into a plain file
// name: no directories, no characters Windows rejects, never empty.
func safeFilename(name, contentType string, index int) string {
	name = strings.ReplaceAll(name, `\`, "/")
	name = name[strings.LastIndex(name, "/")+1:]
	name = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`<>:"|?*`, r) {
			return '_'
		}
		return r
	}, name)
	name = strings.Trim(name, " .")
	if name == "" {
		name = fmt.Sprintf("attachment-%d", index+1)
		if exts, _ := mime.ExtensionsByType(contentType); len(exts) > 0 {
			name += exts[0]
		}
	}
	// Reserved device names (CON, NUL, COM1…) can't be used as files.
	base := strings.ToUpper(strings.TrimSuffix(name, filepath.Ext(name)))
	switch base {
	case "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
		"LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9":
		name = "_" + name
	}
	if len(name) > 200 {
		ext := filepath.Ext(name)
		if len(ext) > 20 {
			ext = ""
		}
		name = strings.ToValidUTF8(name[:200-len(ext)], "") + ext
	}
	return name
}
