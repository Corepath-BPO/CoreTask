import { WorkspaceRole } from '@coretask/contracts';
import type { Attachment, Comment } from '@coretask/types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TooltipProvider } from '@/components/ui/tooltip';
import { useAuthStore } from '@/stores/auth.store';
import { setupUser } from '@/test/test-utils';

import { useCommentDraftStore } from '../stores/comment-draft.store';

import { CommentThread } from './comment-thread';

const list = vi.fn();
const create = vi.fn();
const update = vi.fn();
const remove = vi.fn();

vi.mock('../api/comments.api', () => ({
  commentsApi: {
    list: (...args: unknown[]) => list(...args),
    create: (...args: unknown[]) => create(...args),
    update: (...args: unknown[]) => update(...args),
    remove: (...args: unknown[]) => remove(...args),
  },
}));

// The item's stories are a separate feed; these tests are about the thread.
const stories = vi.fn();
vi.mock('@/features/activity/api/activity.api', () => ({
  activityApi: { forItem: () => Promise.resolve({ items: stories() ?? [], nextCursor: null }) },
}));

const files = vi.fn();
vi.mock('@/features/attachments/api/attachments.api', () => ({
  attachmentsApi: {
    list: () => Promise.resolve(files() ?? []),
    view: (_workspaceId: string, id: string) =>
      Promise.resolve({ url: `https://files.test/${id}`, expiresInSeconds: 300 }),
  },
}));

/*
 * A textarea standing in for the Tiptap composer. The editor has its own
 * tests; here the thread is what is under test — what it posts, when it
 * clears, what it keeps — and a contenteditable under jsdom would make every
 * one of those about ProseMirror instead.
 */
vi.mock('./comment-composer', async () => {
  const React = await import('react');
  return {
    CommentComposer: ({
      label,
      initialValue,
      onChange,
      onSubmit,
      disabled,
      ref,
    }: {
      label: string;
      initialValue?: string | null;
      onChange: (html: string | null) => void;
      onSubmit: () => void;
      disabled?: boolean;
      ref?: React.Ref<{ focus(): void; clear(): void }>;
    }) => {
      const [value, setValue] = React.useState(initialValue ?? '');
      React.useImperativeHandle(ref, () => ({
        focus: () => undefined,
        clear: () => {
          setValue('');
          onChange(null);
        },
      }));
      return (
        <textarea
          aria-label={label}
          value={value}
          disabled={disabled}
          onChange={(event) => {
            setValue(event.target.value);
            onChange(event.target.value.trim() ? event.target.value : null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && event.ctrlKey) onSubmit();
          }}
        />
      );
    },
  };
});

const ME = '019fc880-0000-7000-8000-00000000aaaa';
const SOMEONE_ELSE = '019fc880-0000-7000-8000-00000000bbbb';
const WORKSPACE = '019fc880-0000-7000-8000-000000000000';

// The composer reads the member list to offer mention suggestions.
vi.mock('@/features/workspaces/api/workspaces.api', () => ({
  workspacesApi: {
    members: () =>
      Promise.resolve([
        {
          id: 'm1',
          role: 'OWNER',
          user: { id: ME, name: 'Demo Owner', email: 'demo@coretask.dev', avatarUrl: null },
        },
        {
          id: 'm2',
          role: 'ADMIN',
          user: {
            id: SOMEONE_ELSE,
            name: 'Maya Okafor',
            email: 'maya@coretask.dev',
            avatarUrl: null,
          },
        },
      ]),
  },
}));

function comment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: '019fc880-0000-7000-8000-00000000c001',
    workspaceId: WORKSPACE,
    body: 'Reproduced on staging',
    authorId: ME,
    author: { id: ME, name: 'Demo Owner', email: 'demo@coretask.dev', avatarUrl: null },
    taskId: '019fc880-0000-7000-8000-00000000a001',
    ticketId: null,
    editedAt: null,
    mentions: [],
    attachments: [],
    likeCount: 0,
    likedByMe: false,
    likedBy: [],
    pinnedAt: null,
    pinnedBy: null,
    createdAt: '2026-08-01T10:00:00.000Z',
    updatedAt: '2026-08-01T10:00:00.000Z',
    ...overrides,
  };
}

