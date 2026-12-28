import {
  API_PREFIX,
  BOARD_TASK_LIMIT,
  TaskPriority,
  TaskStatus,
  WorkspaceRole,
} from '@coretask/contracts';
import request from 'supertest';

import {
  closeTestContext,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

describe('Tasks (e2e)', () => {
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

  interface Actor {
    token: string;
    userId: string;
  }

  interface Scope {
    owner: Actor;
    workspaceId: string;
    projectId: string;
    sections: { id: string; name: string }[];
  }

  const registerUser = async (name = 'Test User'): Promise<Actor> => {
    const response = await request(server())
      .post(url('/auth/register'))
      .send({ name, email: uniqueEmail(), password: VALID_PASSWORD })
      .expect(201);

    return {
      token: response.body.data.accessToken as string,
      userId: response.body.data.user.id as string,
    };
  };

  const setupScope = async (): Promise<Scope> => {
    const owner = await registerUser();

    const workspace = await request(server())
      .post(url('/workspaces'))
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Acme Product' })
      .expect(201);
    const workspaceId = workspace.body.data.id as string;

    const project = await request(server())
      .post(url(`/workspaces/${workspaceId}/projects`))
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Platform Foundation' })
      .expect(201);

    return {
      owner,
      workspaceId,
      projectId: project.body.data.id as string,
      sections: project.body.data.sections,
    };
  };

  const tasksUrl = (scope: Scope) => url(`/workspaces/${scope.workspaceId}/tasks`);

  const createTask = async (scope: Scope, body: object = {}, actor: Actor = scope.owner) => {
    const response = await request(server())
      .post(tasksUrl(scope))
      .set('Authorization', `Bearer ${actor.token}`)
      .send({ title: 'A task', sectionId: scope.sections[0]!.id, ...body })
      .expect(201);

    return response.body.data;
  };

  const listTitles = async (scope: Scope, query = ''): Promise<string[]> => {
    const response = await request(server())
      .get(`${tasksUrl(scope)}${query}`)
      .set('Authorization', `Bearer ${scope.owner.token}`)
      .expect(200);

    return response.body.data.map((task: { title: string }) => task.title);
  };

  describe('creation', () => {
    it('creates a task in a section and infers its project', async () => {
      const scope = await setupScope();

      const response = await request(server())
        .post(tasksUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ title: 'Wire the endpoints', sectionId: scope.sections[0]!.id })
        .expect(201);

      expect(response.body).toMatchObject({
        success: true,
        data: {
          title: 'Wire the endpoints',
          sectionId: scope.sections[0]!.id,
          projectId: scope.projectId,
          status: TaskStatus.TODO,
          priority: TaskPriority.NONE,
          completedAt: null,
          archivedAt: null,
          subtaskCount: 0,
        },
      });
      expect(response.body.data.createdById).toBe(scope.owner.userId);
    });

    it('creates a task with no project at all', async () => {
      const scope = await setupScope();
      const task = await createTask(scope, { sectionId: null, title: 'Loose task' });

      expect(task.projectId).toBeNull();
      expect(task.sectionId).toBeNull();
    });

    it('stamps completedAt when created as DONE', async () => {
      const scope = await setupScope();
      const task = await createTask(scope, { status: TaskStatus.DONE });
      expect(task.completedAt).not.toBeNull();
    });

    it('appends to the end of the column by default', async () => {
      const scope = await setupScope();
      await createTask(scope, { title: 'First' });
      await createTask(scope, { title: 'Second' });
      await createTask(scope, { title: 'Third' });

      expect(await listTitles(scope)).toEqual(['First', 'Second', 'Third']);
    });

    it('inserts after a named sibling', async () => {
      const scope = await setupScope();
      const first = await createTask(scope, { title: 'First' });
      await createTask(scope, { title: 'Third' });
      await createTask(scope, { title: 'Second', afterTaskId: first.id });

      expect(await listTitles(scope)).toEqual(['First', 'Second', 'Third']);
    });

    it('places a task first when afterTaskId is null', async () => {
      const scope = await setupScope();
      await createTask(scope, { title: 'Second' });
      await createTask(scope, { title: 'First', afterTaskId: null });

      expect(await listTitles(scope)).toEqual(['First', 'Second']);
    });

    it('rejects a section that belongs to a different project', async () => {
      const scope = await setupScope();

      const other = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Second Project' })
        .expect(201);

      const response = await request(server())
        .post(tasksUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          title: 'Mismatched',
          projectId: scope.projectId,
          sectionId: other.body.data.sections[0].id,
        })
        .expect(400);

      expect(response.body.error.message).toMatch(/does not belong to the given project/i);
    });

    it('rejects an assignee who is not a workspace member', async () => {
      const scope = await setupScope();
      const outsider = await registerUser('Outsider');

      const response = await request(server())
        .post(tasksUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ title: 'Leaky', assigneeId: outsider.userId })
        .expect(400);

      expect(response.body.error.message).toMatch(/workspace member/i);
    });

    it('rejects a blank title', async () => {
      const scope = await setupScope();

      await request(server())
        .post(tasksUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ title: '   ' })
        .expect(422);
    });
  });

  describe('subtasks', () => {
    it('creates a subtask and counts it on the parent', async () => {
      const scope = await setupScope();
      const parent = await createTask(scope, { title: 'Parent' });
      await createTask(scope, { title: 'Child', parentTaskId: parent.id });

      const detail = await request(server())
        .get(`${tasksUrl(scope)}/${parent.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(detail.body.data.subtaskCount).toBe(1);
      expect(detail.body.data.subtasks).toHaveLength(1);
      expect(detail.body.data.subtasks[0].title).toBe('Child');
    });

    it('counts completed subtasks separately', async () => {
      const scope = await setupScope();
      const parent = await createTask(scope, { title: 'Parent' });
      await createTask(scope, {
        title: 'Done child',
        parentTaskId: parent.id,
        status: TaskStatus.DONE,
      });
      await createTask(scope, { title: 'Open child', parentTaskId: parent.id });

      const detail = await request(server())
        .get(`${tasksUrl(scope)}/${parent.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(detail.body.data.subtaskCount).toBe(2);
      expect(detail.body.data.completedSubtaskCount).toBe(1);
    });

    it('excludes subtasks from the list by default', async () => {
      const scope = await setupScope();
      const parent = await createTask(scope, { title: 'Parent' });
      await createTask(scope, { title: 'Child', parentTaskId: parent.id });

      expect(await listTitles(scope)).toEqual(['Parent']);
      expect((await listTitles(scope, '?includeSubtasks=true')).sort()).toEqual([
        'Child',
        'Parent',
      ]);
    });

    it('lists the subtasks assigned to the reader, each with the task it belongs to', async () => {
      const scope = await setupScope();
      const parent = await createTask(scope, { title: '17007 Maravillas Cove Drive' });
      await createTask(scope, {
        title: 'Log the Supra serial number',
        parentTaskId: parent.id,
        assigneeId: scope.owner.userId,
      });
      await createTask(scope, { title: 'Someone else’s step', parentTaskId: parent.id });
      await createTask(scope, { title: 'Top-level and mine', assigneeId: scope.owner.userId });

      // My Tasks, where Asana shows a subtask assigned to you with the rest.
      const response = await request(server())
        .get(`${tasksUrl(scope)}?assigneeId=me&includeSubtasks=true`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      const rows = response.body.data as { title: string; parent: unknown }[];
      expect(rows.map((row) => [row.title, row.parent]).sort()).toEqual([
        ['Log the Supra serial number', { id: parent.id, title: '17007 Maravillas Cove Drive' }],
        ['Top-level and mine', null],
      ]);
      expect(response.body.meta.summary.total).toBe(2);
      expect(await listTitles(scope, '?assigneeId=me')).toEqual(['Top-level and mine']);
    });

    it('lists the subtasks of one task by its id alone, in order', async () => {
      const scope = await setupScope();
      const parent = await createTask(scope, { title: 'Parent' });
      await createTask(scope, { title: 'First child', parentTaskId: parent.id });
      await createTask(scope, {
        title: 'Second child',
        parentTaskId: parent.id,
        status: TaskStatus.DONE,
      });
      // Another parent's children must not leak in.
      const other = await createTask(scope, { title: 'Other parent' });
      await createTask(scope, { title: 'Other child', parentTaskId: other.id });

      const response = await request(server())
        .get(`${tasksUrl(scope)}/${parent.id}/subtasks`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(response.body.data.map((task: { title: string }) => task.title)).toEqual([
        'First child',
        'Second child',
      ]);
      expect(response.body.data[1].status).toBe(TaskStatus.DONE);
      expect(response.body.data[1].parentTaskId).toBe(parent.id);
    });

    it('answers 404 when the parent is not in the workspace', async () => {
      const scope = await setupScope();

      await request(server())
        .get(`${tasksUrl(scope)}/019fc880-0000-7000-8000-000000000000/subtasks`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(404);
    });

    it('nests a subtask’s own subtasks to any depth, with the trail back up', async () => {
      const scope = await setupScope();
      const parent = await createTask(scope, { title: 'Parent' });
      const child = await createTask(scope, { title: 'Child', parentTaskId: parent.id });
      const grandchild = await createTask(scope, { title: 'Grandchild', parentTaskId: child.id });
      await createTask(scope, { title: 'Done below', parentTaskId: grandchild.id, status: 'DONE' });
      await createTask(scope, { title: 'Open below', parentTaskId: grandchild.id });

      const detail = (id: string) =>
        request(server())
          .get(`${tasksUrl(scope)}/${id}`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .expect(200);

      const deepest = await detail(grandchild.id);
      expect(deepest.body.data.ancestors).toEqual([
        { id: parent.id, title: 'Parent' },
        { id: child.id, title: 'Child' },
      ]);
      expect(deepest.body.data.subtaskCount).toBe(2);
      expect(deepest.body.data.completedSubtaskCount).toBe(1);

      // A subtask row in its parent's panel says how far its own have got.
      const middle = await detail(child.id);
      expect(middle.body.data.subtasks).toEqual([
        expect.objectContaining({
          title: 'Grandchild',
          subtaskCount: 2,
          completedSubtaskCount: 1,
        }),
      ]);
      expect((await detail(parent.id)).body.data.ancestors).toEqual([]);
    });
  });

  describe('listing and filtering', () => {
    it('returns a rollup over the whole filter, not just the page', async () => {
      const scope = await setupScope();
      await createTask(scope, { title: 'Done one', status: TaskStatus.DONE });
      await createTask(scope, { title: 'Open one' });
      await createTask(scope, { title: 'Overdue', dueDate: '2020-01-01T00:00:00.000Z' });

      const response = await request(server())
        .get(`${tasksUrl(scope)}?limit=1`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(response.body.data).toHaveLength(1);
      expect(response.body.meta.summary).toEqual({
        total: 3,
        completed: 1,
        overdue: 1,
        unassigned: 3,
      });
    });

    it('counts no unassigned tasks in a list filtered to one assignee', async () => {
      const scope = await setupScope();
      await createTask(scope, { title: 'Mine', assigneeId: scope.owner.userId });
      await createTask(scope, { title: 'Nobody’s' });
      await createTask(scope, { title: 'Nobody’s either' });

      const mine = await request(server())
        .get(`${tasksUrl(scope)}?assigneeId=me`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      // Spreading the filter once swapped the assignee for "nobody", so a
      // person's own My Tasks counted every unassigned task in the workspace.
      expect(mine.body.meta.summary).toMatchObject({ total: 1, unassigned: 0 });

      const everyone = await request(server())
        .get(tasksUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      expect(everyone.body.meta.summary).toMatchObject({ total: 3, unassigned: 2 });
    });

    it('does not count a completed task as overdue', async () => {
      const scope = await setupScope();
      await createTask(scope, {
        title: 'Late but done',
        status: TaskStatus.DONE,
        dueDate: '2020-01-01T00:00:00.000Z',
      });

      const response = await request(server())
        .get(tasksUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(response.body.meta.summary.overdue).toBe(0);
    });

    it('resolves assigneeId=me to the caller', async () => {
      const scope = await setupScope();
      await createTask(scope, { title: 'Mine', assigneeId: scope.owner.userId });
      await createTask(scope, { title: 'Nobody’s' });

      expect(await listTitles(scope, '?assigneeId=me')).toEqual(['Mine']);
    });

    it('filters by status, accepting a repeated or comma-separated value', async () => {
      const scope = await setupScope();
      await createTask(scope, { title: 'Todo one' });
      await createTask(scope, { title: 'Doing one', status: TaskStatus.IN_PROGRESS });
      await createTask(scope, { title: 'Done one', status: TaskStatus.DONE });

      expect(await listTitles(scope, `?status=${TaskStatus.DONE}`)).toEqual(['Done one']);
      expect(
        (await listTitles(scope, `?status=${TaskStatus.TODO},${TaskStatus.DONE}`)).sort(),
      ).toEqual(['Done one', 'Todo one']);
    });

    it('filters by priority, section and title search', async () => {
      const scope = await setupScope();
      await createTask(scope, { title: 'Urgent fix', priority: TaskPriority.CRITICAL });
      await createTask(scope, { title: 'Later thing', sectionId: scope.sections[1]!.id });

      expect(await listTitles(scope, `?priority=${TaskPriority.CRITICAL}`)).toEqual(['Urgent fix']);
      expect(await listTitles(scope, `?sectionId=${scope.sections[1]!.id}`)).toEqual([
        'Later thing',
      ]);
      expect(await listTitles(scope, '?search=URGENT')).toEqual(['Urgent fix']);
    });

    /**
     * Regression guard. The board loads a whole project in one request, well
     * above the shared 100-row pagination ceiling. When the DTO inherited that
     * ceiling every board request 422'd, and the UI rendered it as an empty
     * board — indistinguishable from a project with no tasks.
     */
    it('accepts the board-sized limit', async () => {
      const scope = await setupScope();
      await createTask(scope);

      const response = await request(server())
        .get(`${tasksUrl(scope)}?limit=${BOARD_TASK_LIMIT}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(response.body.data).toHaveLength(1);
      expect(response.body.meta.limit).toBe(BOARD_TASK_LIMIT);
    });

    it('rejects a limit beyond the board ceiling', async () => {
      const scope = await setupScope();

      await request(server())
        .get(`${tasksUrl(scope)}?limit=${BOARD_TASK_LIMIT + 1}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(422);
    });

    it('never returns another workspace’s tasks', async () => {
      const scope = await setupScope();
      await createTask(scope, { title: 'Mine' });

      const other = await request(server())
        .post(url('/workspaces'))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Other Workspace' })
        .expect(201);

      const response = await request(server())
        .get(url(`/workspaces/${other.body.data.id}/tasks`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(response.body.data).toEqual([]);
    });
  });

  describe('update', () => {
    it('updates fields', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      const response = await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ title: 'Renamed', priority: TaskPriority.HIGH, estimatedMinutes: 90 })
        .expect(200);

      expect(response.body.data).toMatchObject({
        title: 'Renamed',
        priority: TaskPriority.HIGH,
        estimatedMinutes: 90,
      });
    });

    it('derives completedAt from status in both directions', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      const done = await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ status: TaskStatus.DONE })
        .expect(200);
      expect(done.body.data.completedAt).not.toBeNull();

      const reopened = await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ status: TaskStatus.IN_PROGRESS })
        .expect(200);
      expect(reopened.body.data.completedAt).toBeNull();
    });

    /**
     * A task can hold one of the project's own statuses beside the enum the
     * List writes — a rule gives it one. Changing only the enum left the other
     * behind, so a task somebody reopened still exported and reported as done.
     */
    describe('on a task holding one of the project’s own statuses', () => {
      const define = (
        scope: Scope,
        name: string,
        category: 'NOT_STARTED' | 'COMPLETED',
        position: number,
      ) =>
        context.prisma.statusDefinition.create({
          data: {
            workspaceId: scope.workspaceId,
            projectId: scope.projectId,
            name,
            slug: name.toLowerCase(),
            category,
            position,
          },
        });

      const closedAs = async (scope: Scope, statusDefinitionId: string) => {
        const task = await createTask(scope);
        await context.prisma.task.update({
          where: { id: task.id },
          data: { status: TaskStatus.DONE, statusDefinitionId, completedAt: new Date() },
        });
        return task.id;
      };

      const setStatus = async (scope: Scope, taskId: string, status: TaskStatus) => {
        await request(server())
          .patch(`${tasksUrl(scope)}/${taskId}`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ status })
          .expect(200);
        return context.prisma.task.findUniqueOrThrow({ where: { id: taskId } });
      };

      it('takes the matching one when the task is reopened', async () => {
        const scope = await setupScope();
        const triage = await define(scope, 'Triage', 'NOT_STARTED', 0);
        const shipped = await define(scope, 'Shipped', 'COMPLETED', 1);

        const task = await setStatus(scope, await closedAs(scope, shipped.id), TaskStatus.TODO);

        expect(task).toMatchObject({
          status: TaskStatus.TODO,
          statusDefinitionId: triage.id,
          completedAt: null,
        });
      });

      it('holds none when the project has nothing that means the same', async () => {
        const scope = await setupScope();
        const shipped = await define(scope, 'Shipped', 'COMPLETED', 0);

        const task = await setStatus(scope, await closedAs(scope, shipped.id), TaskStatus.BLOCKED);

        expect(task).toMatchObject({ status: TaskStatus.BLOCKED, statusDefinitionId: null });
      });

      it('keeps the one it has when that already means the same', async () => {
        const scope = await setupScope();
        await define(scope, 'Shipped', 'COMPLETED', 0);
        const dropped = await define(scope, 'Delivered', 'COMPLETED', 1);

        const task = await setStatus(scope, await closedAs(scope, dropped.id), TaskStatus.DONE);

        expect(task.statusDefinitionId).toBe(dropped.id);
      });
    });

    /** The same for its priority, whose definitions are the workspace's. */
    describe('on a task holding one of the workspace’s own priorities', () => {
      const define = (scope: Scope, name: string, level: number) =>
        context.prisma.priorityDefinition.create({
          data: {
            workspaceId: scope.workspaceId,
            name,
            slug: name.toLowerCase(),
            level,
            position: level,
          },
        });

      const setPriority = async (
        scope: Scope,
        held: { id: string },
        from: TaskPriority,
        to: TaskPriority,
      ) => {
        const task = await createTask(scope);
        await context.prisma.task.update({
          where: { id: task.id },
          data: { priority: from, priorityDefinitionId: held.id },
        });
        await request(server())
          .patch(`${tasksUrl(scope)}/${task.id}`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ priority: to })
          .expect(200);
        return context.prisma.task.findUniqueOrThrow({ where: { id: task.id } });
      };

      it('takes the matching one when the priority changes', async () => {
        const scope = await setupScope();
        const minor = await define(scope, 'Minor', 1);
        const urgent = await define(scope, 'Urgent', 5);

        const task = await setPriority(scope, urgent, TaskPriority.CRITICAL, TaskPriority.LOW);

        expect(task).toMatchObject({ priority: TaskPriority.LOW, priorityDefinitionId: minor.id });
      });

      it('holds none when the workspace has nothing that means the same', async () => {
        const scope = await setupScope();
        const urgent = await define(scope, 'Urgent', 5);

        const task = await setPriority(scope, urgent, TaskPriority.CRITICAL, TaskPriority.LOW);

        expect(task).toMatchObject({ priority: TaskPriority.LOW, priorityDefinitionId: null });
      });

      it('keeps the one it has when that already means the same', async () => {
        const scope = await setupScope();
        await define(scope, 'Critical', 4);
        const urgent = await define(scope, 'Urgent', 5);

        const task = await setPriority(scope, urgent, TaskPriority.CRITICAL, TaskPriority.CRITICAL);

        expect(task.priorityDefinitionId).toBe(urgent.id);
      });
    });

    it('refuses to reposition through the update endpoint', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      // `forbidNonWhitelisted` is what keeps placement out of field edits.
      await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ sectionId: scope.sections[1]!.id })
        .expect(422);
    });

    it('clears the assignee when null is sent', async () => {
      const scope = await setupScope();
      const task = await createTask(scope, { assigneeId: scope.owner.userId });

      const response = await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ assigneeId: null })
        .expect(200);

      expect(response.body.data.assigneeId).toBeNull();
      expect(response.body.data.assignee).toBeNull();
    });

    it('rejects an empty patch', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({})
        .expect(400);
    });
  });

  describe('dates, times and descriptions', () => {
    const patch = (scope: Scope, taskId: string, body: object) =>
      request(server())
        .patch(`${tasksUrl(scope)}/${taskId}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send(body);

    it('keeps a due date as a calendar date, whatever clock arrived with it', async () => {
      const scope = await setupScope();
      const task = await createTask(scope, { dueDate: '2026-09-05T17:30:00.000Z' });

      expect(task.dueDate).toBe('2026-09-05T00:00:00.000Z');
      expect(task.dueAt).toBeNull();
    });

    it('stores the exact instant beside the date once a time is chosen', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      const response = await patch(scope, task.id, {
        dueDate: '2026-09-05T00:00:00.000Z',
        dueAt: '2026-09-05T20:00:00.000Z',
      }).expect(200);

      expect(response.body.data).toMatchObject({
        dueDate: '2026-09-05T00:00:00.000Z',
        dueAt: '2026-09-05T20:00:00.000Z',
      });
    });

    it('carries the time of day along when only the date moves', async () => {
      const scope = await setupScope();
      const task = await createTask(scope, {
        dueDate: '2026-09-05T00:00:00.000Z',
        dueAt: '2026-09-05T20:00:00.000Z',
      });

      const response = await patch(scope, task.id, {
        dueDate: '2026-09-08T00:00:00.000Z',
      }).expect(200);

      expect(response.body.data).toMatchObject({
        dueDate: '2026-09-08T00:00:00.000Z',
        dueAt: '2026-09-08T20:00:00.000Z',
      });
    });

    it('clears the time with the date, and refuses a time on no date', async () => {
      const scope = await setupScope();
      const task = await createTask(scope, {
        dueDate: '2026-09-05T00:00:00.000Z',
        dueAt: '2026-09-05T20:00:00.000Z',
      });

      const cleared = await patch(scope, task.id, { dueDate: null }).expect(200);
      expect(cleared.body.data).toMatchObject({ dueDate: null, dueAt: null });

      await patch(scope, task.id, { dueAt: '2026-09-05T20:00:00.000Z' }).expect(400);
    });

    it('counts a timed task as overdue only once its moment has passed', async () => {
      const scope = await setupScope();
      const today = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
      const hour = 60 * 60 * 1000;

      await createTask(scope, {
        title: 'Later today',
        dueDate: today,
        dueAt: new Date(Date.now() + hour).toISOString(),
      });
      await createTask(scope, {
        title: 'Earlier today',
        dueDate: today,
        dueAt: new Date(Date.now() - hour).toISOString(),
      });
      await createTask(scope, { title: 'Today, all day', dueDate: today });

      const response = await request(server())
        .get(tasksUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(response.body.meta.summary.overdue).toBe(1);
    });

    it('stores a description as sanitised HTML', async () => {
      const scope = await setupScope();
      const task = await createTask(scope, {
        description: '<p onclick="steal()">Read <strong>this</strong><script>alert(1)</script></p>',
      });
      expect(task.description).toBe('<p>Read <strong>this</strong></p>');

      const plain = await patch(scope, task.id, { description: 'plain\ntext' }).expect(200);
      expect(plain.body.data.description).toBe('<p>plain</p><p>text</p>');

      const emptied = await patch(scope, task.id, { description: '<p></p>' }).expect(200);
      expect(emptied.body.data.description).toBeNull();
    });
  });

  describe('moving', () => {
    const move = (scope: Scope, taskId: string, body: object) =>
      request(server())
        .patch(`${tasksUrl(scope)}/${taskId}/move`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send(body)
        .expect(200);

    it('moves a task to another column', async () => {
      const scope = await setupScope();
      const task = await createTask(scope, { title: 'Travelling' });

      const response = await move(scope, task.id, {
        sectionId: scope.sections[2]!.id,
        afterTaskId: null,
      });

      expect(response.body.data.sectionId).toBe(scope.sections[2]!.id);
      expect(response.body.data.projectId).toBe(scope.projectId);
    });

    it('reorders within a column', async () => {
      const scope = await setupScope();
      const a = await createTask(scope, { title: 'A' });
      const b = await createTask(scope, { title: 'B' });
      await createTask(scope, { title: 'C' });

      await move(scope, a.id, { sectionId: scope.sections[0]!.id, afterTaskId: b.id });

      expect(await listTitles(scope, `?sectionId=${scope.sections[0]!.id}`)).toEqual([
        'B',
        'A',
        'C',
      ]);
    });

    it('positions relative to the destination column, not the source', async () => {
      const scope = await setupScope();
      const target = await createTask(scope, {
        title: 'Already there',
        sectionId: scope.sections[1]!.id,
      });
      const mover = await createTask(scope, { title: 'Mover', sectionId: scope.sections[0]!.id });

      await move(scope, mover.id, { sectionId: scope.sections[1]!.id, afterTaskId: target.id });

      expect(await listTitles(scope, `?sectionId=${scope.sections[1]!.id}`)).toEqual([
        'Already there',
        'Mover',
      ]);
    });

    it('detaches a task from any section when sectionId is null', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      const response = await move(scope, task.id, { sectionId: null, afterTaskId: null });
      expect(response.body.data.sectionId).toBeNull();
    });

    it('rejects a section from a different project', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      const other = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Second Project' })
        .expect(201);

      const response = await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}/move`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ sectionId: other.body.data.sections[0].id, afterTaskId: null })
        .expect(400);

      expect(response.body.error.message).toMatch(/different project/i);
    });

    it('rejects an anchor that is not in the destination column', async () => {
      const scope = await setupScope();
      const elsewhere = await createTask(scope, {
        title: 'Elsewhere',
        sectionId: scope.sections[2]!.id,
      });
      const task = await createTask(scope, { title: 'Mover', sectionId: scope.sections[0]!.id });

      await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}/move`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ sectionId: scope.sections[1]!.id, afterTaskId: elsewhere.id })
        .expect(400);
    });

    /** The scenario the position rebalancing exists for. */
    it('keeps a stable order across many moves into the same slot', async () => {
      const scope = await setupScope();
      const sectionId = scope.sections[0]!.id;
      const anchor = await createTask(scope, { title: 'Anchor' });
      const movers = [
        await createTask(scope, { title: 'M1' }),
        await createTask(scope, { title: 'M2' }),
        await createTask(scope, { title: 'M3' }),
      ];

      for (let round = 0; round < 24; round += 1) {
        await move(scope, movers[round % movers.length]!.id, {
          sectionId,
          afterTaskId: anchor.id,
        });
      }

      const rows = await context.prisma.task.findMany({
        where: { sectionId },
        orderBy: { position: 'asc' },
      });

      expect(rows).toHaveLength(4);
      expect(new Set(rows.map((row) => row.position)).size).toBe(4);
      expect(rows[0]?.title).toBe('Anchor');
    });
  });

  describe('archive and restore', () => {
    it('archives and restores a task', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      const archived = await request(server())
        .delete(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      expect(archived.body.data.archivedAt).not.toBeNull();

      expect(await listTitles(scope)).toEqual([]);
      expect(await listTitles(scope, '?includeArchived=true')).toEqual(['A task']);

      const restored = await request(server())
        .post(`${tasksUrl(scope)}/${task.id}/restore`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      expect(restored.body.data.archivedAt).toBeNull();
    });

    it('archives subtasks along with their parent, at every level', async () => {
      const scope = await setupScope();
      const parent = await createTask(scope, { title: 'Parent' });
      const child = await createTask(scope, { title: 'Child', parentTaskId: parent.id });
      const grandchild = await createTask(scope, { title: 'Grandchild', parentTaskId: child.id });

      await request(server())
        .delete(`${tasksUrl(scope)}/${parent.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      for (const id of [child.id, grandchild.id]) {
        const row = await context.prisma.task.findUniqueOrThrow({ where: { id } });
        expect(row.archivedAt).not.toBeNull();
      }
    });

    it('keeps the row rather than deleting it', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      await request(server())
        .delete(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(await context.prisma.task.findUnique({ where: { id: task.id } })).not.toBeNull();
    });

    it('refuses to archive twice', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      await request(server())
        .delete(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      await request(server())
        .delete(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(409);
    });
  });

  describe('authorisation', () => {
    const addMember = async (scope: Scope, actor: Actor, role: WorkspaceRole) => {
      await context.prisma.workspaceMember.create({
        data: { workspaceId: scope.workspaceId, userId: actor.userId, role },
      });
    };

    it('hides tasks from a non-member', async () => {
      const scope = await setupScope();
      const outsider = await registerUser('Outsider');

      await request(server())
        .get(tasksUrl(scope))
        .set('Authorization', `Bearer ${outsider.token}`)
        .expect(403);
    });

    it('404s for a task in another workspace', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      const other = await request(server())
        .post(url('/workspaces'))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Other Workspace' })
        .expect(201);

      await request(server())
        .get(url(`/workspaces/${other.body.data.id}/tasks/${task.id}`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(404);
    });

    it('lets a MEMBER create, edit, move, archive and restore', async () => {
      const scope = await setupScope();
      const member = await registerUser('Member');
      await addMember(scope, member, WorkspaceRole.MEMBER);

      const task = await createTask(scope, { title: 'Member task' }, member);

      await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${member.token}`)
        .send({ title: 'Edited' })
        .expect(200);

      await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}/move`)
        .set('Authorization', `Bearer ${member.token}`)
        .send({ sectionId: scope.sections[1]!.id, afterTaskId: null })
        .expect(200);

      const archived = await request(server())
        .delete(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${member.token}`)
        .expect(200);
      expect(archived.body.data.archivedAt).not.toBeNull();

      // Undo is the restore route, so whoever may delete may take it back.
      const restored = await request(server())
        .post(`${tasksUrl(scope)}/${task.id}/restore`)
        .set('Authorization', `Bearer ${member.token}`)
        .expect(200);
      expect(restored.body.data.archivedAt).toBeNull();
    });

    it("lets a project's EDITOR archive a task somebody else made, and its VIEWER not", async () => {
      const scope = await setupScope();
      const editor = await registerUser('Editor');
      const viewer = await registerUser('Viewer');
      // The project role caps the workspace one: a MANAGER who is an EDITOR
      // here acts as a MEMBER, and one who is a VIEWER only reads.
      for (const [person, role] of [
        [editor, 'EDITOR'],
        [viewer, 'VIEWER'],
      ] as const) {
        await addMember(scope, person, WorkspaceRole.MANAGER);
        await context.prisma.projectMember.create({
          data: {
            projectId: scope.projectId,
            userId: person.userId,
            workspaceId: scope.workspaceId,
            role,
          },
        });
      }
      const task = await createTask(scope, { projectId: scope.projectId });

      const refused = await request(server())
        .delete(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${viewer.token}`)
        .expect(403);
      expect(refused.body.error.code).toBe('INSUFFICIENT_PROJECT_ROLE');

      await request(server())
        .delete(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${editor.token}`)
        .expect(200);

      await request(server())
        .post(`${tasksUrl(scope)}/${task.id}/restore`)
        .set('Authorization', `Bearer ${viewer.token}`)
        .expect(403);
    });

    it('lets a GUEST read but not create or archive', async () => {
      const scope = await setupScope();
      const guest = await registerUser('Guest');
      await addMember(scope, guest, WorkspaceRole.GUEST);

      await request(server())
        .get(tasksUrl(scope))
        .set('Authorization', `Bearer ${guest.token}`)
        .expect(200);

      await request(server())
        .post(tasksUrl(scope))
        .set('Authorization', `Bearer ${guest.token}`)
        .send({ title: 'Guest task' })
        .expect(403);

      const task = await createTask(scope);
      await request(server())
        .delete(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${guest.token}`)
        .expect(403);
    });
  });

  describe('description mentions', () => {
    const chip = (userId: string, name: string) =>
      `<p>Ask <span data-mention="${userId}">@${name}</span></p>`;

    const addMember = async (scope: Scope, name: string) => {
      const member = await registerUser(name);
      await context.prisma.workspaceMember.create({
        data: { workspaceId: scope.workspaceId, userId: member.userId, role: WorkspaceRole.MEMBER },
      });
      return member;
    };

    const patch = (scope: Scope, taskId: string, body: object) =>
      request(server())
        .patch(`${tasksUrl(scope)}/${taskId}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send(body);

    const mentionsFor = (userId: string) =>
      context.prisma.notification.findMany({ where: { userId, type: 'MENTIONED' } });

    it('tells a member they were named — once, and not again while the mention stands', async () => {
      const scope = await setupScope();
      const ada = await addMember(scope, 'Ada');
      const task = await createTask(scope, { title: 'Grid' });

      const response = await patch(scope, task.id, {
        description: chip(ada.userId.toUpperCase(), 'Ada'),
      }).expect(200);
      expect(response.body.data.description).toBe(chip(ada.userId, 'Ada'));

      const first = await mentionsFor(ada.userId);
      expect(first).toHaveLength(1);
      expect(first[0]?.title).toBe('Test User mentioned you in “Grid”');

      // A typo fixed elsewhere in the text must not ping Ada again.
      await patch(scope, task.id, {
        description: `${chip(ada.userId, 'Ada')}<p>More detail.</p>`,
      }).expect(200);
      expect(await mentionsFor(ada.userId)).toHaveLength(1);
    });

    it('notifies from a description written at creation', async () => {
      const scope = await setupScope();
      const ada = await addMember(scope, 'Ada');

      await createTask(scope, { title: 'New', description: chip(ada.userId, 'Ada') });

      expect(await mentionsFor(ada.userId)).toHaveLength(1);
    });

    it('tells nobody about a self-mention, or a chip naming someone outside the workspace', async () => {
      const scope = await setupScope();
      const stranger = await registerUser('Stranger');
      const task = await createTask(scope, { title: 'Grid' });

      await patch(scope, task.id, {
        description: `${chip(scope.owner.userId, 'Me')}${chip(stranger.userId, 'Stranger')}`,
      }).expect(200);

      expect(await mentionsFor(scope.owner.userId)).toHaveLength(0);
      expect(await mentionsFor(stranger.userId)).toHaveLength(0);
    });
  });

  describe('notifications', () => {
    it('notifies the assignee when someone else assigns them', async () => {
      const scope = await setupScope();
      const member = await registerUser('Member');
      await context.prisma.workspaceMember.create({
        data: { workspaceId: scope.workspaceId, userId: member.userId, role: WorkspaceRole.MEMBER },
      });
      // Only a member of the project may be given its work.
      await context.prisma.projectMember.create({
        data: {
          projectId: scope.projectId,
          userId: member.userId,
          workspaceId: scope.workspaceId,
          role: 'EDITOR',
        },
      });

      await createTask(scope, { title: 'For you', assigneeId: member.userId });

      const notifications = await context.prisma.notification.findMany({
        where: { userId: member.userId, type: 'TASK_ASSIGNED' },
      });
      // Names who gave it, not only that it happened.
      expect(notifications).toEqual([
        expect.objectContaining({ title: 'Test User assigned you a task', body: 'For you' }),
      ]);
    });

    it('tells you when you assign yourself', async () => {
      const scope = await setupScope();
      await createTask(scope, { title: 'Mine', assigneeId: scope.owner.userId });

      const notifications = await context.prisma.notification.findMany({
        where: { userId: scope.owner.userId, type: 'TASK_ASSIGNED' },
      });
      expect(notifications).toEqual([
        expect.objectContaining({ title: 'You assigned yourself a task', body: 'Mine' }),
      ]);
    });
  });

  describe('the assignee limit', () => {
    it('gives the task panel’s tasks only to the project’s members', async () => {
      const scope = await setupScope();
      const member = await registerUser('Member');
      await context.prisma.workspaceMember.create({
        data: { workspaceId: scope.workspaceId, userId: member.userId, role: WorkspaceRole.MEMBER },
      });
      const task = await createTask(scope);
      const assign = (assigneeId: string) =>
        request(server())
          .patch(`${tasksUrl(scope)}/${task.id}`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ assigneeId });

      // In the workspace, not in the project: refused, as the picker never offers them.
      const refused = await assign(member.userId).expect(400);
      expect(refused.body.error.message).toBe(
        'Only members of this project can be assigned its work.',
      );

      // Given before the limit: a rename leaves them be.
      await context.prisma.task.update({
        where: { id: task.id },
        data: { assigneeId: member.userId },
      });
      await request(server())
        .patch(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ title: 'Renamed' })
        .expect(200);

      await context.prisma.projectMember.create({
        data: {
          projectId: scope.projectId,
          userId: member.userId,
          workspaceId: scope.workspaceId,
          role: 'EDITOR',
        },
      });
      await createTask(scope, { title: 'For you', assigneeId: member.userId });
    });
  });

  describe('counts on the row', () => {
    it('counts live comments and confirmed files, and nothing else', async () => {
      const scope = await setupScope();
      const task = await createTask(scope);

      const kept = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/tasks/${task.id}/comments`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ body: 'kept' })
        .expect(201);
      const gone = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/tasks/${task.id}/comments`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ body: 'gone' })
        .expect(201);
      await request(server())
        .delete(url(`/workspaces/${scope.workspaceId}/comments/${gone.body.data.id}`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      for (const status of ['READY', 'PENDING'] as const) {
        await context.prisma.attachment.create({
          data: {
            workspaceId: scope.workspaceId,
            uploaderId: scope.owner.userId,
            taskId: task.id,
            filename: `${status.toLowerCase()}.png`,
            mimeType: 'image/png',
            sizeBytes: 10,
            objectKey: `workspaces/${scope.workspaceId}/${status}-${task.id}.png`,
            status,
          },
        });
      }

      const detail = await request(server())
        .get(`${tasksUrl(scope)}/${task.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      expect(detail.body.data).toMatchObject({ commentCount: 1, attachmentCount: 1 });
      expect(kept.body.data.id).toBeDefined();

      const rows = await request(server())
        .get(tasksUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      expect(rows.body.data[0]).toMatchObject({ commentCount: 1, attachmentCount: 1 });
    });
  });
});
