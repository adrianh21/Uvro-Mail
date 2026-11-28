import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { CredentialsSetup, SignInScreen } from "@/components/setup-screens";
import { Inbox } from "@/components/inbox";
import { MailService } from "../bindings/uvromail/internal/mail";
import type { Status } from "../bindings/uvromail/internal/mail/models";

export default function App() {
  const [status, setStatus] = useState<Status | null>(null);

  const recheck = useCallback(async () => {
    setStatus(await MailService.GetStatus());
  }, []);

  useEffect(() => {
    recheck();
  }, [recheck]);

  async function signOut() {
    await MailService.SignOut();
    await recheck();
  }

  let screen: React.ReactNode;
  if (!status) {
    screen = (
      <div className="flex h-screen items-center justify-center bg-background">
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
    <TooltipProvider>
      {screen}
      <Toaster theme="dark" position="bottom-left" />
    </TooltipProvider>
  );
}
