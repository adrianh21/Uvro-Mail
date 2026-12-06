import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { CredentialsSetup, SignInScreen } from "@/components/setup-screens";
import { Inbox } from "@/components/inbox";
import { TitleBar } from "@/components/title-bar";
import { AppDialogs, confirmDialog } from "@/components/app-dialogs";
import { forgetContactPhotos } from "@/lib/contact-photos";
import { notifyError } from "@/lib/notify";
import { useComposing, usePrefs } from "@/lib/prefs";
import { watchUpdates } from "@/lib/updates";
import { TrayService } from "../bindings/uvromail/internal/desktop";
import { MailService } from "../bindings/uvromail/internal/mail";
import type { Status } from "../bindings/uvromail/internal/mail/models";

export default function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const composing = useComposing();
  const { closeToTray, autoAICheck, aiCheckNewSenders, contactPhotos } = usePrefs();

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

  // Downloaded updates are announced with a toast wherever the user is.
  useEffect(watchUpdates, []);

  const recheck = useCallback(async () => {
    setStatus(await MailService.GetStatus());
  }, []);

  useEffect(() => {
    recheck();
  }, [recheck]);

  async function signOut() {
    const ok = await confirmDialog({
      title: "Sign out of Uvro Mail?",
      description:
        "The copy of your mail saved on this computer will be deleted and downloaded again the next time you sign in. Nothing is deleted from Gmail.",
      confirmLabel: "Sign out",
      destructive: true,
    });
    if (!ok) return;
    try {
      await MailService.SignOut();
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
    screen = <SignInScreen onSignedIn={setStatus} />;
  } else {
    screen = <Inbox email={status.email} onSignOut={signOut} />;
  }

  return (
    <TooltipProvider delayDuration={400} disableHoverableContent>
      <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
        <TitleBar />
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
