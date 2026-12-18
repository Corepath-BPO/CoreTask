import { describe, expect, it } from 'vitest';

import { isViewable, viewKind } from './view-kind';

describe('viewKind', () => {
  it.each([
    ['image/png', 'image'],
    ['application/pdf', 'pdf'],
    ['video/mp4', 'video'],
    ['text/csv', 'text'],
    ['application/json', 'text'],
  ])('shows %s as %s', (mimeType, kind) => {
    expect(viewKind({ mimeType })).toBe(kind);
  });

  it.each(['image/svg+xml', 'application/zip', 'application/msword'])(
    'leaves %s as a download',
    (mimeType) => {
      expect(isViewable({ mimeType })).toBe(false);
    },
  );
});
