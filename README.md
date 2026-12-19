# Uvro Mail

A personal Gmail and Google Calendar desktop client for Windows. Go backend + React/TypeScript frontend (shadcn/ui, Tailwind v4), built
with Wails v3.

## Features

- **Mail:** a fast local copy of your mailbox with background sync, conversations or single messages, labels
  (with colors and nesting), search of the local copy or all of Gmail, and Gmail-style keyboard shortcuts.
- **Sort and filter** any view: newest, oldest or by sender, and show only unread, starred or suspicious mail.
- **Snooze:** take mail out of the inbox until later today, tomorrow, the weekend, next week or a time you pick;
  it comes back unread with a notification. Snoozes are kept on this computer.
- **Inbox tidying:** one-click unsubscribe from mailing lists, mute a conversation so new replies skip the inbox,
  drag messages onto a label in the sidebar, and "Always do this for this sender…" rules, saved as real Gmail filters
  so they also work on the web and your phone (manage them in **Settings → Rules**).
- **Follow-up nudges:** mail you sent 3 to 14 days ago that got no answer is suggested at the top of the inbox.
- **One-time codes** from verification emails are shown in the list, over the message and in notifications,
  ready to copy. The list also marks mail with attachments.
- **Writing:** rich-text compose with attachments, drafts saved to Gmail, signature, saved replies, recipient
  suggestions and undo send. Replies open at the bottom of the conversation; pop one out into its own window
  and put it back any time.
- **Schedule send:** the message waits in Gmail's Drafts and Uvro Mail sends it at the time you pick. Gmail's API
  has no scheduled send, so this happens while the app is running (it can keep running in the tray); anything due
  while it was closed goes out as soon as it next starts. See and cancel them in the **Scheduled** view.
- **Safe reading:** emails are shown sandboxed with remote images blocked until you allow them; hovering a link
  shows where it really goes, and links in suspicious mail ask before opening. Tracking pixels are always blocked
  and the message says who was tracking. Dark emails can follow the app theme or always be on.
- **Attachment previews:** thumbnails of attached images, and images and PDFs open in the app without saving
  them. What can be shown is decided from the file itself, never from the type the sender claims; there are no
  previews in spam or suspected scams.
- **Print or save as PDF** a message or a whole conversation (Ctrl+P).
- **Look and layout:** choose separate Day and Night themes and switch them with Windows, or use either mode
  all the time. Each theme colors the rail, sidebar, message list and reader, with an optional accent override.
  Place the reading pane to the right of the list, below it or off, and choose comfortable or compact density.
- **Contact photos (optional):** turn on **Settings → Show contact photos** to see the photos of people in your
  Google contacts and people you've emailed (their Google profile photo) instead of initials. It needs read access
  to your contacts, asked for the first time you turn it on. Photos come from Google's servers through the app,
  never from the sender, so nobody learns you opened their mail.
- **Calendar (optional):** Mail and Calendar side by side in one app, switched from the bar on the left (Ctrl+1,
  Ctrl+2). Connect your Google Calendar to see your calendars by day, work week, week, month or as an agenda, show
  or hide each calendar, create, change and delete events (all day, repeating, with guests, a place and a Google
  Meet call), and answer invitations. Make new calendars and delete your own, subscribe to a calendar someone
  shared with you, a public one or your country's holidays, rename and recolor calendars, and take calendars off
  your list (the + and … in the sidebar). Drag an event to another time or day, or drag its bottom edge to change
  when it ends. For a repeating event you choose this event, this and the following events, or all of them.
  Set each event's reminders; they pop up as Windows notifications even when Calendar isn't open, and clicking
  one opens the event. The weeks around today are kept on this computer, so Calendar opens instantly and still
  shows your events when you're offline. Calendar has its own keyboard shortcuts (`t` today, `j`/`k` next and
  previous, `d` `x` `w` `m` `a` for the views, `c` new event).
