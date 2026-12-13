# Security policy

Uvro Mail reads your email, holds a token for your Google account and can hold API keys for AI providers, so security
problems in it matter. Thank you for reporting them responsibly.

## Supported versions

Only the [latest release](https://github.com/adrianh21/Uvro-Mail/releases/latest) gets security fixes. Installed
copies update themselves, so a fix reaches users through a new release. Please check that a problem still happens
in the latest release before reporting it.

## Reporting a vulnerability

**Please don't open a public issue for a security problem.** Report it privately instead:

1. Go to the repository's [Security tab](https://github.com/adrianh21/Uvro-Mail/security) and choose
   **Report a vulnerability** ([direct link](https://github.com/adrianh21/Uvro-Mail/security/advisories/new)).
2. Describe the problem, the version you tested (**Settings → Updates** shows it), and how to reproduce it. A sample
   email (as an `.eml` file, which **Show details → Download original** saves) is often the quickest way.
3. Say how you'd like to be credited, if at all.

Don't include real mail, tokens or API keys of yours or anyone else's in a report.

Uvro Mail is maintained by one person in their spare time, so there's no guaranteed response time. Expect an
acknowledgement within about a week. Once a fix is released, the advisory is published with credit to you
(unless you prefer otherwise). Please keep the details private until then.

## In scope

Problems in this repository's code and in the releases built from it, for example:

- An email that can run script, load remote content while images are blocked, escape the sandboxed email frame,
  or read or change anything outside it.
- Ways to steal or leak the Google token, an AI provider's API key, or the local mail cache.
- Ways to install an update that isn't a genuine release, or to bypass the `SHA256SUMS` check.
- An email that makes the app take an action you didn't ask for, such as sending, deleting or moving mail,
  including through the AI features (prompt injection that leads to an action without your confirmation).
- Attachment handling that opens or runs a file, or writes outside the folder you chose.
- Security checks or AI verdicts that can be made to show a dangerous email as safe in a way that defeats the
  design (for example, hiding a failed check), rather than ordinary misjudgments.

## Out of scope

- The installer isn't code-signed, so Windows SmartScreen warns about it. That's known.
- Weaknesses in Gmail, Google's sign-in, the AI providers' APIs, WebView2 or Windows themselves (report those to their
  owners), unless Uvro Mail uses them unsafely.
- Attacks that need someone who already controls your Windows account, such as reading Windows Credential
  Manager or the cache file.
- The security checks and AI verdicts missing a particular phishing or scam email. They're advice and can be wrong;
  please open a normal issue with a (safe) example instead.
- Problems in development builds or in versions older than the latest release.

## How Uvro Mail protects you

For context when looking for problems:

- **Emails** are cleaned with DOMPurify and shown in a sandboxed iframe without script, behind a
  Content-Security-Policy that blocks remote loads unless you allow images for that message or sender. Link clicks
  open in your browser, and hovering a link shows where it really goes.
- **Your Google tokens** (one per account) and **AI providers' API keys** are kept in Windows Credential Manager (entry
  `UvroMail`), not in files. Sign-in uses OAuth with PKCE through a loopback address on your computer.
- **Mail** is cached in `%LOCALAPPDATA%\UvroMail\mail.db` (`mail-2.db` and so on for other accounts), and an
  account's cache is deleted when you sign out of it. Nothing is sent anywhere
  except Gmail, and the AI provider you chose (Anthropic, OpenAI, Google, or the OpenAI-compatible server you
  entered) when you use an AI feature or turn on the automatic AI check. A server on another computer must use
  HTTPS, so mail isn't sent to it unencrypted; plain HTTP is allowed only for one on your own PC.
- **Updates** come only from this repository's GitHub releases and are checked against the release's
  `SHA256SUMS` before installing.
- **Attachments** are only saved where you choose, with cleaned file names; the app never opens or runs them.
- **AI features** treat email content as untrusted. Suggested actions (such as triage) only run when you apply them.
- **Security checks** run locally on incoming mail (sender verification, look-alike addresses, misleading links,
  risky attachments) and warn you; they never move or delete mail.
