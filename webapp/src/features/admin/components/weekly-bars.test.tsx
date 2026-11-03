import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { setupUser } from '@/test/test-utils';

import { WeeklyBars } from './weekly-bars';

const weeks = ['2026-10-12', '2026-10-19', '2026-10-26'];

describe('WeeklyBars', () => {
  it('names each of two series with its total, so colour is never the only key', () => {
    render(
      <WeeklyBars
        title="Tasks created and completed"
        weeks={weeks}
        series={[
          { key: 'created', label: 'Created', className: 'bg-chart-2', values: [3, 4, 5] },
          { key: 'completed', label: 'Completed', className: 'bg-chart-1', values: [1, 0, 2] },
        ]}
      />,
    );

    const caption = screen.getByText('Tasks created and completed').closest('figcaption');
    expect(caption).toHaveTextContent('Created12');
    expect(caption).toHaveTextContent('Completed3');
  });

  it('has no legend for one series, whose title names it', () => {
    render(
      <WeeklyBars
        title="Active people"
        weeks={weeks}
        series={[{ key: 'active', label: 'People', className: 'bg-chart-2', values: [2, 2, 3] }]}
      />,
    );

    expect(screen.getByText('Active people').closest('figcaption')).toHaveTextContent(
      /^Active people$/,
    );
  });

  it('shows the numbers as a table on request', async () => {
    const user = setupUser();
    render(
      <WeeklyBars
        title="Automation runs"
        weeks={weeks}
        layout="stacked"
        series={[
          { key: 'succeeded', label: 'Succeeded', className: 'bg-chart-1', values: [5, 6, 7] },
          { key: 'failed', label: 'Failed', className: 'bg-destructive', values: [0, 1, 0] },
        ]}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'Show the numbers' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);

    expect(screen.getByRole('button', { name: 'Hide the numbers' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByRole('columnheader', { name: 'Failed' })).toBeInTheDocument();
  });
});