function renderThread(role: WorkspaceRole = WorkspaceRole.MEMBER) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

  return render(
    <QueryClientProvider client={client}>
      {/* The like button's tooltip needs the provider the app shell gives it. */}
      <TooltipProvider>
        <CommentThread
          workspaceId={WORKSPACE}
          parent={{ kind: 'task', id: '019fc880-0000-7000-8000-00000000a001' }}
          role={role}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('CommentThread', () => {
  beforeEach(() => {
    list.mockReset();
    create.mockReset();
    update.mockReset();
    remove.mockReset();

    list.mockResolvedValue({
      items: [],
      meta: {
        page: 1,
        limit: 50,
        total: 0,
        totalPages: 0,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });
    // Drafts outlive a closed panel by design — and a test, unless cleared.
    useCommentDraftStore.setState({ drafts: {} });
    useAuthStore.setState({
      status: 'authenticated',
      user: {
        id: ME,
        email: 'demo@coretask.dev',
        name: 'Demo Owner',
        avatarUrl: null,
        timezone: 'UTC',
        emailVerified: true,
        emailVerificationDueAt: null,
        hasPassword: true,
        twoFactorEnabled: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        pronouns: null,
        jobTitle: null,
        department: null,
        aboutMe: null,
        outOfOffice: null,
      },
    });
  });

  it('renders an empty thread without pretending it failed', async () => {
    renderThread();
    await waitFor(() => expect(screen.getByText(/no comments yet/i)).toBeInTheDocument());
  });

  it('shows each comment with its author', async () => {
    list.mockResolvedValue({
      items: [comment(), comment({ id: 'c2', body: 'Second', createdAt: '2026-08-01T11:00:00Z' })],
      meta: {
        page: 1,
        limit: 50,
        total: 2,
        totalPages: 1,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });

    renderThread();

    await waitFor(() => expect(screen.getByText('Reproduced on staging')).toBeInTheDocument());
    expect(screen.getByText('Second')).toBeInTheDocument();
    expect(screen.getAllByText('Demo Owner')).toHaveLength(2);
  });

  it('marks an edited comment', async () => {
    list.mockResolvedValue({
      items: [comment({ editedAt: '2026-08-01T12:00:00.000Z' })],
      meta: {
        page: 1,
        limit: 50,
        total: 1,
        totalPages: 1,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });

    renderThread();
    await waitFor(() => expect(screen.getByText('(edited)')).toBeInTheDocument());
  });

  it('posts a comment and clears the box', async () => {
    const user = setupUser();
    create.mockResolvedValue(comment({ body: 'Posted' }));

    renderThread();
    await waitFor(() => expect(screen.getByLabelText(/write a comment/i)).toBeInTheDocument());

    const box = screen.getByLabelText(/write a comment/i);
    await user.type(box, 'Posted');
    await user.click(screen.getByRole('button', { name: /^comment$/i }));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[2]).toEqual({ body: 'Posted' });
    await waitFor(() => expect(box).toHaveValue(''));
  });

  /** Losing what someone typed because the request failed is unforgivable. */
  it('keeps the draft when posting fails', async () => {
    const user = setupUser();
    create.mockRejectedValue(new Error('offline'));

    renderThread();
    await waitFor(() => expect(screen.getByLabelText(/write a comment/i)).toBeInTheDocument());

    const box = screen.getByLabelText(/write a comment/i);
    await user.type(box, 'Hard-won words');
    await user.click(screen.getByRole('button', { name: /^comment$/i }));

    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(box).toHaveValue('Hard-won words');
  });

  it('will not post whitespace', async () => {
    const user = setupUser();

    renderThread();
    await waitFor(() => expect(screen.getByLabelText(/write a comment/i)).toBeInTheDocument());

    await user.type(screen.getByLabelText(/write a comment/i), '   ');

    expect(screen.getByRole('button', { name: /^comment$/i })).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
  });

  it('offers edit and delete on your own comment', async () => {
    list.mockResolvedValue({
      items: [comment()],
      meta: {
        page: 1,
        limit: 50,
        total: 1,
        totalPages: 1,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });

    renderThread();

    await waitFor(() => expect(screen.getByRole('button', { name: /edit/i })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /delete/i })).toBeInTheDocument();
  });

  it('offers neither on someone else’s comment when you are a member', async () => {
    list.mockResolvedValue({
      items: [
        comment({
          authorId: SOMEONE_ELSE,
          author: {
            id: SOMEONE_ELSE,
            name: 'Maya Okafor',
            email: 'maya@coretask.dev',
            avatarUrl: null,
          },
        }),
      ],
      meta: {
        page: 1,
        limit: 50,
        total: 1,
        totalPages: 1,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });

    renderThread(WorkspaceRole.MEMBER);

    await waitFor(() => expect(screen.getByText('Maya Okafor')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();
  });

  /** Moderation is delete-only: a manager removes, but never rewrites. */
  it('offers delete but not edit on someone else’s comment when you are a manager', async () => {
    list.mockResolvedValue({
      items: [
        comment({
          authorId: SOMEONE_ELSE,
          author: {
            id: SOMEONE_ELSE,
            name: 'Maya Okafor',
            email: 'maya@coretask.dev',
            avatarUrl: null,
          },
        }),
      ],
      meta: {
        page: 1,
        limit: 50,
        total: 1,
        totalPages: 1,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });

    renderThread(WorkspaceRole.MANAGER);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /delete/i })).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
  });

  it('hides the composer from a guest but still shows the thread', async () => {
    list.mockResolvedValue({
      items: [comment()],
      meta: {
        page: 1,
        limit: 50,
        total: 1,
        totalPages: 1,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });

    renderThread(WorkspaceRole.GUEST);

    await waitFor(() => expect(screen.getByText('Reproduced on staging')).toBeInTheDocument());
    expect(screen.queryByLabelText(/write a comment/i)).not.toBeInTheDocument();
  });

  it('edits in place and sends only the new body', async () => {
    const user = setupUser();
    list.mockResolvedValue({
      items: [comment()],
      meta: {
        page: 1,
        limit: 50,
        total: 1,
        totalPages: 1,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });
    update.mockResolvedValue(comment({ body: 'Revised', editedAt: '2026-08-01T12:00:00Z' }));

    renderThread();
    await waitFor(() => expect(screen.getByRole('button', { name: /edit/i })).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /edit/i }));
    const editor = screen.getByLabelText(/edit comment/i);
    await user.clear(editor);
    await user.type(editor, 'Revised');
    await user.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]?.[2]).toEqual({ body: 'Revised' });
  });

  it('does not call the API when an edit changes nothing', async () => {
    const user = setupUser();
    list.mockResolvedValue({
      items: [comment()],
      meta: {
        page: 1,
        limit: 50,
        total: 1,
        totalPages: 1,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });

    renderThread();
    await waitFor(() => expect(screen.getByRole('button', { name: /edit/i })).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /edit/i }));
    await user.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(screen.queryByLabelText(/edit comment/i)).not.toBeInTheDocument());
    expect(update).not.toHaveBeenCalled();
  });

  it('abandons an edit without sending it', async () => {
    const user = setupUser();
    list.mockResolvedValue({
      items: [comment()],
      meta: {
        page: 1,
        limit: 50,
        total: 1,
        totalPages: 1,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });

    renderThread();
    await waitFor(() => expect(screen.getByRole('button', { name: /edit/i })).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /edit/i }));
    await user.clear(screen.getByLabelText(/edit comment/i));
    await user.type(screen.getByLabelText(/edit comment/i), 'Discard me');
    await user.click(screen.getByRole('button', { name: /cancel/i }));

    expect(update).not.toHaveBeenCalled();
    expect(screen.getByText('Reproduced on staging')).toBeInTheDocument();
  });

  it('survives an author whose account has been removed', async () => {
    list.mockResolvedValue({
      items: [comment({ author: null, authorId: SOMEONE_ELSE })],
      meta: {
        page: 1,
        limit: 50,
        total: 1,
        totalPages: 1,
        hasEarlier: false,
        earliestId: null,
        pinnedCommentId: null,
      },
    });

    renderThread();
    await waitFor(() => expect(screen.getByText('Removed account')).toBeInTheDocument());
  });
});

