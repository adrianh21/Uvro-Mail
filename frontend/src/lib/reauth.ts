import { confirmDialog } from "@/components/app-dialogs";
import { notifyError } from "@/lib/notify";
import { errorMessage } from "@/lib/format";
import { getAccounts } from "@/lib/accounts";
import { MailService } from "../../bindings/uvromail/internal/mail";

/**
 * Asks to sign in to an account again for a permission its sign-in lacks,
 * and does it. Resolves to true when signed in again.
 */
/** The account an error from Go is about: with several accounts, it starts
 * with the account's address. */
export function accountInError(e: unknown, fallback = ""): string {
  const msg = errorMessage(e);
  return getAccounts().find((a) => a.email && msg.startsWith(`${a.email}: `))?.key ?? fallback;
}

export async function signInAgain(account: string, title: string, description: string): Promise<boolean> {
  const ok = await confirmDialog({
    title,
    description: `${description} Sign in again in your browser to allow it. Your mail on this computer is kept.`,
    confirmLabel: "Sign in",
  });
  if (!ok) return false;
  try {
    await MailService.SignIn(account);
    return true;
  } catch (e) {
    notifyError(e);
    return false;
  }
}
