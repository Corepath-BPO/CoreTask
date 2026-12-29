import { describe, expect, it } from 'vitest';

import { type DueOrdered, sortSubtasksByDue } from './subtask-order';

const day = (date: string) => `${date}T00:00:00.000Z`;

let next = 0;
const subtask = (
  id: string,
  due: { date?: string; at?: string } = {},
  position = next++,
): DueOrdered => ({
  id,
  position,
  dueDate: due.date ? day(due.date) : null,
  dueAt: due.at ?? null,
});

const ids = (rows: DueOrdered[]) => rows.map((row) => row.id);

describe('sortSubtasksByDue', () => {
  it('puts the earliest due date first, so overdue ones lead', () => {
    const rows = [
      subtask('next-week', { date: '2027-01-05' }),
      subtask('overdue', { date: '2026-12-20' }),
      subtask('tomorrow', { date: '2026-12-30' }),
    ];
    expect(ids(sortSubtasksByDue(rows))).toEqual(['overdue', 'tomorrow', 'next-week']);
  });

  it('orders one day by its times, with the all-day ones after them', () => {
    const rows = [
      subtask('all-day', { date: '2026-12-30' }),
      subtask('afternoon', { date: '2026-12-30', at: '2026-12-30T07:00:00.000Z' }),
      subtask('morning', { date: '2026-12-30', at: '2026-12-30T01:30:00.000Z' }),
      subtask('day-before', { date: '2026-12-29' }),
    ];
    expect(ids(sortSubtasksByDue(rows))).toEqual([
      'day-before',
      'morning',
      'afternoon',
      'all-day',
    ]);
  });

  it('puts the ones with no due date last, in their stored order', () => {
    const rows = [
      subtask('undated-a', {}, 1),
      subtask('dated', { date: '2027-03-01' }, 2),
      subtask('undated-b', {}, 3),
    ];
    expect(ids(sortSubtasksByDue(rows))).toEqual(['dated', 'undated-a', 'undated-b']);
  });

  it('breaks a tie by position, then by id', () => {
    const rows = [
      subtask('c', { date: '2026-12-30' }, 2),
      subtask('b', { date: '2026-12-30' }, 1),
      // Rows written before positions were set all share 0.
      subtask('0002', {}, 0),
      subtask('0001', {}, 0),
      subtask('a', { date: '2026-12-30' }, 1),
    ];
    expect(ids(sortSubtasksByDue(rows))).toEqual(['a', 'b', 'c', '0001', '0002']);
  });

  it('re-orders when a due date is changed or cleared', () => {
    const first = subtask('first', { date: '2026-12-29' }, 1);
    const second = subtask('second', { date: '2026-12-31' }, 2);
    expect(ids(sortSubtasksByDue([first, second]))).toEqual(['first', 'second']);

    const moved = { ...first, dueDate: day('2027-01-02') };
    expect(ids(sortSubtasksByDue([moved, second]))).toEqual(['second', 'first']);

    const cleared = { ...second, dueDate: null, dueAt: null };
    expect(ids(sortSubtasksByDue([first, cleared]))).toEqual(['first', 'second']);
    expect(ids(sortSubtasksByDue([moved, cleared]))).toEqual(['first', 'second']);
  });

  it('returns a copy and leaves the list it was given alone', () => {
    const rows = [subtask('late', { date: '2027-01-01' }), subtask('early', { date: '2026-01-01' })];
    const sorted = sortSubtasksByDue(rows);
    expect(ids(rows)).toEqual(['late', 'early']);
    expect(sorted).not.toBe(rows);
  });
});