describe('files in the feed', () => {
  const file = (id: string, filename: string, mimeType: string, over: Partial<Attachment> = {}) =>
    ({
      id,
      workspaceId: WORKSPACE,
      taskId: 't-1',
      ticketId: null,
      commentId: null,
      filename,
      mimeType,
      sizeBytes: 2048,
      status: 'READY',
      uploadedBy: null,
      createdAt: '2026-08-01T09:00:00.000Z',
      ...over,
    }) as Attachment;

  beforeEach(() => {
    list.mockResolvedValue({ items: [], meta: { total: 0, nextCursor: null } });
  });

  afterEach(() => {
    files.mockReset();
    stories.mockReset();
  });

  it('shows a file copied in with no story, and opens it', async () => {
    const user = setupUser();
    files.mockReturnValue([file('f-1', 'lease.pdf', 'application/pdf')]);
    renderThread();

    expect(await screen.findByText(/was attached/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open lease.pdf' }));

    const frame = await within(await screen.findByRole('dialog')).findByTitle('lease.pdf');
    expect(frame).toHaveAttribute('src', 'https://files.test/f-1#navpanes=0');
  });

  it('puts a file under its own story once, and leaves a comment’s file to the comment', async () => {
    files.mockReturnValue([
      file('f-1', 'gate.png', 'image/png'),
      file('f-2', 'reply.pdf', 'application/pdf', { commentId: 'c-9' }),
    ]);
    stories.mockReturnValue([
      {
        id: 's-1',
        workspaceId: WORKSPACE,
        action: 'ATTACHED',
        entity: 'TASK',
        entityId: 't-1',
        summary: 'Attached "gate.png"',
        metadata: { attachmentId: 'f-1', filename: 'gate.png', mimeType: 'image/png' },
        actor: {
          id: SOMEONE_ELSE,
          name: 'Maya Okafor',
          email: 'maya@coretask.dev',
          avatarUrl: null,
        },
        createdAt: '2026-08-01T09:00:00.000Z',
      },
    ]);
    renderThread();

    expect(await screen.findByRole('button', { name: 'Open gate.png' })).toBeInTheDocument();
    expect(screen.getByText(/attached gate\.png/)).toBeInTheDocument();
    expect(screen.queryByText(/was attached/)).not.toBeInTheDocument();
    expect(screen.queryByText('reply.pdf')).not.toBeInTheDocument();
  });

  it('offers only a download for a file no browser can draw', async () => {
    files.mockReturnValue([file('f-1', 'photos.zip', 'application/zip')]);
    renderThread();

    expect(await screen.findByRole('button', { name: 'Download photos.zip' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open photos.zip' })).not.toBeInTheDocument();
  });
});
