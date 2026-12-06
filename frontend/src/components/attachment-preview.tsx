import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { ErrorBox } from "@/components/error-box";
import { IconButton } from "@/components/tip";
import { errorMessage } from "@/lib/format";
import { MailService } from "../../bindings/uvromail/internal/mail";
import type { Attachment, AttachmentPreview } from "../../bindings/uvromail/internal/mail/models";

/** Image types shown in the app (never SVG, which can carry scripts). */
const IMAGE = /^image\/(png|jpe?g|gif|webp|bmp)$/i;
const IMAGE_NAME = /\.(png|jpe?g|gif|webp|bmp)$/i;

export const looksLikeImage = (a: Attachment) => IMAGE.test(a.contentType) || IMAGE_NAME.test(a.filename);
const looksLikePDF = (a: Attachment) => /^application\/pdf$/i.test(a.contentType) || /\.pdf$/i.test(a.filename);

/** Whether it's worth offering a preview. The backend decides from the bytes. */
export const canPreview = (a: Attachment) => looksLikeImage(a) || looksLikePDF(a);

/** A blob: URL for a preview; the type is the one the backend found in the bytes. */
export function previewURL(p: AttachmentPreview): string {
  const bin = atob(p.data ?? "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: p.contentType }));
}

/** Thumbnails of a message's image attachments, by index. */
export function useThumbnails(messageId: string, attachments: Attachment[] | null | undefined, enabled: boolean) {
  const [urls, setUrls] = useState<Map<number, string>>(new Map());
  const wanted = enabled && !!attachments?.some(looksLikeImage);
  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    const made: string[] = [];
    MailService.ImagePreviews(messageId)
      .then((list) => {
        if (cancelled) return;
        const next = new Map<number, string>();
        for (const p of list ?? []) {
          const url = previewURL(p);
          made.push(url);
          next.set(p.index, url);
        }
        setUrls(next);
      })
      .catch(() => {}); // the files can still be saved
    return () => {
      cancelled = true;
      made.forEach((u) => URL.revokeObjectURL(u));
      setUrls(new Map());
    };
  }, [messageId, wanted]);
  return urls;
}

/** Shows an image or PDF attachment, with arrows to the others. */
export function AttachmentPreviewDialog({ messageId, attachments, index, onIndex, onSave, thumbnails }: {
  messageId: string;
  attachments: Attachment[];
  /** null when closed. */
  index: number | null;
  onIndex: (index: number | null) => void;
  onSave: (index: number) => void;
  /** Images already loaded for thumbnails. */
  thumbnails: Map<number, string>;
}) {
  const [shown, setShown] = useState<{ url: string; type: string; owned: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const open = index !== null;
  const a = index !== null ? attachments[index] : null;
  const previewable = attachments.map((x, i) => (canPreview(x) ? i : -1)).filter((i) => i >= 0);
  const at = index === null ? -1 : previewable.indexOf(index);

  useEffect(() => {
    if (index === null) return;
    setError(null);
    const thumb = thumbnails.get(index);
    if (thumb) {
      setShown({ url: thumb, type: "image", owned: false });
      return;
    }
    setShown(null);
    let cancelled = false;
    let url = "";
    MailService.PreviewAttachment(messageId, index)
      .then((p) => {
        if (cancelled) return;
        url = previewURL(p);
        setShown({ url, type: p.contentType, owned: true });
      })
      .catch((e) => !cancelled && setError(errorMessage(e)));
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [messageId, index, thumbnails]);

  const go = (delta: number) => {
    const next = previewable[at + delta];
    if (next !== undefined) onIndex(next);
  };
  const name = a?.filename || "attachment";

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onIndex(null)}>
      <DialogContent
        className="flex max-h-[92vh] flex-col gap-3 sm:max-w-5xl"
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") go(-1);
          if (e.key === "ArrowRight") go(1);
        }}
      >
        <div className="flex min-w-0 items-center gap-2 pr-8">
          <DialogTitle className="min-w-0 flex-1 truncate text-base">{name}</DialogTitle>
          <DialogDescription className="sr-only">Preview of an attachment</DialogDescription>
          {previewable.length > 1 && (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {at + 1} of {previewable.length}
            </span>
          )}
          <IconButton label="Previous attachment (←)" disabled={at <= 0} onClick={() => go(-1)}>
            <ChevronLeft />
          </IconButton>
          <IconButton label="Next attachment (→)" disabled={at < 0 || at >= previewable.length - 1} onClick={() => go(1)}>
            <ChevronRight />
          </IconButton>
          {index !== null && (
            <Button size="sm" variant="outline" onClick={() => onSave(index)}>
              <Download /> Save…
            </Button>
          )}
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto rounded-md bg-muted/40">
          {error ? (
            <div className="p-6">
              <ErrorBox text={error} />
            </div>
          ) : !shown ? (
            <Loader2 className="m-16 size-6 animate-spin text-muted-foreground" />
          ) : shown.type === "application/pdf" ? (
            <iframe title={name} src={shown.url} className="h-[75vh] w-full rounded-md border-0 bg-white" />
          ) : (
            <img src={shown.url} alt={name} className="max-h-[75vh] max-w-full object-contain" />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
