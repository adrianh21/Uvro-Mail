import { confirmDialog } from "@/components/app-dialogs";
import { notifyError } from "@/lib/notify";
import { MailService } from "../../bindings/uvromail/internal/mail";

/**
 * Asks to sign in again for a permission the current sign-in lacks, and does
 * it. Resolves to true when signed in again to the same account (a
 * different account reloads the app with its mail).
 */
export async function signInAgain(email: string, title: string, description: string): Promise<boolean> {
  const ok = await confirmDialog({
    title,
    description: `${description} Sign in again in your browser to allow it. Your mail on this computer is kept.`,
    confirmLabel: "Sign in",
  });
  if (!ok) return false;
  try {
    const status = await MailService.SignIn();
    if (status.email !== email) {
      window.location.reload();
      return false;
    }
    return true;
  } catch (e) {
    notifyError(e);
    return false;
  }
}
