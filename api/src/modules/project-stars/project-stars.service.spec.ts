import { WorkspaceRole } from '@coretask/contracts';

import type { ActorContext } from '../../common/types/api.types';
import type { PrismaService } from '../../database/prisma.service';
import type { ProjectAccessService } from '../project-access/project-access.service';

import { ProjectStarsService } from './project-stars.service';

const WORKSPACE = '00000000-0000-4000-8000-000000000001';
const ALPHA = '10000000-0000-4000-8000-000000000001';
const BETA = '10000000-0000-4000-8000-000000000002';
const GAMMA = '10000000-0000-4000-8000-000000000003';
/** Private to people the caller is not among, or gone: either way not returned. */
const CLOSED = '10000000-0000-4000-8000-000000000004';

const actor = {
  userId: '20000000-0000-4000-8000-000000000001',
  role: WorkspaceRole.MEMBER,
} as ActorContext;

/** Stands in for `projectWhere`, so a test can see the filter was applied. */
const VISIBLE = { visibleTo: actor.userId };

function setup(stored: string[]) {
  const openIds = new Set([ALPHA, BETA, GAMMA]);
  const prisma = {
    workspaceMember: {
      findUniqueOrThrow: jest.fn(async () => ({ projectOrder: stored })),
      update: jest.fn(async () => ({})),
    },
    project: {
      // Answers in id order, not the asked order, as Postgres is free to.
      findMany: jest.fn(async (query: { where: { id: { in: string[] } } }) =>
        query.where.id.in
          .filter((id) => openIds.has(id))
          .sort()
          .map((id) => ({ id })),
      ),
    },
  };
  const access = { projectWhere: jest.fn(() => VISIBLE) };
  const service = new ProjectStarsService(
    prisma as unknown as PrismaService,
    access as unknown as ProjectAccessService,
  );
  return { prisma, access, service };
}

describe('ProjectStarsService — Browse projects order', () => {
  it('returns the stored order, leaving out projects the caller cannot open', async () => {
    const { prisma, service } = setup([GAMMA, CLOSED, ALPHA]);

    await expect(service.order(WORKSPACE, actor)).resolves.toEqual({
      projectIds: [GAMMA, ALPHA],
    });
    expect(prisma.project.findMany).toHaveBeenCalledWith({
      where: { id: { in: [GAMMA, CLOSED, ALPHA] }, workspaceId: WORKSPACE, AND: [VISIBLE] },
      select: { id: true },
    });
  });

  it('reads no projects when nothing has been ordered yet', async () => {
    const { prisma, service } = setup([]);

    await expect(service.order(WORKSPACE, actor)).resolves.toEqual({ projectIds: [] });
    expect(prisma.project.findMany).not.toHaveBeenCalled();
  });

  it('stores the new order once each, without projects the caller cannot open', async () => {
    const { prisma, service } = setup([]);

    await expect(
      service.setOrder(WORKSPACE, [BETA, CLOSED, ALPHA, BETA, GAMMA], actor),
    ).resolves.toEqual({ projectIds: [BETA, ALPHA, GAMMA] });
    expect(prisma.workspaceMember.update).toHaveBeenCalledWith({
      where: { workspaceId_userId: { workspaceId: WORKSPACE, userId: actor.userId } },
      data: { projectOrder: [BETA, ALPHA, GAMMA] },
    });
  });

  it('clears the order when given an empty list', async () => {
    const { prisma, service } = setup([ALPHA, BETA]);

    await expect(service.setOrder(WORKSPACE, [], actor)).resolves.toEqual({ projectIds: [] });
    expect(prisma.workspaceMember.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { projectOrder: [] } }),
    );
  });
});
