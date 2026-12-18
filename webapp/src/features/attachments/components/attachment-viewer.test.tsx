import type { Attachment } from '@coretask/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderWithProviders, setupUser } from '@/test/test-utils';

import { AttachmentViewer } from './attachment-viewer';

const signature = vi.fn(() => '');

vi.mock('../api/attachments.api', () => ({
  attachmentsApi: {
    view: (_workspaceId: string, id: string) =>
      Promise.resolve({ url: `https://files.test/${id}${signature()}`, expiresInSeconds: 300 }),
  },
}));

const file = (id: string, filename: string, mimeType: string) =>
  ({ id, filename, mimeType, sizeBytes: 2048 }) as Attachment;

function Viewer({ files }: { files: Attachment[] }) {
  const [index, setIndex] = useState<number | null>(0);
  return (
    <AttachmentViewer workspaceId="ws-1" files={files} index={index} onIndexChange={setIndex} />
  );
}

describe('AttachmentViewer', () => {
  it('moves between a picture, a PDF, a video and text', async () => {
    const user = setupUser();
    renderWithProviders(
      <Viewer
        files={[
          file('a', 'gate.png', 'image/png'),
          file('b', 'lease.pdf', 'application/pdf'),
          file('c', 'tour.mp4', 'video/mp4'),
          file('d', 'units.csv', 'text/csv'),
        ]}
      />,
    );

    expect(await screen.findByRole('img', { name: 'gate.png' })).toHaveAttribute(
      'src',
      'https://files.test/a',
    );

    await user.click(screen.getByRole('button', { name: 'Next file' }));
    expect(await screen.findByTitle('lease.pdf')).toHaveAttribute(
      'src',
      'https://files.test/b#navpanes=0',
    );

    await user.keyboard('{ArrowRight}');
    expect((await screen.findByLabelText('tour.mp4', { selector: 'video' })).tagName).toBe('VIDEO');

    await user.click(screen.getByRole('button', { name: 'Next file' }));
    expect(await screen.findByTitle('units.csv')).toHaveAttribute('src', 'https://files.test/d');
    expect(screen.getByRole('link', { name: /open in new tab/i })).toHaveAttribute(
      'href',
      'https://files.test/d',
    );
  });

  it('says so when the browser cannot play or draw the file', async () => {
    renderWithProviders(<Viewer files={[file('a', 'old.mov', 'video/quicktime')]} />);

    fireEvent.error(await screen.findByLabelText('old.mov', { selector: 'video' }));
    expect(screen.getByRole('img', { name: 'old.mov (preview unavailable)' })).toBeInTheDocument();
  });

  it('keeps an open video on its link when a newer one arrives, until it stops working', async () => {
    signature.mockReturnValueOnce('?1').mockReturnValueOnce('?2');
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <Viewer files={[file('v', 'tour.mp4', 'video/mp4')]} />
      </QueryClientProvider>,
    );
    const video = await screen.findByLabelText('tour.mp4', { selector: 'video' });

    await act(() => queryClient.refetchQueries());
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /open in new tab/i })).toHaveAttribute(
        'href',
        'https://files.test/v?2',
      ),
    );
    expect(video).toBeInTheDocument();
    expect(video).toHaveAttribute('src', 'https://files.test/v?1');

    fireEvent.error(video);
    expect(video).toHaveAttribute('src', 'https://files.test/v?2');
  });
});
