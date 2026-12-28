import { API_PREFIX, WorkspaceRole } from '@coretask/contracts';
import request from 'supertest';

import {
  closeTestContext,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

/** Report dashboards: shared questions, answered per reader over what they can see. */
describe('Reports (e2e)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext();
  });

  beforeEach(async () => {
    await context.prisma.truncateAllTables();
  });

  afterAll(async () => {
    await closeTestContext(context);
  });

  const server = () => context.app.getHttpServer();
  const url = (path: string) => `${API_PREFIX}${path}`;

  const register = async (name: string) => {
    const response = await request(server())
      .post(url('/auth/register'))
      .send({ name, email: uniqueEmail(), password: VALID_PASSWORD })
      .expect(201);
    return {
      auth: { Authorization: `Bearer ${response.body.data.accessToken as string}` },
      userId: response.body.data.user.id as string,
    };
  };

  const setup = async () => {
    const owner = await register('Ada Owner');
    const member = await register('Bea Member');
    const workspace = await request(server())
      .post(url('/workspaces'))
      .set(owner.auth)
      .send({ name: 'Acme' })
      .expect(201);
    const workspaceId = workspace.body.data.id as string;
    await context.prisma.workspaceMember.create({
      data: { workspaceId, userId: member.userId, role: WorkspaceRole.MEMBER },
    });

    const project = async (name: string, visibility?: 'PRIVATE') =>
      (
        await request(server())
          .post(url(`/workspaces/${workspaceId}/projects`))
          .set(owner.auth)
          .send({ name, ...(visibility ? { visibility } : {}) })
          .expect(201)
      ).body.data.id as string;
    const leasing = await project('Leasing');
    const board = await project('Board pack', 'PRIVATE');

    const task = (projectId: string, title: string, extra: Record<string, unknown> = {}) =>
      context.prisma.task.create({
        data: { workspaceId, projectId, title, createdById: owner.userId, ...extra },
      });
    const yesterday = new Date(Date.now() - 86_400_000);
    await task(leasing, 'Renew lease', { assigneeId: member.userId });
    await task(leasing, 'Chase deposit', { assigneeId: member.userId, dueDate: yesterday });
    await task(leasing, 'File contract', { completedAt: new Date() });
    await task(board, 'Draft minutes', { assigneeId: owner.userId });

    return { owner, member, workspaceId, leasing, board };
  };

  it('counts what each reader can see, grouped as asked', async () => {
    const scope = await setup();
    const tasks = url(`/workspaces/${scope.workspaceId}/reports/tasks`);

    const all = await request(server())
      .get(tasks)
      .query({ groupBy: 'NONE' })
      .set(scope.owner.auth)
      .expect(200);
    expect(all.body.data).toEqual({ total: 4, groups: [] });

    // The member is not in the private project, so its task is not theirs to count.
    const theirs = await request(server())
      .get(tasks)
      .query({ groupBy: 'ASSIGNEE', completion: 'OPEN' })
      .set(scope.member.auth)
      .expect(200);
    expect(theirs.body.data.total).toBe(2);
    expect(theirs.body.data.groups).toEqual([
      expect.objectContaining({ key: scope.member.userId, label: 'Bea Member', count: 2 }),
    ]);

    const byProject = await request(server())
      .get(tasks)
      .query({ groupBy: 'PROJECT' })
      .set(scope.owner.auth)
      .expect(200);
    expect(
      byProject.body.data.groups.map((group: { label: string; count: number }) => [
        group.label,
        group.count,
      ]),
    ).toEqual([
      ['Leasing', 3],
      ['Board pack', 1],
    ]);

    const overdue = await request(server())
      .get(tasks)
      .query({ groupBy: 'NONE', overdueOnly: 'true', projectIds: scope.leasing })
      .set(scope.owner.auth)
      .expect(200);
    expect(overdue.body.data.total).toBe(1);

    const weeks = await request(server())
      .get(tasks)
      .query({ groupBy: 'COMPLETED_WEEK' })
      .set(scope.owner.auth)
      .expect(200);
    expect(weeks.body.data.groups).toHaveLength(12);
    expect(weeks.body.data.groups.at(-1).count).toBe(1);

    await request(server())
      .get(tasks)
      .query({ groupBy: 'COLOUR' })
      .set(scope.owner.auth)
      .expect(422);
  });

  /*
   * A task with no definition of its own holds only the built-in value, and a
   * project with its own statuses holds copies of the workspace's. All of them
   * read "Done", so a chart draws one bar.
   */
  describe('a status or priority held more than one way', () => {
    interface Definition {
      id: string;
      name: string;
      colorToken: string;
    }

    const definitions = async (scope: Awaited<ReturnType<typeof setup>>, path: string) => {
      const response = await request(server())
        .get(url(`/workspaces/${scope.workspaceId}${path}`))
        .set(scope.owner.auth)
        .expect(200);
      const rows = response.body.data as Definition[];
      return (name: string) => rows.find((row) => row.name === name) as Definition;
    };

    const tasksIn = (
      scope: Awaited<ReturnType<typeof setup>>,
      projectId: string,
      ...rows: Record<string, unknown>[]
    ) =>
      context.prisma.task.createMany({
        data: rows.map((row, index) => ({
          workspaceId: scope.workspaceId,
          projectId,
          title: `Task ${index}`,
          createdById: scope.owner.userId,
          ...row,
        })),
      });

    const bars = async (
      scope: Awaited<ReturnType<typeof setup>>,
      groupBy: 'STATUS' | 'PRIORITY',
      ...projectIds: string[]
    ) => {
      const response = await request(server())
        .get(url(`/workspaces/${scope.workspaceId}/reports/tasks`))
        .query({ groupBy, ...(projectIds.length > 0 ? { projectIds: projectIds.join(',') } : {}) })
        .set(scope.owner.auth)
        .expect(200);
      return response.body.data.groups as {
        key: string;
        label: string;
        count: number;
        color: string | null;
      }[];
    };
    const drawn = (groups: { label: string; count: number }[]) =>
      groups.map((group) => [group.label, group.count]);

    it('draws one status bar for the built-in value and the workspace’s own', async () => {
      const scope = await setup();
      const status = await definitions(scope, `/projects/${scope.leasing}/statuses`);
      await tasksIn(
        scope,
        scope.leasing,
        { status: 'DONE' },
        { status: 'DONE', statusDefinitionId: status('Done').id },
        { status: 'BLOCKED', statusDefinitionId: status('Waiting').id },
      );

      const groups = await bars(scope, 'STATUS');

      // In the list's order, the four tasks with no definition among them.
      expect(drawn(groups)).toEqual([
        ['To Do', 4],
        ['Waiting', 1],
        ['Done', 2],
      ]);
      expect(groups[2]).toMatchObject({ key: status('Done').id, color: status('Done').colorToken });
      expect(groups[0]).toMatchObject({ key: status('To Do').id });
    });

    it('draws one priority bar for the built-in value and the workspace’s own', async () => {
      const scope = await setup();
      const priority = await definitions(scope, '/priorities');
      await tasksIn(
        scope,
        scope.leasing,
        { priority: 'HIGH' },
        { priority: 'HIGH', priorityDefinitionId: priority('High').id },
        { priority: 'LOW', priorityDefinitionId: priority('Low').id },
      );

      // Highest first.
      expect(drawn(await bars(scope, 'PRIORITY'))).toEqual([
        ['High', 2],
        ['Low', 1],
        ['None', 4],
      ]);
    });

    it('draws one bar across projects that keep their own copy of the list', async () => {
      const scope = await setup();
      const workspace = await definitions(scope, `/projects/${scope.leasing}/statuses`);
      await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects/${scope.board}/statuses`))
        .set(scope.owner.auth)
        .send({ name: 'With legal', category: 'BLOCKED' })
        .expect(201);
      const own = await definitions(scope, `/projects/${scope.board}/statuses`);
      expect(own('Done').id).not.toBe(workspace('Done').id);

      await tasksIn(scope, scope.leasing, {
        status: 'DONE',
        statusDefinitionId: workspace('Done').id,
      });
      await tasksIn(
        scope,
        scope.board,
        { status: 'DONE', statusDefinitionId: own('Done').id },
        { status: 'DONE' },
        { status: 'BLOCKED', statusDefinitionId: own('With legal').id },
      );

      expect(drawn(await bars(scope, 'STATUS'))).toEqual([
        ['To Do', 4],
        ['Done', 3],
        ['With legal', 1],
      ]);
      expect(drawn(await bars(scope, 'STATUS', scope.board))).toEqual([
        ['To Do', 1],
        ['Done', 2],
        ['With legal', 1],
      ]);
    });

    it('keeps a renamed or a hidden one under its own name', async () => {
      const scope = await setup();
      const priority = await definitions(scope, '/priorities');
      await tasksIn(
        scope,
        scope.leasing,
        { priority: 'HIGH' },
        { priority: 'HIGH', priorityDefinitionId: priority('High').id },
        { priority: 'LOW', priorityDefinitionId: priority('Low').id },
      );
      await request(server())
        .patch(url(`/workspaces/${scope.workspaceId}/priorities/${priority('High').id}`))
        .set(scope.owner.auth)
        .send({ name: 'Drop everything' })
        .expect(200);
      await context.prisma.priorityDefinition.update({
        where: { id: priority('Low').id },
        data: { isArchived: true },
      });

      // The task with only the built-in value still reads "High" everywhere else.
      expect(drawn(await bars(scope, 'PRIORITY'))).toEqual([
        ['Drop everything', 1],
        ['Low', 1],
        ['None', 4],
        ['High', 1],
      ]);
    });
  });

  it('keeps dashboards for the workspace, changed only by their owner or a manager', async () => {
    const scope = await setup();
    const dashboards = url(`/workspaces/${scope.workspaceId}/report-dashboards`);

    const made = await request(server())
      .post(dashboards)
      .set(scope.member.auth)
      .send({
        name: 'Leasing ops',
        charts: [
          {
            id: 'c-1',
            title: 'Open by assignee',
            kind: 'BAR',
            groupBy: 'ASSIGNEE',
            completion: 'OPEN',
            projectIds: [],
            overdueOnly: false,
          },
        ],
      })
      .expect(201);
    expect(made.body.data).toMatchObject({
      name: 'Leasing ops',
      owner: expect.objectContaining({ name: 'Bea Member' }),
      charts: [expect.objectContaining({ id: 'c-1', kind: 'BAR', groupBy: 'ASSIGNEE' })],
    });
    const id = made.body.data.id as string;

    // A number with groups is not a chart anyone can draw; it is dropped, not stored.
    const odd = await request(server())
      .patch(`${dashboards}/${id}`)
      .set(scope.member.auth)
      .send({
        charts: [
          {
            id: 'c-2',
            title: 'Odd',
            kind: 'NUMBER',
            groupBy: 'STATUS',
            completion: 'ALL',
            projectIds: [],
            overdueOnly: false,
          },
        ],
      })
      .expect(200);
    expect(odd.body.data.charts).toEqual([]);

    const listed = await request(server()).get(dashboards).set(scope.owner.auth).expect(200);
    expect(listed.body.data).toHaveLength(1);

    // The owner of the workspace is a manager; the dashboard is still the member's.
    const third = await register('Cy Third');
    await context.prisma.workspaceMember.create({
      data: { workspaceId: scope.workspaceId, userId: third.userId, role: WorkspaceRole.MEMBER },
    });
    await request(server())
      .patch(`${dashboards}/${id}`)
      .set(third.auth)
      .send({ name: 'Mine now' })
      .expect(403);
    await request(server()).delete(`${dashboards}/${id}`).set(scope.owner.auth).expect(204);
  });
});
