import { API_PREFIX, WorkspaceRole } from '@coretask/contracts';
import { StatusCategory } from '@prisma/client';
import request from 'supertest';

import { EmailQueue } from '../../src/jobs/email/email.queue';

import {
  closeTestContext,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

/**
 * The shared work-item layer, which is what makes List and Board one feature.
 *
 * The cases that carry weight are the ones about *sameness*: a task and a ticket
 * coming back from one query in one ordering, a section from another project
 * being refused, and a type with no model behind it being refused even though
 * the picker would never offer it. Each of those is a boundary that looks fine
 * until something crosses it.
 */
describe('Project work items (e2e)', () => {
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
    member: Actor;
    outsider: Actor;
    workspaceId: string;
    projectId: string;
    otherProjectId: string;
    sectionId: string;
    secondSectionId: string;
    otherProjectSectionId: string;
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
    const owner = await registerUser('Owner');
    const member = await registerUser('Member');
    const outsider = await registerUser('Outsider');

    const workspace = await request(server())
      .post(url('/workspaces'))
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Acme Product' })
      .expect(201);
    const workspaceId = workspace.body.data.id as string;

    await context.prisma.workspaceMember.create({
      data: { workspaceId, userId: member.userId, role: WorkspaceRole.MEMBER },
    });

    const project = await request(server())
      .post(url(`/workspaces/${workspaceId}/projects`))
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Platform Foundation' })
      .expect(201);

    // A second project in the same workspace, so "belongs to another project"
    // can be tested without the workspace guard catching it first — which would
    // pass for the wrong reason.
    const otherProject = await request(server())
      .post(url(`/workspaces/${workspaceId}/projects`))
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ name: 'Something Else' })
      .expect(201);

    const sections = project.body.data.sections as { id: string }[];

    return {
      owner,
      member,
      outsider,
      workspaceId,
      projectId: project.body.data.id as string,
      otherProjectId: otherProject.body.data.id as string,
      sectionId: sections[0]!.id,
      secondSectionId: sections[1]!.id,
      otherProjectSectionId: (otherProject.body.data.sections as { id: string }[])[0]!.id,
    };
  };

  const itemsUrl = (scope: Scope) =>
    url(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/work-items`);

  const create = (scope: Scope, body: Record<string, unknown>, actor: Actor = scope.owner) =>
    request(server())
      .post(itemsUrl(scope))
      .set('Authorization', `Bearer ${actor.token}`)
      .send(body);

  /** Makes someone a member of the scope's project, who may then be given its work. */
  const joinProject = (scope: Scope, userId: string, role: 'EDITOR' | 'VIEWER' = 'EDITOR') =>
    context.prisma.projectMember.create({
      data: { projectId: scope.projectId, userId, workspaceId: scope.workspaceId, role },
    });

  // -------------------------------------------------------------------------
  describe('creating', () => {
    it('creates a task through the shared endpoint', async () => {
      const scope = await setupScope();

      const response = await create(scope, {
        type: 'TASK',
        title: 'Ship the thing',
        sectionId: scope.sectionId,
      }).expect(201);

      expect(response.body.data.type).toBe('TASK');
      expect(response.body.data.sectionId).toBe(scope.sectionId);
      expect(response.body.data.details.kind).toBe('TASK');
    });

    it('creates a ticket, in a section, with its key', async () => {
      // The capability that did not exist: a ticket had nowhere to sit inside a
      // project, so "add a ticket to this column" was not expressible at all.
      const scope = await setupScope();

      const response = await create(scope, {
        type: 'TICKET',
        title: 'Login returns a 500',
        sectionId: scope.sectionId,
      }).expect(201);

      expect(response.body.data.type).toBe('TICKET');
      expect(response.body.data.sectionId).toBe(scope.sectionId);
      expect(response.body.data.details.key).toMatch(/^[A-Z]+-\d+$/);
    });

    it('creates a milestone and an approval as tasks of that kind', async () => {
      // Both have a model now: a task whose kind says what it is.
      const scope = await setupScope();

      for (const type of ['MILESTONE', 'APPROVAL']) {
        const response = await create(scope, { type, title: `A ${type.toLowerCase()}` }).expect(
          201,
        );
        const task = await context.prisma.task.findUniqueOrThrow({
          where: { id: response.body.data.id as string },
        });
        expect(task.kind).toBe(type);
      }
    });

    it('refuses a type that has no model behind it', async () => {
      // A label the server does not know would be written as something else
      // wearing a name that lies about what it is.
      const scope = await setupScope();
      await create(scope, { type: 'EPIC', title: 'Not a thing' }).expect(422);
    });

    it('refuses a section belonging to another project', async () => {
      // Same workspace, so the guard passes and the check that matters is the
      // one in the service. Filing an item into another project's section makes
      // it visible to that project and invisible to its own.
      const scope = await setupScope();

      await create(scope, {
        type: 'TASK',
        title: 'Misfiled',
        sectionId: scope.otherProjectSectionId,
      }).expect(400);
    });

    it('lands in the first section when none is named', async () => {
      // Somewhere visible rather than in a limbo neither view draws.
      const scope = await setupScope();

      const response = await create(scope, { type: 'TASK', title: 'From the toolbar' }).expect(201);

      expect(response.body.data.sectionId).toBe(scope.sectionId);
    });

    it('refuses a ticket as a subtask', async () => {
      const scope = await setupScope();
      const parent = await create(scope, { type: 'TASK', title: 'Parent' }).expect(201);

      await create(scope, {
        type: 'TICKET',
        title: 'Child',
        parentId: parent.body.data.id,
      }).expect(400);
    });

    it('makes a subtask of a subtask, as Asana does, in the parent’s project', async () => {
      const scope = await setupScope();
      const parent = await create(scope, { type: 'TASK', title: 'Parent' }).expect(201);
      const child = await create(scope, {
        type: 'TASK',
        title: 'Child',
        parentId: parent.body.data.id,
      }).expect(201);

      const grandchild = await create(scope, {
        type: 'TASK',
        title: 'Grandchild',
        parentId: child.body.data.id,
      }).expect(201);

      expect(grandchild.body.data).toMatchObject({
        parentId: child.body.data.id,
        projectId: scope.projectId,
      });
    });

    it('archives a task with its subtasks at every level', async () => {
      const scope = await setupScope();
      const parent = await create(scope, { type: 'TASK', title: 'Parent' }).expect(201);
      const child = await create(scope, {
        type: 'TASK',
        title: 'Child',
        parentId: parent.body.data.id,
      }).expect(201);
      const grandchild = await create(scope, {
        type: 'TASK',
        title: 'Grandchild',
        parentId: child.body.data.id,
      }).expect(201);

      await request(server())
        .post(`${itemsUrl(scope)}/bulk`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ workItemIds: [parent.body.data.id], archived: true })
        .expect(201);

      const row = await context.prisma.task.findUniqueOrThrow({
        where: { id: grandchild.body.data.id as string },
      });
      expect(row.archivedAt).not.toBeNull();
    });

    it('writes an activity entry naming the type', async () => {
      const scope = await setupScope();
      await create(scope, { type: 'TICKET', title: 'Tracked' }).expect(201);

      const entries = await context.prisma.activityLog.findMany({
        where: { workspaceId: scope.workspaceId, action: 'CREATED' },
      });

      const ticket = entries.find((entry) => entry.summary.includes('ticket'));
      expect(ticket).toBeDefined();
      expect((ticket?.metadata as { workItemType?: string })?.workItemType).toBe('TICKET');
    });
  });

  // -------------------------------------------------------------------------
  describe('listing', () => {
    it('returns tasks and tickets in one ordering', async () => {
      /*
       * The heart of it. Both kinds share a section's position space, so the
       * result has to interleave them — concatenating two lists would put every
       * ticket after every task regardless of where anybody put them.
       */
      const scope = await setupScope();

      const first = await create(scope, {
        type: 'TASK',
        title: 'First',
        sectionId: scope.sectionId,
      }).expect(201);
      const second = await create(scope, {
        type: 'TICKET',
        title: 'Second',
        sectionId: scope.sectionId,
      }).expect(201);
      const third = await create(scope, {
        type: 'TASK',
        title: 'Third',
        sectionId: scope.sectionId,
      }).expect(201);

      const response = await request(server())
        .get(itemsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      const items = response.body.data.items as { id: string; title: string; type: string }[];

      expect(items.map((item) => item.title)).toEqual(['First', 'Second', 'Third']);
      expect(items.map((item) => item.type)).toEqual(['TASK', 'TICKET', 'TASK']);
      expect(items.map((item) => item.id)).toEqual([
        first.body.data.id,
        second.body.data.id,
        third.body.data.id,
      ]);
    });

    it('narrows to one kind when asked', async () => {
      const scope = await setupScope();
      await create(scope, { type: 'TASK', title: 'A task' }).expect(201);
      await create(scope, { type: 'TICKET', title: 'A ticket' }).expect(201);

      const response = await request(server())
        .get(`${itemsUrl(scope)}?types=TICKET`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(response.body.data.items).toHaveLength(1);
      expect(response.body.data.items[0].type).toBe('TICKET');
    });

    it('leaves subtasks out of the top level', async () => {
      // Fetched when a row is expanded. A project of two hundred tasks would
      // otherwise ship every child nobody looked at.
      const scope = await setupScope();
      const parent = await create(scope, { type: 'TASK', title: 'Parent' }).expect(201);
      await create(scope, {
        type: 'TASK',
        title: 'Child',
        parentId: parent.body.data.id,
      }).expect(201);

      const response = await request(server())
        .get(itemsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(response.body.data.items).toHaveLength(1);
      expect(response.body.data.items[0].subtaskCount).toBe(1);
    });

    it('finds a ticket by its key, which is how people search for one', async () => {
      const scope = await setupScope();
      const ticket = await create(scope, { type: 'TICKET', title: 'Unrelated words' }).expect(201);
      const key = ticket.body.data.details.key as string;

      const response = await request(server())
        .get(`${itemsUrl(scope)}?search=${key}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(response.body.data.items).toHaveLength(1);
      expect(response.body.data.items[0].details.key).toBe(key);
    });

    it('reports a ticket’s custom field values as none rather than omitting them', async () => {
      // Empty means "no values", which is true. Omitting the key would make a
      // consumer handle two shapes for the same field.
      const scope = await setupScope();
      await create(scope, { type: 'TICKET', title: 'A ticket' }).expect(201);

      const response = await request(server())
        .get(itemsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(response.body.data.items[0].customFieldValues).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  /*
   * A project larger than a page. Every view draws the whole project, so a row
   * no page ever carries is a task somebody believes they lost.
   */
  describe('paging', () => {
    interface Row {
      id: string;
      title: string;
      position: number;
    }

    const seed = (scope: Scope, count: number, from = 0) =>
      context.prisma.task.createManyAndReturn({
        data: Array.from({ length: count }, (_, index) => ({
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          sectionId: scope.sectionId,
          createdById: scope.owner.userId,
          // Titles run against positions, so the two orders cannot be confused.
          title: `T${String(9_999 - from - index)}`,
          position: from + index + 1,
        })),
        select: { id: true, position: true },
      });

    const readPage = async (scope: Scope, query: Record<string, string>) => {
      const response = await request(server())
        .get(itemsUrl(scope))
        .query(query)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      return response.body.data as { items: Row[]; nextCursor: string | null };
    };

    const readAll = async (scope: Scope, query: Record<string, string>) => {
      const rows: Row[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page = await readPage(scope, { ...query, ...(cursor ? { cursor } : {}) });
        rows.push(...page.items);
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor && pages < 50);
      return { rows, pages };
    };

    it('reaches every task and ticket once, in order, across pages', async () => {
      const scope = await setupScope();
      await seed(scope, 11);
      for (const title of ['First ticket', 'Second ticket']) {
        await create(scope, { type: 'TICKET', title, sectionId: scope.sectionId }).expect(201);
      }

      const { rows, pages } = await readAll(scope, { limit: '4' });

      expect(pages).toBe(4);
      expect(rows).toHaveLength(13);
      expect(new Set(rows.map((row) => row.id)).size).toBe(13);
      const positions = rows.map((row) => row.position);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
    });

    it('ends without a cursor when the last page is exactly full', async () => {
      const scope = await setupScope();
      await seed(scope, 4);

      const { rows, pages } = await readAll(scope, { limit: '2' });

      expect(rows).toHaveLength(4);
      expect(pages).toBe(2);
    });

    it("draws the page boundary on a linked task's place here, not at home", async () => {
      const scope = await setupScope();
      await seed(scope, 5);
      // Last in its own project, first in this one.
      const linked = await context.prisma.task.create({
        data: {
          workspaceId: scope.workspaceId,
          projectId: scope.otherProjectId,
          sectionId: scope.otherProjectSectionId,
          createdById: scope.owner.userId,
          title: 'Linked in',
          position: 5_000,
          projectLinks: {
            create: { projectId: scope.projectId, sectionId: scope.sectionId, position: 0.5 },
          },
        },
      });

      const first = await readPage(scope, { limit: '2' });

      expect(first.items[0]).toMatchObject({ id: linked.id, position: 0.5 });
      const { rows } = await readAll(scope, { limit: '2' });
      expect(rows).toHaveLength(6);
      expect(new Set(rows.map((row) => row.id)).size).toBe(6);
    });

    it('sorts and groups over the whole of a project of thousands', async () => {
      const scope = await setupScope();
      await seed(scope, 2_100);

      const sorts = JSON.stringify([{ field: 'title', direction: 'ASC' }]);
      const sorted = await readAll(scope, { limit: '500', sorts });

      expect(sorted.rows).toHaveLength(2_100);
      // The lowest title is the last row by position.
      expect(sorted.rows[0]?.position).toBe(2_100);
      expect(sorted.rows.at(-1)?.position).toBe(1);

      const grouped = await readAll(scope, { limit: '500', groupBy: 'assigneeId' });
      expect(new Set(grouped.rows.map((row) => row.id)).size).toBe(2_100);
    });

    it('skips nobody when rows go, or the last one read moves, between pages', async () => {
      const scope = await setupScope();
      const seeded = await seed(scope, 9);
      const ids = seeded.sort((a, b) => a.position - b.position).map((row) => row.id);
      const unread = ids.slice(3);

      const first = await readPage(scope, { limit: '3' });
      expect(first.items.map((row) => row.id)).toEqual(ids.slice(0, 3));
      const rest = async () => {
        const seen: string[] = [];
        let cursor = first.nextCursor;
        for (let page = 0; cursor && page < 20; page += 1) {
          const next = await readPage(scope, { limit: '3', cursor });
          seen.push(...next.items.map((row) => row.id));
          cursor = next.nextCursor;
        }
        return seen;
      };

      // The last row read is dragged to the bottom, past everything unread.
      await context.prisma.task.update({ where: { id: ids[2] }, data: { position: 100 } });
      expect(await rest()).toEqual(expect.arrayContaining(unread));

      // Then it is deleted.
      await context.prisma.task.deleteMany({ where: { id: { in: [ids[2]!] } } });
      expect(await rest()).toEqual(expect.arrayContaining(unread));

      // A row added above the cursor pushes everything down one.
      await context.prisma.task.update({ where: { id: ids[0] }, data: { position: 0.1 } });
      await seed(scope, 1, -0.5);
      expect(await rest()).toEqual(expect.arrayContaining(unread));
    });

    it('refuses a cursor it did not give', async () => {
      const scope = await setupScope();

      for (const cursor of ['nonsense', '0.0198f0b0-0000-7000-8000-000000000000', '5']) {
        await request(server())
          .get(itemsUrl(scope))
          .query({ cursor })
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .expect(400);
      }
    });
  });

  describe('updating', () => {
    it('accepts back the status id it handed out for a ticket', async () => {
      /*
       * A ticket's status is an enum, not a definition row, so the read model
       * reports `OPEN` as the id. Whatever comes out has to be accepted back —
       * otherwise setting a status from the List fails on every ticket.
       */
      const scope = await setupScope();
      const ticket = await create(scope, { type: 'TICKET', title: 'A ticket' }).expect(201);

      const response = await request(server())
        .patch(`${itemsUrl(scope)}/${ticket.body.data.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ statusId: 'RESOLVED' })
        .expect(200);

      expect(response.body.data.status.id).toBe('RESOLVED');
      expect(response.body.data.details.resolvedAt).not.toBeNull();
    });

    it('clears the resolved timestamp when a ticket is reopened', async () => {
      // A ticket that went out and came back must not keep claiming it was
      // resolved on a date it plainly was not.
      const scope = await setupScope();
      const ticket = await create(scope, { type: 'TICKET', title: 'A ticket' }).expect(201);
      const itemUrl = `${itemsUrl(scope)}/${ticket.body.data.id}`;

      await request(server())
        .patch(itemUrl)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ statusId: 'RESOLVED' })
        .expect(200);

      const reopened = await request(server())
        .patch(itemUrl)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ statusId: 'IN_PROGRESS' })
        .expect(200);

      expect(reopened.body.data.details.resolvedAt).toBeNull();
    });

    it('refuses a task status on a ticket', async () => {
      // `BACKLOG` is a task status. Accepting it would store nonsense or, worse,
      // silently pick something adjacent.
      const scope = await setupScope();
      const ticket = await create(scope, { type: 'TICKET', title: 'A ticket' }).expect(201);

      await request(server())
        .patch(`${itemsUrl(scope)}/${ticket.body.data.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ statusId: 'BACKLOG' })
        .expect(400);
    });

    it('stamps the completion time when a task is marked done, and clears it when reopened', async () => {
      /*
       * The task module derived `completedAt` from the status on every edit;
       * this path did not. A task ticked off in the List carried `DONE` with no
       * completion time — and since "task completed" is raised off that column,
       * no rule ever heard about it, while the same tick on a subtask, which
       * takes the other path, fired every time.
       */
      const scope = await setupScope();
      const task = await create(scope, { type: 'TASK', title: 'A task' }).expect(201);
      const itemUrl = `${itemsUrl(scope)}/${task.body.data.id}`;

      const done = await request(server())
        .patch(itemUrl)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ statusId: 'DONE' })
        .expect(200);

      expect(done.body.data.completedAt).toEqual(expect.any(String));

      const reopened = await request(server())
        .patch(itemUrl)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ statusId: 'IN_PROGRESS' })
        .expect(200);

      expect(reopened.body.data.completedAt).toBeNull();
    });

    it('moves both statuses together when a task has one of the project’s own', async () => {
      const scope = await setupScope();
      const [open, done] = await Promise.all(
        (
          [
            ['Triage', 'NOT_STARTED'],
            ['Shipped', 'COMPLETED'],
          ] as const
        ).map(([name, category], position) =>
          context.prisma.statusDefinition.create({
            data: {
              workspaceId: scope.workspaceId,
              projectId: scope.projectId,
              name,
              slug: name.toLowerCase(),
              category,
              position,
            },
          }),
        ),
      );
      const task = await create(scope, { type: 'TASK', title: 'A task' }).expect(201);
      const setStatus = (statusId: string) =>
        request(server())
          .patch(`${itemsUrl(scope)}/${task.body.data.id}`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ statusId })
          .expect(200);

      const closed = await setStatus(done!.id);
      expect(closed.body.data).toMatchObject({
        status: { name: 'Shipped' },
        details: { rawStatus: 'DONE' },
        completedAt: expect.any(String),
      });

      // The List's own tick sends the enum, whatever the task holds.
      const reopened = await setStatus('TODO');
      expect(reopened.body.data).toMatchObject({
        status: { id: open!.id, name: 'Triage' },
        details: { rawStatus: 'TODO' },
        completedAt: null,
      });
    });

    it('stamps the completion time on a task created already done', async () => {
      const scope = await setupScope();
      const task = await create(scope, {
        type: 'TASK',
        title: 'Imported',
        statusId: 'DONE',
      }).expect(201);

      expect(task.body.data.completedAt).toEqual(expect.any(String));
    });

    /**
     * A task holds its priority twice, as a status is held: the enum, which My
     * Tasks and the dashboard read, and a definition, which is where a priority
     * the workspace named itself lives. Writing one of them left the other
     * saying something else, so a task created as High showed no priority.
     */
    describe('a priority, which a task holds twice', () => {
      /** The workspace's priorities by name, with one of its own added. */
      const definePriorities = async (scope: Scope) => {
        const prioritiesUrl = url(`/workspaces/${scope.workspaceId}/priorities`);
        // Read first: opening the list is what makes the default ones.
        await request(server())
          .get(prioritiesUrl)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .expect(200);
        await request(server())
          .post(prioritiesUrl)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ name: 'Urgent', level: 5, colorToken: 'rose' })
          .expect(201);
        const rows = await context.prisma.priorityDefinition.findMany({
          where: { workspaceId: scope.workspaceId },
        });

        return (name: string) => rows.find((row) => row.name === name)!.id;
      };

      const setPriority = (scope: Scope, taskId: string, priorityId: string) =>
        request(server())
          .patch(`${itemsUrl(scope)}/${taskId}`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ priorityId })
          .expect(200);

      it.each([
        ['Urgent', 'CRITICAL'],
        ['High', 'HIGH'],
      ])('keeps both when a task is created as %s', async (name, rawPriority) => {
        const scope = await setupScope();
        const idOf = await definePriorities(scope);

        const task = await create(scope, {
          type: 'TASK',
          title: 'A task',
          priorityId: idOf(name),
        }).expect(201);

        expect(task.body.data).toMatchObject({
          priority: { id: idOf(name), name },
          details: { rawPriority },
        });
      });

      it('moves both when a definition is chosen, and when an enum name is', async () => {
        const scope = await setupScope();
        const idOf = await definePriorities(scope);
        const task = await create(scope, { type: 'TASK', title: 'A task' }).expect(201);

        const urgent = await setPriority(scope, task.body.data.id, idOf('Urgent'));
        expect(urgent.body.data).toMatchObject({
          priority: { name: 'Urgent', colorToken: 'rose' },
          details: { rawPriority: 'CRITICAL' },
        });

        const low = await setPriority(scope, task.body.data.id, 'LOW');
        expect(low.body.data).toMatchObject({
          priority: { id: idOf('Low'), name: 'Low' },
          details: { rawPriority: 'LOW' },
        });
      });

      it('leaves a task that has no definition without one when an enum name is chosen', async () => {
        const scope = await setupScope();
        await definePriorities(scope);
        const task = await create(scope, { type: 'TASK', title: 'A task' }).expect(201);

        const high = await setPriority(scope, task.body.data.id, 'HIGH');

        expect(high.body.data).toMatchObject({
          priority: { id: 'HIGH' },
          details: { rawPriority: 'HIGH' },
        });
      });

      it('changes it for a selection as for one task', async () => {
        const scope = await setupScope();
        const idOf = await definePriorities(scope);
        const task = await create(scope, { type: 'TASK', title: 'A task' }).expect(201);

        await request(server())
          .post(`${itemsUrl(scope)}/bulk`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ workItemIds: [task.body.data.id], update: { priorityId: idOf('Urgent') } })
          .expect(201);

        const saved = await context.prisma.task.findUniqueOrThrow({
          where: { id: task.body.data.id },
        });
        expect(saved).toMatchObject({
          priority: 'CRITICAL',
          priorityDefinitionId: idOf('Urgent'),
        });
      });

      /*
       * "1 task(s) still use it. Move them first" counts the definition. While
       * a change of priority left that behind, somebody could move every task
       * and still be refused.
       */
      it.each([
        ['the work item route', 'items', { priorityId: 'LOW' }],
        ['the task route', 'tasks', { priority: 'LOW' }],
      ] as const)(
        'lets a priority go once its tasks are moved by %s',
        async (_name, route, body) => {
          const scope = await setupScope();
          const idOf = await definePriorities(scope);
          const task = await create(scope, {
            type: 'TASK',
            title: 'A task',
            priorityId: idOf('Urgent'),
          }).expect(201);
          const remove = () =>
            request(server())
              .delete(url(`/workspaces/${scope.workspaceId}/priorities/${idOf('Urgent')}`))
              .set('Authorization', `Bearer ${scope.owner.token}`);

          await remove().expect(400);

          const taskUrl =
            route === 'items'
              ? `${itemsUrl(scope)}/${task.body.data.id}`
              : url(`/workspaces/${scope.workspaceId}/tasks/${task.body.data.id}`);
          await request(server())
            .patch(taskUrl)
            .set('Authorization', `Bearer ${scope.owner.token}`)
            .send(body)
            .expect(200);

          await remove().expect(200);
        },
      );

      /*
       * Deleting a priority only deleted tasks hold archives it, so a task
       * restored later holds one no list offers.
       */
      it('keeps an archived one on a restored task until another is chosen', async () => {
        const scope = await setupScope();
        const idOf = await definePriorities(scope);
        const authorization = `Bearer ${scope.owner.token}`;
        const task = await create(scope, {
          type: 'TASK',
          title: 'A task',
          priorityId: idOf('Urgent'),
        }).expect(201);
        const taskUrl = url(`/workspaces/${scope.workspaceId}/tasks/${task.body.data.id}`);
        const sendEnum = async (priority: string) => {
          await request(server())
            .patch(taskUrl)
            .set('Authorization', authorization)
            .send({ priority })
            .expect(200);
          return context.prisma.task.findUniqueOrThrow({ where: { id: task.body.data.id } });
        };

        await request(server()).delete(taskUrl).set('Authorization', authorization).expect(200);
        const removed = await request(server())
          .delete(url(`/workspaces/${scope.workspaceId}/priorities/${idOf('Urgent')}`))
          .set('Authorization', authorization)
          .expect(200);
        expect(removed.body.data).toEqual({ deleted: false, archived: true });
        await request(server())
          .post(`${taskUrl}/restore`)
          .set('Authorization', authorization)
          .expect(200);

        // What Urgent already stands for, as a client sending back what it read.
        expect(await sendEnum('CRITICAL')).toMatchObject({
          priority: 'CRITICAL',
          priorityDefinitionId: idOf('Urgent'),
        });
        expect(await sendEnum('LOW')).toMatchObject({
          priority: 'LOW',
          priorityDefinitionId: idOf('Low'),
        });
        // And not back to the archived one, which is no longer a choice.
        expect(await sendEnum('CRITICAL')).toMatchObject({
          priority: 'CRITICAL',
          priorityDefinitionId: idOf('Critical'),
        });
      });
    });

    it('refuses an assignee who is not a member of the workspace', async () => {
      const scope = await setupScope();
      const task = await create(scope, { type: 'TASK', title: 'A task' }).expect(201);

      await request(server())
        .patch(`${itemsUrl(scope)}/${task.body.data.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ assigneeIds: [scope.outsider.userId] })
        .expect(400);
    });
  });

  // -------------------------------------------------------------------------
  describe('moving', () => {
    it('moves a ticket between sections, which a board drag does', async () => {
      const scope = await setupScope();
      const ticket = await create(scope, {
        type: 'TICKET',
        title: 'Drag me',
        sectionId: scope.sectionId,
      }).expect(201);

      const response = await request(server())
        .patch(`${itemsUrl(scope)}/${ticket.body.data.id}/move`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ targetSectionId: scope.secondSectionId })
        .expect(200);

      expect(response.body.data.sectionId).toBe(scope.secondSectionId);
    });

    it('places a moved item among both kinds already there', async () => {
      // The sibling list has to contain tasks *and* tickets, or the newcomer
      // lands on a position another item already holds and the column order
      // becomes a coin toss.
      const scope = await setupScope();

      const anchor = await create(scope, {
        type: 'TICKET',
        title: 'Anchor',
        sectionId: scope.secondSectionId,
      }).expect(201);
      await create(scope, {
        type: 'TASK',
        title: 'Behind the anchor',
        sectionId: scope.secondSectionId,
      }).expect(201);

      const mover = await create(scope, {
        type: 'TASK',
        title: 'Mover',
        sectionId: scope.sectionId,
      }).expect(201);

      await request(server())
        .patch(`${itemsUrl(scope)}/${mover.body.data.id}/move`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ targetSectionId: scope.secondSectionId, afterId: anchor.body.data.id })
        .expect(200);

      const response = await request(server())
        .get(`${itemsUrl(scope)}?sectionId=${scope.secondSectionId}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect((response.body.data.items as { title: string }[]).map((item) => item.title)).toEqual([
        'Anchor',
        'Mover',
        'Behind the anchor',
      ]);
    });

    describe('into a section with a default status', () => {
      /** Two sections with a default, one done and one open, and a task in neither. */
      const setupDefaults = async () => {
        const scope = await setupScope();
        const sectionFor = async (name: string, category: StatusCategory, position: number) => {
          const status = await context.prisma.statusDefinition.create({
            data: {
              workspaceId: scope.workspaceId,
              projectId: scope.projectId,
              name,
              slug: name.toLowerCase(),
              category,
              position,
            },
          });
          const section = await request(server())
            .post(url(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/sections`))
            .set('Authorization', `Bearer ${scope.owner.token}`)
            .send({ name, defaultStatusId: status.id })
            .expect(201);
          return { statusId: status.id, sectionId: section.body.data.id as string };
        };
        const open = await sectionFor('Triage', StatusCategory.NOT_STARTED, 0);
        const done = await sectionFor('Shipped', StatusCategory.COMPLETED, 1);
        const task = await create(scope, {
          type: 'TASK',
          title: 'A task',
          sectionId: scope.sectionId,
        }).expect(201);
        const itemUrl = `${itemsUrl(scope)}/${task.body.data.id}`;
        const move = (body: Record<string, unknown>) =>
          request(server())
            .patch(`${itemUrl}/move`)
            .set('Authorization', `Bearer ${scope.owner.token}`)
            .send(body)
            .expect(200);

        return { scope, open, done, itemUrl, move };
      };

      const completedIn = async (scope: Scope) => {
        const project = await request(server())
          .get(url(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}`))
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .expect(200);
        return project.body.data.completedTaskCount as number;
      };

      it('finishes the task in one that is done, and reopens it in one that is open', async () => {
        const { scope, open, done, move } = await setupDefaults();

        const finished = await move({ targetSectionId: done.sectionId });
        expect(finished.body.data).toMatchObject({
          status: { id: done.statusId },
          details: { rawStatus: 'DONE' },
          completedAt: expect.any(String),
        });
        expect(await completedIn(scope)).toBe(1);

        // A section with no default says nothing about the task's status.
        const elsewhere = await move({ targetSectionId: scope.secondSectionId });
        expect(elsewhere.body.data.completedAt).toBe(finished.body.data.completedAt);

        const reopened = await move({ targetSectionId: open.sectionId });
        expect(reopened.body.data).toMatchObject({
          status: { id: open.statusId },
          details: { rawStatus: 'TODO' },
          completedAt: null,
        });
        expect(await completedIn(scope)).toBe(0);
      });

      it('leaves a task finished there alone when it is only put in another place', async () => {
        const { scope, open, itemUrl, move } = await setupDefaults();
        const neighbour = await create(scope, {
          type: 'TASK',
          title: 'Its neighbour',
          sectionId: open.sectionId,
        }).expect(201);
        await move({ targetSectionId: open.sectionId });
        const finished = await request(server())
          .patch(itemUrl)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ statusId: 'DONE' })
          .expect(200);

        const reordered = await move({
          targetSectionId: open.sectionId,
          beforeId: neighbour.body.data.id,
        });

        expect(reordered.body.data).toMatchObject({
          status: { id: finished.body.data.status.id },
          details: { rawStatus: 'DONE' },
          completedAt: finished.body.data.completedAt,
        });
      });
    });

    it('refuses a move into another project’s section', async () => {
      const scope = await setupScope();
      const task = await create(scope, { type: 'TASK', title: 'A task' }).expect(201);

      await request(server())
        .patch(`${itemsUrl(scope)}/${task.body.data.id}/move`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ targetSectionId: scope.otherProjectSectionId })
        .expect(400);
    });
  });

  // -------------------------------------------------------------------------
  describe('bulk', () => {
    const bulk = (scope: Scope, body: Record<string, unknown>, actor: Actor = scope.owner) =>
      request(server())
        .post(`${itemsUrl(scope)}/bulk`)
        .set('Authorization', `Bearer ${actor.token}`)
        .send(body);

    const list = (scope: Scope, query = '') =>
      request(server())
        .get(`${itemsUrl(scope)}${query}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

    const createMany = async (scope: Scope, titles: string[], type = 'TASK') => {
      const ids: string[] = [];
      for (const title of titles) {
        const response = await create(scope, { type, title, sectionId: scope.sectionId }).expect(
          201,
        );
        ids.push(response.body.data.id as string);
      }
      return ids;
    };

    it('applies one field change to every row, with an activity entry each', async () => {
      const scope = await setupScope();
      const ids = await createMany(scope, ['One', 'Two', 'Three']);

      const response = await bulk(scope, {
        workItemIds: ids,
        update: { statusId: 'IN_PROGRESS' },
      }).expect(201);

      expect(response.body.data.items.map((item: { id: string }) => item.id)).toEqual(ids);
      for (const item of response.body.data.items) {
        expect(item.status.id).toBe('IN_PROGRESS');
      }

      // Twenty ordinary edits, not one unfamiliar event: each row has its own
      // story, exactly as it would after a single PATCH — and a status change
      // reads as one.
      const activity = await context.prisma.activityLog.findMany({
        where: { workspaceId: scope.workspaceId, action: 'STATUS_CHANGED', entityId: { in: ids } },
      });
      expect(activity).toHaveLength(3);
    });

    const createSelectField = async (scope: Scope, projectId = scope.projectId) => {
      const response = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects/${projectId}/custom-fields`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'Severity',
          type: 'SINGLE_SELECT',
          options: [{ label: 'Low' }, { label: 'High' }],
        })
        .expect(201);
      const options = response.body.data.options as { id: string; label: string }[];
      return { id: response.body.data.id as string, high: options[1]!.id };
    };

    const valueRows = (scope: Scope, fieldId: string) =>
      context.prisma.taskCustomFieldValue.findMany({
        where: { customFieldId: fieldId, task: { workspaceId: scope.workspaceId } },
      });

    it('sets a field value on every task, skipping tickets, with a story each', async () => {
      const scope = await setupScope();
      const field = await createSelectField(scope);
      const tasks = await createMany(scope, ['One', 'Two']);
      const [ticket] = await createMany(scope, ['A ticket'], 'TICKET');

      const response = await bulk(scope, {
        workItemIds: [...tasks, ticket],
        update: { customFieldValues: { [field.id]: { optionIds: [field.high] } } },
      }).expect(201);

      const items = response.body.data.items as {
        id: string;
        customFieldValues: { fieldId: string; optionIds: string[] }[];
      }[];
      for (const id of tasks) {
        expect(items.find((item) => item.id === id)?.customFieldValues).toEqual([
          expect.objectContaining({ fieldId: field.id, optionIds: [field.high] }),
        ]);
      }
      expect(items.find((item) => item.id === ticket)?.customFieldValues).toEqual([]);

      const stories = await context.prisma.activityLog.findMany({
        where: { workspaceId: scope.workspaceId, action: 'FIELD_CHANGED' },
      });
      expect(stories.map((story) => story.entityId).sort()).toEqual([...tasks].sort());
      expect(stories[0]?.metadata).toMatchObject({ source: 'BULK', after: { label: 'High' } });
    });

    it('combines a field value with a row change in one request', async () => {
      const scope = await setupScope();
      const field = await createSelectField(scope);
      const tasks = await createMany(scope, ['One']);

      const response = await bulk(scope, {
        workItemIds: tasks,
        update: {
          statusId: 'IN_PROGRESS',
          customFieldValues: { [field.id]: { optionIds: [field.high] } },
        },
      }).expect(201);

      expect(response.body.data.items[0]).toMatchObject({
        status: { id: 'IN_PROGRESS' },
        customFieldValues: [expect.objectContaining({ fieldId: field.id })],
      });
    });

    it('refuses a field the project does not have before writing anything', async () => {
      const scope = await setupScope();
      const elsewhere = await createSelectField(scope, scope.otherProjectId);
      const tasks = await createMany(scope, ['One', 'Two']);

      await bulk(scope, {
        workItemIds: tasks,
        update: { customFieldValues: { [elsewhere.id]: { optionIds: [elsewhere.high] } } },
      }).expect(404);

      expect(await valueRows(scope, elsewhere.id)).toHaveLength(0);
    });

    it('refuses a value that does not fit the field before writing anything', async () => {
      const scope = await setupScope();
      const field = await createSelectField(scope);
      const tasks = await createMany(scope, ['One', 'Two']);

      await bulk(scope, {
        workItemIds: tasks,
        update: { customFieldValues: { [field.id]: { optionIds: [crypto.randomUUID()] } } },
      }).expect(400);

      expect(await valueRows(scope, field.id)).toHaveLength(0);
    });

    it('refuses a formula, which nobody sets', async () => {
      const scope = await setupScope();
      const formula = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/custom-fields`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Fixed', type: 'FORMULA', settings: { expression: '1' } })
        .expect(201);
      const tasks = await createMany(scope, ['One']);

      await bulk(scope, {
        workItemIds: tasks,
        update: { customFieldValues: { [formula.body.data.id]: { number: 2 } } },
      }).expect(422);
    });

    it('moves a task and a ticket together, keeping the order they were named in', async () => {
      const scope = await setupScope();
      const [task] = await createMany(scope, ['A task']);
      const [ticket] = await createMany(scope, ['A ticket'], 'TICKET');

      await bulk(scope, {
        workItemIds: [task, ticket],
        sectionId: scope.secondSectionId,
      }).expect(201);

      const moved = await list(scope, `?sectionId=${scope.secondSectionId}`);
      expect(moved.body.data.items.map((item: { id: string }) => item.id)).toEqual([task, ticket]);
    });

    it('changes nothing when one id belongs to another project', async () => {
      const scope = await setupScope();
      const ids = await createMany(scope, ['Mine']);
      const stranger = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects/${scope.otherProjectId}/work-items`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ type: 'TASK', title: 'Not mine' })
        .expect(201);

      await bulk(scope, {
        workItemIds: [...ids, stranger.body.data.id],
        update: { statusId: 'DONE' },
      }).expect(404);

      const untouched = await list(scope);
      expect(untouched.body.data.items[0].status.id).not.toBe('DONE');
    });

    it('refuses a task status on a selection that holds a ticket, before writing anything', async () => {
      const scope = await setupScope();
      const [task] = await createMany(scope, ['A task']);
      const [ticket] = await createMany(scope, ['A ticket'], 'TICKET');

      await bulk(scope, {
        workItemIds: [task, ticket],
        update: { statusId: 'BACKLOG' },
      }).expect(400);

      const untouched = await list(scope);
      const statuses = untouched.body.data.items.map(
        (item: { status: { id: string } }) => item.status.id,
      );
      expect(statuses).not.toContain('BACKLOG');
    });

    it('archives for an editor of the project, and the rows leave the list', async () => {
      const scope = await setupScope();
      await joinProject(scope, scope.member.userId);
      // Made by the owner: an editor may delete work that is not their own.
      const ids = await createMany(scope, ['Old', 'Older']);

      await bulk(scope, { workItemIds: ids, archived: true }, scope.member).expect(201);

      const remaining = await list(scope);
      expect(remaining.body.data.items).toHaveLength(0);
    });

    it('refuses archiving from a viewer of the project', async () => {
      const scope = await setupScope();
      await joinProject(scope, scope.member.userId, 'VIEWER');
      const ids = await createMany(scope, ['Keep']);

      await bulk(scope, { workItemIds: ids, archived: true }, scope.member).expect(403);

      const remaining = await list(scope);
      expect(remaining.body.data.items).toHaveLength(1);
    });

    it('refuses to archive a ticket from here', async () => {
      const scope = await setupScope();
      const [ticket] = await createMany(scope, ['A ticket'], 'TICKET');

      await bulk(scope, { workItemIds: [ticket], archived: true }).expect(400);
    });

    it('caps a request at a hundred rows', async () => {
      const scope = await setupScope();
      const ids = Array.from({ length: 101 }, () => crypto.randomUUID());

      await bulk(scope, { workItemIds: ids, update: { statusId: 'DONE' } }).expect(422);
    });

    it('refuses a request that asks for nothing', async () => {
      const scope = await setupScope();
      const ids = await createMany(scope, ['Idle']);

      await bulk(scope, { workItemIds: ids }).expect(422);
    });

    it('refuses somebody who is not in the workspace', async () => {
      const scope = await setupScope();
      const ids = await createMany(scope, ['Private']);

      await bulk(scope, { workItemIds: ids, update: { statusId: 'DONE' } }, scope.outsider).expect(
        403,
      );
    });
  });

  // -------------------------------------------------------------------------
  describe('replacing an assignee', () => {
    const replace = (scope: Scope, body: Record<string, unknown>, actor: Actor = scope.owner) =>
      request(server())
        .post(`${itemsUrl(scope)}/replace-assignee`)
        .set('Authorization', `Bearer ${actor.token}`)
        .send(body);

    const assigned = async (scope: Scope, title: string, assigneeId: string, type = 'TASK') => {
      const response = await create(scope, {
        type,
        title,
        sectionId: scope.sectionId,
        assigneeIds: [assigneeId],
      }).expect(201);
      return response.body.data.id as string;
    };

    const assigneeOf = async (id: string) =>
      (
        (await context.prisma.task.findUnique({ where: { id } })) ??
        (await context.prisma.ticket.findUnique({ where: { id } }))
      )?.assigneeId;

    it('hands a person’s open rows to someone else, with a story each', async () => {
      const scope = await setupScope();
      await joinProject(scope, scope.member.userId);
      const task = await assigned(scope, 'Fix the boiler', scope.member.userId);
      const ticket = await assigned(scope, 'Printer down', scope.member.userId, 'TICKET');
      const done = await assigned(scope, 'Old work', scope.member.userId);
      await context.prisma.task.update({ where: { id: done }, data: { completedAt: new Date() } });
      const others = await assigned(scope, 'Not theirs', scope.owner.userId);
      const body = { fromUserId: scope.member.userId, toUserId: scope.owner.userId };

      const counted = await replace(scope, { ...body, dryRun: true }).expect(201);
      expect(counted.body.data).toEqual({ replaced: 0, remaining: 2 });
      expect(await assigneeOf(task)).toBe(scope.member.userId);

      const response = await replace(scope, body).expect(201);

      expect(response.body.data).toEqual({ replaced: 2, remaining: 0 });
      expect(await assigneeOf(task)).toBe(scope.owner.userId);
      expect(await assigneeOf(ticket)).toBe(scope.owner.userId);
      // A finished row keeps whoever did it.
      expect(await assigneeOf(done)).toBe(scope.member.userId);
      expect(await assigneeOf(others)).toBe(scope.owner.userId);
      // Each row's own story, as a single reassignment would write.
      const stories = await context.prisma.activityLog.findMany({
        where: {
          workspaceId: scope.workspaceId,
          action: 'ASSIGNED',
          summary: 'Assigned to Owner',
        },
      });
      expect(stories.map((story) => story.entityId).sort()).toEqual([task, ticket].sort());
    });

    it('takes completed rows too when asked, and can leave them with nobody', async () => {
      const scope = await setupScope();
      await joinProject(scope, scope.member.userId);
      const done = await assigned(scope, 'Old work', scope.member.userId);
      await context.prisma.task.update({ where: { id: done }, data: { completedAt: new Date() } });

      const response = await replace(scope, {
        fromUserId: scope.member.userId,
        toUserId: null,
        includeCompleted: true,
      }).expect(201);

      expect(response.body.data).toEqual({ replaced: 1, remaining: 0 });
      expect(await assigneeOf(done)).toBeNull();
    });

    it('hands over a hundred rows a request and says how many are left', async () => {
      const scope = await setupScope();
      await context.prisma.task.createMany({
        data: Array.from({ length: 101 }, (_, index) => ({
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          sectionId: scope.sectionId,
          title: `Task ${index}`,
          position: index,
          createdById: scope.owner.userId,
          assigneeId: scope.member.userId,
        })),
      });
      const body = { fromUserId: scope.member.userId, toUserId: scope.owner.userId };

      expect((await replace(scope, body).expect(201)).body.data).toEqual({
        replaced: 100,
        remaining: 1,
      });
      expect((await replace(scope, body).expect(201)).body.data).toEqual({
        replaced: 1,
        remaining: 0,
      });
    }, 60_000);

    it('refuses the same person on both sides, and someone outside the workspace', async () => {
      const scope = await setupScope();
      await joinProject(scope, scope.member.userId);
      await assigned(scope, 'Fix the boiler', scope.member.userId);

      await replace(scope, {
        fromUserId: scope.member.userId,
        toUserId: scope.member.userId,
      }).expect(422);
      await replace(scope, {
        fromUserId: scope.member.userId,
        toUserId: scope.outsider.userId,
      }).expect(400);
      await replace(
        scope,
        { fromUserId: scope.member.userId, toUserId: scope.owner.userId },
        scope.outsider,
      ).expect(403);
    });

    it('hands nothing to someone in the workspace but not in the project', async () => {
      const scope = await setupScope();
      const task = await assigned(scope, 'Fix the boiler', scope.owner.userId);

      const refused = await replace(scope, {
        fromUserId: scope.owner.userId,
        toUserId: scope.member.userId,
      }).expect(400);

      expect(refused.body.error.message).toBe(
        'Only members of this project can be assigned its work.',
      );
      expect(await assigneeOf(task)).toBe(scope.owner.userId);
    });
  });

  // -------------------------------------------------------------------------
  describe('assignment notices', () => {
    const assignedNotices = (userId: string) =>
      context.prisma.notification.findMany({
        where: { userId, type: { in: ['TASK_ASSIGNED', 'TICKET_ASSIGNED'] } },
        orderBy: { createdAt: 'asc' },
      });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('names who gave the task, in the inbox and the e-mail subject', async () => {
      const scope = await setupScope();
      await joinProject(scope, scope.member.userId);
      const enqueue = jest
        .spyOn(context.app.get(EmailQueue), 'enqueueMessage')
        .mockResolvedValue(undefined);

      await create(scope, {
        type: 'TASK',
        title: 'Fix the boiler',
        sectionId: scope.sectionId,
        assigneeIds: [scope.member.userId],
      }).expect(201);

      expect(await assignedNotices(scope.member.userId)).toEqual([
        expect.objectContaining({ title: 'Owner assigned you a task', body: 'Fix the boiler' }),
      ]);
      expect(enqueue.mock.calls.map(([message]) => message.subject)).toEqual([
        'Owner assigned you a task: Fix the boiler',
      ]);
    });

    it('tells you when you assign yourself', async () => {
      const scope = await setupScope();

      await create(scope, {
        type: 'TASK',
        title: 'Mine',
        sectionId: scope.sectionId,
        assigneeIds: [scope.owner.userId],
      }).expect(201);
      await create(scope, {
        type: 'TICKET',
        title: 'My ticket',
        assigneeIds: [scope.owner.userId],
      }).expect(201);

      const notices = await assignedNotices(scope.owner.userId);
      expect(notices.map((notice) => notice.title)).toEqual([
        'You assigned yourself a task',
        expect.stringMatching(/^You assigned yourself [A-Z]+-\d+$/),
      ]);
    });

    it('tells a new assignee once, and not again for an unrelated edit', async () => {
      const scope = await setupScope();
      await joinProject(scope, scope.member.userId);
      const task = await create(scope, {
        type: 'TASK',
        title: 'Paint the hallway',
        sectionId: scope.sectionId,
      }).expect(201);
      const patch = (body: Record<string, unknown>) =>
        request(server())
          .patch(`${itemsUrl(scope)}/${task.body.data.id}`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send(body)
          .expect(200);

      await patch({ assigneeIds: [scope.member.userId] });
      await patch({ title: 'Paint the hallway blue' });

      expect(await assignedNotices(scope.member.userId)).toEqual([
        expect.objectContaining({ title: 'Owner assigned you a task', body: 'Paint the hallway' }),
      ]);
    });

    it('tells each person once for a bulk assignment', async () => {
      const scope = await setupScope();
      await joinProject(scope, scope.member.userId);
      const ids: string[] = [];
      for (const title of ['One', 'Two', 'Three', 'Four']) {
        const response = await create(scope, {
          type: 'TASK',
          title,
          sectionId: scope.sectionId,
        }).expect(201);
        ids.push(response.body.data.id as string);
      }

      await request(server())
        .post(`${itemsUrl(scope)}/bulk`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ workItemIds: ids, update: { assigneeIds: [scope.member.userId] } })
        .expect(201);

      expect(await assignedNotices(scope.member.userId)).toEqual([
        expect.objectContaining({
          title: 'Owner assigned you 4 tasks',
          body: 'One, Two, Three and 1 more',
        }),
      ]);
    });
  });

  // -------------------------------------------------------------------------
  describe('the assignee limit', () => {
    const update = (scope: Scope, id: string, body: Record<string, unknown>) =>
      request(server())
        .patch(`${itemsUrl(scope)}/${id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send(body);

    it('gives work only to the project’s members, as the picker offers', async () => {
      const scope = await setupScope();

      // In the workspace, not in the project.
      await create(scope, {
        type: 'TASK',
        title: 'Fix the boiler',
        assigneeIds: [scope.member.userId],
      }).expect(400);

      await joinProject(scope, scope.member.userId);
      const created = await create(scope, {
        type: 'TASK',
        title: 'Fix the boiler',
        assigneeIds: [scope.member.userId],
      }).expect(201);
      expect(created.body.data.assignees[0].id).toBe(scope.member.userId);
    });

    it('refuses a new assignee from outside, but keeps one given before the limit', async () => {
      const scope = await setupScope();
      const task = await create(scope, { type: 'TASK', title: 'Fix the boiler' }).expect(201);
      const id = task.body.data.id as string;

      await update(scope, id, { assigneeIds: [scope.member.userId] }).expect(400);

      // Assigned before the limit, or brought across from Asana: an edit of
      // anything else leaves them be.
      await context.prisma.task.update({
        where: { id },
        data: { assigneeId: scope.member.userId },
      });
      const renamed = await update(scope, id, { title: 'Fix the boiler today' }).expect(200);
      expect(renamed.body.data.assignees[0].id).toBe(scope.member.userId);
      await update(scope, id, { assigneeIds: [scope.member.userId] }).expect(200);
    });
  });

  // -------------------------------------------------------------------------
  describe('authorization', () => {
    it('refuses somebody who is not in the workspace', async () => {
      const scope = await setupScope();

      await request(server())
        .get(itemsUrl(scope))
        .set('Authorization', `Bearer ${scope.outsider.token}`)
        .expect(403);
    });

    it('refuses creation from outside the workspace', async () => {
      const scope = await setupScope();

      await create(scope, { type: 'TASK', title: 'Not yours' }, scope.outsider).expect(403);
    });

    it('lets an ordinary member create, because that is the work', async () => {
      const scope = await setupScope();

      await create(scope, { type: 'TASK', title: 'Mine' }, scope.member).expect(201);
    });

    it('answers 404 for an item in another project rather than confirming it exists', async () => {
      const scope = await setupScope();
      const task = await create(scope, { type: 'TASK', title: 'A task' }).expect(201);

      await request(server())
        .get(
          url(
            `/workspaces/${scope.workspaceId}/projects/${scope.otherProjectId}/work-items/${task.body.data.id}`,
          ),
        )
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(404);
    });
  });
  // -------------------------------------------------------------------------
  describe('counts on the row', () => {
    it('carries comment and attachment counts for a task and a ticket alike', async () => {
      const scope = await setupScope();
      const task = await create(scope, { type: 'TASK', title: 'Talked about' }).expect(201);
      const ticket = await create(scope, { type: 'TICKET', title: 'Filed' }).expect(201);

      await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/tasks/${task.body.data.id}/comments`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ body: 'one' })
        .expect(201);
      await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/tickets/${ticket.body.data.id}/comments`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ body: 'two' })
        .expect(201);
      await context.prisma.attachment.create({
        data: {
          workspaceId: scope.workspaceId,
          uploaderId: scope.owner.userId,
          ticketId: ticket.body.data.id,
          filename: 'log.txt',
          mimeType: 'text/plain',
          sizeBytes: 10,
          objectKey: `workspaces/${scope.workspaceId}/${ticket.body.data.id}.txt`,
          status: 'READY',
        },
      });

      const response = await request(server())
        .get(itemsUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      const byId = Object.fromEntries(
        response.body.data.items.map((item: { id: string }) => [item.id, item]),
      );
      expect(byId[task.body.data.id]).toMatchObject({ commentCount: 1, attachmentCount: 0 });
      expect(byId[ticket.body.data.id]).toMatchObject({ commentCount: 1, attachmentCount: 1 });
    });
  });
});
