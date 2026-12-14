import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Events } from "@wailsio/runtime";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { CredentialsSetup, SignInScreen } from "@/components/setup-screens";
import { Inbox } from "@/components/inbox";
import { TitleBar } from "@/components/title-bar";
import { AppDialogs, confirmDialog } from "@/components/app-dialogs";
import { AppRail } from "@/components/app-rail";
import { CalendarApp } from "@/components/calendar/calendar-app";
import { PeopleApp } from "@/components/people/people-app";
import { openCalendarEvent, setAppModule, useAppModule } from "@/lib/app-module";
import { accountLabel, setAccounts } from "@/lib/accounts";
import { forgetContactPhotos } from "@/lib/contact-photos";
import { forgetPeople } from "@/lib/people";
import { overlayOpen } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { notifyError } from "@/lib/notify";
import { useComposing, usePrefs } from "@/lib/prefs";
import { watchUpdates } from "@/lib/updates";
import { TrayService } from "../bindings/uvromail/internal/desktop";
import { CalendarService, MailService, PeopleService } from "../bindings/uvromail/internal/mail";
import type { Status } from "../bindings/uvromail/internal/mail/models";

/** The part of the app not shown: see-through, unclickable and left out by keyboard and screen readers. */
const HIDDEN = "pointer-events-none opacity-0";

export default function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [inboxUnread, setInboxUnread] = useState(0);
  const composing = useComposing();
  const { closeToTray, autoAICheck, aiCheckNewSenders, contactPhotos, calendar, calendarReminders, calendarVisibility, people } =
    usePrefs();
  const module = useAppModule();
  const signedIn = status?.hasCredentials && status.signedIn;
  // Calendar and People load the first time they're opened, then stay like Mail does.
  const [calendarOpened, setCalendarOpened] = useState(false);
  if (module === "calendar" && !calendarOpened) setCalendarOpened(true);
  const [peopleOpened, setPeopleOpened] = useState(false);
  if (module === "people" && !peopleOpened) setPeopleOpened(true);

  // The setting lives with the other preferences; the window's close
  // button is handled in Go, so it's told whenever it changes.
  useEffect(() => {
    TrayService.SetCloseToTray(closeToTray).catch(() => {});
  }, [closeToTray]);

  // New mail is scanned in Go, which needs to know whether to ask Claude.
  useEffect(() => {
    MailService.SetAutoSecurityAI(autoAICheck, aiCheckNewSenders).catch(() => {});
  }, [autoAICheck, aiCheckNewSenders]);

  // Contact photos are loaded in Go; once it knows, ask for them afresh.
  useEffect(() => {
    MailService.SetContactPhotos(contactPhotos)
      .catch(() => {})
      .finally(forgetContactPhotos);
  }, [contactPhotos]);

  // Signing in again must keep the calendar access while it's on.
  useEffect(() => {
    CalendarService.SetCalendar(calendar).catch(() => {});
  }, [calendar]);

  // Contacts are kept in Go while People is on; off, they're forgotten.
  useEffect(() => {
    PeopleService.SetPeople(people).catch(() => {});
    if (!people) forgetPeople();
  }, [people]);

  // Reminders come from Go, for the calendars shown here, whether Calendar
  // is open or not; a clicked one opens its event.
  useEffect(() => {
    CalendarService.SetReminders(calendarReminders).catch(() => {});
  }, [calendarReminders]);
  useEffect(() => {
    CalendarService.SetVisibility(calendarVisibility).catch(() => {});
  }, [calendarVisibility]);
  useEffect(
    () =>
      Events.On("calendar:open", (ev) => {
        if (ev.data?.eventId) openCalendarEvent(ev.data);
      }),
    [],
  );

  // Ctrl+1, 2 and 3 switch between Mail, Calendar and People, as in Outlook.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.defaultPrevented) return;
      const to = ({ "1": "mail", "2": "calendar", "3": "people" } as const)[e.key as "1" | "2" | "3"];
      if (!to || overlayOpen()) return;
      e.preventDefault();
      setAppModule(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Downloaded updates are announced with a toast wherever the user is.
  useEffect(watchUpdates, []);

  const showStatus = useCallback((s: Status) => {
    setAccounts(s.accounts);
    if (!s.hasCredentials || !s.signedIn) setInboxUnread(0);
    setStatus(s);
  }, []);
  const recheck = useCallback(async () => {
    showStatus(await MailService.GetStatus());
  }, [showStatus]);

  // Accounts come and go, and sign in and out, from Mail's account menu
  // and in Go (a sign-in that stopped working).
  useEffect(() => {
    void recheck();
    return Events.On("accounts:changed", () => void recheck());
  }, [recheck]);

  async function signOut(account: string) {
    const several = (status?.accounts?.length ?? 0) > 1;
    const ok = await confirmDialog({
      title: several ? `Sign out of ${accountLabel(account)}?` : "Sign out of Uvro Mail?",
      description: several
        ? "Its mail, calendar and contacts leave Uvro Mail, and the copy saved on this computer is deleted. Nothing is deleted from Google. Your other accounts stay."
        : "The copy of your mail saved on this computer will be deleted and downloaded again the next time you sign in. Nothing is deleted from Gmail.",
      confirmLabel: "Sign out",
      destructive: true,
    });
    if (!ok) return;
    try {
      await MailService.SignOut(account);
      await recheck();
    } catch (e) {
      notifyError(e);
    }
  }

  let screen: React.ReactNode;
  if (!status) {
    screen = (
      <div className="flex h-full items-center justify-center bg-background">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  } else if (!status.hasCredentials) {
    screen = <CredentialsSetup status={status} onRecheck={recheck} />;
  } else if (!status.signedIn) {
    screen = <SignInScreen accounts={status.accounts ?? []} onSignedIn={showStatus} />;
  } else {
    screen = (
      <div className="flex h-full">
        <AppRail />
        {/* Hidden parts stay loaded and keep their size (display: none would make the mail
            list measure its rows as empty and lose its place), so switching back loses nothing. */}
        <div className="relative min-w-0 flex-1">
          <div className={cn("absolute inset-0", module !== "mail" && HIDDEN)} inert={module !== "mail"}>
            <Inbox onSignOut={signOut} onUnreadChange={setInboxUnread} active={module === "mail"} />
          </div>
          {calendarOpened && (
            <div className={cn("absolute inset-0", module !== "calendar" && HIDDEN)} inert={module !== "calendar"}>
              <CalendarApp active={module === "calendar"} />
            </div>
          )}
          {peopleOpened && (
            <div className={cn("absolute inset-0", module !== "people" && HIDDEN)} inert={module !== "people"}>
              <PeopleApp active={module === "people"} />
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <TooltipProvider delayDuration={400} disableHoverableContent>
      <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
        <TitleBar module={signedIn ? module : "mail"} inboxUnread={signedIn ? inboxUnread : 0} />
        <div className="min-h-0 flex-1">{screen}</div>
      </div>
      <AppDialogs />
      {/* Clear of the sidebar's account menu, the compose window and the title bar. */}
      {/* pointer-events: dialogs disable the rest of the page, but Undo must stay clickable. */}
      <Toaster
        position={composing ? "top-right" : "bottom-right"}
        offset={composing ? { top: 48 } : undefined}
        className="toaster group pointer-events-auto!"
      />
    </TooltipProvider>
  );
}
