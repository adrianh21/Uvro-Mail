# Uvro Mail

A personal Gmail desktop client. Go backend + React/TypeScript frontend (shadcn/ui, Tailwind v4), built with Wails v3.

## Install

Download **Uvro-Mail-Setup.exe** from the [latest release](https://github.com/adrianh21/Uvro-Mail/releases/latest)
and run it. It installs for your Windows account only (into `%LOCALAPPDATA%ProgramsUvro Mail`), so it doesn't
need an administrator. The installer isn't code-signed, so Windows SmartScreen may warn the first time: choose
**More info → Run anyway**.

Installed copies check GitHub for a newer release shortly after starting and every 6 hours, download it in the
background (verified against the release's `SHA256SUMS`), and offer **Restart** when it's ready. You can also
check from **Settings → Updates**. Builds made with `wails3 build`/`wails3 dev` report version `dev` and don't
update themselves.

## Releasing

Push a version tag and GitHub Actions ([release.yml](.github/workflows/release.yml)) builds the app and installer
and publishes the release:

```powershell
git tag v0.2.0
git push origin v0.2.0
```

The version comes from the tag (`v1.2.3` → `1.2.3`). Release notes are generated from the merged pull requests
and can be edited on GitHub afterwards.

## One-time Google setup

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the **Gmail API**.
2. Configure the **OAuth consent screen** (External). Add your Gmail address as a test user, then set the
   publishing status to **In production**. Leaving it in "Testing" makes refresh tokens expire every 7 days.
   You'll see an "unverified app" warning on sign-in. That's expected for a personal app.
3. Create an **OAuth client ID** of type **Desktop app** and download the JSON.
4. Save it as `%APPDATA%\UvroMail\credentials.json` (the app shows the exact path and has an "Open folder" button).

The OAuth token is stored in Windows Credential Manager (entry `UvroMail`), not on disk.
Mail is cached locally in `%LOCALAPPDATA%\UvroMail\mail.db`; signing out deletes the cache.
The app requests full Gmail access (`https://mail.google.com/`): read, label, archive, trash, send, and permanent
delete, which emptying Trash and Spam needs. If your consent screen lists scopes under **Data access**, add that one.
Sign-ins from older versions only granted `gmail.modify`; the first time you empty Trash or Spam the app asks you to
sign in again (your mail cache is kept).

## Development

```powershell
wails3 dev      # hot-reload dev mode
wails3 build    # production build -> bin\uvromail.exe
```

Add shadcn components from `frontend/`: `npx shadcn@latest add <component>`.
TS bindings in `frontend/bindings` are regenerated from the Go services on every dev/build.

## Layout

| Path | What |
|---|---|
| `main.go` | Wails app + window setup |
| `internal/mail/auth.go` | OAuth loopback + PKCE flow, keychain token storage |
| `internal/mail/service.go` | `MailService` bound to the frontend (status, sign in/out, sync loop, search) |
| `frontend/src/App.tsx` | Picks screen: credentials setup → sign in → inbox |
| `internal/mail/message.go` | Fetch + parse a full message (`enmime`), inline `cid:` images, body cache |
| `internal/mail/store.go` | SQLite cache (`%LOCALAPPDATA%\UvroMail\mail.db`): messages, labels, bodies, FTS5 search |
| `internal/mail/sync.go` | Background sync: resumable first sync, then `history.list` every 30s; rate-limited with retries |
| `internal/mail/actions.go` | Archive, trash/restore, star, read/unread, labels; view listing + first-open backfill |
| `internal/mail/attachments.go` | Save attachments via the native Save dialog (sanitized file names; files are never opened or run) |
| `internal/mail/compose.go` | Send (HTML + text, attachments up to 25 MB, media upload), Gmail drafts (save/open/send/discard), reply/reply-all/forward with threading headers |
| `frontend/src/components/compose-dialog.tsx` | Compose dialog: attachments (button or drag-and-drop), draft autosave, Ctrl+Enter to send |
| `frontend/src/components/rich-editor.tsx` | Tiptap rich-text editor + plain-text conversion |
| `frontend/src/components/inbox.tsx` | Sidebar, virtualized message list (loads more as you scroll) with multi-select + bulk actions, reading pane, keyboard shortcuts |
| `internal/mail/ai.go` | AI with your Anthropic API key (Claude Opus 5.5): summaries, reply drafts, writing help in compose (write / rewrite / proofread), inbox triage, natural-language search; results cached in SQLite |
| `frontend/src/components/ai.tsx` | AI settings, summary card, AI reply dialog, compose AI menu, triage dialog (suggestions only run when you apply them) |
| `frontend/src/lib/shortcuts.ts` | Gmail-style shortcut dispatcher (`j`/`k`, `e`, `#`, `s`, `g i`, …); press `?` in the app for the full list |
| `frontend/src/components/email-frame.tsx` | Safe email renderer: DOMPurify + sandboxed iframe + CSP, remote images opt-in |

## Roadmap

1. ~~OAuth + list inbox from API~~
2. ~~Full message view: MIME parsing (`enmime`), sandboxed iframe + DOMPurify, remote images blocked by default~~
3. ~~SQLite cache (`modernc.org/sqlite` + FTS5) and incremental sync via `history.list`~~
4. ~~Actions: archive, star, read/unread, labels, compose/reply/send with proper threading headers~~
5. ~~Keyboard shortcuts, virtualized list~~
6. ~~AI features: summaries, triage, reply drafts, semantic search (confirm any AI-initiated action)~~
