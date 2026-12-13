import {
  ChevronsUpDown,
  Inbox as InboxIcon,
  LogIn,
  LogOut,
  Settings,
  Sparkles,
  TriangleAlert,
  UserPlus,
} from "lucide-react";
import { Tip } from "@/components/tip";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ItemButton } from "@/components/ui/item-button";
import { accountColor, useAccounts } from "@/lib/accounts";
import { useAIConfigured } from "@/lib/ai";
import { appActions } from "@/lib/app-module";
import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AccountInfo } from "../../bindings/uvromail/internal/mail/models";

/** An account's initials, ringed in its color. */
export function AccountAvatar({ account, ring }: { account: AccountInfo; ring?: boolean }) {
  return (
    <Avatar size="sm" className={cn(ring && "ring-2 ring-sidebar")}>
      <AvatarFallback style={{ boxShadow: `inset 0 0 0 1.5px ${accountColor(account.key)}` }}>
        {account.name ? initials(account.name) : initials(account.email)[0]}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * Your accounts, at the bottom of the sidebar in Mail, Calendar and People:
 * switch to an account's inbox, sign in or out, add one, and open the
 * settings. What it does is done by Mail (appActions), which is always there.
 */
export function AccountMenu({ rail, children }: {
  /** The sidebar is collapsed to icons. */
  rail?: boolean;
  /** More items, after the settings (Mail's command palette and shortcuts). */
  children?: React.ReactNode;
}) {
  const accounts = useAccounts();
  const aiConfigured = useAIConfigured();
  const several = accounts.length > 1;
  /** The first account: the one shown in the menu when there's just one. */
  const me = accounts[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <ItemButton
          aria-label={
            several
              ? `Accounts: ${accounts.map((a) => a.email).join(", ")}`
              : `Account: ${me?.name ? `${me.name} (${me.email})` : (me?.email ?? "")}`
          }
          className={cn(
            "flex w-full items-center gap-2 rounded-md p-1 hover:bg-sidebar-accent aria-expanded:bg-sidebar-accent",
            rail && "justify-center",
          )}
        >
          {several ? (
            <span className="flex -space-x-1.5">
              {accounts.slice(0, 3).map((a) => (
                <AccountAvatar key={a.key} account={a} ring />
              ))}
            </span>
          ) : (
            me && <AccountAvatar account={me} />
          )}
          {!rail && (
            <>
              {several ? (
                <span className="min-w-0 flex-1 truncate text-left text-sm font-medium">{accounts.length} accounts</span>
              ) : (
                <Tip label={me?.email ?? ""} side="top">
                  {me?.name ? (
                    <span className="min-w-0 flex-1 truncate text-left text-sm font-medium">{me.name}</span>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{me?.email}</span>
                  )}
                </Tip>
              )}
              {accounts.some((a) => !a.signedIn) && (
                <Tip label="An account needs you to sign in again" side="top">
                  <TriangleAlert className="size-3.5 shrink-0 text-destructive" />
                </Tip>
              )}
              <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
            </>
          )}
        </ItemButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-64">
        {several ? (
          accounts.map((a) => (
            <DropdownMenuSub key={a.key}>
              <DropdownMenuSubTrigger className="gap-2">
                <AccountAvatar account={a} />
                <span className="min-w-0 flex-1">
                  {a.name && <span className="block truncate text-sm">{a.name}</span>}
                  <span className="block truncate text-xs text-muted-foreground">{a.email}</span>
                </span>
                {!a.signedIn && <TriangleAlert className="text-destructive" />}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="w-52">
                {a.signedIn ? (
                  <DropdownMenuItem onSelect={() => appActions.showInbox(a.key)}>
                    <InboxIcon /> Show its inbox
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={() => appActions.signIn(a.key)}>
                    <LogIn /> Sign in again…
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => appActions.signOut(a.key)}>
                  <LogOut /> Sign out…
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))
        ) : (
          <DropdownMenuLabel className="font-normal">
            {me?.name && <span className="block truncate text-sm font-medium">{me.name}</span>}
            <span className="block truncate text-xs text-muted-foreground">{me?.email}</span>
          </DropdownMenuLabel>
        )}
        <DropdownMenuItem onSelect={() => appActions.addAccount()}>
          <UserPlus /> Add another account…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => appActions.openSettings()}>
          <Settings /> Settings
          <DropdownMenuShortcut>Ctrl+,</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => appActions.openAISettings()}>
          <Sparkles className={cn(aiConfigured && "text-primary")} />
          {aiConfigured ? "AI settings" : "Set up AI features"}
        </DropdownMenuItem>
        {children}
        {!several && me && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => appActions.signOut(me.key)}>
              <LogOut /> Sign out…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
