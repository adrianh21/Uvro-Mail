import { useState } from "react";
import { FolderOpen, Loader2, Mail, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Status } from "../../bindings/uvromail/internal/mail/models";
import { errorMessage } from "@/lib/format";

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-screen items-center justify-center bg-background p-8 text-foreground">
      <div className="w-full max-w-lg space-y-6">
        <div className="flex items-center gap-3">
          <div className="flex size-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
            <Mail className="size-5" />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">Uvro Mail</h1>
        </div>
        {children}
      </div>
    </div>
  );
}

export function CredentialsSetup({ status, onRecheck }: { status: Status; onRecheck: () => void }) {
  return (
    <Shell>
      <div className="space-y-4 text-sm text-muted-foreground">
        <p className="text-base text-foreground">One-time setup: connect a Google OAuth client.</p>
        <ol className="list-decimal space-y-2 pl-5">
          <li>
            In Google Cloud Console, create a project and enable the <b className="text-foreground">Gmail API</b>.
          </li>
          <li>
            Configure the OAuth consent screen (External), add yourself, and set publishing status to{" "}
            <b className="text-foreground">In production</b> so tokens don't expire after 7 days.
          </li>
          <li>
            Create an OAuth client ID of type <b className="text-foreground">Desktop app</b> and download its JSON.
          </li>
          <li>
            Save it as:
            <code className="mt-1 block break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs text-foreground">
              {status.credentialsPath}
            </code>
          </li>
        </ol>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" onClick={() => MailService.OpenConfigFolder()}>
          <FolderOpen /> Open folder
        </Button>
        <Button onClick={onRecheck}>
          <RefreshCw /> I've added it
        </Button>
      </div>
    </Shell>
  );
}

export function SignInScreen({ onSignedIn }: { onSignedIn: (s: Status) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function signIn() {
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await MailService.SignIn());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell>
      <p className="text-muted-foreground">
        Sign in with Google to load your inbox. Your browser will open; when you're done, come back here.
      </p>
      {error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
      <Button size="lg" onClick={signIn} disabled={busy}>
        {busy ? <Loader2 className="animate-spin" /> : <Mail />}
        {busy ? "Waiting for browser…" : "Sign in with Google"}
      </Button>
    </Shell>
  );
}
