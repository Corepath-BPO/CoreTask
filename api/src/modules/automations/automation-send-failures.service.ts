import { AutomationExecutionStatus, AutomationNodeType, DELAY_SUBTYPE } from '@coretask/contracts';
import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service';

/**
 * Tells a rule's run that a message it queued was not sent.
 *
 * A run is over, and logged as "Queued", before the mail server or Twilio has
 * answered. Without this the history says everybody was written to when
 * somebody was not, and only the worker's log knows.
 */
@Injectable()
export class AutomationSendFailures {
  private readonly logger = new Logger(AutomationSendFailures.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Never throws: the job has failed already, and for a better reason than this one. */
  async record(runLogId: string | undefined, to: string, reason: string): Promise<void> {
    // A job queued before messages named their line.
    if (!runLogId) return;

    try {
      await this.mark(runLogId, `Sending to ${to} failed: ${reason.replace(/\.$/, '')}.`);
    } catch (error) {
      this.logger.error({ err: error, runLogId }, 'Could not record a message as not sent');
    }
  }

  private async mark(runLogId: string, failure: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const found = await tx.automationExecutionLog.findUnique({
        where: { id: runLogId },
        select: { executionId: true },
      });
      // The rule was deleted, and its history with it.
      if (!found) return;

      // An email and a text from one run can fail at the same moment, and each
      // decides the run's status from the other's line.
      const { executionId } = found;
      await tx.$queryRaw`SELECT id FROM automation_executions WHERE id = ${executionId}::uuid FOR UPDATE`;

      const line = await tx.automationExecutionLog.findUniqueOrThrow({ where: { id: runLogId } });
      const queued = line.followUps as { emails?: unknown[]; sms?: unknown[] } | null;
      const alone = (queued?.emails?.length ?? 0) + (queued?.sms?.length ?? 0) <= 1;
      await tx.automationExecutionLog.update({
        where: { id: runLogId },
        data: {
          succeeded: false,
          // Sent to several, the line still says how many it was for.
          message: (alone ? failure : `${line.message ?? ''}. ${failure}`).slice(0, 500),
        },
      });

      const [run, stepsThatWorked] = await Promise.all([
        tx.automationExecution.findUniqueOrThrow({
          where: { id: executionId },
          select: { status: true, ruleId: true },
        }),
        tx.automationExecutionLog.count({
          where: {
            executionId,
            succeeded: true,
            nodeType: AutomationNodeType.ACTION,
            subtype: { not: DELAY_SUBTYPE },
          },
        }),
      ]);
      const status =
        stepsThatWorked > 0 || !alone
          ? AutomationExecutionStatus.PARTIALLY_FAILED
          : AutomationExecutionStatus.FAILED;
      await tx.automationExecution.update({ where: { id: executionId }, data: { status } });

      const latest = await tx.automationExecution.findFirst({
        where: { ruleId: run.ruleId },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      await tx.automationRule.update({
        where: { id: run.ruleId },
        data: {
          ...(latest?.id === executionId ? { lastRunStatus: status } : {}),
          // A run that had failed at something else is counted already.
          ...(run.status === AutomationExecutionStatus.COMPLETED
            ? { failureCount: { increment: 1 } }
            : {}),
        },
      });
    });
  }
}
