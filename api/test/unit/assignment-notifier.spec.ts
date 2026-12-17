import { ActivityEntity } from '@coretask/contracts';

import {
  AssignmentNotifier,
  type AssignmentChange,
} from '../../src/integrations/notifications/assignment.notifier';
import { taskRef, ticketRef } from '../../src/modules/followers/item-ref';

/**
 * Who an assignment notice names, and how many a bulk edit sends. The heading
 * is what the bell shows and what the e-mail subject starts with.
 */
describe('AssignmentNotifier', () => {
  const names: Record<string, string> = { ernie: 'Ernie Saavedra', earl: 'Earl' };

  const setup = () => {
    const dispatch = jest.fn().mockResolvedValue(undefined);
    const prisma = {
      user: {
        findUnique: jest.fn(({ where }: { where: { id: string } }) =>
          Promise.resolve(where.id in names ? { name: names[where.id] } : null),
        ),
      },
    };
    const notifier = new AssignmentNotifier(prisma as never, { dispatch } as never);
    const sent = () =>
      dispatch.mock.calls.map(
        ([input]) => input as { userId: string; type: string; title: string; body: string },
      );
    return { notifier, sent };
  };

  const task = (title: string, over: Partial<AssignmentChange> = {}): AssignmentChange => ({
    ref: taskRef('ws', { id: `t-${title}`, title, projectId: 'p' }),
    title,
    actorId: 'ernie',
    assigneeId: 'earl',
    previousAssigneeId: null,
    ...over,
  });

  it('names who gave the task', async () => {
    const { notifier, sent } = setup();

    await notifier.assigned(task('Review Corelearn UI'));

    expect(sent()).toEqual([
      expect.objectContaining({
        userId: 'earl',
        type: 'TASK_ASSIGNED',
        title: 'Ernie Saavedra assigned you a task',
        body: 'Review Corelearn UI',
      }),
    ]);
  });

  it('tells someone who assigns themself, as their own act', async () => {
    const { notifier, sent } = setup();

    await notifier.assigned(task('Review Corelearn UI', { assigneeId: 'ernie' }));
    await notifier.assigned({
      ...task('Printer down', { assigneeId: 'ernie' }),
      ref: ticketRef('ws', { id: 'k-1', key: 'CORE-1042', projectId: 'p' }),
    });

    expect(sent().map((input) => [input.userId, input.title])).toEqual([
      ['ernie', 'You assigned yourself a task'],
      ['ernie', 'You assigned yourself CORE-1042'],
    ]);
  });

  it('says nothing when nobody is assigned or the assignee is unchanged', async () => {
    const { notifier, sent } = setup();

    await notifier.assigned(task('Unassigned', { assigneeId: null }));
    await notifier.assigned(task('Same', { previousAssigneeId: 'earl' }));

    expect(sent()).toEqual([]);
  });

  it('falls back when the actor is unknown or not a person', async () => {
    const { notifier, sent } = setup();

    await notifier.assigned(task('Gone', { actorId: 'deleted' }));
    await notifier.assigned(task('Rule', { actorId: null }));

    expect(sent().map((input) => input.title)).toEqual([
      'Someone assigned you a task',
      'An automation assigned you a task',
    ]);
  });

  it('tells each person once for a bulk edit, counting tasks and tickets', async () => {
    const { notifier, sent } = setup();
    const ticket: AssignmentChange = {
      ...task('Printer down'),
      ref: { ...task('Printer down').ref, entity: ActivityEntity.TICKET, label: 'CORE-7' },
    };

    await notifier.assignedMany([
      task('One'),
      task('Two'),
      task('Three'),
      ticket,
      task('Already theirs', { previousAssigneeId: 'earl' }),
      task('For Ernie', { assigneeId: 'ernie' }),
    ]);

    expect(sent()).toEqual([
      expect.objectContaining({
        userId: 'earl',
        type: 'TASK_ASSIGNED',
        title: 'Ernie Saavedra assigned you 3 tasks and 1 ticket',
        body: 'One, Two, Three and 1 more',
      }),
      // A single row reads like any other assignment.
      expect.objectContaining({
        userId: 'ernie',
        title: 'You assigned yourself a task',
        body: 'For Ernie',
      }),
    ]);
  });
});
