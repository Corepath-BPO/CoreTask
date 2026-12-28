import { randomUUID } from 'node:crypto';

import { API_PREFIX, AutomationTrigger, WorkspaceRole } from '@coretask/contracts';
import { getQueueToken } from '@nestjs/bullmq';
import {
  ActivityAction,
  AsanaWriteBackKind,
  AsanaWriteBackStatus,
  ImportSource,
} from '@prisma/client';
import type { Queue } from 'bullmq';
import request from 'supertest';

import { AppConfigService } from '../../src/config/app-config.service';
import { AsanaApiError } from '../../src/integrations/asana/asana-api.client';
import type { AsanaTask } from '../../src/integrations/asana/asana.types';
import { QueueName } from '../../src/jobs/queue-names';
import { AsanaWriteBackCapture } from '../../src/modules/asana-write-back/asana-write-back.capture';
import { AsanaWriteBackLedger } from '../../src/modules/asana-write-back/asana-write-back.ledger';
import { AsanaWriteBackSender } from '../../src/modules/asana-write-back/asana-write-back.sender';
import type { AutomationEvent } from '../../src/modules/automations/automation-event.publisher';

import {
  closeTestContext,
  confirmEmail,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

/**
 * Sending CoreTask's changes back to Asana: the admin console's switch, and
 * the worker's half — picking changes out of events, and sending them —
 * against the real database, with Asana itself replaced by fakes. Nothing
 * here can reach Asana: the token is a made-up one, and the clients are stubs.
 */
describe('Asana write-back (e2e)', () => {
  let context: TestContext;
  let automation: Queue<AutomationEvent>;
  let sends: Queue;
  const saved = {
    token: process.env['ASANA_ACCESS_TOKEN'],
    workspace: process.env['ASANA_WORKSPACE_ID'],
  };

  beforeAll(async () => {
    // Assigned, not defaulted: the dev .env may hold the real token.
    process.env['ASANA_ACCESS_TOKEN'] = 'e2e-not-a-real-token';
    process.env['ASANA_WORKSPACE_ID'] = '1000';
    context = await createTestContext();
    automation = context.app.get<Queue<AutomationEvent>>(getQueueToken(QueueName.AUTOMATION));
    sends = context.app.get<Queue>(getQueueToken(QueueName.ASANA_WRITE_BACK));
  });

  beforeEach(async () => {
    await context.prisma.truncateAllTables();
    await automation.drain(true);
    await sends.drain(true);
  });

  afterAll(async () => {
    await automation.drain(true);
    await sends.drain(true);
    await closeTestContext(context);
    process.env['ASANA_ACCESS_TOKEN'] = saved.token;
    process.env['ASANA_WORKSPACE_ID'] = saved.workspace;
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
    sectionId: string;
    /** A second project that came from Asana, not chosen to send. */
    otherProjectId: string;
  }

  const registerUser = async (name: string): Promise<Actor> => {
    const response = await request(server())
      .post(url('/auth/register'))
      .send({ name, email: uniqueEmail(), password: VALID_PASSWORD })
      .expect(201);
    await confirmEmail(context, response.body.data.user.id as string);
    return {
      token: response.body.data.accessToken as string,
      userId: response.body.data.user.id as string,
    };
  };

  const as = (actor: Actor) => ({
    get: (path: string) =>
      request(server()).get(url(path)).set('Authorization', `Bearer ${actor.token}`),
    post: (path: string, body: object = {}) =>
      request(server()).post(url(path)).set('Authorization', `Bearer ${actor.token}`).send(body),
    patch: (path: string, body: object) =>
      request(server()).patch(url(path)).set('Authorization', `Bearer ${actor.token}`).send(body),
    delete: (path: string) =>
      request(server()).delete(url(path)).set('Authorization', `Bearer ${actor.token}`),
  });

  const ref = (
    workspaceId: string,
    entityType: string,
    externalId: string,
    entityId: string,
    snapshot?: object,
  ) =>
    context.prisma.externalRef.create({
      data: {
        workspaceId,
        source: ImportSource.ASANA,
        entityType,
        externalId,
        entityId,
        ...(snapshot ? { snapshot } : {}),
      },
    });

  /** A workspace as an import leaves it: projects, a section and the owner mapped to Asana. */
  const setupScope = async (): Promise<Scope> => {
    const owner = await registerUser('Owner Person');
    const workspace = await as(owner).post('/workspaces', { name: 'Imported' }).expect(201);
    const workspaceId = workspace.body.data.id as string;
    const project = await as(owner)
      .post(`/workspaces/${workspaceId}/projects`, { name: 'From Asana' })
      .expect(201);
    const other = await as(owner)
      .post(`/workspaces/${workspaceId}/projects`, { name: 'Also from Asana' })
      .expect(201);
    const projectId = project.body.data.id as string;
    const sectionId = project.body.data.sections[0].id as string;

    await ref(workspaceId, 'project', 'p-1', projectId);
    await ref(workspaceId, 'project', 'p-2', other.body.data.id as string);
    await ref(workspaceId, 'section', 's-1', sectionId);
    await ref(workspaceId, 'user', 'u-owner', owner.userId);
    await context.prisma.asanaLiveSync.create({ data: { workspaceId, enabled: true } });

    return {
      owner,
      workspaceId,
      projectId,
      sectionId,
      otherProjectId: other.body.data.id as string,
    };
  };

  const switchOn = (
    scope: Scope,
    body: object = { enabled: true, projectIds: [scope.projectId] },
  ) => as(scope.owner).patch(`/workspaces/${scope.workspaceId}/admin/asana-sync`, body);

  /** A task that came from Asana, with the copy of it the import kept. */
  const importedTask = async (scope: Scope, title = 'Imported task') => {
    const task = await as(scope.owner)
      .post(`/workspaces/${scope.workspaceId}/tasks`, { title, sectionId: scope.sectionId })
      .expect(201);
    const taskId = task.body.data.id as string;
    await ref(scope.workspaceId, 'task', 't-1', taskId, asanaCopy({ name: title }));
    await automation.drain(true);
    return taskId;
  };

  const asanaCopy = (overrides: Partial<AsanaTask> = {}): AsanaTask => ({
    gid: 't-1',
    name: 'Imported task',
    html_notes: '<body></body>',
    completed: false,
    assignee: null,
    due_on: null,
    due_at: null,
    start_on: null,
    start_at: null,
    memberships: [{ project: { gid: 'p-1' }, section: { gid: 's-1' } }],
    modified_at: '2026-11-01T10:00:00.000Z',
    ...overrides,
  });

  /** The events the API raised for a task, as the worker would take them. */
  const eventsFor = async (entityId: string, trigger?: string) => {
    const jobs = await automation.getJobs(['waiting', 'delayed', 'prioritized']);
    return jobs
      .map((job) => job.data)
      .filter((event) => event.entityId === entityId && (!trigger || event.trigger === trigger));
  };

  /** The worker's half, with Asana replaced by these fakes. */
  const worker = () => {
    const prisma = context.prisma;
    const ledger = new AsanaWriteBackLedger(prisma);
    const capture = new AsanaWriteBackCapture(prisma, ledger, sends);
    const reader = {
      get: jest.fn(async (path: string): Promise<unknown> => {
        if (path === '/users/me') return { gid: 'u-token' };
        // No tag of that name in Asana yet.
        if (path.endsWith('/typeahead')) return [];
        return asanaCopy();
      }),
    };
    const writer = {
      updateTask: jest.fn(async (gid: string, data: object) => ({
        ...asanaCopy(),
        ...data,
        gid,
        modified_at: '2026-11-03T12:00:00.000Z',
      })),
      // Asana answers with the task in the section it was made in.
      createTask: jest.fn(async ({ memberships: _placed, ...data }: { memberships?: unknown }) => ({
        ...asanaCopy(),
        ...data,
        gid: 't-new',
        modified_at: '2026-11-03T12:00:00.000Z',
      })),
      createSubtask: jest.fn(async (_parent: string, data: object) => ({
        ...asanaCopy(),
        ...data,
        gid: 't-sub',
      })),
      deleteTask: jest.fn(async () => undefined),
      addToSection: jest.fn(async () => undefined),
      addToProject: jest.fn(async () => undefined),
      addComment: jest.fn(async () => ({ gid: 'story-1', created_at: '2026-11-03T12:00:00.000Z' })),
      addTag: jest.fn(async () => undefined),
      removeTag: jest.fn(async () => undefined),
      createTag: jest.fn(async (_workspace: string, name: string) => ({ gid: 'tag-new', name })),
      uploadAttachment: jest.fn(async () => ({ gid: 'file-1', name: 'lease.pdf' })),
    };
    const config = context.app.get(AppConfigService);
    // The bucket holds a file's bytes; here it is the same five every time.
    const storage = { getObject: jest.fn(async () => Buffer.from('hello')) };
    const sender = new AsanaWriteBackSender(
      prisma,
      ledger,
      reader as never,
      writer as never,
      config,
      storage as never,
    );
    return { ledger, capture, reader, writer, sender, storage };
  };

  const changesOf = (taskId: string) =>
    context.prisma.asanaWriteBackChange.findMany({
      where: { taskId },
      orderBy: { createdAt: 'asc' },
    });

  describe('the switch', () => {
    it('is the admin console’s: super admins and the owner only', async () => {
      const scope = await setupScope();
      const member = await registerUser('Member');
      await context.prisma.workspaceMember.create({
        data: { workspaceId: scope.workspaceId, userId: member.userId, role: WorkspaceRole.ADMIN },
      });

      await as(member).get(`/workspaces/${scope.workspaceId}/admin/asana-sync`).expect(403);
      await as(member)
        .patch(`/workspaces/${scope.workspaceId}/admin/asana-sync`, { enabled: true })
        .expect(403);
      const status = await as(scope.owner)
        .get(`/workspaces/${scope.workspaceId}/admin/asana-sync`)
        .expect(200);

      expect(status.body.data).toMatchObject({
        available: true,
        fromAsana: { enabled: true },
        toAsana: { enabled: false, allProjects: false, projectIds: [] },
      });
      expect(status.body.data.projects.map((p: { name: string }) => p.name)).toEqual([
        'Also from Asana',
        'From Asana',
      ]);
    });

    it('stays off until live sync is on and a project is chosen', async () => {
      const scope = await setupScope();
      await context.prisma.asanaLiveSync.update({
        where: { workspaceId: scope.workspaceId },
        data: { enabled: false },
      });
      await switchOn(scope).expect(400);

      await context.prisma.asanaLiveSync.update({
        where: { workspaceId: scope.workspaceId },
        data: { enabled: true },
      });
      await switchOn(scope, { enabled: true }).expect(400);

      const local = await as(scope.owner)
        .post(`/workspaces/${scope.workspaceId}/projects`, { name: 'Made here' })
        .expect(201);
      await switchOn(scope, { enabled: true, projectIds: [local.body.data.id] }).expect(400);

      const on = await switchOn(scope).expect(200);
      expect(on.body.data.toAsana).toMatchObject({
        enabled: true,
        projectIds: [scope.projectId],
        enabledBy: { id: scope.owner.userId },
      });
    });

    it('is recorded in the audit log, on and off', async () => {
      const scope = await setupScope();
      await switchOn(scope).expect(200);
      await switchOn(scope, { enabled: false }).expect(200);

      const lines = await context.prisma.activityLog.findMany({
        where: {
          workspaceId: scope.workspaceId,
          action: ActivityAction.UPDATED,
          entityId: scope.workspaceId,
        },
        orderBy: { createdAt: 'asc' },
      });
      expect(lines.map((line) => line.summary)).toEqual([
        'Switched on sending changes to Asana',
        'Switched off sending changes to Asana',
      ]);
    });
  });

  describe('picking changes out', () => {
    it('records a person’s edit with the fields it changed, and keeps the rules off it', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      await switchOn(scope).expect(200);
      const { capture, ledger } = worker();

      await as(scope.owner)
        .patch(`/workspaces/${scope.workspaceId}/tasks/${taskId}`, {
          title: 'Renamed',
          dueDate: '2026-12-01',
        })
        .expect(200);
      const [updated] = await eventsFor(taskId, AutomationTrigger.TASK_UPDATED);
      expect(updated?.changedFields).toEqual(expect.arrayContaining(['title', 'dueDate']));

      await expect(capture.capture(updated!)).resolves.toBe(true);
      const [change] = await changesOf(taskId);
      expect(change).toMatchObject({
        kind: 'UPDATE_TASK',
        status: AsanaWriteBackStatus.PENDING,
        actorId: scope.owner.userId,
      });
      expect(change!.fields.sort()).toEqual(['due', 'name']);
      // Until it lands, the import keeps CoreTask's values.
      const { held } = await ledger.copyState(scope.workspaceId, taskId, new Date());
      expect([...held].sort()).toEqual(['dueAt', 'dueDate', 'title']);

      // The same event again — a retried job — is the same change.
      await capture.capture(updated!);
      expect(await changesOf(taskId)).toHaveLength(1);
    });

    it('takes a move into a section whose default is done as closing the task too', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      const shipped = await context.prisma.statusDefinition.create({
        data: {
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          name: 'Shipped',
          slug: 'shipped',
          category: 'COMPLETED',
          position: 0,
        },
      });
      const sections = `/workspaces/${scope.workspaceId}/projects/${scope.projectId}/sections`;
      const section = await as(scope.owner)
        .post(sections, { name: 'Shipped', defaultStatusId: shipped.id })
        .expect(201);
      const plain = await as(scope.owner).post(sections, { name: 'Elsewhere' }).expect(201);
      await switchOn(scope).expect(200);
      const { capture, ledger } = worker();
      const moveTo = (targetSectionId: string) =>
        as(scope.owner)
          .patch(
            `/workspaces/${scope.workspaceId}/projects/${scope.projectId}/work-items/${taskId}/move`,
            { targetSectionId },
          )
          .expect(200);
      const raised = async () => {
        const events = await eventsFor(taskId);
        await automation.drain(true);
        return events;
      };

      await moveTo(section.body.data.id);
      const events = await raised();
      expect(events.map((event) => event.trigger).sort()).toEqual(
        [
          AutomationTrigger.TASK_COMPLETED,
          AutomationTrigger.TASK_MOVED_TO_SECTION,
          AutomationTrigger.TASK_STATUS_CHANGED,
          AutomationTrigger.TASK_UPDATED,
        ].sort(),
      );

      for (const event of events) await capture.capture(event);
      const changes = await changesOf(taskId);
      expect(changes.map(({ kind, fields }) => ({ kind, fields }))).toEqual(
        expect.arrayContaining([
          { kind: AsanaWriteBackKind.MOVE_TASK, fields: ['section'] },
          { kind: AsanaWriteBackKind.UPDATE_TASK, fields: ['completed'] },
        ]),
      );
      // Until it lands, a sync leaves both halves of the status, and the time.
      const { held } = await ledger.copyState(scope.workspaceId, taskId, new Date());
      expect([...held]).toEqual(
        expect.arrayContaining(['status', 'statusDefinitionId', 'completedAt']),
      );

      // Out again, to a section with no default: a move, and nothing more.
      await moveTo(plain.body.data.id);
      expect((await raised()).map((event) => event.trigger)).toEqual([
        AutomationTrigger.TASK_MOVED_TO_SECTION,
      ]);

      // One that a move marked done before both halves were kept together: its
      // status has the same name all along, and it is finished only now.
      await context.prisma.task.update({
        where: { id: taskId },
        data: { status: 'TODO', completedAt: null },
      });
      await moveTo(section.body.data.id);
      expect((await raised()).map((event) => event.trigger)).toContain(
        AutomationTrigger.TASK_COMPLETED,
      );
    });

    it('leaves alone a project not chosen, and records nothing for a rule’s change', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      await switchOn(scope).expect(200);
      const { capture } = worker();
      const base = {
        eventId: '00000000-0000-4000-8000-000000000001',
        workspaceId: scope.workspaceId,
        trigger: AutomationTrigger.TASK_UPDATED,
        entityType: 'TASK' as const,
        entityId: taskId,
        actorId: scope.owner.userId,
        changedFields: ['title'],
        correlationId: 'c',
        depth: 0,
      };

      await expect(capture.capture({ ...base, projectId: scope.otherProjectId })).resolves.toBe(
        false,
      );
      await expect(
        capture.capture({ ...base, projectId: scope.projectId, depth: 1, causedByRuleId: 'rule' }),
      ).resolves.toBe(true);
      expect(await changesOf(taskId)).toHaveLength(0);
    });
  });

  describe('sending', () => {
    it('writes the fields that changed, and keeps Asana’s answer as the copy', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      await switchOn(scope).expect(200);
      const { capture, sender, writer } = worker();

      await as(scope.owner)
        .patch(`/workspaces/${scope.workspaceId}/tasks/${taskId}`, { title: 'Renamed' })
        .expect(200);
      const [updated] = await eventsFor(taskId, AutomationTrigger.TASK_UPDATED);
      await capture.capture(updated!);
      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });

      await expect(sender.send(taskId)).resolves.toBe(1);
      expect(writer.updateTask).toHaveBeenCalledWith(
        't-1',
        { name: 'Renamed' },
        expect.any(String),
      );
      const [change] = await changesOf(taskId);
      expect(change).toMatchObject({ status: AsanaWriteBackStatus.SENT, asanaGid: 't-1' });
      const kept = await context.prisma.externalRef.findFirstOrThrow({
        where: { workspaceId: scope.workspaceId, entityType: 'task', externalId: 't-1' },
      });
      expect(kept.snapshot).toMatchObject({
        name: 'Renamed',
        modified_at: '2026-11-03T12:00:00.000Z',
      });
      const settings = await context.prisma.asanaWriteBack.findUniqueOrThrow({
        where: { workspaceId: scope.workspaceId },
      });
      expect(settings).toMatchObject({ sentToday: 1, actorGid: 'u-token', lastError: null });
    });

    it('keeps Asana’s value when someone changed the same field there first', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      await switchOn(scope).expect(200);
      const { capture, sender, writer, reader } = worker();
      reader.get.mockImplementation(async (path: string) =>
        path === '/users/me' ? { gid: 'u-token' } : asanaCopy({ name: 'Edited in Asana' }),
      );

      await as(scope.owner)
        .patch(`/workspaces/${scope.workspaceId}/tasks/${taskId}`, { title: 'Renamed' })
        .expect(200);
      await capture.capture((await eventsFor(taskId, AutomationTrigger.TASK_UPDATED))[0]!);
      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });
      await sender.send(taskId);

      expect(writer.updateTask).not.toHaveBeenCalled();
      const [change] = await changesOf(taskId);
      expect(change).toMatchObject({
        status: AsanaWriteBackStatus.CONFLICT,
        detail: { name: { coretask: 'Renamed', asana: 'Edited in Asana' } },
      });
    });

    it('tells the import a copy read before a move was sent is out of date', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      const closed = await context.prisma.section.findFirstOrThrow({
        where: { projectId: scope.projectId, id: { not: scope.sectionId } },
      });
      await ref(scope.workspaceId, 'section', 's-2', closed.id);
      await switchOn(scope).expect(200);
      const { capture, sender, writer, ledger } = worker();

      const readBefore = new Date();
      await as(scope.owner)
        .patch(`/workspaces/${scope.workspaceId}/tasks/${taskId}/move`, {
          sectionId: closed.id,
          afterTaskId: null,
        })
        .expect(200);
      await capture.capture((await eventsFor(taskId, AutomationTrigger.TASK_MOVED_TO_SECTION))[0]!);
      const waiting = await ledger.copyState(scope.workspaceId, taskId, readBefore);
      expect(waiting.held.has('sectionId')).toBe(true);
      expect(waiting.outdated).toBe(false);

      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });
      await sender.send(taskId);
      expect(writer.addToSection).toHaveBeenCalledWith('s-2', 't-1', expect.anything());
      const [change] = await changesOf(taskId);
      expect(change).toMatchObject({ kind: 'MOVE_TASK', status: AsanaWriteBackStatus.SENT });

      // Nothing is held any more, so only its age tells the old copy apart.
      const stale = await ledger.copyState(scope.workspaceId, taskId, readBefore);
      expect([...stale.held]).toEqual([]);
      expect(stale.outdated).toBe(true);
      // One read since is Asana's word, whatever section it has the task in.
      const readAfter = new Date(change!.sentAt!.getTime() + 1);
      expect((await ledger.copyState(scope.workspaceId, taskId, readAfter)).outdated).toBe(false);
    });

    it('makes a new task in Asana, in its section, and remembers it', async () => {
      const scope = await setupScope();
      await importedTask(scope);
      await switchOn(scope).expect(200);
      const { capture, sender, writer } = worker();

      const made = await as(scope.owner)
        .post(`/workspaces/${scope.workspaceId}/tasks`, {
          title: 'Made in CoreTask',
          sectionId: scope.sectionId,
        })
        .expect(201);
      const taskId = made.body.data.id as string;
      await capture.capture((await eventsFor(taskId, AutomationTrigger.TASK_CREATED))[0]!);
      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });
      await sender.send(taskId);

      // Straight into its section, never through the project's first one.
      expect(writer.createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Made in CoreTask',
          // Asana refuses `memberships` without the workspace beside it.
          workspace: '1000',
          memberships: [{ project: 'p-1', section: 's-1' }],
          completed: false,
        }),
        expect.any(String),
      );
      expect(writer.createTask.mock.calls[0]![0]).not.toHaveProperty('projects');
      // Then after the task above it, in CoreTask's order.
      expect(writer.addToSection).toHaveBeenCalledWith('s-1', 't-new', { insert_after: 't-1' });
      expect(writer.addToProject).not.toHaveBeenCalled();
      const newRef = await context.prisma.externalRef.findFirst({
        where: { workspaceId: scope.workspaceId, entityType: 'task', externalId: 't-new' },
      });
      expect(newRef?.entityId).toBe(taskId);
      expect((await changesOf(taskId))[0]).toMatchObject({ status: AsanaWriteBackStatus.SENT });
    });

    it('puts a new task in its section by hand when Asana did not', async () => {
      const scope = await setupScope();
      await switchOn(scope).expect(200);
      const { capture, sender, writer } = worker();
      writer.createTask.mockImplementationOnce(async () => ({
        ...asanaCopy({ memberships: [] }),
        gid: 't-new',
        modified_at: '2026-11-03T12:00:00.000Z',
      }));

      const made = await as(scope.owner)
        .post(`/workspaces/${scope.workspaceId}/tasks`, {
          title: 'Made in CoreTask',
          sectionId: scope.sectionId,
        })
        .expect(201);
      const taskId = made.body.data.id as string;
      await capture.capture((await eventsFor(taskId, AutomationTrigger.TASK_CREATED))[0]!);
      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });
      await sender.send(taskId);

      expect(writer.addToProject).toHaveBeenCalledWith('t-new', 'p-1', { section: 's-1' });
      const kept = await context.prisma.externalRef.findFirstOrThrow({
        where: { workspaceId: scope.workspaceId, entityType: 'task', externalId: 't-new' },
      });
      expect(kept.snapshot).toMatchObject({
        memberships: [{ project: { gid: 'p-1' }, section: { gid: 's-1' } }],
      });
    });

    it('deletes in Asana a task archived here, and drops what else was waiting', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      await switchOn(scope).expect(200);
      const { capture, sender, writer } = worker();

      await as(scope.owner)
        .patch(`/workspaces/${scope.workspaceId}/tasks/${taskId}`, { title: 'Renamed' })
        .expect(200);
      const [updated] = await eventsFor(taskId, AutomationTrigger.TASK_UPDATED);
      await capture.capture(updated!);
      // The API records the archive itself: no rule watches one, so no event says so.
      await as(scope.owner).delete(`/workspaces/${scope.workspaceId}/tasks/${taskId}`).expect(200);
      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });

      await sender.send(taskId);
      expect(writer.deleteTask).toHaveBeenCalledWith('t-1');
      expect(writer.updateTask).not.toHaveBeenCalled();
      const changes = await changesOf(taskId);
      expect(changes.map((change) => [change.kind, change.status])).toEqual([
        [AsanaWriteBackKind.UPDATE_TASK, AsanaWriteBackStatus.SKIPPED],
        [AsanaWriteBackKind.ARCHIVE_TASK, AsanaWriteBackStatus.SENT],
      ]);
    });

    it('leaves Asana alone when the task was restored before the send, or its project does not send', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      const { sender, writer } = worker();
      const archive = () =>
        as(scope.owner).delete(`/workspaces/${scope.workspaceId}/tasks/${taskId}`).expect(200);
      const restore = () =>
        as(scope.owner)
          .post(`/workspaces/${scope.workspaceId}/tasks/${taskId}/restore`)
          .expect(200);

      // Not sending yet: nothing is recorded, so switching on later deletes nothing.
      await archive();
      expect(await changesOf(taskId)).toEqual([]);
      await restore();

      await switchOn(scope).expect(200);
      await archive();
      await restore();
      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });

      await sender.send(taskId);
      expect(writer.deleteTask).not.toHaveBeenCalled();
      expect(await changesOf(taskId)).toMatchObject([
        { kind: AsanaWriteBackKind.ARCHIVE_TASK, status: AsanaWriteBackStatus.SKIPPED },
      ]);
    });

    it('posts a comment as its author’s words, and keeps CoreTask’s copy', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      await switchOn(scope).expect(200);
      const { capture, sender, writer, ledger } = worker();

      const comment = await as(scope.owner)
        .post(`/workspaces/${scope.workspaceId}/tasks/${taskId}/comments`, { body: '<p>On it</p>' })
        .expect(201);
      const commentId = comment.body.data.id as string;
      await capture.capture((await eventsFor(commentId, AutomationTrigger.COMMENT_ADDED))[0]!);
      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });
      await sender.send(taskId);

      expect(writer.addComment).toHaveBeenCalledWith(
        't-1',
        '<body><strong>Owner Person (in CoreTask):</strong>\nOn it</body>',
      );
      const story = await context.prisma.externalRef.findFirstOrThrow({
        where: { workspaceId: scope.workspaceId, entityType: 'story', externalId: 'story-1' },
      });
      expect(story).toMatchObject({
        entityId: commentId,
        snapshot: expect.objectContaining({ origin: 'coretask' }),
      });
      ledger.forget(scope.workspaceId);
      await expect(ledger.isPostedComment(scope.workspaceId, 'story-1')).resolves.toBe(true);
    });

    it('holds changes while switched off, and says on the task when Asana refuses one', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      await switchOn(scope).expect(200);
      const { capture, sender, writer } = worker();

      await as(scope.owner)
        .patch(`/workspaces/${scope.workspaceId}/tasks/${taskId}`, { title: 'Renamed' })
        .expect(200);
      await capture.capture((await eventsFor(taskId, AutomationTrigger.TASK_UPDATED))[0]!);
      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });

      await switchOn(scope, { enabled: false }).expect(200);
      await expect(sender.send(taskId)).resolves.toBe(0);
      expect((await changesOf(taskId))[0]).toMatchObject({ status: AsanaWriteBackStatus.PENDING });

      await switchOn(scope, { enabled: true }).expect(200);
      writer.updateTask.mockRejectedValueOnce(new AsanaApiError('/tasks/t-1', 403, 'Forbidden'));
      await sender.send(taskId);

      const [change] = await changesOf(taskId);
      expect(change).toMatchObject({ status: AsanaWriteBackStatus.FAILED });
      expect(change!.reason).toContain('Forbidden');
      const line = await context.prisma.activityLog.findFirst({
        where: { entityId: taskId, summary: { startsWith: "Couldn't update Asana" } },
      });
      expect(line).not.toBeNull();

      // Tried again from the admin console, and this time Asana takes it.
      const retried = await as(scope.owner)
        .post(`/workspaces/${scope.workspaceId}/admin/asana-sync/changes/${change!.id}/retry`)
        .expect(200);
      expect(retried.body.data).toMatchObject({ status: 'PENDING', attempts: 0 });
      await sender.send(taskId);
      expect((await changesOf(taskId))[0]).toMatchObject({ status: AsanaWriteBackStatus.SENT });
    });

    it('lists what needs a look, and puts a change aside on request', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      await switchOn(scope).expect(200);
      const { capture } = worker();

      await as(scope.owner)
        .patch(`/workspaces/${scope.workspaceId}/tasks/${taskId}`, { title: 'Renamed' })
        .expect(200);
      await capture.capture((await eventsFor(taskId, AutomationTrigger.TASK_UPDATED))[0]!);

      const list = await as(scope.owner)
        .get(`/workspaces/${scope.workspaceId}/admin/asana-sync/changes`)
        .expect(200);
      expect(list.body.data).toEqual([
        expect.objectContaining({
          kind: 'UPDATE_TASK',
          status: 'PENDING',
          task: { id: taskId, title: 'Renamed' },
          actor: { id: scope.owner.userId, name: 'Owner Person' },
        }),
      ]);

      const dismissed = await as(scope.owner)
        .post(
          `/workspaces/${scope.workspaceId}/admin/asana-sync/changes/${list.body.data[0].id}/dismiss`,
        )
        .expect(200);
      expect(dismissed.body.data.status).toBe('DISMISSED');
      const status = await as(scope.owner)
        .get(`/workspaces/${scope.workspaceId}/admin/asana-sync`)
        .expect(200);
      expect(status.body.data.toAsana.counts).toEqual({
        pending: 0,
        failed: 0,
        conflict: 0,
        skipped: 0,
      });
    });
  });

  describe('tasks Asana has never had', () => {
    /** A task made here while nothing was sent: no change was recorded for it. */
    const madeBeforeSending = async (scope: Scope, body: object) => {
      const made = await as(scope.owner)
        .post(`/workspaces/${scope.workspaceId}/tasks`, { sectionId: scope.sectionId, ...body })
        .expect(201);
      await automation.drain(true);
      return made.body.data.id as string;
    };

    const renamed = async (
      scope: Scope,
      capture: AsanaWriteBackCapture,
      taskId: string,
      title: string,
    ) => {
      await as(scope.owner)
        .patch(`/workspaces/${scope.workspaceId}/tasks/${taskId}`, { title })
        .expect(200);
      await capture.capture((await eventsFor(taskId, AutomationTrigger.TASK_UPDATED))[0]!);
      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });
    };

    it('makes one in Asana the next time it changes here, as it is now', async () => {
      const scope = await setupScope();
      await importedTask(scope);
      const taskId = await madeBeforeSending(scope, { title: 'Made before sending' });
      await switchOn(scope).expect(200);
      const { capture, sender, writer } = worker();

      await renamed(scope, capture, taskId, 'Made before sending, renamed');
      await sender.send(taskId);

      expect(writer.createTask).toHaveBeenCalledTimes(1);
      expect(writer.createTask).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Made before sending, renamed',
          memberships: [{ project: 'p-1', section: 's-1' }],
        }),
        expect.any(String),
      );
      // The rename is in what was made: nothing to update after.
      expect(writer.updateTask).not.toHaveBeenCalled();
      expect((await changesOf(taskId)).map((change) => [change.kind, change.status])).toEqual([
        [AsanaWriteBackKind.UPDATE_TASK, AsanaWriteBackStatus.SENT],
        [AsanaWriteBackKind.CREATE_TASK, AsanaWriteBackStatus.SENT],
      ]);
      const newRef = await context.prisma.externalRef.findFirst({
        where: { workspaceId: scope.workspaceId, entityType: 'task', externalId: 't-new' },
      });
      expect(newRef?.entityId).toBe(taskId);
    });

    it('does not make one again whose earlier create may have reached Asana', async () => {
      const scope = await setupScope();
      const taskId = await madeBeforeSending(scope, { title: 'Sent once already' });
      await switchOn(scope).expect(200);
      await context.prisma.asanaWriteBackChange.create({
        data: {
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          taskId,
          kind: AsanaWriteBackKind.CREATE_TASK,
          eventId: randomUUID(),
          status: AsanaWriteBackStatus.FAILED,
          reason: 'Asana may or may not have it.',
        },
      });
      const { capture, sender, writer } = worker();

      await renamed(scope, capture, taskId, 'Renamed after');
      await sender.send(taskId);

      expect(writer.createTask).not.toHaveBeenCalled();
      const update = (await changesOf(taskId)).find(
        (change) => change.kind === AsanaWriteBackKind.UPDATE_TASK,
      );
      expect(update).toMatchObject({ status: AsanaWriteBackStatus.SKIPPED });
    });

    it('is found by the sweep and queued, a subtask once its parent is in Asana', async () => {
      const scope = await setupScope();
      const parentId = await madeBeforeSending(scope, { title: 'Stray parent' });
      const subtaskId = await madeBeforeSending(scope, {
        title: 'Stray subtask',
        parentTaskId: parentId,
      });
      const archivedId = await madeBeforeSending(scope, { title: 'Archived stray' });
      await as(scope.owner)
        .delete(`/workspaces/${scope.workspaceId}/tasks/${archivedId}`)
        .expect(200);
      const elsewhere = await as(scope.owner)
        .post(`/workspaces/${scope.workspaceId}/tasks`, {
          title: 'In a project not sending',
          projectId: scope.otherProjectId,
        })
        .expect(201);
      const elsewhereId = elsewhere.body.data.id as string;
      await automation.drain(true);
      await switchOn(scope).expect(200);

      const first = worker();
      expect(await first.sender.sweep()).toEqual([parentId]);
      expect(await changesOf(parentId)).toMatchObject([
        { kind: AsanaWriteBackKind.CREATE_TASK, status: AsanaWriteBackStatus.PENDING },
      ]);
      for (const taskId of [subtaskId, archivedId, elsewhereId]) {
        expect(await changesOf(taskId)).toEqual([]);
      }
      // Looked for every few minutes, not on every sweep.
      expect(await first.sender.sweep()).toEqual([parentId]);
      expect(await changesOf(parentId)).toHaveLength(1);

      await first.sender.send(parentId);
      expect(first.writer.createTask).toHaveBeenCalledTimes(1);

      // The next look finds the subtask, its parent in Asana now.
      const later = worker();
      expect(await later.sender.sweep()).toEqual([subtaskId]);
      await later.sender.send(subtaskId);
      expect(later.writer.createSubtask).toHaveBeenCalledWith(
        't-new',
        expect.objectContaining({ name: 'Stray subtask' }),
        expect.any(String),
      );
    });
  });

  describe('custom fields, tags and files', () => {
    /** Every send due now, as the sweep would find them. */
    const sendNow = async (sender: AsanaWriteBackSender, taskId: string) => {
      await context.prisma.asanaWriteBackChange.updateMany({
        data: { nextAttemptAt: new Date(0) },
      });
      return sender.send(taskId);
    };

    it('sends a select field’s value as Asana’s option, and holds it from the import', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      const field = await as(scope.owner)
        .post(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/custom-fields`, {
          name: 'Stage',
          type: 'SINGLE_SELECT',
          options: [{ label: 'Draft' }, { label: 'Signed' }],
        })
        .expect(201);
      const fieldId = field.body.data.id as string;
      const [draft, signed] = field.body.data.options as { id: string }[];
      await ref(scope.workspaceId, 'custom_field', 'cf-1', fieldId, {
        gid: 'cf-1',
        resource_subtype: 'enum',
      });
      await ref(scope.workspaceId, 'enum_option', 'opt-draft', draft!.id);
      await ref(scope.workspaceId, 'enum_option', 'opt-signed', signed!.id);
      await switchOn(scope).expect(200);
      const { capture, sender, writer, ledger } = worker();

      await request(server())
        .put(url(`/workspaces/${scope.workspaceId}/tasks/${taskId}/custom-fields/${fieldId}`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ optionIds: [signed!.id] })
        .expect(200);
      await capture.capture((await eventsFor(taskId, AutomationTrigger.CUSTOM_FIELD_CHANGED))[0]!);
      expect([...(await ledger.copyState(scope.workspaceId, taskId, new Date())).held]).toEqual([
        `custom:${fieldId}`,
      ]);

      await sendNow(sender, taskId);
      expect(writer.updateTask).toHaveBeenCalledWith(
        't-1',
        { custom_fields: { 'cf-1': 'opt-signed' } },
        expect.any(String),
      );
      expect((await changesOf(taskId))[0]).toMatchObject({ status: AsanaWriteBackStatus.SENT });
    });

    it('adds a tag made here, takes off one removed here, and leaves one Asana added', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      // The last sync saw "Old"; since then someone added "Fresh" in Asana.
      await context.prisma.externalRef.update({
        where: {
          workspaceId_source_entityType_externalId: {
            workspaceId: scope.workspaceId,
            source: ImportSource.ASANA,
            entityType: 'task',
            externalId: 't-1',
          },
        },
        data: { snapshot: asanaCopy({ tags: [{ gid: 'tag-old', name: 'Old' }] }) as object },
      });
      await switchOn(scope).expect(200);
      const { sender, writer, reader, ledger } = worker();
      reader.get.mockImplementation(async (path: string) => {
        if (path === '/users/me') return { gid: 'u-token' };
        if (path.endsWith('/typeahead')) return [];
        return asanaCopy({
          tags: [
            { gid: 'tag-old', name: 'Old' },
            { gid: 'tag-fresh', name: 'Fresh' },
          ],
        });
      });

      await as(scope.owner)
        .post(`/workspaces/${scope.workspaceId}/tasks/${taskId}/tags`, { name: 'Urgent' })
        .expect(201);
      const [change] = await changesOf(taskId);
      expect(change).toMatchObject({ kind: 'UPDATE_TASK', fields: ['tags'] });
      ledger.forget(scope.workspaceId);
      expect([...(await ledger.copyState(scope.workspaceId, taskId, new Date())).held]).toEqual([
        'tags',
      ]);

      await sendNow(sender, taskId);
      expect(writer.createTag).toHaveBeenCalledWith('1000', 'Urgent');
      expect(writer.addTag).toHaveBeenCalledWith('t-1', 'tag-new');
      expect(writer.removeTag).toHaveBeenCalledWith('t-1', 'tag-old');
      expect(writer.removeTag).not.toHaveBeenCalledWith('t-1', 'tag-fresh');
      const tagRef = await context.prisma.externalRef.findFirst({
        where: { workspaceId: scope.workspaceId, entityType: 'tag', externalId: 'tag-new' },
      });
      expect(tagRef).not.toBeNull();
      expect((await changesOf(taskId))[0]).toMatchObject({ status: AsanaWriteBackStatus.SENT });
    });

    it('uploads a file attached here, and remembers Asana’s copy', async () => {
      const scope = await setupScope();
      const taskId = await importedTask(scope);
      await switchOn(scope).expect(200);
      const { capture, sender, writer, storage } = worker();
      const file = await context.prisma.attachment.create({
        data: {
          workspaceId: scope.workspaceId,
          taskId,
          uploaderId: scope.owner.userId,
          filename: 'lease.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 5,
          objectKey: `e2e/${taskId}/lease.pdf`,
          status: 'READY',
        },
      });

      await capture.capture({
        eventId: '00000000-0000-4000-8000-0000000000f1',
        workspaceId: scope.workspaceId,
        projectId: scope.projectId,
        trigger: AutomationTrigger.ATTACHMENT_ADDED,
        entityType: 'TASK',
        entityId: taskId,
        actorId: scope.owner.userId,
        after: { attachmentId: file.id, filename: file.filename, mimeType: file.mimeType },
        correlationId: 'c',
        depth: 0,
      });
      await sendNow(sender, taskId);

      expect(storage.getObject).toHaveBeenCalledWith(file.objectKey);
      expect(writer.uploadAttachment).toHaveBeenCalledWith('t-1', {
        name: 'lease.pdf',
        mimeType: 'application/pdf',
        bytes: Buffer.from('hello'),
      });
      const copy = await context.prisma.externalRef.findFirstOrThrow({
        where: { workspaceId: scope.workspaceId, entityType: 'attachment', externalId: 'file-1' },
      });
      expect(copy).toMatchObject({
        entityId: file.id,
        snapshot: expect.objectContaining({ origin: 'coretask' }),
      });
      expect((await changesOf(taskId))[0]).toMatchObject({
        kind: 'ADD_ATTACHMENT',
        status: AsanaWriteBackStatus.SENT,
      });
    });
  });
});
