import type { AdminInsights } from '@coretask/types';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { AdminInsightsPage } from './admin-insights-page';

const insights: AdminInsights = {
  weeks: Array.from({ length: 12 }, (_, index) => ({
    weekStart: new Date(Date.UTC(2026, 7, 10 + index * 7)).toISOString().slice(0, 10),
    tasksCreated: 10,
    tasksCompleted: 4,
    activePeople: 3,
    automationRuns: 20,
    automationFailures: index === 11 ? 2 : 0,
  })),
  projects: [
    {
      id: 'p-1',
      name: 'LEASE PROCESS COMPLETE',
      color: '#22c55e',
      completed: 31,
      created: 40,
      open: 120,
      overdue: 9,
    },
  ],
  people: [{ id: 'u-1', name: 'Ernie Saavedra', avatarUrl: null, actions: 412, completed: 18 }],
  overdueOpen: 1090,
};

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="#project">{children}</a>,
}));

vi.mock('@/features/workspaces/hooks/use-workspaces', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', name: 'Acme' }, isLoading: false }),
}));

vi.mock('../hooks/use-admin', () => ({
  useAdminInsights: () => ({ data: insights, isLoading: false, isError: false }),
}));

describe('AdminInsightsPage', () => {
  it('totals the twelve weeks', () => {
    render(<AdminInsightsPage />);

    const tiles = screen.getByRole('region', { name: 'The last twelve weeks' });
    expect(tiles).toHaveTextContent('Tasks completed, 12 weeks48120 created');
    expect(tiles).toHaveTextContent('Open and overdue1,090');
    expect(tiles).toHaveTextContent('Automation runs, 12 weeks2402 failed');
  });

  it('draws each chart with its legend', () => {
    render(<AdminInsightsPage />);

    expect(screen.getByText('Tasks created and completed')).toBeInTheDocument();
    expect(screen.getByText('Active people')).toBeInTheDocument();
    // Failures are a share of all runs: succeeded and failed add up to 240.
    const runs = screen.getByText('Automation runs').closest('figcaption');
    expect(runs).toHaveTextContent('Succeeded238');
    expect(runs).toHaveTextContent('Failed2');
  });

  it('lists the busiest projects and the most active people', () => {
    render(<AdminInsightsPage />);

    expect(screen.getByRole('table', { name: 'Busiest projects' })).toHaveTextContent(
      'LEASE PROCESS COMPLETE311209',
    );
    expect(screen.getByRole('table', { name: 'Most active people' })).toHaveTextContent(
      'Ernie Saavedra41218',
    );
  });
});
