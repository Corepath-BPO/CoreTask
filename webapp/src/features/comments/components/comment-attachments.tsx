import type { Attachment } from '@coretask/types';
import { Download } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { AttachmentThumbnail } from '@/features/attachments/components/attachment-thumbnail';
import { AttachmentViewer } from '@/features/attachments/components/attachment-viewer';
import { useDownloadAttachment } from '@/features/attachments/hooks/use-attachments';
import { formatBytes } from '@/features/attachments/lib/format-bytes';
import { isImage } from '@/features/attachments/lib/is-image';
import { isViewable } from '@/features/attachments/lib/view-kind';

interface CommentAttachmentsProps {
  workspaceId: string | undefined;
  attachments: Attachment[];
}

/**
 * Files inside the thread, as Asana shows them: a picture whole and large
 * enough to read, anything else as a card with its name. Clicking either opens
 * the viewer. The same files are still in the panel's strip above — they
 * belong to the item — this is just where they were said.
 */
export function CommentAttachments({ workspaceId, attachments }: CommentAttachmentsProps) {
  const download = useDownloadAttachment(workspaceId);
  const [open, setOpen] = useState<number | null>(null);

  if (attachments.length === 0) return null;

  const viewable = attachments.filter(isViewable);
  const openerFor = (attachment: Attachment) => {
    const index = viewable.indexOf(attachment);
    return index >= 0 ? () => setOpen(index) : undefined;
  };
  const pictures = attachments.filter(isImage);
  const files = attachments.filter((attachment) => !isImage(attachment));

  return (
    <div className="mt-2 space-y-2" role="group" aria-label="Attached files">
      {pictures.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {pictures.map((attachment) => (
            <li key={attachment.id} className="max-w-full">
              <AttachmentThumbnail
                workspaceId={workspaceId}
                attachment={attachment}
                onOpen={openerFor(attachment)}
                // A floor on the size, so the thread does not jump as it loads.
                className="min-h-24 min-w-24 max-w-full"
                imageClassName="max-h-64 max-w-full object-contain"
              />
            </li>
          ))}
        </ul>
      )}

      {files.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {files.map((attachment) => {
            const onOpen = openerFor(attachment);
            return (
              <li
                key={attachment.id}
                className="flex max-w-full items-center gap-2 rounded-md border bg-muted/40 p-1.5 text-xs"
              >
                <AttachmentThumbnail
                  workspaceId={workspaceId}
                  attachment={attachment}
                  onOpen={onOpen}
                  className="size-10 shrink-0"
                />
                <span className="min-w-0">
                  <span className="block max-w-56 truncate font-medium" title={attachment.filename}>
                    {attachment.filename}
                  </span>
                  <span className="text-muted-foreground">{formatBytes(attachment.sizeBytes)}</span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Download ${attachment.filename}`}
                  disabled={download.isPending}
                  onClick={() => download.mutate(attachment.id)}
                >
                  <Download className="size-3.5" aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <AttachmentViewer
        workspaceId={workspaceId}
        files={viewable}
        index={open}
        onIndexChange={setOpen}
      />
    </div>
  );
}
