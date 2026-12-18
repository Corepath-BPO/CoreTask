import type { Attachment } from '@coretask/types';
import { ChevronLeft, ChevronRight, Download, ExternalLink, FileX2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

import { useAttachmentViewUrl } from '../hooks/use-attachment-view-url';
import { useDownloadAttachment } from '../hooks/use-attachments';
import { formatBytes } from '../lib/format-bytes';
import { viewKind } from '../lib/view-kind';

interface AttachmentViewerProps {
  workspaceId: string | undefined;
  /** The files the arrows move through, in strip order; each one viewable. */
  files: Attachment[];
  /** Which one is open; null closes the viewer. */
  index: number | null;
  onIndexChange: (index: number | null) => void;
}

/**
 * Asana's full-size viewer: one file at a time — a picture, a PDF, a video or
 * text — arrows and ←/→ to move along the strip, the filename underneath, a
 * download button, Escape to close. The file's URL is fetched on the way in,
 * like every other view of an attachment, so an expired link is refreshed
 * rather than shown broken.
 */
export function AttachmentViewer({
  workspaceId,
  files,
  index,
  onIndexChange,
}: AttachmentViewerProps) {
  const open = index !== null && files.length > 0;
  const current = open ? (files[Math.min(index, files.length - 1)] ?? null) : null;
  const view = useAttachmentViewUrl(workspaceId, current?.id ?? null);
  // A link past its life is being replaced; it is not worth showing meanwhile.
  const url = view.data && !view.isStale ? view.data.url : null;
  const download = useDownloadAttachment(workspaceId);

  const step = (delta: number) => {
    if (index === null || files.length === 0) return;
    onIndexChange((index + delta + files.length) % files.length);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      // A focused video seeks with the same keys.
      if (event.target instanceof HTMLVideoElement) return;
      if (event.key === 'ArrowRight') step(1);
      if (event.key === 'ArrowLeft') step(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, index, files.length]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onIndexChange(null)}>
      <DialogContent
        className="flex max-h-[95vh] w-[min(96vw,72rem)] max-w-none flex-col gap-3 bg-background/95 p-4 sm:max-w-none"
        aria-label={current ? current.filename : 'Attachment'}
      >
        <DialogTitle className="sr-only">{current?.filename ?? 'Attachment'}</DialogTitle>
        <DialogDescription className="sr-only">
          Use the left and right arrow keys to move between files.
        </DialogDescription>

        {/* Room at the sides for the arrows, which must not cover a PDF's own controls. */}
        <div
          className={cn(
            'relative flex min-h-0 flex-1 items-center justify-center pt-6',
            files.length > 1 && 'px-11',
          )}
        >
          {files.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Previous file"
              onClick={() => step(-1)}
              className="absolute left-0 top-1/2 z-10 -translate-y-1/2"
            >
              <ChevronLeft className="size-5" aria-hidden="true" />
            </Button>
          )}

          {current && view.isError ? (
            <Unavailable file={current} />
          ) : current ? (
            // Keyed by the file, so one that failed does not mark the next broken.
            <FileView
              key={current.id}
              file={current}
              url={url}
              onExpired={() => void view.refetch()}
            />
          ) : null}

          {files.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Next file"
              onClick={() => step(1)}
              className="absolute right-0 top-1/2 z-10 -translate-y-1/2"
            >
              <ChevronRight className="size-5" aria-hidden="true" />
            </Button>
          )}
        </div>

        {current && (
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <p className="min-w-0 flex-1 truncate">
              <span className="font-medium">{current.filename}</span>
              <span className="text-muted-foreground">
                {' '}
                · {formatBytes(current.sizeBytes)}
                {files.length > 1 ? ` · ${(index ?? 0) + 1} of ${files.length}` : ''}
              </span>
            </p>
            <div className="flex gap-2">
              {/* A phone's browser draws no PDF inside a page, only on its own. */}
              {view.data && (
                <Button asChild variant="outline" size="sm">
                  <a href={view.data.url} target="_blank" rel="noreferrer">
                    <ExternalLink className="size-4" aria-hidden="true" />
                    Open in new tab
                  </a>
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={download.isPending}
                onClick={() => download.mutate(current.id)}
              >
                <Download className="size-4" aria-hidden="true" />
                Download
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Holds on to the link it opened with: the query renews it every few minutes,
 * and following along would restart a video or send a PDF back to page one. A
 * newer link is taken only when the held one stops working.
 */
function FileView({
  file,
  url,
  onExpired,
}: {
  file: Attachment;
  /** A working link, or null while one is being fetched. */
  url: string | null;
  onExpired: () => void;
}) {
  const [held, setHeld] = useState(url);
  const [failed, setFailed] = useState(false);
  if (held === null && url !== null) setHeld(url);

  const onError = () => {
    if (url === held) return setFailed(true);
    setHeld(url);
    if (url === null) onExpired();
  };

  if (failed) return <Unavailable file={file} />;
  if (held === null) {
    return <Skeleton className="h-64 w-96 max-w-full" aria-label="Loading file" />;
  }

  switch (viewKind(file)) {
    case 'image':
      return (
        <img
          src={held}
          alt={file.filename}
          onError={onError}
          className="max-h-[80vh] max-w-full rounded-md object-contain"
          draggable={false}
        />
      );
    case 'video':
      return (
        <video
          src={held}
          controls
          aria-label={file.filename}
          onError={onError}
          className="max-h-[80vh] max-w-full rounded-md"
        />
      );
    case 'pdf':
    case 'text':
      // A ground of its own, so a text file stays readable in either theme. The
      // fragment closes the PDF viewer's page list, which would take half a small window.
      return (
        <iframe
          src={viewKind(file) === 'pdf' ? `${held}#navpanes=0` : held}
          title={file.filename}
          className="h-[78vh] w-full rounded-md border bg-white [color-scheme:light]"
        />
      );
    default:
      return <Unavailable file={file} />;
  }
}

function Unavailable({ file }: { file: Attachment }) {
  return (
    <span
      role="img"
      aria-label={`${file.filename} (preview unavailable)`}
      className="flex h-64 w-96 max-w-full items-center justify-center gap-2 rounded-md border border-dashed text-sm text-muted-foreground"
    >
      <FileX2 className="size-5" aria-hidden="true" />
      Preview unavailable. Try downloading it.
    </span>
  );
}
