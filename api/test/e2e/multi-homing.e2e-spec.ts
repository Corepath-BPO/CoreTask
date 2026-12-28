import { API_PREFIX, WorkspaceRole } from '@coretask/contracts';
import { randomUUID } from 'node:crypto';

import request from 'supertest';

import type { AutomationEvent } from '../../src/modules/automations/automation-event.publisher';
import { AutomationRunnerService } from '../../src/modules/automations/automation-runner.service';

import {
  closeTestContext,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

/**
 * Multi-homing: one task in several projects, in its own section and place in
 * each, visible through any of them, and never listed twice.
 */
describe('Multi-homing (e2e)', () => {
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

    const project = async (name: string, visibility?: 'PRIVATE') => {
      const created = await request(server())
        .post(url(`/workspaces/${workspaceId}/projects`))
        .set(owner.auth)
        .send({ name, ...(visibility ? { visibility } : {}) })
        .expect(201);
      return {
        id: created.body.data.id as string,
        sections: (created.body.data.sections as { id: string; name: string }[]).map(
          (section) => section.id,
        ),
      };
    };
    // The home is private and the member is not in it; the other is public.
    const home = await project('Board pack', 'PRIVATE');
    const other = await project('Leasing');

    const items = (projectId: string) =>
      url(`/workspaces/${workspaceId}/projects/${projectId}/work-items`);
    const task = await request(server())
      .post(items(home.id))
      .set(owner.auth)
      .send({ type: 'TASK', title: 'Approve the budget', sectionId: home.sections[0] })
      .expect(201);

    return {
      owner,
      member,
      workspaceId,
      home,
      other,
      items,
      taskId: task.body.data.id as string,
      projectsUrl: url(`/workspaces/${workspaceId}/tasks/${task.body.data.id as string}/projects`),
    };
  };

  it('adds a task to another project, where it sits in its own section', async () => {
    const scope = await setup();

    const added = await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.other.id, sectionId: scope.other.sections[1] })
      .expect(201);
    expect(added.body.data.otherProjects).toEqual([
      expect.objectContaining({
        project: expect.objectContaining({ id: scope.other.id, name: 'Leasing' }),
        section: expect.objectContaining({ id: scope.other.sections[1] }),
      }),
    ]);

    // Listed in the other project, in its section there, once.
    const there = await request(server())
      .get(scope.items(scope.other.id))
      .set(scope.owner.auth)
      .expect(200);
    expect(there.body.data.items).toEqual([
      expect.objectContaining({
        id: scope.taskId,
        projectId: scope.other.id,
        sectionId: scope.other.sections[1],
        homeProjectId: scope.home.id,
      }),
    ]);

    // Still at home, untouched, and not listed twice there.
    const home = await request(server())
      .get(scope.items(scope.home.id))
      .set(scope.owner.auth)
      .expect(200);
    expect(home.body.data.items).toEqual([
      expect.objectContaining({ id: scope.taskId, sectionId: scope.home.sections[0] }),
    ]);
    expect(home.body.data.items[0].homeProjectId).toBeUndefined();

    // A section filter and a sort both see it in its place there.
    const filtered = await request(server())
      .get(`${scope.items(scope.other.id)}?sectionId=${scope.other.sections[1]}`)
      .set(scope.owner.auth)
      .expect(200);
    expect(filtered.body.data.items.map((item: { id: string }) => item.id)).toEqual([scope.taskId]);

    // Twice is refused, and so is its own home.
    await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.other.id })
      .expect(409);
    await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.home.id })
      .expect(409);
  });

  it('moves on each board without disturbing the other', async () => {
    const scope = await setup();
    await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.other.id })
      .expect(201);

    await request(server())
      .patch(`${scope.items(scope.other.id)}/${scope.taskId}/move`)
      .set(scope.owner.auth)
      .send({ targetSectionId: scope.other.sections[2] })
      .expect(200);

    const task = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
    expect(task.sectionId).toBe(scope.home.sections[0]);
    const link = await context.prisma.taskProject.findUniqueOrThrow({
      where: { taskId_projectId: { taskId: scope.taskId, projectId: scope.other.id } },
    });
    expect(link.sectionId).toBe(scope.other.sections[2]);

    // The older move route does the same from the List.
    await request(server())
      .patch(url(`/workspaces/${scope.workspaceId}/tasks/${scope.taskId}/move`))
      .set(scope.owner.auth)
      .send({ sectionId: scope.other.sections[0], afterTaskId: null })
      .expect(200);
    expect(
      (
        await context.prisma.taskProject.findUniqueOrThrow({
          where: { taskId_projectId: { taskId: scope.taskId, projectId: scope.other.id } },
        })
      ).sectionId,
    ).toBe(scope.other.sections[0]);
    expect(
      (await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } })).sectionId,
    ).toBe(scope.home.sections[0]);

    // And the pane's section picker.
    await request(server())
      .patch(`${scope.projectsUrl}/${scope.other.id}`)
      .set(scope.owner.auth)
      .send({ sectionId: scope.other.sections[1] })
      .expect(200);
    expect(
      (
        await context.prisma.taskProject.findUniqueOrThrow({
          where: { taskId_projectId: { taskId: scope.taskId, projectId: scope.other.id } },
        })
      ).sectionId,
    ).toBe(scope.other.sections[1]);
  });

  it('takes the default status of a section it is moved to on another board', async () => {
    const scope = await setup();
    await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.other.id, sectionId: scope.other.sections[0] })
      .expect(201);
    const shipped = await context.prisma.statusDefinition.create({
      data: {
        workspaceId: scope.workspaceId,
        projectId: scope.other.id,
        name: 'Shipped',
        slug: 'shipped',
        category: 'COMPLETED',
        position: 0,
      },
    });
    await context.prisma.section.update({
      where: { id: scope.other.sections[2]! },
      data: { defaultStatusId: shipped.id },
    });

    await request(server())
      .patch(`${scope.items(scope.other.id)}/${scope.taskId}/move`)
      .set(scope.owner.auth)
      .send({ targetSectionId: scope.other.sections[2] })
      .expect(200);

    expect(
      await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } }),
    ).toMatchObject({
      sectionId: scope.home.sections[0],
      status: 'DONE',
      statusDefinitionId: shipped.id,
      completedAt: expect.any(Date),
    });
  });

  it('is visible, and editable, through any project the reader can open', async () => {
    const scope = await setup();
    const detail = url(`/workspaces/${scope.workspaceId}/tasks/${scope.taskId}`);

    // Only in a private project the member is not in: not theirs to see.
    await request(server()).get(detail).set(scope.member.auth).expect(404);

    await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.other.id })
      .expect(201);

    const seen = await request(server()).get(detail).set(scope.member.auth).expect(200);
    expect(seen.body.data.title).toBe('Approve the budget');
    await request(server())
      .patch(`${scope.items(scope.other.id)}/${scope.taskId}`)
      .set(scope.member.auth)
      .send({ title: 'Approve the 2027 budget' })
      .expect(200);
    await request(server())
      .patch(detail)
      .set(scope.member.auth)
      .send({ priority: 'HIGH' })
      .expect(200);

    // The member sees the task's other project, not the private home's name
    // anywhere they should not.
    const home = await request(server()).get(detail).set(scope.owner.auth).expect(200);
    expect(home.body.data.otherProjects).toHaveLength(1);
  });

  it('leaves a project, and promotes another to home when the home is left', async () => {
    const scope = await setup();
    await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.other.id, sectionId: scope.other.sections[1] })
      .expect(201);

    const left = await request(server())
      .delete(`${scope.projectsUrl}/${scope.home.id}`)
      .set(scope.owner.auth)
      .expect(200);
    expect(left.body.data).toMatchObject({
      projectId: scope.other.id,
      sectionId: scope.other.sections[1],
      otherProjects: [],
    });
    expect(await context.prisma.taskProject.count()).toBe(0);

    const home = await request(server())
      .get(scope.items(scope.home.id))
      .set(scope.owner.auth)
      .expect(200);
    expect(home.body.data.items).toEqual([]);

    // A subtask lives with its parent and is not added on its own.
    const subtask = await request(server())
      .post(scope.items(scope.other.id))
      .set(scope.owner.auth)
      .send({ type: 'TASK', title: 'Check figures', parentId: scope.taskId })
      .expect(201);
    await request(server())
      .post(
        url(`/workspaces/${scope.workspaceId}/tasks/${subtask.body.data.id as string}/projects`),
      )
      .set(scope.owner.auth)
      .send({ projectId: scope.home.id })
      .expect(400);
  });

  it('counts linked tasks in the project and section, and keeps them through a section delete', async () => {
    const scope = await setup();
    await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.other.id, sectionId: scope.other.sections[1] })
      .expect(201);
    await request(server())
      .patch(url(`/workspaces/${scope.workspaceId}/tasks/${scope.taskId}`))
      .set(scope.owner.auth)
      .send({ status: 'DONE' })
      .expect(200);

    const project = await request(server())
      .get(url(`/workspaces/${scope.workspaceId}/projects/${scope.other.id}`))
      .set(scope.owner.auth)
      .expect(200);
    expect(project.body.data).toMatchObject({ taskCount: 1, completedTaskCount: 1 });
    const section = (project.body.data.sections as { id: string; taskCount: number }[]).find(
      (entry) => entry.id === scope.other.sections[1],
    );
    expect(section?.taskCount).toBe(1);

    // Its section there goes; the link moves to the first remaining one.
    await request(server())
      .delete(
        url(
          `/workspaces/${scope.workspaceId}/projects/${scope.other.id}/sections/${scope.other.sections[1]}`,
        ),
      )
      .set(scope.owner.auth)
      .expect(200);
    const link = await context.prisma.taskProject.findUniqueOrThrow({
      where: { taskId_projectId: { taskId: scope.taskId, projectId: scope.other.id } },
    });
    expect(link.sectionId).toBe(scope.other.sections[0]);
  });

  it('leaves deleted tasks out of every count, home and linked alike', async () => {
    const scope = await setup();
    const workspace = (path: string) => url(`/workspaces/${scope.workspaceId}${path}`);
    const add = async (body: Record<string, unknown>) =>
      (
        await request(server())
          .post(scope.items(scope.home.id))
          .set(scope.owner.auth)
          .send({ type: 'TASK', ...body })
          .expect(201)
      ).body.data.id as string;
    const finish = (taskId: string) =>
      request(server())
        .patch(workspace(`/tasks/${taskId}`))
        .set(scope.owner.auth)
        .send({ status: 'DONE' })
        .expect(200);
    const link = (taskId: string) =>
      request(server())
        .post(workspace(`/tasks/${taskId}/projects`))
        .set(scope.owner.auth)
        .send({ projectId: scope.other.id, sectionId: scope.other.sections[1] })
        .expect(201);
    // As the app deletes: the row stays, archived.
    const remove = (taskId: string) =>
      request(server())
        .delete(workspace(`/tasks/${taskId}`))
        .set(scope.owner.auth)
        .expect(200);

    /** The Overview's progress, and how many rows the List shows beside it. */
    const progress = async (projectId: string) => {
      const project = await request(server())
        .get(workspace(`/projects/${projectId}`))
        .set(scope.owner.auth)
        .expect(200);
      const list = await request(server())
        .get(scope.items(projectId))
        .set(scope.owner.auth)
        .expect(200);
      return {
        total: project.body.data.taskCount as number,
        done: project.body.data.completedTaskCount as number,
        listed: (list.body.data.items as unknown[]).length,
      };
    };
    const inSection = async (project: { id: string; sections: string[] }, index: number) => {
      const sections = await request(server())
        .get(workspace(`/projects/${project.id}/sections`))
        .set(scope.owner.auth)
        .expect(200);
      return (sections.body.data as { id: string; taskCount: number }[]).find(
        (section) => section.id === project.sections[index],
      )?.taskCount;
    };

    // "Approve the budget", open, and "Sign the minutes", done, are in both
    // projects; "Book the room" is in its home only.
    const minutes = await add({ title: 'Sign the minutes', sectionId: scope.home.sections[1] });
    const room = await add({ title: 'Book the room', sectionId: scope.home.sections[1] });
    await finish(minutes);
    await link(scope.taskId);
    await link(minutes);
    // A finished subtask its own home lists as a row, as an import leaves it:
    // the one task both a home row and a link of the same project.
    const listed = await add({ title: 'Check figures', parentId: scope.taskId });
    await finish(listed);
    await context.prisma.taskProject.create({
      data: {
        taskId: listed,
        projectId: scope.home.id,
        sectionId: scope.home.sections[1]!,
        position: 1,
      },
    });
    expect(await progress(scope.home.id)).toEqual({ total: 4, done: 2, listed: 4 });
    expect(await progress(scope.other.id)).toEqual({ total: 2, done: 1, listed: 2 });

    // The subtask goes from the home's count once, not twice and not never.
    await remove(listed);
    expect(await progress(scope.home.id)).toEqual({ total: 3, done: 1, listed: 3 });
    expect(await progress(scope.other.id)).toEqual({ total: 2, done: 1, listed: 2 });
    expect(await inSection(scope.home, 0)).toBe(1);
    expect(await inSection(scope.home, 1)).toBe(2);

    // A done task, from the finished half as well as the whole, in both.
    await remove(minutes);
    expect(await progress(scope.home.id)).toEqual({ total: 2, done: 0, listed: 2 });
    expect(await progress(scope.other.id)).toEqual({ total: 1, done: 0, listed: 1 });
    expect(await inSection(scope.home, 1)).toBe(1);
    expect(await inSection(scope.other, 1)).toBe(1);

    // A task at home only, then one that is linked.
    await remove(room);
    expect(await progress(scope.home.id)).toEqual({ total: 1, done: 0, listed: 1 });
    expect(await inSection(scope.home, 1)).toBe(0);
    await remove(scope.taskId);
    expect(await progress(scope.home.id)).toEqual({ total: 0, done: 0, listed: 0 });
    expect(await progress(scope.other.id)).toEqual({ total: 0, done: 0, listed: 0 });
    expect(await inSection(scope.home, 0)).toBe(0);
    expect(await inSection(scope.other, 1)).toBe(0);

    // Undo counts it again, in both.
    await request(server())
      .post(workspace(`/tasks/${minutes}/restore`))
      .set(scope.owner.auth)
      .expect(200);
    expect(await progress(scope.home.id)).toEqual({ total: 1, done: 1, listed: 1 });
    expect(await progress(scope.other.id)).toEqual({ total: 1, done: 1, listed: 1 });
  });

  it('lets a linked project’s rules answer, acting on its own board', async () => {
    const scope = await setup();
    await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.other.id })
      .expect(201);

    const rules = url(`/workspaces/${scope.workspaceId}/projects/${scope.other.id}/automations`);
    const rule = await request(server())
      .post(rules)
      .set(scope.owner.auth)
      .send({
        name: 'Done goes to the last column',
        triggerType: 'TASK_COMPLETED',
        triggerConfig: {},
        nodes: [
          { nodeType: 'TRIGGER', subtype: 'TASK_COMPLETED', configuration: {} },
          {
            nodeType: 'ACTION',
            subtype: 'MOVE_TO_SECTION',
            configuration: { sectionId: scope.other.sections[2] },
          },
        ],
      })
      .expect(201);
    await request(server())
      .post(`${rules}/${rule.body.data.id as string}/publish`)
      .set(scope.owner.auth)
      .expect(200);

    // The completion happened at home; the other project's rule still hears it.
    const runner = new AutomationRunnerService(context.prisma, {
      toProject: async () => undefined,
      toProjectAudience: async () => undefined,
      toWorkspace: async () => undefined,
    } as never);
    const event: AutomationEvent = {
      eventId: randomUUID(),
      workspaceId: scope.workspaceId,
      projectId: scope.home.id,
      trigger: 'TASK_COMPLETED',
      entityType: 'TASK',
      entityId: scope.taskId,
      actorId: scope.owner.userId,
      correlationId: randomUUID(),
      depth: 0,
    };
    expect((await runner.handle(event)).executed).toBe(1);

    const link = await context.prisma.taskProject.findUniqueOrThrow({
      where: { taskId_projectId: { taskId: scope.taskId, projectId: scope.other.id } },
    });
    expect(link.sectionId).toBe(scope.other.sections[2]);
    // Home untouched.
    expect(
      (await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } })).sectionId,
    ).toBe(scope.home.sections[0]);
  });

  it('carries its projects to the next occurrence, and takes a linked project’s field', async () => {
    const scope = await setup();
    await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.other.id, sectionId: scope.other.sections[1] })
      .expect(201);

    // A field only the other project shows can still be set on the task.
    const field = await request(server())
      .post(url(`/workspaces/${scope.workspaceId}/projects/${scope.other.id}/custom-fields`))
      .set(scope.owner.auth)
      .send({ name: 'Lease ref', type: 'TEXT' })
      .expect(201);
    await request(server())
      .put(
        url(
          `/workspaces/${scope.workspaceId}/tasks/${scope.taskId}/custom-fields/${field.body.data.id as string}`,
        ),
      )
      .set(scope.owner.auth)
      .send({ text: 'L-204' })
      .expect(200);

    const task = url(`/workspaces/${scope.workspaceId}/tasks/${scope.taskId}`);
    await request(server())
      .patch(task)
      .set(scope.owner.auth)
      .send({
        dueDate: '2030-01-07',
        recurrence: { frequency: 'WEEKLY', interval: 1, weekdays: [1] },
      })
      .expect(200);
    await request(server()).patch(task).set(scope.owner.auth).send({ status: 'DONE' }).expect(200);

    const next = await context.prisma.task.findFirstOrThrow({
      where: { title: 'Approve the budget', completedAt: null },
      include: { projectLinks: true },
    });
    expect(next.projectId).toBe(scope.home.id);
    expect(next.projectLinks).toEqual([
      expect.objectContaining({ projectId: scope.other.id, sectionId: scope.other.sections[1] }),
    ]);
  });

  it('expands a linked task’s subtasks, and lists it in the view query in its place there', async () => {
    const scope = await setup();
    await request(server())
      .post(scope.projectsUrl)
      .set(scope.owner.auth)
      .send({ projectId: scope.other.id, sectionId: scope.other.sections[1] })
      .expect(201);
    await request(server())
      .post(scope.items(scope.home.id))
      .set(scope.owner.auth)
      .send({ type: 'TASK', title: 'Check figures', parentId: scope.taskId })
      .expect(201);

    const base = url(`/workspaces/${scope.workspaceId}/projects/${scope.other.id}`);
    const subtasks = await request(server())
      .get(`${base}/tasks/${scope.taskId}/subtasks`)
      .set(scope.owner.auth)
      .expect(200);
    expect(subtasks.body.data.map((task: { title: string }) => task.title)).toEqual([
      'Check figures',
    ]);

    const view = await request(server())
      .post(`${base}/tasks/query`)
      .set(scope.owner.auth)
      .send({})
      .expect(200);
    expect(view.body.data).toEqual([
      expect.objectContaining({ id: scope.taskId, sectionId: scope.other.sections[1] }),
    ]);
  });

  it('lists a subtask a project lists as a row there, in its place, and under its parent still', async () => {
    const scope = await setup();
    const workspace = (path: string) => url(`/workspaces/${scope.workspaceId}${path}`);
    const subtask = async (title: string) =>
      (
        await request(server())
          .post(scope.items(scope.home.id))
          .set(scope.owner.auth)
          .send({ type: 'TASK', title, parentId: scope.taskId })
          .expect(201)
      ).body.data.id as string;
    const listed = await subtask('Check figures');
    await subtask('Ask the auditor');
    const minutes = await request(server())
      .post(scope.items(scope.home.id))
      .set(scope.owner.auth)
      .send({ type: 'TASK', title: 'Sign the minutes', sectionId: scope.home.sections[1] })
      .expect(201);
    const minutesId = minutes.body.data.id as string;

    // As an Asana import leaves it: "Check figures" is listed in its parent's
    // project, just ahead of "Sign the minutes", and in another project. Its
    // own place, under its parent, is in another section.
    await context.prisma.task.update({
      where: { id: listed },
      data: { sectionId: scope.home.sections[0] },
    });
    await context.prisma.taskProject.createMany({
      data: [
        {
          taskId: listed,
          projectId: scope.home.id,
          sectionId: scope.home.sections[1],
          position: (minutes.body.data.position as number) - 1,
        },
        {
          taskId: listed,
          projectId: scope.other.id,
          sectionId: scope.other.sections[2],
          position: 1,
        },
      ],
    });
    const own = await context.prisma.task.findUniqueOrThrow({ where: { id: listed } });

    type Page = { body: { data: { items: { title: string }[] } } };
    const titles = (page: Page) => page.body.data.items.map((item) => item.title);
    const list = (projectId: string, query: Record<string, string> = {}) =>
      request(server()).get(scope.items(projectId)).query(query).set(scope.owner.auth).expect(200);

    // A row of its parent's project, in its section there. The subtask the
    // project does not list stays under its parent only.
    const home = await list(scope.home.id);
    expect(titles(home).sort()).toEqual([
      'Approve the budget',
      'Check figures',
      'Sign the minutes',
    ]);
    expect(home.body.data.items).toContainEqual(
      expect.objectContaining({
        id: listed,
        parentId: scope.taskId,
        projectId: scope.home.id,
        sectionId: scope.home.sections[1],
        homeProjectId: scope.home.id,
      }),
    );

    // Grouped by section, in its section and its place in it.
    expect(titles(await list(scope.home.id, { groupBy: 'sectionId' }))).toEqual([
      'Approve the budget',
      'Check figures',
      'Sign the minutes',
    ]);

    // Both section filters find it by its row's section, never its own.
    const filtered = (sectionId: string) =>
      list(scope.home.id, {
        filters: JSON.stringify([{ field: 'sectionId', operator: 'IN', value: [sectionId] }]),
      });
    expect(titles(await filtered(scope.home.sections[0]))).toEqual(['Approve the budget']);
    expect(titles(await filtered(scope.home.sections[1])).sort()).toEqual([
      'Check figures',
      'Sign the minutes',
    ]);
    expect(titles(await list(scope.home.id, { sectionId: scope.home.sections[0] }))).toEqual([
      'Approve the budget',
    ]);

    // In the other project as any task linked there.
    const other = await list(scope.other.id);
    expect(other.body.data.items).toEqual([
      expect.objectContaining({
        id: listed,
        sectionId: scope.other.sections[2],
        homeProjectId: scope.home.id,
      }),
    ]);

    // The view query lists it the same way.
    const view = await request(server())
      .post(workspace(`/projects/${scope.home.id}/tasks/query`))
      .set(scope.owner.auth)
      .send({})
      .expect(200);
    expect(view.body.data).toHaveLength(3);
    expect(view.body.data).toContainEqual(
      expect.objectContaining({ id: listed, sectionId: scope.home.sections[1] }),
    );

    // Still under its parent, with the subtask the project does not list.
    const subtasks = await request(server())
      .get(workspace(`/projects/${scope.home.id}/tasks/${scope.taskId}/subtasks`))
      .set(scope.owner.auth)
      .expect(200);
    expect(subtasks.body.data.map((task: { title: string }) => task.title).sort()).toEqual([
      'Ask the auditor',
      'Check figures',
    ]);

    // Its pane gives its section in the project, and only the other project
    // as another.
    const detail = await request(server())
      .get(workspace(`/tasks/${listed}`))
      .set(scope.owner.auth)
      .expect(200);
    expect(detail.body.data.section).toEqual(
      expect.objectContaining({ id: scope.home.sections[1] }),
    );
    expect(detail.body.data.otherProjects).toEqual([
      expect.objectContaining({ project: expect.objectContaining({ id: scope.other.id }) }),
    ]);

    // Dragged on the board, its row moves; its place under its parent stays.
    const row = async () =>
      (
        await context.prisma.taskProject.findUniqueOrThrow({
          where: { taskId_projectId: { taskId: listed, projectId: scope.home.id } },
        })
      ).sectionId;
    await request(server())
      .patch(`${scope.items(scope.home.id)}/${listed}/move`)
      .set(scope.owner.auth)
      .send({ targetSectionId: scope.home.sections[2] })
      .expect(200);
    expect(await row()).toBe(scope.home.sections[2]);
    expect(await context.prisma.task.findUniqueOrThrow({ where: { id: listed } })).toMatchObject({
      parentTaskId: scope.taskId,
      sectionId: own.sectionId,
      position: own.position,
    });

    // The older move route moves the row too, among that section's rows.
    await request(server())
      .patch(workspace(`/tasks/${listed}/move`))
      .set(scope.owner.auth)
      .send({ sectionId: scope.home.sections[1], afterTaskId: minutesId })
      .expect(200);
    expect(await row()).toBe(scope.home.sections[1]);
    expect(titles(await list(scope.home.id, { groupBy: 'sectionId' }))).toEqual([
      'Approve the budget',
      'Sign the minutes',
      'Check figures',
    ]);
    expect(await context.prisma.task.findUniqueOrThrow({ where: { id: listed } })).toMatchObject({
      sectionId: own.sectionId,
      position: own.position,
    });

    // Counted once in each project.
    await request(server())
      .patch(workspace(`/tasks/${listed}`))
      .set(scope.owner.auth)
      .send({ status: 'DONE' })
      .expect(200);
    const counts = async (projectId: string) =>
      (
        await request(server())
          .get(workspace(`/projects/${projectId}`))
          .set(scope.owner.auth)
          .expect(200)
      ).body.data;
    // Home: the parent, both its subtasks and "Sign the minutes".
    expect(await counts(scope.home.id)).toMatchObject({ taskCount: 4, completedTaskCount: 1 });
    expect(await counts(scope.other.id)).toMatchObject({ taskCount: 1, completedTaskCount: 1 });
  });
});
