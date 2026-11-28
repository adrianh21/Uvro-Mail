import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

/**
 * In-app replacements for window.confirm / window.prompt, styled like the
 * rest of the app. Call confirmDialog(...) or promptDialog(...) anywhere and
 * await the answer; <AppDialogs /> (mounted once in App) renders them.
 */

type ConfirmOptions = {
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
};

type PromptOptions = {
  title: string;
  description?: React.ReactNode;
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  /** Optional third button (e.g. "Remove link"); resolves to "" when chosen. */
  clearLabel?: string;
};

type Request =
  | { kind: "confirm"; opts: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: "prompt"; opts: PromptOptions; resolve: (value: string | null) => void };

// One dialog at a time; later requests wait their turn.
let queue: Request[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function push(r: Request) {
  queue = [...queue, r];
  emit();
}

function finish() {
  queue = queue.slice(1);
  emit();
}

export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => push({ kind: "confirm", opts, resolve }));
}

/** Resolves to the entered text, "" for the clear button, or null when cancelled. */
export function promptDialog(opts: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => push({ kind: "prompt", opts, resolve }));
}

export function AppDialogs() {
  const current = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => queue[0],
  );
  const [value, setValue] = useState("");

  useEffect(() => {
    if (current?.kind === "prompt") setValue(current.opts.defaultValue ?? "");
  }, [current]);

  if (!current) return null;

  function answer(result: boolean | string | null) {
    if (!current) return;
    if (current.kind === "confirm") current.resolve(result === true);
    else current.resolve(typeof result === "string" ? result : null);
    finish();
  }

  const { opts } = current;
  const destructive = current.kind === "confirm" && current.opts.destructive;

  return (
    <Dialog open onOpenChange={(open) => !open && answer(current.kind === "confirm" ? false : null)}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            answer(current.kind === "confirm" ? true : value);
          }}
        >
          <DialogHeader>
            <DialogTitle>{opts.title}</DialogTitle>
            {opts.description ? (
              <DialogDescription>{opts.description}</DialogDescription>
            ) : (
              <DialogDescription className="sr-only">{opts.title}</DialogDescription>
            )}
          </DialogHeader>

          {current.kind === "prompt" && (
            <Input
              autoFocus
              aria-label={current.opts.label ?? current.opts.title}
              placeholder={current.opts.placeholder}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
            />
          )}

          <DialogFooter>
            {current.kind === "prompt" && current.opts.clearLabel && (
              <Button type="button" variant="ghost" className="sm:mr-auto" onClick={() => answer("")}>
                {current.opts.clearLabel}
              </Button>
            )}
            <Button type="button" variant="outline" onClick={() => answer(current.kind === "confirm" ? false : null)}>
              {current.kind === "confirm" ? (current.opts.cancelLabel ?? "Cancel") : "Cancel"}
            </Button>
            <Button
              type="submit"
              variant={destructive ? "destructive" : "default"}
              autoFocus={current.kind === "confirm"}
            >
              {opts.confirmLabel ?? "OK"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
