import { API_PREFIX } from '@coretask/contracts';
import request from 'supertest';

import {
  closeTestContext,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

/**
 * Removing a status or a priority.
 *
 * Refused while a task uses it, so that somebody moves the task first. A
 * deleted task is on no list to be moved from, so it cannot be what refuses —
 * and since it can be restored, it must still have what it held.
 */
describe('Status and priority definitions (e2e)', () => {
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

  interface Scope {
    token: string;
    workspaceId: string;
    projectId: string;
    statusId: string;
    priorityId: string;
  }

  type Method = 'get' | 'post' | 'patch' | 'delete';

  const send = (token: string, method: Method, path: string, body?: Record<string, unknown>) =>
    request(context.app.getHttpServer())
      [method](`${API_PREFIX}${path}`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  /** A project with a status and a priority of its own naming. */
  const setupScope = async (): Promise<Scope> => {
    const registered = await request(context.app.getHttpServer())
      .post(`${API_PREFIX}/auth/register`)
      .send({ name: 'Owner', email: uniqueEmail(), password: VALID_PASSWORD })
      .expect(201);
    const token = registered.body.data.accessToken as string;

    const create = async (path: string, body: Record<string, unknown>): Promise<string> => {
      const response = await send(token, 'post', path, body).expect(201);
      return response.body.data.id as string;
    };
    const workspaceId = await create('/workspaces', { name: 'Acme Product' });
    const projectId = await create(`/workspaces/${workspaceId}/projects`, {
      name: 'Platform Foundation',
    });

    // Read first, as Settings does: the workspace's defaults are made by the
    // first read, and a project's own list starts as a copy of them.
    for (const path of [`/projects/${projectId}/statuses`, '/priorities']) {
      await send(token, 'get', `/workspaces/${workspaceId}${path}`).expect(200);
    }

    return {
      token,
      workspaceId,
      projectId,
      statusId: await create(`/workspaces/${workspaceId}/projects/${projectId}/statuses`, {
        name: 'Waiting on customer',
        category: 'BLOCKED',
      }),
      priorityId: await create(`/workspaces/${workspaceId}/priorities`, {
        name: 'Urgent',
        level: 5,
      }),
    };
  };

  /** A task holding both. */
  const createTask = async (scope: Scope, title: string): Promise<string> => {
    const response = await send(
      scope.token,
      'post',
      `/workspaces/${scope.workspaceId}/projects/${scope.projectId}/work-items`,
      { type: 'TASK', title, statusId: scope.statusId, priorityId: scope.priorityId },
    ).expect(201);
    return response.body.data.id as string;
  };

  const deleteTask = (scope: Scope, taskId: string) =>
    send(scope.token, 'delete', `/workspaces/${scope.workspaceId}/tasks/${taskId}`).expect(200);

  const statusPath = (scope: Scope) =>
    `/workspaces/${scope.workspaceId}/projects/${scope.projectId}/statuses/${scope.statusId}`;

  const removals = [
    {
      what: 'archiving a status',
      name: 'Waiting on customer',
      remove: (scope: Scope) => send(scope.token, 'patch', statusPath(scope), { isArchived: true }),
    },
    {
      what: 'deleting a status',
      name: 'Waiting on customer',
      remove: (scope: Scope) => send(scope.token, 'delete', statusPath(scope)),
    },
    {
      what: 'deleting a priority',
      name: 'Urgent',
      remove: (scope: Scope) =>
        send(
          scope.token,
          'delete',
          `/workspaces/${scope.workspaceId}/priorities/${scope.priorityId}`,
        ),
    },
  ];

  describe.each(removals)('$what', ({ name, remove }) => {
    it('is allowed when only deleted tasks use it', async () => {
      const scope = await setupScope();
      await deleteTask(scope, await createTask(scope, 'Deleted'));

      await remove(scope).expect(200);
    });

    it('is refused while a live task uses it, counting live tasks only', async () => {
      const scope = await setupScope();
      await createTask(scope, 'Live');
      await deleteTask(scope, await createTask(scope, 'Deleted'));

      const response = await remove(scope).expect(400);

      expect(response.body.error.message).toBe(`1 task(s) still use "${name}". Move them first.`);
    });
  });

  const projectPath = (scope: Scope) =>
    `/workspaces/${scope.workspaceId}/projects/${scope.projectId}`;

  const restoreTask = (scope: Scope, taskId: string) =>
    send(scope.token, 'post', `/workspaces/${scope.workspaceId}/tasks/${taskId}/restore`);

  interface Item {
    id: string;
    status: { id: string; name: string };
    priority: { id: string; name: string };
  }

  /** The task as the List and the Board are given it. */
  const listedItem = async (scope: Scope, taskId: string): Promise<Item | undefined> => {
    const response = await send(scope.token, 'get', `${projectPath(scope)}/work-items`).expect(200);
    return (response.body.data.items as Item[]).find((item) => item.id === taskId);
  };

  const namesAt = async (scope: Scope, path: string): Promise<string[]> => {
    const response = await send(scope.token, 'get', path).expect(200);
    return (response.body.data as { name: string }[]).map((row) => row.name);
  };
  const statusNames = (scope: Scope) => namesAt(scope, `${projectPath(scope)}/statuses`);
  const priorityNames = (scope: Scope) =>
    namesAt(scope, `/workspaces/${scope.workspaceId}/priorities`);

  /** A second project, still on the workspace's list, and that list. */
  const inheritedStatuses = async (scope: Scope) => {
    const project = await send(scope.token, 'post', `/workspaces/${scope.workspaceId}/projects`, {
      name: 'Second project',
    }).expect(201);
    const workspaceProject = { ...scope, projectId: project.body.data.id as string };
    const response = await send(
      scope.token,
      'get',
      `${projectPath(workspaceProject)}/statuses`,
    ).expect(200);

    return { workspaceProject, statuses: response.body.data as { id: string; name: string }[] };
  };

  describe('a task restored afterwards', () => {
    it.each(removals)('has the name it had, after $what', async ({ remove }) => {
      const scope = await setupScope();
      const taskId = await createTask(scope, 'Back again');
      const before = await listedItem(scope, taskId);
      await deleteTask(scope, taskId);
      await remove(scope).expect(200);

      await restoreTask(scope, taskId).expect(200);

      const after = await listedItem(scope, taskId);
      expect(after?.status).toEqual(before?.status);
      expect(after?.status.name).toBe('Waiting on customer');
      expect(after?.priority).toEqual(before?.priority);
      expect(after?.priority.name).toBe('Urgent');
    });

    it('can be moved to a status the project still offers', async () => {
      const scope = await setupScope();
      const taskId = await createTask(scope, 'Back again');
      await deleteTask(scope, taskId);
      await send(scope.token, 'delete', statusPath(scope)).expect(200);
      await restoreTask(scope, taskId).expect(200);

      await send(scope.token, 'patch', `${projectPath(scope)}/work-items/${taskId}`, {
        statusId: 'DONE',
      }).expect(200);

      expect((await listedItem(scope, taskId))?.status.name).toBe('Done');
    });
  });

  describe('what a delete leaves', () => {
    it('archives what a deleted task holds, and offers it no more', async () => {
      const scope = await setupScope();
      await deleteTask(scope, await createTask(scope, 'Deleted'));

      for (const { remove } of removals.slice(1)) {
        const response = await remove(scope).expect(200);
        expect(response.body.data).toEqual({ deleted: false, archived: true });
      }

      expect(await statusNames(scope)).not.toContain('Waiting on customer');
      expect(await statusNames(scope)).toContain('Blocked');
      expect(await priorityNames(scope)).not.toContain('Urgent');
      expect(await priorityNames(scope)).toContain('Critical');
    });

    it('leaves nothing of what no task holds', async () => {
      const scope = await setupScope();

      for (const { remove } of removals.slice(1)) {
        const response = await remove(scope).expect(200);
        expect(response.body.data).toEqual({ deleted: true, archived: false });
      }

      const { statusId, priorityId } = scope;
      expect(
        await context.prisma.statusDefinition.findUnique({ where: { id: statusId } }),
      ).toBeNull();
      expect(
        await context.prisma.priorityDefinition.findUnique({ where: { id: priorityId } }),
      ).toBeNull();
    });

    it('stops a section giving the status to tasks that arrive there', async () => {
      const scope = await setupScope();
      const section = await send(scope.token, 'post', `${projectPath(scope)}/sections`, {
        name: 'On hold',
        defaultStatusId: scope.statusId,
      }).expect(201);
      const id = section.body.data.id as string;
      expect(section.body.data.defaultStatusId).toBe(scope.statusId);
      await deleteTask(scope, await createTask(scope, 'Deleted'));

      await send(scope.token, 'delete', statusPath(scope)).expect(200);

      const after = await context.prisma.section.findUniqueOrThrow({ where: { id } });
      expect(after.defaultStatusId).toBeNull();
    });

    it('does not bring a workspace status back in a project’s own list', async () => {
      const scope = await setupScope();
      const { statuses, workspaceProject } = await inheritedStatuses(scope);
      const review = statuses.find((row) => row.name === 'In Review');
      const second = { ...workspaceProject, statusId: review?.id as string };
      await deleteTask(second, await createTask(second, 'Deleted'));
      await send(scope.token, 'delete', statusPath(second)).expect(200);

      await send(scope.token, 'post', `${projectPath(second)}/statuses`, {
        name: 'Extra',
        category: 'ACTIVE',
      }).expect(201);

      const names = await statusNames(second);
      expect(names).toContain('Extra');
      expect(names).toContain('In Progress');
      expect(names).not.toContain('In Review');
    });

    it('still refuses the default status', async () => {
      const scope = await setupScope();
      const statuses = await send(scope.token, 'get', `${projectPath(scope)}/statuses`).expect(200);
      const standard = (statuses.body.data as { id: string; isDefault: boolean }[]).find(
        (row) => row.isDefault,
      );
      const onDefault = { ...scope, statusId: standard?.id as string };
      await deleteTask(scope, await createTask(onDefault, 'Deleted'));

      const response = await send(scope.token, 'delete', statusPath(onDefault)).expect(400);

      expect(response.body.error.message).toBe(
        'Make another status the default before deleting this one.',
      );
    });
  });

  describe('a name that is taken', () => {
    const statusesPath = (scope: Scope) => `${projectPath(scope)}/statuses`;
    const prioritiesPath = (scope: Scope) => `/workspaces/${scope.workspaceId}/priorities`;

    const kinds = [
      {
        kind: 'status',
        hidden: 'Waiting on customer',
        visible: 'Blocked',
        path: statusesPath,
        own: statusPath,
        body: { category: 'BLOCKED' },
      },
      {
        kind: 'priority',
        hidden: 'Urgent',
        visible: 'Critical',
        path: prioritiesPath,
        own: (scope: Scope) => `${prioritiesPath(scope)}/${scope.priorityId}`,
        body: { level: 5 },
      },
    ];

    /** The refusal of a name, as it is given to a new one and to an old one. */
    const refusals = async (
      scope: Scope,
      { path, body }: (typeof kinds)[number],
      name: string,
    ): Promise<string[]> => {
      const created = await send(scope.token, 'post', path(scope), { ...body, name }).expect(409);
      const other = await send(scope.token, 'post', path(scope), {
        ...body,
        name: 'Something else',
      }).expect(201);
      const renamed = await send(
        scope.token,
        'patch',
        `${path(scope)}/${other.body.data.id as string}`,
        { name },
      ).expect(409);

      return [created, renamed].map((response) => response.body.error.message as string);
    };

    describe.each(kinds)('for a $kind', (entry) => {
      const { kind, hidden, visible, own } = entry;

      it('says a deleted one has it, and that deleted tasks use that', async () => {
        const scope = await setupScope();
        await deleteTask(scope, await createTask(scope, 'Deleted'));
        await send(scope.token, 'delete', own(scope)).expect(200);

        const message =
          `That name is taken by "${hidden}", a deleted or archived ${kind} ` +
          'that deleted tasks still use. Choose another name.';
        expect(await refusals(scope, entry, hidden)).toEqual([message, message]);
      });

      it('says an archived one has it when no deleted task does', async () => {
        const scope = await setupScope();
        await send(scope.token, 'patch', own(scope), { isArchived: true }).expect(200);

        const message = `That name is taken by "${hidden}", a deleted or archived ${kind}. Choose another name.`;
        expect(await refusals(scope, entry, hidden)).toEqual([message, message]);
      });

      it('says only that it exists when the list shows it', async () => {
        const scope = await setupScope();

        const message = `A ${kind} by that name already exists.`;
        expect(await refusals(scope, entry, visible)).toEqual([message, message]);
      });

      it('is free again once the one that had it is really gone', async () => {
        const scope = await setupScope();
        await send(scope.token, 'delete', own(scope)).expect(200);

        await send(scope.token, 'post', entry.path(scope), {
          ...entry.body,
          name: hidden,
        }).expect(201);
      });
    });

    it('explains it for a status on the workspace’s own list too', async () => {
      const scope = await setupScope();
      const { statuses, workspaceProject } = await inheritedStatuses(scope);
      const idOf = (name: string) => statuses.find((row) => row.name === name)?.id as string;
      const review = { ...workspaceProject, statusId: idOf('In Review') };
      await deleteTask(review, await createTask(review, 'Deleted'));
      await send(scope.token, 'delete', statusPath(review)).expect(200);

      const response = await send(
        scope.token,
        'patch',
        statusPath({ ...workspaceProject, statusId: idOf('In Progress') }),
        { name: 'In Review' },
      ).expect(409);

      expect(response.body.error.message).toBe(
        'That name is taken by "In Review", a deleted or archived status ' +
          'that deleted tasks still use. Choose another name.',
      );
    });
  });
});
