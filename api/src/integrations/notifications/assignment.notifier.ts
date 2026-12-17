import { ActivityEntity, NotificationType } from '@coretask/contracts';
import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service';
import type { ItemRef } from '../../modules/followers/item-ref';

import { NotificationDispatcher } from './notification.dispatcher';

export interface AssignmentChange {
  ref: ItemRef;
  /** The item's title, the line under the heading and in the e-mail subject. */
  title: string;
  /** Who made the change; `null` when no person did. */
  actorId: string | null;
  assigneeId: string | null;
  previousAssigneeId: string | null;
}

/**
 * Tells someone they have new work, and who gave it to them.
 *
 * The heading names the person ("Ada Lovelace assigned you a task") so the
 * inbox and the e-mail say who acted, not only that something happened.
 * Assigning yourself is told too, as your own act ("You assigned yourself a
 * task"): the e-mail is then the record that CoreTask took the assignment.
 */
@Injectable()
export class AssignmentNotifier {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationDispatcher,
  ) {}

  async assigned(change: AssignmentChange): Promise<void> {
    const { ref, actorId, assigneeId } = change;
    if (!assigneeId || assigneeId === change.previousAssigneeId) return;

    const isTicket = ref.entity === ActivityEntity.TICKET;
    const what = isTicket ? ref.label : 'a task';
    const heading =
      actorId === assigneeId
        ? `You assigned yourself ${what}`
        : `${await this.nameOf(actorId)} assigned you ${what}`;

    await this.notifications.dispatch({
      userId: assigneeId,
      workspaceId: ref.workspaceId,
      type: isTicket ? NotificationType.TICKET_ASSIGNED : NotificationType.TASK_ASSIGNED,
      title: heading,
      body: change.title,
      entity: ref.entity,
      entityId: ref.entityId,
      actionUrl: ref.actionUrl,
    });
  }

  /**
   * A bulk edit's assignments: one notice per person rather than one per row,
   * so handing someone fifty tasks is one e-mail, not fifty. A single row is
   * told like any other assignment.
   */
  async assignedMany(changes: readonly AssignmentChange[]): Promise<void> {
    const byAssignee = new Map<string, AssignmentChange[]>();
    for (const change of changes) {
      if (!change.assigneeId || change.assigneeId === change.previousAssigneeId) continue;
      byAssignee.set(change.assigneeId, [...(byAssignee.get(change.assigneeId) ?? []), change]);
    }

    for (const [assigneeId, given] of byAssignee) {
      const [first] = given;
      if (!first) continue;
      if (given.length === 1) {
        await this.assigned(first);
        continue;
      }

      const tickets = given.filter((change) => change.ref.entity === ActivityEntity.TICKET);
      const what = countOf(given.length - tickets.length, tickets.length);
      const heading =
        first.actorId === assigneeId
          ? `You assigned yourself ${what}`
          : `${await this.nameOf(first.actorId)} assigned you ${what}`;
      const shown = given.slice(0, BULK_TITLES_SHOWN).map((change) => change.title);
      const more = given.length - shown.length;

      await this.notifications.dispatch({
        userId: assigneeId,
        workspaceId: first.ref.workspaceId,
        type:
          tickets.length === given.length
            ? NotificationType.TICKET_ASSIGNED
            : NotificationType.TASK_ASSIGNED,
        title: heading,
        body: more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', '),
        actionUrl: '/my-tasks',
      });
    }
  }

  private async nameOf(actorId: string | null): Promise<string> {
    if (!actorId) return 'An automation';
    const actor = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { name: true },
    });
    return actor?.name?.trim() || 'Someone';
  }
}

/** How many titles a bulk notice lists before "and N more". */
const BULK_TITLES_SHOWN = 3;

/** "3 tasks", "1 ticket", "2 tasks and 1 ticket". */
function countOf(tasks: number, tickets: number): string {
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
  return [tasks > 0 ? plural(tasks, 'task') : null, tickets > 0 ? plural(tickets, 'ticket') : null]
    .filter(Boolean)
    .join(' and ');
}
