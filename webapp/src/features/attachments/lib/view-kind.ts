import { INLINE_TEXT_MIME_TYPES, INLINE_VIEW_MIME_TYPES } from '@coretask/contracts';
import type { Attachment } from '@coretask/types';

export type ViewKind = 'image' | 'video' | 'pdf' | 'text';

/**
 * How the file viewer shows a file, or null for one that can only be
 * downloaded: an Office document, an archive, or an SVG, which can carry
 * script. Read from the API's own list, so the viewer never offers a file the
 * API would refuse.
 */
export function viewKind({ mimeType }: Pick<Attachment, 'mimeType'>): ViewKind | null {
  if (!INLINE_VIEW_MIME_TYPES.includes(mimeType)) return null;
  if (INLINE_TEXT_MIME_TYPES.includes(mimeType)) return 'text';
  if (mimeType === 'application/pdf') return 'pdf';
  return mimeType.startsWith('video/') ? 'video' : 'image';
}

export const isViewable = (attachment: Pick<Attachment, 'mimeType'>): boolean =>
  viewKind(attachment) !== null;