- **Meeting invitations in Mail:** an invitation shows when and where the meeting is, who organized it and what it
  overlaps in your calendar, with Yes / Maybe / No buttons that answer it in Google Calendar. Canceled meetings and
  guests' answers show too, from Google Calendar, Outlook and other calendar apps. The rest of today's events (or
  tomorrow's) are listed at the bottom of the Mail sidebar; click one to open it in Calendar.
- **People (optional):** your Google contacts next to Mail and Calendar (Ctrl+3). Search them, add, change and
  delete contacts (names, addresses, phone numbers, company, birthday, notes), and see your recent mail and coming
  events with someone. People you've emailed but haven't saved are listed too, ready to add. Click a sender's
  picture in Mail for their contact card: write to them, open them in People or add them to your contacts. With
  People on, your contacts are suggested when you write, by the names you gave them. Contacts are kept on this
  computer, so People works offline. Shortcuts: `c` new contact, `j`/`k` next and previous, `e` edit, `/`
  search.
- **Several accounts:** add more Gmail accounts from the account menu (**Add another account…**). Inbox, Starred,
  Sent and the other folders show the mail of all of them together, each message marked with its account's
  color; open an account under **Accounts** in the sidebar for just its inbox. Each account keeps its own labels,
  and its mail syncs, notifies and sends scheduled messages in the background. Replies go out from the account the
  mail came to, and a **From** picker chooses the account for anything you write. Calendar and People show every
  account's calendars and contacts. Sign out of one account from its entry in the account menu.
- **Security checks:** incoming mail is checked for failed sender verification, look-alike and made-up addresses,
  senders using your name, account threats from new senders, misleading links and risky attachments. Suspicious
  messages get a warning in the list and over the message.
- **Message details:** headers, sender verification results and the original message (`.eml`) download.
- **AI (optional, with your own API key):** summaries, reply drafts, writing help, inbox triage,
  natural-language search, and a second opinion on suspicious mail, by hand or automatically (optionally for all
  mail from new senders). In **AI settings**, choose the provider and model: Claude (Anthropic), OpenAI, Google
  Gemini, or any OpenAI-compatible server, such as OpenRouter or a model running on your PC with Ollama or LM
  Studio (no key needed for a local one). Each provider keeps its own saved key, so you can switch back and forth.
  Suggested actions only run when you apply them.
- **Desktop:** notifications for new mail, optionally keep running in the tray, and automatic updates.

## Install

Download **Uvro-Mail-Setup.exe** from the [latest release](https://github.com/adrianh21/Uvro-Mail/releases/latest)
and run it. It installs for your Windows account only (into `%LOCALAPPDATA%\Programs\Uvro Mail`), so it doesn't
need an administrator. The installer isn't code-signed, so Windows SmartScreen may warn the first time: choose
**More info → Run anyway**. You'll also need to [set up Google access](#one-time-google-setup) once.

Installed copies check GitHub for a newer release shortly after starting and every 6 hours, download it in the
background (verified against the release's `SHA256SUMS`), and offer **Restart** when it's ready. You can also
check from **Settings → Updates**. Builds made with `wails3 build`/`wails3 dev` report version `dev` and don't
update themselves.

## One-time Google setup

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the **Gmail API**.
2. Configure the **OAuth consent screen** (External). Add your Gmail address as a test user, then set the
   publishing status to **In production**. Leaving it in "Testing" makes refresh tokens expire every 7 days.
   You'll see an "unverified app" warning on sign-in. That's expected for a personal app.
3. Create an **OAuth client ID** of type **Desktop app** and download the JSON.
4. Save it as `%APPDATA%\UvroMail\credentials.json` (the app shows the exact path and has an "Open folder" button).

The OAuth token is stored in Windows Credential Manager (entry `UvroMail`, one per account), not on disk, and so is
the AI provider's API key if you add one. Mail is cached locally in `%LOCALAPPDATA%\UvroMail\mail.db` (`mail-2.db` and so
on for other accounts); signing out of an account deletes its cache. The list of accounts is kept in
`%APPDATA%\UvroMail\accounts.json`.
The app requests full Gmail access (`https://mail.google.com/`): read, label, archive, trash, send, and permanent
delete, which emptying Trash and Spam needs. If your consent screen lists scopes under **Data access**, add that one.
It also requests `https://www.googleapis.com/auth/gmail.settings.basic` to create and delete Gmail filters for
rules; add it too. Sign-ins from older versions lack one or both; the first time you need them (emptying Trash or
Spam, or making a rule) the app asks you to sign in again (your mail cache is kept).

Contact photos are optional. To use them, also enable the **People API** in the same project; turning them on
asks for `https://www.googleapis.com/auth/contacts.readonly` and
`https://www.googleapis.com/auth/contacts.other.readonly` (read only; add them under **Data access** if your
consent screen lists scopes).

Calendar is optional too. To use it, enable the **Google Calendar API** in the same project; connecting it asks
for `https://www.googleapis.com/auth/calendar` (see, change and delete your calendars and their events), so you
can make new calendars, delete your own, subscribe to calendars shared with you, public ones and holidays, and take
them off your list. The app doesn't share calendars or change who can see them. Add it under **Data access** if your
consent screen lists scopes. Sign-ins from older versions only had permission for events; the first time you add or
remove a calendar the app asks you to sign in again (your mail cache is kept).

People is optional as well. It uses the **People API** (the same one as contact photos); connecting it asks for
`https://www.googleapis.com/auth/contacts` (see and change your contacts) and
`https://www.googleapis.com/auth/contacts.other.readonly` (people you've emailed, read only). Add them under
**Data access** if your consent screen lists scopes.

## Security

See [SECURITY.md](SECURITY.md) for how to report a vulnerability privately and how the app protects your mail and
accounts.

## Development

```powershell
wails3 dev      # hot-reload dev mode
wails3 build    # production build -> bin\uvromail.exe
```

Checks:

```powershell
go vet ./...
go test ./...
```

```powershell
cd frontend; npx tsc --noEmit -p .; npm run build
```

Add shadcn components from `frontend/`: `npx shadcn@latest add <component>`.
TS bindings in `frontend/bindings` are regenerated from the Go services on every dev/build
(or by hand with `wails3 generate bindings -clean=true -ts -i`).

## Releasing

Merging a pull request into `main` automatically runs GitHub Actions ([release.yml](.github/workflows/release.yml))
to build the app and installer, tag the next version (`vX.Y.Z` → `vX.Y.(Z+1)`), and publish the release whenever
runtime files change.

Changes limited to non-runtime files (`*.md`, `docs/**`, `.github/**`, `.agents/**`, tests, `.gitignore`,
`.editorconfig`, `LICENSE*`) are skipped automatically. Control releases with PR labels:

- `release:minor` / `release:major` — bump the minor or major version instead of patch.
- `release:patch` — force a patch release even if only non-runtime files changed.
- `skip-release` — skip publishing a release (or include `[skip release]` in the commit message).

Manual version tags still work as before:

```powershell
git tag v0.2.0
git push origin v0.2.0
```

Release notes are generated from the merged pull requests and can be edited on GitHub afterwards.

## Layout

| Path | What |
|---|---|
| `main.go` | Wails app + window setup, version, update and tray services |
| `internal/mail/auth.go` | OAuth loopback + PKCE flow, keychain token storage |
| `internal/mail/accounts.go` | `MailService` bound to the frontend: the accounts, adding, signing in and out, combined sync status |
| `internal/mail/routes.go` | Sends each Mail call to its account and merges the accounts' views (paging across them) |
| `internal/mail/ids.go` | IDs tagged with their account (`2:18f…`, `2:Label_5`); Gmail's own labels stay plain |
| `internal/mail/fronts.go` | `CalendarService` and `PeopleService`: every account's calendars and contacts |
| `internal/mail/service.go` | One account: its sign-in, cache and background loops (sync, snoozes, scheduled sends) |
| `internal/mail/store.go` | SQLite cache (`%LOCALAPPDATA%\UvroMail\mail.db`): messages, labels, bodies, AI results, FTS5 search |
| `internal/mail/sync.go` | Background sync: resumable first sync, then `history.list` every 30s; rate-limited with retries |
| `internal/mail/actions.go` | Archive, trash/restore, star, read/unread, labels; view listing + first-open backfill |
| `internal/mail/listing.go` | Sort and filter options for views, with paging cursors |
| `internal/mail/snooze.go` | Snooze: Snoozed view, bringing mail back when it's due |
| `internal/mail/schedule.go` | Schedule send: Scheduled view, sending drafts when they're due |
| `internal/mail/mute.go` | Mute: keeps new replies in muted conversations out of the inbox |
| `internal/mail/unsubscribe.go` | One-click unsubscribe (`List-Unsubscribe`): RFC 8058 POST, email or website |
| `internal/mail/nudges.go` | Follow-up suggestions for sent mail with no reply |
| `internal/mail/rules.go` | Rules as Gmail filters: create (optionally applied to cached mail), list, delete |
| `internal/mail/codes.go` | Finds one-time codes in messages |
| `internal/mail/attach_flags.go` | Marks cached mail that has attachments |
| `internal/mail/threads.go` | Conversations: one row per thread, and the messages of a thread |
| `internal/mail/labels.go` | Mark all read, empty Trash/Spam, label counts |
| `internal/mail/search.go` | Gmail search, label creation, unread counts |
| `internal/mail/contacts.go` | Recipient suggestions from the local cache (people you've written to, your Google contacts, people who wrote to you) |
| `internal/mail/people.go` | Optional People: Google contacts and other contacts loaded and kept here, add/change/delete, recent mail and events with someone |
| `internal/mail/people_store.go` | The copy of contacts kept on this computer (SQLite), found by address |
| `internal/mail/message.go` | Fetch + parse a full message (`enmime`), inline `cid:` images, body cache |
| `internal/mail/invite.go` | Meeting invitations in mail: reads the iCalendar part (times in any time zone, cancellations, replies) |
| `internal/mail/calendar_invite.go` | Finds an invitation's event in your calendar to answer it, and what it overlaps |
| `internal/mail/details.go` | Message details: headers, authentication results, original `.eml` download |
| `internal/mail/attachments.go` | Save attachments via the native Save dialog (sanitized file names; files are never opened or run) |
| `internal/mail/contact_photos.go` | Optional contact photos: People API (contacts and other contacts), photos downloaded when first shown and cached |
| `internal/mail/calendar.go` | Optional Google Calendar: calendars and settings, events in a range, create/change/move/delete (this event, this and following, or all), reminders, answering invitations |
| `internal/mail/calendar_rules.go` | Repeat rules: ending a series before a date, carrying the count over, moving weekdays and month days with the event |
| `internal/mail/calendar_store.go` | The copy of events kept on this computer (SQLite), used offline and for reminders |
| `internal/mail/calendar_sync.go` | Background: keeps the weeks around today saved and shows event reminders as notifications |
| `internal/mail/previews.go` | Attachment previews: image thumbnails and image/PDF preview, type sniffed from the bytes (never SVG) |
| `internal/mail/compose.go` | Send (HTML + text, attachments up to 25 MB, media upload), Gmail drafts (save/open/send/discard), reply/reply-all/forward with threading headers |
| `internal/mail/outbox.go` | Undo send: messages wait out the undo window before they go |
| `internal/mail/notify.go` | Notifications: new mail, and opening an event from a clicked reminder |
| `internal/mail/security.go` | Local security checks: sender verification, look-alike addresses, misleading links, risky attachments |
| `internal/mail/security_ai.go` | The AI's second opinion on a message, given the local checks' findings |
| `internal/mail/security_scan.go` | Background checks of new inbox mail, list flags, optional automatic AI check |
| `internal/mail/ai_providers.go` | AI providers besides Claude: OpenAI, Gemini and OpenAI-compatible servers (keys, model lists, JSON-schema answers) |
| `internal/mail/ai.go` | AI with your own key and chosen model (Claude by default): summaries, reply drafts, writing help in compose (write / rewrite / proofread), inbox triage, natural-language search; results cached in SQLite |
| `internal/desktop/update.go` | Automatic updates from GitHub releases, verified with `SHA256SUMS` |
| `internal/desktop/tray.go` | Keep running in the notification area when the window is closed |
| `frontend/src/App.tsx` | Picks screen: credentials setup → sign in → Mail, Calendar or People (each stays loaded once opened) |
| `frontend/src/components/app-rail.tsx` | The bar on the left that switches between Mail, Calendar and People |
| `frontend/src/components/people/people-app.tsx` | People: connect screen, search, the list (yours, then people you've emailed), a person's details, recent mail and events |
| `frontend/src/components/people/contact-editor.tsx` | Add or change a contact |
| `frontend/src/components/contact-card.tsx` | A sender's contact card, opened from their picture in Mail |
| `frontend/src/lib/people.ts` | Contacts loaded once for People and contact cards, search, birthdays |
| `frontend/src/components/calendar/calendar-app.tsx` | Calendar: connect screen, sidebar (mini month, calendars), views, shortcuts, delete/answer flows |
| `frontend/src/components/calendar/time-grid.tsx` | Day, work week and week: all-day row, side-by-side overlapping events, the current time, dragging to move or resize |
| `frontend/src/components/calendar/drag.ts` | Dragging events: click vs. drag, Escape to cancel, dropping on another day |
| `frontend/src/components/calendar/month-view.tsx` | Month: as many events as fit in a day, then "+N more"; drag events to another day |
| `frontend/src/components/calendar/agenda-view.tsx` | The next four weeks as a list |
| `frontend/src/components/calendar/event-peek.tsx` | An event's details (description shown as plain text), join call, answer an invitation |
| `frontend/src/components/calendar/event-editor.tsx` | Create or change an event, including its reminder |
| `frontend/src/components/calendar/mini-month.tsx` | The small month in the Calendar sidebar |
| `frontend/src/components/inbox.tsx` | Sidebar, virtualized message list (loads more as you scroll) with sort/filter, multi-select + bulk actions, reading pane, keyboard shortcuts |
| `frontend/src/components/message-view.tsx` | Reading pane: messages of a conversation, security banner, actions |
| `frontend/src/components/invite-card.tsx` | A meeting invitation in a message, answered in place |
| `frontend/src/components/today-agenda.tsx` | The rest of today's events at the bottom of the Mail sidebar |
| `frontend/src/components/email-frame.tsx` | Safe email renderer: DOMPurify + sandboxed iframe + CSP, remote images opt-in, link address tooltips |
| `frontend/src/components/snooze.tsx` | Snooze and schedule-send dialogs: quick choices or a date and time |
| `frontend/src/components/rules.tsx` | "Always do this" rule dialog and the Rules list in Settings |
| `frontend/src/components/nudges.tsx` | Follow-up bar at the top of the inbox |
| `frontend/src/components/security.tsx` | Security banner, list marks, findings and the AI check |
| `frontend/src/components/message-details-dialog.tsx` | Message details dialog |
| `frontend/src/components/compose-dialog.tsx` | Compose window: attachments (button or drag-and-drop), draft autosave, Ctrl+Enter to send; replies dock at the bottom of the conversation |
| `frontend/src/components/attachment-preview.tsx` | Attachment thumbnails and the image/PDF preview dialog |
| `frontend/src/components/sender-avatar.tsx` | Sender initials in a color picked from the address |
| `frontend/src/components/rich-editor.tsx` | Tiptap rich-text editor + plain-text conversion |
| `frontend/src/components/ai.tsx` | AI settings, summary card, AI reply dialog, compose AI menu, triage dialog (suggestions only run when you apply them) |
| `frontend/src/components/settings-dialog.tsx` | Settings: appearance, window, notifications, calendar, people, writing, saved replies, rules, images, updates, AI |
| `frontend/src/lib/prefs.ts` | Preferences saved on this computer (including saved replies, accent color and reading pane position) |
| `frontend/src/lib/panes.ts` | Pane sizes and the reading pane position (right, below or off) |
| `frontend/src/lib/calendar.ts` | Calendar dates, view ranges, event layout, repeat rules, event loading |
| `frontend/src/lib/app-module.ts` | Which part of the app is shown (Mail or Calendar) |
| `frontend/src/lib/contact-photos.ts` | Contact photos asked for in batches as avatars appear |
| `frontend/src/lib/reply-dock.ts` | Where the open conversation lets a reply dock |
| `frontend/src/lib/trackers.ts` | Recognizes tracking pixels |
| `frontend/src/lib/print.ts` | Print / save as PDF from a sandboxed frame |
| `frontend/src/lib/shortcuts.ts` | Gmail-style shortcut dispatcher (`j`/`k`, `e`, `#`, `s`, `g i`, …); press `?` in the app for the full list |

## Roadmap

1. ~~OAuth + list inbox from API~~
2. ~~Full message view: MIME parsing (`enmime`), sandboxed iframe + DOMPurify, remote images blocked by default~~
3. ~~SQLite cache (`modernc.org/sqlite` + FTS5) and incremental sync via `history.list`~~
4. ~~Actions: archive, star, read/unread, labels, compose/reply/send with proper threading headers~~
5. ~~Keyboard shortcuts, virtualized list~~
6. ~~AI features: summaries, triage, reply drafts, semantic search (confirm any AI-initiated action)~~
7. ~~Installer and automatic updates~~
8. ~~Security: message details, local checks, AI second opinion, list warnings, link previews~~
9. ~~Sorting and filtering~~
10. ~~Unsubscribe, schedule send, mute, print, saved replies, follow-ups, rules, drag to label, tracker notice~~
11. ~~Reply in place, attachment previews, sender avatars, reading pane position, accent colors~~
12. ~~Calendar: views, events, invitations~~
13. ~~Calendar: drag to move or resize, "this and following" for repeating events, reminders, offline copy~~
14. ~~Meeting invitations in mail answered in place, today's agenda next to the inbox~~
15. ~~People: contact cards and contacts from Google~~
16. ~~Multiple accounts, with the inboxes together~~
