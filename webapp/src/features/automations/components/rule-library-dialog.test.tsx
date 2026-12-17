import type { AutomationTemplate } from '@coretask/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders, screen, setupUser } from '@/test/test-utils';

import { STARTER_TEMPLATES } from '../lib/starter-templates';

import { RuleLibraryDialog } from './rule-library-dialog';

const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
}));

vi.mock('sonner', () => ({
  toast: { warning: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

const apply = vi.fn();
vi.mock('@/features/automations/hooks/use-automation-templates', () => ({
  useAutomationTemplates: () => ({
    data: [template],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useApplyTemplate: () => ({ mutate: apply, isPending: false }),
  useRemoveTemplate: () => ({ mutate: vi.fn(), isPending: false }),
  useSaveTemplate: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateTemplate: () => ({ mutate: vi.fn(), isPending: false }),
}));

const template = {
  id: 't-1',
  workspaceId: 'ws-1',
  name: 'Escalate overdue work',
  description: 'Flag overdue tasks and tell the owner.',
  triggerType: 'TASK_OVERDUE',
  triggerConfig: {},
  nodes: [],
  allowChaining: false,
  sourceRuleId: null,
  sourceProject: { id: 'p-9', name: 'IT Development' },
  createdBy: null,
  useCount: 0,
  lastUsedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
} as unknown as AutomationTemplate;

const fromBoard = vi.fn(() => ({
  ruleOpener: { href: '/projects/p-1/board', index: 3 },
}));

function renderLibrary(openedFrom?: typeof fromBoard) {
  return renderWithProviders(
    <RuleLibraryDialog
      open
      onOpenChange={vi.fn()}
      workspaceId="ws-1"
      projectId="p-1"
      canManage
      sectionId="s-1"
      sectionName="Incoming"
      {...(openedFrom ? { openedFrom } : {})}
    />,
  );
}

/** Answers the template request the way the API does, which is when it navigates. */
function applySucceeds() {
  const [, options] = apply.mock.calls[0] as [
    unknown,
    { onSuccess: (applied: unknown) => void; onSettled?: () => void },
  ];
  options.onSuccess({ rule: { id: 'r-9' }, unresolved: [] });
  options.onSettled?.();
}

beforeEach(() => {
  navigate.mockReset();
  apply.mockReset();
});

describe('RuleLibraryDialog, opened from a section', () => {
  it('opens a starter that closes back to the board it was opened from', async () => {
    const user = setupUser();
    renderLibrary(fromBoard);

    await user.click(screen.getAllByRole('button', { name: 'Use' })[0]!);

    expect(navigate).toHaveBeenCalledWith({
      to: '/projects/$projectId/automations/new',
      params: { projectId: 'p-1' },
      search: { starter: STARTER_TEMPLATES[0]!.key, sectionId: 's-1' },
      state: fromBoard,
    });
  });

  it('opens a draft from a saved template that closes back to the board too', async () => {
    const user = setupUser();
    renderLibrary(fromBoard);

    await user.click(screen.getByRole('button', { name: 'Use template' }));
    expect(apply).toHaveBeenCalledWith(
      { templateId: 't-1', sectionId: 's-1' },
      expect.any(Object),
    );

    applySucceeds();
    expect(navigate).toHaveBeenCalledWith({
      to: '/projects/$projectId/automations/$ruleId',
      params: { projectId: 'p-1', ruleId: 'r-9' },
      search: {},
      state: fromBoard,
    });
  });

  it('leaves the history state alone when nothing opened it from a board', async () => {
    const user = setupUser();
    renderLibrary();

    await user.click(screen.getAllByRole('button', { name: 'Use' })[0]!);
    await user.click(screen.getByRole('button', { name: 'Use template' }));
    applySucceeds();

    expect(navigate).toHaveBeenCalledTimes(2);
    for (const [options] of navigate.mock.calls) {
      expect(options).not.toHaveProperty('state');
    }
  });
});
