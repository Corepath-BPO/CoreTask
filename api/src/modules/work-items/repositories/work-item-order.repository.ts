import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../../database/prisma.service';
import type { OrderPlan } from '../../project-views/lib/order-compiler';
import type { WorkItemCursor } from '../lib/work-item-cursor';

export interface OrderedId {
  id: string;
  kind: 'TASK' | 'TICKET';
  /** Its place in the whole ordering, from 1; what the next page's cursor carries. */
  rank: number;
}

/** Directions come from here and nowhere else. */
const DIRECTION = { ASC: Prisma.raw('ASC'), DESC: Prisma.raw('DESC') } as const;

/**
 * The one raw query in the work-item feature: which ids come first.
 *
 * Predicates stay in Prisma — the two repositories compute their allowlists of
 * ids with the same `where` they always used — and only the ordering goes to
 * SQL, over those ids. The SQL never sees a user value except bound field ids;
 * identifiers and directions come from const tables through `Prisma.raw`.
 *
 * `NULLS LAST` in both directions, so an empty cell sits at the bottom whether
 * the column is ascending or descending; then `position, id` as the tail, so
 * two equal keys never swap between reads. A plan with no keys is the plain
 * order, by position.
 *
 * The ids travel as one array parameter each, not one parameter per id, so a
 * project's size is not limited by how many parameters a statement may bind.
 */
@Injectable()
export class WorkItemOrderRepository {
  constructor(private readonly prisma: PrismaService) {}

  async orderIds(
    taskIds: readonly string[],
    ticketIds: readonly string[],
    plan: OrderPlan,
    take: number,
    /** The project being read: a linked task orders by its place there. */
    projectId: string,
    /** Where the page before this one stopped; null for the first. */
    after: WorkItemCursor | null = null,
  ): Promise<OrderedId[]> {
    if (taskIds.length === 0 && ticketIds.length === 0) return [];

    const keyAlias = (index: number) => Prisma.raw(`k${index}`);
    const joins = (fragments: Prisma.Sql[]) =>
      fragments.length > 0 ? Prisma.join(fragments, ' ') : Prisma.empty;

    const taskPart =
      taskIds.length > 0
        ? Prisma.sql`SELECT t.id AS id, 'TASK'::text AS kind, ${Prisma.join(
            [
              ...plan.keys.map((key, index) => Prisma.sql`${key.task} AS ${keyAlias(index)}`),
              Prisma.sql`COALESCE(tpl.position, t.position)::double precision AS pos`,
              Prisma.sql`t.id AS tie`,
            ],
            ', ',
          )} FROM tasks t LEFT JOIN task_projects tpl ON tpl."taskId" = t.id AND tpl."projectId" = ${projectId}::uuid ${joins(plan.taskJoins)} WHERE t.id = ANY(${[...taskIds]}::uuid[])`
        : null;

    const ticketPart =
      ticketIds.length > 0
        ? Prisma.sql`SELECT k.id AS id, 'TICKET'::text AS kind, ${Prisma.join(
            [
              ...plan.keys.map((key, index) => Prisma.sql`${key.ticket} AS ${keyAlias(index)}`),
              Prisma.sql`k.position::double precision AS pos`,
              Prisma.sql`k.id AS tie`,
            ],
            ', ',
          )} FROM tickets k ${joins(plan.ticketJoins)} WHERE k.id = ANY(${[...ticketIds]}::uuid[])`
        : null;

    const body =
      taskPart && ticketPart
        ? Prisma.sql`${taskPart} UNION ALL ${ticketPart}`
        : (taskPart ?? (ticketPart as Prisma.Sql));

    const orderBy = Prisma.join(
      [
        ...plan.keys.map(
          (key, index) => Prisma.sql`${keyAlias(index)} ${DIRECTION[key.direction]} NULLS LAST`,
        ),
        Prisma.sql`pos ASC`,
        Prisma.sql`tie ASC`,
      ],
      ', ',
    );

    /*
     * The list can change between two pages. While the last row read is still
     * where it was, carry on after it. Once it has moved or gone, start again
     * from whichever is earlier, its new place or just before its old one: a
     * reader can drop a row it is sent twice, but cannot know about one it was
     * never sent.
     */
    const start = after
      ? Prisma.sql`COALESCE(
          (SELECT CASE WHEN rank = ${after.rank}::int THEN rank ELSE LEAST(rank, ${after.rank}::int - 1) END
             FROM ranked WHERE id = ${after.id}::uuid),
          ${after.rank}::int - 1
        )`
      : Prisma.sql`0`;

    return this.prisma.$queryRaw<OrderedId[]>`
      WITH ordered AS (${body}),
      ranked AS (
        SELECT id, kind, (row_number() OVER (ORDER BY ${orderBy}))::int AS rank FROM ordered
      )
      SELECT id, kind, rank FROM ranked WHERE rank > ${start} ORDER BY rank LIMIT ${take}
    `;
  }
}
