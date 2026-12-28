import { randomUUID } from 'node:crypto';

import {
  AI_CHECK_FIELD,
  dayNextWeek,
  API_PREFIX,
  MAX_AUTOMATION_DEPTH,
  WorkspaceRole,
} from '@coretask/contracts';
import type { Prisma } from '@prisma/client';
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
 * Rule authoring through the API, and the engine driven directly.
 *
 * The runner is called in-process rather than through the queue: the worker is
 * a separate process that the e2e app does not start, and a test that depends
 * on BullMQ delivery would be measuring Redis rather than the engine. The
 * queue path itself is exercised against the running stack.
 */
describe('Automations (e2e)', () => {
  let context: TestContext;
  let runner: AutomationRunnerService;

  beforeAll(async () => {
    context = await createTestContext();
    // A relay that goes nowhere: these tests assert what the engine writes,
    // and the broadcast to open tabs is fire-and-forget by design.
    runner = new AutomationRunnerService(context.prisma, {
      toProject: async () => undefined,
      toProjectAudience: async () => undefined,
      toWorkspace: async () => undefined,
    } as never);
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
    workspaceId: string;
    projectId: string;
    sectionId: string;
    otherSectionId: string;
    taskId: string;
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

    const sections = project.body.data.sections as { id: string }[];

    const task = await request(server())
      .post(url(`/workspaces/${workspaceId}/tasks`))
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ title: 'A task', sectionId: sections[0]?.id })
      .expect(201);

    return {
      owner,
      member,
      workspaceId,
      projectId: project.body.data.id as string,
      sectionId: sections[0]?.id ?? '',
      otherSectionId: sections[1]?.id ?? sections[0]?.id ?? '',
      taskId: task.body.data.id as string,
    };
  };

  const rulesUrl = (scope: Scope) =>
    url(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/automations`);

  /** A published rule that assigns the owner when a task lands in a section. */
  const publishedRule = async (scope: Scope, extra: Record<string, unknown> = {}) => {
    const created = await request(server())
      .post(rulesUrl(scope))
      .set('Authorization', `Bearer ${scope.owner.token}`)
      .send({
        name: 'Assign on arrival',
        triggerType: 'TASK_MOVED_TO_SECTION',
        triggerConfig: { sectionId: scope.sectionId },
        nodes: [
          { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', configuration: {} },
          {
            nodeType: 'ACTION',
            subtype: 'ASSIGN_USER',
            configuration: { userId: scope.owner.userId },
          },
        ],
        ...extra,
      })
      .expect(201);

    await request(server())
      .post(`${rulesUrl(scope)}/${created.body.data.id}/publish`)
      .set('Authorization', `Bearer ${scope.owner.token}`)
      .expect(200);

    return created.body.data.id as string;
  };

  const moveEvent = (scope: Scope, overrides: Record<string, unknown> = {}) => ({
    eventId: randomUUID(),
    workspaceId: scope.workspaceId,
    projectId: scope.projectId,
    trigger: 'TASK_MOVED_TO_SECTION' as const,
    entityType: 'TASK' as const,
    entityId: scope.taskId,
    actorId: scope.owner.userId,
    after: { sectionId: scope.sectionId },
    correlationId: '019fc8d5-0000-7000-8000-000000000001',
    depth: 0,
    ...overrides,
  });

  /** Puts the member on the project, so its work may be given to them. */
  const joinProject = (scope: Scope) =>
    context.prisma.projectMember.create({
      data: {
        projectId: scope.projectId,
        userId: scope.member.userId,
        workspaceId: scope.workspaceId,
        role: 'EDITOR',
      },
    });

  // -------------------------------------------------------------------------
  describe('running a rule with parentage', () => {
    /*
     * The runner reads two shapes and both have to keep working.
     *
     * A rule written before the canvas has no parentage — every `parentNodeId`
     * is null — and means "all conditions must hold, then all actions run".
     * A rule built on the canvas means the path. The presence of a single
     * parent link is what tells them apart, so these tests pin both.
     */
    const publishGraph = async (scope: Scope, nodes: Record<string, unknown>[]) => {
      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'Graph rule',
          triggerType: 'TASK_MOVED_TO_SECTION',
          triggerConfig: { sectionId: scope.sectionId },
          nodes,
        })
        .expect(201);

      await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      return created.body.data.id as string;
    };

    const assigneeAfterRun = async (scope: Scope) => {
      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      return task?.assigneeId ?? null;
    };

    it('moves the task into another project and raises the move there', async () => {
      const scope = await setupScope();

      const sibling = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Renewals' })
        .expect(201);
      const targetProjectId = sibling.body.data.id as string;
      const targetSections = sibling.body.data.sections as { id: string }[];
      const targetSectionId = targetSections[1]?.id ?? targetSections[0]?.id ?? '';

      // Something already in the column, so "last" is a claim with a witness.
      await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/tasks`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ title: 'Already here', sectionId: targetSectionId })
        .expect(201);

      await publishGraph(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        {
          id: 'a',
          nodeType: 'ACTION',
          subtype: 'MOVE_TO_PROJECT',
          parentId: 't',
          configuration: { projectId: targetProjectId, targetSectionId },
        },
      ]);

      const result = await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
      expect(task.projectId).toBe(targetProjectId);
      expect(task.sectionId).toBe(targetSectionId);

      const column = await context.prisma.task.findMany({
        where: { sectionId: targetSectionId },
        orderBy: { position: 'asc' },
        select: { id: true },
      });
      expect(column.at(-1)?.id).toBe(scope.taskId);

      /*
       * The follow-up is a move raised in the project the task is now in:
       * the rules that should hear a task arrive are that project's, and a
       * rule here listening for moves must not see its own hand-off as one.
       */
      expect(result.executed).toBe(1);
      expect(result.events).toEqual([
        expect.objectContaining({
          trigger: 'TASK_MOVED_TO_SECTION',
          projectId: targetProjectId,
          after: expect.objectContaining({ sectionId: targetSectionId }),
        }),
      ]);
    });

    it('adds the task to another project too, keeping it here, and once', async () => {
      const scope = await setupScope();
      const sibling = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Renewals' })
        .expect(201);
      const targetProjectId = sibling.body.data.id as string;
      const targetSections = sibling.body.data.sections as { id: string }[];
      const targetSectionId = targetSections[1]?.id ?? targetSections[0]?.id ?? '';

      await publishGraph(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        {
          id: 'a',
          nodeType: 'ACTION',
          subtype: 'MOVE_TO_PROJECT',
          parentId: 't',
          configuration: { projectId: targetProjectId, targetSectionId, mode: 'ADD' },
        },
      ]);

      const result = await runner.handle(moveEvent(scope));
      expect(result.executed).toBe(1);

      // Still home here, and in the other project's chosen section as well.
      const task = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
      expect(task.projectId).not.toBe(targetProjectId);
      const links = await context.prisma.taskProject.findMany({ where: { taskId: scope.taskId } });
      expect(links).toEqual([
        expect.objectContaining({ projectId: targetProjectId, sectionId: targetSectionId }),
      ]);

      // A second run finds it already there and adds nothing.
      await runner.handle(moveEvent(scope));
      expect(await context.prisma.taskProject.count({ where: { taskId: scope.taskId } })).toBe(1);
    });

    it('moves a task already in the other project to the section chosen there', async () => {
      const scope = await setupScope();
      const sibling = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'New Lease Starting' })
        .expect(201);
      const targetProjectId = sibling.body.data.id as string;
      const inLease = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects/${targetProjectId}/sections`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'IN LEASE' })
        .expect(201);
      const inLeaseId = inLease.body.data.id as string;
      const firstSectionId = (sibling.body.data.sections as { id: string }[])[0]?.id ?? null;

      // Already linked in there, in its first section, as a person put it.
      await context.prisma.taskProject.create({
        data: { taskId: scope.taskId, projectId: targetProjectId, sectionId: firstSectionId },
      });

      await publishGraph(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        {
          id: 'a',
          nodeType: 'ACTION',
          subtype: 'MOVE_TO_PROJECT',
          parentId: 't',
          configuration: { projectId: targetProjectId, targetSectionId: inLeaseId, mode: 'ADD' },
        },
      ]);

      const result = await runner.handle(moveEvent(scope));
      expect(result.executed).toBe(1);

      const link = await context.prisma.taskProject.findUniqueOrThrow({
        where: { taskId_projectId: { taskId: scope.taskId, projectId: targetProjectId } },
      });
      expect(link.sectionId).toBe(inLeaseId);

      // Raised there, so that project's own section rules hear the card arrive.
      expect(result.events).toEqual([
        expect.objectContaining({
          trigger: 'TASK_MOVED_TO_SECTION',
          projectId: targetProjectId,
          before: { sectionId: firstSectionId },
          after: { sectionId: inLeaseId },
        }),
      ]);

      // Already at IN LEASE, a second run leaves it and says nothing.
      const again = await runner.handle(moveEvent(scope));
      expect(again.events).toEqual([]);
    });

    it('fills variables into the titles of the subtasks it creates', async () => {
      const scope = await setupScope();

      await publishGraph(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        {
          id: 'a',
          nodeType: 'ACTION',
          subtype: 'CREATE_SUBTASK',
          parentId: 't',
          configuration: { subtasks: ['Inspect {{task.name}}', 'Plain step'] },
        },
      ]);

      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
      const subtasks = await context.prisma.task.findMany({
        where: { parentTaskId: scope.taskId },
        orderBy: { position: 'asc' },
        select: { title: true },
      });
      expect(subtasks.map((subtask) => subtask.title)).toEqual([
        `Inspect ${task.title}`,
        'Plain step',
      ]);
    });

    it('emails the people on the task, never an address in the rule', async () => {
      const scope = await setupScope();
      await context.prisma.task.update({
        where: { id: scope.taskId },
        data: { assigneeId: scope.member.userId },
      });

      await publishGraph(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        {
          id: 'a',
          nodeType: 'ACTION',
          subtype: 'SEND_EMAIL',
          parentId: 't',
          configuration: {
            recipients: ['ASSIGNEE', 'CREATOR', 'someone@else.example'],
            subject: 'About {{task.name}}',
            body: 'It moved.',
          },
        },
      ]);

      const result = await runner.handle(moveEvent(scope));
      const task = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
      const people = await context.prisma.user.findMany({
        where: { id: { in: [scope.member.userId, task.createdById] } },
        select: { email: true },
      });

      expect(result.emails.map((email) => email.to).sort()).toEqual(
        people.map((person) => person.email).sort(),
      );
      expect(result.emails[0]).toMatchObject({
        subject: `About ${task.title}`,
        body: 'It moved.',
        taskId: scope.taskId,
        ruleName: 'Graph rule',
      });
    });

    it('will not publish an email step with nobody to send it to', async () => {
      const scope = await setupScope();
      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'Silent email',
          triggerType: 'TASK_MOVED_TO_SECTION',
          triggerConfig: { sectionId: scope.sectionId },
          nodes: [
            { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
            {
              id: 'a',
              nodeType: 'ACTION',
              subtype: 'SEND_EMAIL',
              parentId: 't',
              configuration: { recipients: [], subject: 'Hello' },
            },
          ],
        })
        .expect(201);

      await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id as string}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(400);
    });

    it('evaluates a date condition instead of quietly never matching', async () => {
      /*
       * `BEFORE` and `AFTER` were offered by the builder for every date field
       * and had no case in the evaluator, so they fell through to "unknown
       * operator" and returned false. A rule using one published cleanly and
       * could never fire — the worst shape a bug can take, because nothing
       * anywhere reports a failure.
       */
      const scope = await setupScope();

      await context.prisma.task.update({
        where: { id: scope.taskId },
        data: { dueDate: new Date('2026-01-10T00:00:00.000Z') },
      });

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          configuration: { field: 'dueDate', operator: 'BEFORE', value: '2026-02-01' },
        },
        {
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          configuration: { userId: scope.owner.userId },
        },
      ]);

      expect(await assigneeAfterRun(scope)).toBe(scope.owner.userId);
    });

    it('evaluates a section condition in the words the builder writes', async () => {
      /*
       * The builder names comparisons the way a person reads them — `IS`,
       * `IS_ONE_OF` — and the evaluator only knew the query engine's names.
       * Rules seeded before the reading names existed hold `EQUALS`, so every
       * condition that worked kept working and nothing pointed at the hole:
       * only conditions built or edited in the panel were dead, and they were
       * dead silently.
       */
      const scope = await setupScope();

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          configuration: { field: 'sectionId', operator: 'IS', value: scope.sectionId },
        },
        {
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          configuration: { userId: scope.owner.userId },
        },
      ]);

      expect(await assigneeAfterRun(scope)).toBe(scope.owner.userId);
    });

    it('evaluates "is one of" against the list it was given', async () => {
      const scope = await setupScope();

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          configuration: {
            field: 'sectionId',
            operator: 'IS_ONE_OF',
            value: [scope.otherSectionId, scope.sectionId],
          },
        },
        {
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          configuration: { userId: scope.owner.userId },
        },
      ]);

      expect(await assigneeAfterRun(scope)).toBe(scope.owner.userId);
    });

    it('still blocks when the builder’s condition does not hold', async () => {
      // The other half. A translation that made every operator pass would make
      // these tests green and every rule fire on everything.
      const scope = await setupScope();

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          configuration: { field: 'sectionId', operator: 'IS_NOT', value: scope.sectionId },
        },
        {
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          configuration: { userId: scope.owner.userId },
        },
      ]);

      expect(await assigneeAfterRun(scope)).toBeNull();
    });

    it('evaluates the fields the catalogue newly offers', async () => {
      /*
       * Description and task creator, added so the catalogue can offer them.
       *
       * The rule the owner set: nothing is offered that does not run. Asserted
       * through the runner rather than by checking the metadata lists them,
       * because a field appearing in a dropdown is exactly the symptom this
       * guards against.
       */
      const scope = await setupScope();

      await context.prisma.task.update({
        where: { id: scope.taskId },
        data: { description: 'Needs triage' },
      });

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          configuration: { field: 'description', operator: 'CONTAINS', value: 'triage' },
        },
        {
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          configuration: { field: 'createdById', operator: 'IS', value: scope.owner.userId },
        },
        {
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          configuration: { userId: scope.owner.userId },
        },
      ]);

      expect(await assigneeAfterRun(scope)).toBe(scope.owner.userId);
    });

    it('blocks on a description that does not match', async () => {
      const scope = await setupScope();

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          configuration: { field: 'description', operator: 'CONTAINS', value: 'triage' },
        },
        {
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          configuration: { userId: scope.owner.userId },
        },
      ]);

      expect(await assigneeAfterRun(scope)).toBeNull();
    });

    it('stamps a date field with the moment the rule ran', async () => {
      /*
       * "Set Started to the date this rule is triggered".
       *
       * The value cannot be stored, because the whole point is that it differs
       * every time the rule fires. Before the token existed the configuration
       * could only hold a literal, so `new Date('TRIGGER_DATE')` produced an
       * Invalid Date and the write threw.
       */
      const scope = await setupScope();

      const field = await context.prisma.customField.create({
        data: {
          workspaceId: scope.workspaceId,
          name: 'Started',
          type: 'DATE',
          projects: { create: { projectId: scope.projectId } },
        },
      });

      const before = Date.now();

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'ACTION',
          subtype: 'SET_CUSTOM_FIELD',
          configuration: { customFieldId: field.id, value: { token: 'TRIGGER_DATE' } },
        },
      ]);

      await runner.handle(moveEvent(scope));

      const stored = await context.prisma.taskCustomFieldValue.findFirst({
        where: { taskId: scope.taskId, customFieldId: field.id },
      });

      expect(stored?.dateValue).not.toBeNull();

      // Within the window the run happened in, rather than an exact instant:
      // asserting equality with a clock the test does not own is a flake.
      const stamped = stored!.dateValue!.getTime();
      expect(stamped).toBeGreaterThanOrEqual(before);
      expect(stamped).toBeLessThanOrEqual(Date.now());
    });

    it('refuses a computed date on a field that cannot hold one', async () => {
      /*
       * The panel only offers it for a date, so this is the endpoint agreeing.
       *
       * A form is not a check: a token posted onto a text field would otherwise
       * be stored and published, and only discovered when the action failed at
       * run time — long after whoever wrote the rule stopped watching.
       */
      const scope = await setupScope();

      const text = await context.prisma.customField.create({
        data: {
          workspaceId: scope.workspaceId,
          name: 'Notes',
          type: 'TEXT',
          projects: { create: { projectId: scope.projectId } },
        },
      });

      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'Token on text',
          triggerType: 'TASK_MOVED_TO_SECTION',
          triggerConfig: { sectionId: scope.sectionId },
          nodes: [
            { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
            {
              nodeType: 'ACTION',
              subtype: 'SET_CUSTOM_FIELD',
              configuration: { customFieldId: text.id, value: { token: 'TRIGGER_DATE' } },
            },
          ],
        })
        .expect(201);

      /*
       * Reported by the graph validator, which is what the builder counts as a
       * problem and disables Publish on.
       *
       * `POST /publish` runs the same validator now, so this refusal is no
       * longer only the builder's — "refusing what the builder refuses" above
       * posts this same rule straight to the endpoint and asserts it is turned
       * away there too.
       */
      const checked = await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id}/validate`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({})
        .expect(200);

      expect(JSON.stringify(checked.body)).toContain('date field');
    });

    it('skips a rule that will not chain when another rule caused the event', async () => {
      /*
       * The whole point of the setting.
       *
       * A depth above zero means something else in this chain raised the event,
       * which is exactly the case somebody is turning off when they say this
       * rule answers people rather than other rules. Asserted through the
       * runner rather than by reading the column, because a stored flag nothing
       * consults is the failure being guarded against.
       */
      const scope = await setupScope();
      const ruleId = await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          configuration: { userId: scope.owner.userId },
        },
      ]);

      await request(server())
        .patch(`${rulesUrl(scope)}/${ruleId}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ allowChaining: false })
        .expect(200);

      await runner.handle(moveEvent(scope, { depth: 1 }));

      const afterChained = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(afterChained?.assigneeId).toBeNull();

      // And still runs when a person did it, which is the half that would make
      // a too-eager guard look like a broken rule.
      await runner.handle(moveEvent(scope, { depth: 0 }));

      const afterDirect = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(afterDirect?.assigneeId).toBe(scope.owner.userId);
    });

    /*
     * The three actions whose settings the builder and the runner named
     * differently.
     *
     * These are written the way the *builder* writes them and asserted on the
     * task, so a key nothing reads fails here rather than shipping as a rule
     * that runs, reports success, and changes nothing. That is what each of
     * these did: the form stored a definition id under `statusDefinitionId`
     * while the runner read `status`, so it wrote an empty string.
     */
    it('sets a status the builder chose, as a definition', async () => {
      const scope = await setupScope();

      const definition = await context.prisma.statusDefinition.create({
        data: {
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          name: 'In review',
          slug: 'in-review',
          category: 'ACTIVE',
          position: 1,
        },
      });

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        { nodeType: 'ACTION', subtype: 'UPDATE_STATUS', configuration: { status: definition.id } },
      ]);

      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(task?.statusDefinitionId).toBe(definition.id);
      // The List reads this column, so it has to say the same thing.
      expect(task?.status).toBe('IN_REVIEW');
    });

    it('sets a status the builder chose, as a legacy enum', async () => {
      // A workspace with no definitions of its own is offered the enums, so the
      // same key legitimately holds either shape and both have to land.
      const scope = await setupScope();

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        { nodeType: 'ACTION', subtype: 'UPDATE_STATUS', configuration: { status: 'DONE' } },
      ]);

      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(task?.status).toBe('DONE');
      expect(task?.completedAt).not.toBeNull();
    });

    /**
     * The definition case above is an ACTIVE status, so it never asked what
     * completion does. A workspace that has defined its own statuses has a
     * completing one too, and that is the shape the seed and the status editor
     * both produce — the enum path is the fallback for a workspace that never
     * opened it.
     */
    it('completes the task when the chosen definition is a completing one', async () => {
      const scope = await setupScope();

      const done = await context.prisma.statusDefinition.create({
        data: {
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          name: 'Shipped',
          slug: 'shipped',
          category: 'COMPLETED',
          position: 2,
        },
      });

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        { nodeType: 'ACTION', subtype: 'UPDATE_STATUS', configuration: { status: done.id } },
      ]);

      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(task?.statusDefinitionId).toBe(done.id);
      // Reading only the enum left this null, so the board said Shipped while
      // the completion count, the filters and TASK_COMPLETED all disagreed.
      expect(task?.completedAt).not.toBeNull();
      // And leaving the older column at To do kept the task open in the List
      // and out of the project's own count.
      expect(task?.status).toBe('DONE');

      const project = await request(server())
        .get(url(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      expect(project.body.data.completedTaskCount).toBe(1);
    });

    it('completes and reopens a task in both columns when the project has statuses', async () => {
      const scope = await setupScope();

      const [open, done] = await Promise.all([
        context.prisma.statusDefinition.create({
          data: {
            workspaceId: scope.workspaceId,
            projectId: scope.projectId,
            name: 'Triage',
            slug: 'triage',
            category: 'NOT_STARTED',
            position: 0,
          },
        }),
        context.prisma.statusDefinition.create({
          data: {
            workspaceId: scope.workspaceId,
            projectId: scope.projectId,
            name: 'Shipped',
            slug: 'shipped',
            category: 'COMPLETED',
            position: 1,
          },
        }),
      ]);

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        { nodeType: 'ACTION', subtype: 'SET_COMPLETION', configuration: { completed: true } },
      ]);
      await runner.handle(moveEvent(scope));

      const closed = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(closed).toMatchObject({ status: 'DONE', statusDefinitionId: done.id });
      expect(closed?.completedAt).not.toBeNull();

      // Its own scope's rule would run again on the same event, so the reopening
      // one waits on the other column.
      const reopen = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'Reopen',
          triggerType: 'TASK_MOVED_TO_SECTION',
          triggerConfig: { sectionId: scope.otherSectionId },
          nodes: [
            { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
            { nodeType: 'ACTION', subtype: 'SET_COMPLETION', configuration: { completed: false } },
          ],
        })
        .expect(201);
      await request(server())
        .post(`${rulesUrl(scope)}/${reopen.body.data.id}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      await runner.handle(moveEvent(scope, { after: { sectionId: scope.otherSectionId } }));

      const reopened = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(reopened).toMatchObject({
        status: 'TODO',
        statusDefinitionId: open.id,
        completedAt: null,
      });
    });

    it('clears completion when a rule moves the task back out of a completing status', async () => {
      const scope = await setupScope();

      const [done, active] = await Promise.all([
        context.prisma.statusDefinition.create({
          data: {
            workspaceId: scope.workspaceId,
            projectId: scope.projectId,
            name: 'Shipped',
            slug: 'shipped-reopen',
            category: 'COMPLETED',
            position: 2,
          },
        }),
        context.prisma.statusDefinition.create({
          data: {
            workspaceId: scope.workspaceId,
            projectId: scope.projectId,
            name: 'Reopened',
            slug: 'reopened',
            category: 'ACTIVE',
            position: 3,
          },
        }),
      ]);

      await context.prisma.task.update({
        where: { id: scope.taskId },
        data: { status: 'DONE', statusDefinitionId: done.id, completedAt: new Date() },
      });

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        { nodeType: 'ACTION', subtype: 'UPDATE_STATUS', configuration: { status: active.id } },
      ]);

      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(task?.statusDefinitionId).toBe(active.id);
      expect(task?.completedAt).toBeNull();
      expect(task?.status).toBe('IN_PROGRESS');
    });

    it('sets a priority the builder chose', async () => {
      const scope = await setupScope();

      const definition = await context.prisma.priorityDefinition.create({
        data: {
          workspaceId: scope.workspaceId,
          name: 'Urgent',
          slug: 'urgent',
          level: 1,
        },
      });

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'ACTION',
          subtype: 'UPDATE_PRIORITY',
          configuration: { priority: definition.id },
        },
      ]);

      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(task?.priorityDefinitionId).toBe(definition.id);
      // My Tasks and the dashboard read this column. A rule that left it
      // alone reported success on a task still showing its old priority.
      expect(task?.priority).toBe('LOW');
    });

    it('leaves no priority behind that disagrees when the rule holds an enum name', async () => {
      const scope = await setupScope();
      const define = (name: string, level: number) =>
        context.prisma.priorityDefinition.create({
          data: {
            workspaceId: scope.workspaceId,
            name,
            slug: name.toLowerCase(),
            level,
            position: level,
          },
        });
      const minor = await define('Minor', 1);
      const urgent = await define('Urgent', 5);
      await context.prisma.task.update({
        where: { id: scope.taskId },
        data: { priority: 'LOW', priorityDefinitionId: minor.id },
      });

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        { nodeType: 'ACTION', subtype: 'UPDATE_PRIORITY', configuration: { priority: 'CRITICAL' } },
      ]);
      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(task).toMatchObject({ priority: 'CRITICAL', priorityDefinitionId: urgent.id });
    });

    it('sets a custom field the builder chose', async () => {
      const scope = await setupScope();

      const field = await context.prisma.customField.create({
        data: {
          workspaceId: scope.workspaceId,
          name: 'Effort',
          type: 'TEXT',
          projects: { create: { projectId: scope.projectId, position: 0 } },
        },
      });

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'ACTION',
          subtype: 'SET_CUSTOM_FIELD',
          configuration: { fieldId: field.id, value: 'Large' },
        },
      ]);

      await runner.handle(moveEvent(scope));

      const stored = await context.prisma.taskCustomFieldValue.findUnique({
        where: { taskId_customFieldId: { taskId: scope.taskId, customFieldId: field.id } },
      });
      expect(stored?.textValue).toBe('Large');
    });

    it('compares a formula field, worked out with the task when the rule runs', async () => {
      /*
       * IT Development's Effort: the days from Started to Completed, sized.
       * A formula is never stored, so a condition on one used to read empty
       * and never hold.
       */
      const scope = await setupScope();
      const field = (
        name: string,
        type: 'DATE' | 'FORMULA' | 'TEXT',
        settings: Record<string, string> = {},
      ) =>
        context.prisma.customField.create({
          data: {
            workspaceId: scope.workspaceId,
            name,
            type,
            settings,
            projects: { create: { projectId: scope.projectId } },
          },
        });
      const started = await field('Started', 'DATE');
      const completed = await field('Completed', 'DATE');
      const days = await field('Days to complete', 'FORMULA', {
        expression: `days_between({field:${started.id}}, {field:${completed.id}})`,
      });
      const effort = await field('Effort', 'TEXT');

      const dated = (customFieldId: string, day: string) =>
        context.prisma.taskCustomFieldValue.upsert({
          where: { taskId_customFieldId: { taskId: scope.taskId, customFieldId } },
          create: { taskId: scope.taskId, customFieldId, dateValue: new Date(day) },
          update: { dateValue: new Date(day) },
        });
      const effortNow = () =>
        context.prisma.taskCustomFieldValue.findUnique({
          where: { taskId_customFieldId: { taskId: scope.taskId, customFieldId: effort.id } },
        });

      await dated(started.id, '2026-10-01T00:00:00Z');
      await dated(completed.id, '2026-10-03T00:00:00Z');

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          configuration: { field: `customField:${days.id}`, operator: 'LESS_THAN', value: 3 },
        },
        {
          nodeType: 'ACTION',
          subtype: 'SET_CUSTOM_FIELD',
          configuration: { fieldId: effort.id, value: 'Medium' },
        },
      ]);

      // Two days apart: under 3, so the rule sizes it.
      await runner.handle(moveEvent(scope));
      expect((await effortNow())?.textValue).toBe('Medium');

      // Five days apart, the same rule holds back.
      await context.prisma.taskCustomFieldValue.delete({
        where: { taskId_customFieldId: { taskId: scope.taskId, customFieldId: effort.id } },
      });
      await dated(completed.id, '2026-10-06T00:00:00Z');
      await runner.handle(moveEvent(scope));
      expect(await effortNow()).toBeNull();
    });

    it('sets a start date as a day counted from now, and clears it', async () => {
      const scope = await setupScope();

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        { nodeType: 'ACTION', subtype: 'SET_START_DATE', configuration: { daysFromNow: 2 } },
      ]);

      await runner.handle(moveEvent(scope));

      const expected = new Date();
      expected.setUTCDate(expected.getUTCDate() + 2);
      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(task?.startDate?.toISOString().slice(0, 10)).toBe(expected.toISOString().slice(0, 10));
      expect(task?.startAt).toBeNull();
    });

    it('sets a due date on a day of next week', async () => {
      const scope = await setupScope();

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        { nodeType: 'ACTION', subtype: 'SET_DUE_DATE', configuration: { weekdayNextWeek: 2 } },
      ]);

      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(task?.dueDate?.toISOString().slice(0, 10)).toBe(
        dayNextWeek(new Date(), 2).toISOString().slice(0, 10),
      );
      expect(task?.dueDate?.getUTCDay()).toBe(2);
      expect(task?.dueAt).toBeNull();
    });

    it('refuses to publish a day of next week that is not a weekday', async () => {
      const scope = await setupScope();
      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'Bad weekday',
          triggerType: 'TASK_MOVED_TO_SECTION',
          triggerConfig: { sectionId: scope.sectionId },
          nodes: [
            { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
            { nodeType: 'ACTION', subtype: 'SET_DUE_DATE', configuration: { weekdayNextWeek: 9 } },
          ],
        })
        .expect(201);

      const refused = await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(400);
      expect(JSON.stringify(refused.body.error.details)).toContain('Sunday to Saturday');
    });

    it('sets an estimate, in whole minutes', async () => {
      const scope = await setupScope();

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        { nodeType: 'ACTION', subtype: 'SET_ESTIMATE', configuration: { minutes: 90 } },
      ]);

      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(task?.estimatedMinutes).toBe(90);
    });

    it('still honours a rule stored under the old key names', async () => {
      /*
       * The migration rewrites what it can reach. This covers what it cannot —
       * a draft held in a browser, a rule restored from a backup — because
       * dropping the fallback would break those on exactly the release that
       * fixed the bug for everybody else.
       */
      const scope = await setupScope();

      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'ACTION',
          subtype: 'UPDATE_STATUS',
          configuration: { statusDefinitionId: 'IN_PROGRESS' },
        },
      ]);

      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
      expect(task?.status).toBe('IN_PROGRESS');
    });

    it('still runs a flat rule exactly as it always did', async () => {
      // The regression that matters: nine rules exist with no parentage, and a
      // tree walk would treat each of their nodes as its own root.
      const scope = await setupScope();
      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          configuration: { userId: scope.owner.userId },
        },
      ]);

      expect(await assigneeAfterRun(scope)).toBe(scope.owner.userId);
    });

    it('still skips a flat rule whose condition does not hold', async () => {
      const scope = await setupScope();
      await publishGraph(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        {
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          configuration: { field: 'priority', operator: 'EQUALS', value: 'CRITICAL' },
        },
        {
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          configuration: { userId: scope.owner.userId },
        },
      ]);

      expect(await assigneeAfterRun(scope)).toBeNull();
    });

    it('runs the actions under a condition that holds', async () => {
      const scope = await setupScope();
      await publishGraph(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        {
          id: 'c',
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          parentId: 't',
          configuration: { field: 'priority', operator: 'NOT_EQUALS', value: 'CRITICAL' },
        },
        {
          id: 'a',
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          parentId: 'c',
          configuration: { userId: scope.owner.userId },
        },
      ]);

      expect(await assigneeAfterRun(scope)).toBe(scope.owner.userId);
    });

    it('stops only what hangs off a condition that does not', async () => {
      /*
       * The difference a tree makes. Flat, one failing condition skips the
       * whole rule; on a path, it stops what follows *it* and leaves a sibling
       * path alone.
       */
      const scope = await setupScope();
      await publishGraph(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        {
          id: 'c',
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          parentId: 't',
          configuration: { field: 'priority', operator: 'EQUALS', value: 'CRITICAL' },
        },
        {
          id: 'blocked',
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          parentId: 'c',
          configuration: { userId: scope.owner.userId },
        },
        {
          id: 'sibling',
          nodeType: 'ACTION',
          subtype: 'UPDATE_PRIORITY',
          parentId: 't',
          configuration: { priority: 'HIGH' },
        },
      ]);

      await runner.handle(moveEvent(scope));
      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });

      expect(task?.assigneeId).toBeNull();
      expect(task?.priority).toBe('HIGH');
    });

    it('takes the matching arm of a branch', async () => {
      const scope = await setupScope();
      await publishGraph(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        {
          id: 'b',
          nodeType: 'BRANCH',
          subtype: 'FIELD_COMPARISON',
          parentId: 't',
          configuration: { field: 'priority', operator: 'NOT_EQUALS', value: 'CRITICAL' },
        },
        {
          id: 'match',
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          parentId: 'b',
          branchKey: 'match',
          configuration: { userId: scope.owner.userId },
        },
        {
          id: 'else',
          nodeType: 'ACTION',
          subtype: 'UPDATE_PRIORITY',
          parentId: 'b',
          branchKey: 'else',
          configuration: { priority: 'LOW' },
        },
      ]);

      await runner.handle(moveEvent(scope));
      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });

      expect(task?.assigneeId).toBe(scope.owner.userId);
      expect(task?.priority).not.toBe('LOW');
    });

    it('takes the else arm when the branch does not match', async () => {
      const scope = await setupScope();
      await publishGraph(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        {
          id: 'b',
          nodeType: 'BRANCH',
          subtype: 'FIELD_COMPARISON',
          parentId: 't',
          configuration: { field: 'priority', operator: 'EQUALS', value: 'CRITICAL' },
        },
        {
          id: 'match',
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          parentId: 'b',
          branchKey: 'match',
          configuration: { userId: scope.owner.userId },
        },
        {
          id: 'else',
          nodeType: 'ACTION',
          subtype: 'UPDATE_PRIORITY',
          parentId: 'b',
          branchKey: 'else',
          configuration: { priority: 'LOW' },
        },
      ]);

      await runner.handle(moveEvent(scope));
      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });

      expect(task?.assigneeId).toBeNull();
      expect(task?.priority).toBe('LOW');
    });

    it('runs sequential actions in order down a path', async () => {
      const scope = await setupScope();
      await publishGraph(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        {
          id: 'a1',
          nodeType: 'ACTION',
          subtype: 'ASSIGN_USER',
          parentId: 't',
          configuration: { userId: scope.owner.userId },
        },
        {
          id: 'a2',
          nodeType: 'ACTION',
          subtype: 'UPDATE_PRIORITY',
          parentId: 'a1',
          configuration: { priority: 'HIGH' },
        },
      ]);

      await runner.handle(moveEvent(scope));
      const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });

      expect(task?.assigneeId).toBe(scope.owner.userId);
      expect(task?.priority).toBe('HIGH');
    });

    /* ------------------------------------------------------------------ */
    /* A status or a priority                                              */
    /* ------------------------------------------------------------------ */

    /*
     * One status, written two ways on each side.
     *
     * The builder offers the workspace's definitions, so a condition holds a
     * definition's id, while a rule from before definitions holds the enum's
     * name. A task may have a definition or, as nearly all do, only the enum.
     * Compared as text those never met: "Status is Done" was false on every
     * task that was done, and "is not" was true on all of them.
     */
    describe('a status or a priority', () => {
      /** The builder's own choices for a field: the value behind each label. */
      const offered = async (scope: Scope, field: string) => {
        const read = (path: string) =>
          request(server())
            .get(path)
            .set('Authorization', `Bearer ${scope.owner.token}`)
            .expect(200);

        // Opening the project is what gives a workspace its definitions.
        await read(url(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/statuses`));
        await read(url(`/workspaces/${scope.workspaceId}/priorities`));

        const metadata = await read(`${rulesUrl(scope)}/metadata`);
        const fields = metadata.body.data.conditionFields as {
          field: string;
          options?: { value: string; label: string }[];
        }[];
        const options = fields.find((row) => row.field === field)?.options ?? [];

        return (label: string): string => {
          const option = options.find((row) => row.label === label);
          if (!option) throw new Error(`The builder does not offer "${label}".`);
          return option.value;
        };
      };

      /** Which of these tasks a rule with this one condition runs on. */
      const heldFor = async (
        scope: Scope,
        condition: Record<string, unknown>,
        tasks: Record<string, Prisma.TaskUncheckedUpdateInput>,
      ) => {
        const ruleId = await publishGraph(scope, [
          { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
          {
            id: 'c',
            nodeType: 'CONDITION',
            subtype: 'FIELD_COMPARISON',
            parentId: 't',
            configuration: condition,
          },
          {
            id: 'a',
            nodeType: 'ACTION',
            subtype: 'ADD_COMMENT',
            parentId: 'c',
            configuration: { body: 'It held' },
          },
        ]);

        const held: string[] = [];
        for (const [name, data] of Object.entries(tasks)) {
          await context.prisma.task.update({ where: { id: scope.taskId }, data });
          const run = await runner.handle(moveEvent(scope, { ruleId }));
          if (run.executed === 1) held.push(name);
        }
        return held;
      };

      const FIELDS = [
        {
          field: 'status',
          column: 'statusDefinitionId',
          chosen: { label: 'Done', name: 'DONE' },
          other: { label: 'To Do', name: 'TODO' },
          third: { label: 'In Review', name: 'IN_REVIEW' },
        },
        {
          field: 'priority',
          column: 'priorityDefinitionId',
          chosen: { label: 'High', name: 'HIGH' },
          other: { label: 'Low', name: 'LOW' },
          third: { label: 'Critical', name: 'CRITICAL' },
        },
      ] as const;

      const CASES = FIELDS.flatMap((row) =>
        (['a definition id', 'an enum name'] as const).map((written) => ({ ...row, written })),
      );

      it.each(CASES)(
        'compares a $field written as $written',
        async ({ field, column, chosen, other, third, written }) => {
          const scope = await setupScope();
          const id = await offered(scope, field);
          const value = (choice: { label: string; name: string }) =>
            written === 'an enum name' ? choice.name : id(choice.label);

          const same = {
            'has the definition': { [column]: id(chosen.label), [field]: chosen.name },
            'has only the enum': { [column]: null, [field]: chosen.name },
            // Where the two disagree, the enum is the one the List shows.
            'shows it, over another definition': {
              [column]: id(other.label),
              [field]: chosen.name,
            },
          };
          const different = {
            'has another definition': { [column]: id(other.label), [field]: other.name },
            'has only another enum': { [column]: null, [field]: other.name },
            'shows another, over the definition': {
              [column]: id(chosen.label),
              [field]: other.name,
            },
          };
          const tasks = { ...same, ...different };
          const ask = (operator: string, asked: unknown) =>
            heldFor(scope, { field, operator, value: asked }, tasks);

          const either = [value(third), value(chosen)];
          expect({
            is: await ask('IS', value(chosen)),
            isNot: await ask('IS_NOT', value(chosen)),
            isOneOf: await ask('IS_ONE_OF', either),
            isNotOneOf: await ask('IS_NOT_ONE_OF', either),
          }).toEqual({
            is: Object.keys(same),
            isNot: Object.keys(different),
            isOneOf: Object.keys(same),
            isNotOneOf: Object.keys(different),
          });
        },
      );

      it('tells apart two statuses that mean the same to the enum', async () => {
        // Waiting and Blocked are one category, and only Blocked is an enum
        // value: a task that shows Blocked is not Waiting.
        const scope = await setupScope();
        const id = await offered(scope, 'status');
        const tasks = {
          blocked: { statusDefinitionId: null, status: 'BLOCKED' },
          waiting: { statusDefinitionId: id('Waiting'), status: 'BLOCKED' },
        } as const;
        const is = (value: string) =>
          heldFor(scope, { field: 'status', operator: 'IS', value }, tasks);

        expect(await is(id('Blocked'))).toEqual(['blocked']);
        expect(await is(id('Waiting'))).toEqual(['waiting']);
      });

      it('still knows a status and a priority the workspace renamed', async () => {
        const scope = await setupScope();
        const status = (await offered(scope, 'status'))('Done');
        const priority = (await offered(scope, 'priority'))('High');
        const rename = (path: string, name: string) =>
          request(server())
            .patch(url(`/workspaces/${scope.workspaceId}${path}`))
            .set('Authorization', `Bearer ${scope.owner.token}`)
            .send({ name })
            .expect(200);
        await rename(`/projects/${scope.projectId}/statuses/${status}`, 'Finished');
        await rename(`/priorities/${priority}`, 'Urgent');

        const tasks = {
          same: { status: 'DONE', priority: 'HIGH' },
          different: { status: 'TODO', priority: 'LOW' },
        } as const;

        expect(
          await heldFor(scope, { field: 'status', operator: 'IS', value: status }, tasks),
        ).toEqual(['same']);
        expect(
          await heldFor(scope, { field: 'priority', operator: 'IS', value: priority }, tasks),
        ).toEqual(['same']);
      });

      it('goes on matching once the project has statuses of its own', async () => {
        // The first status a project adds copies the workspace's set, so the
        // rule's Done and the task's Done become two rows.
        const scope = await setupScope();
        const before = (await offered(scope, 'status'))('Done');
        await request(server())
          .post(url(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/statuses`))
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ name: 'Signed off', category: 'COMPLETED' })
          .expect(201);
        const id = await offered(scope, 'status');
        expect(id('Done')).not.toBe(before);

        const tasks = {
          'has the new definition': { statusDefinitionId: id('Done'), status: 'DONE' },
          'has only the enum': { statusDefinitionId: null, status: 'DONE' },
          'has another definition': { statusDefinitionId: id('To Do'), status: 'TODO' },
        } as const;

        expect(
          await heldFor(scope, { field: 'status', operator: 'IS', value: before }, tasks),
        ).toEqual(['has the new definition', 'has only the enum']);
      });

      it('compares them inside a group too', async () => {
        const scope = await setupScope();
        const status = (await offered(scope, 'status'))('Done');
        const priority = (await offered(scope, 'priority'))('High');

        const held = await heldFor(
          scope,
          {
            match: 'ALL',
            conditions: [
              { field: 'status', operator: 'IS_NOT', value: status },
              {
                match: 'ANY',
                conditions: [
                  { field: 'priority', operator: 'IS', value: priority },
                  { field: 'priority', operator: 'IS', value: 'CRITICAL' },
                ],
              },
            ],
          },
          {
            'open and high': { status: 'TODO', priority: 'HIGH' },
            'open and critical': { status: 'TODO', priority: 'CRITICAL' },
            'open and low': { status: 'TODO', priority: 'LOW' },
            'done and high': { status: 'DONE', priority: 'HIGH' },
          },
        );

        expect(held).toEqual(['open and high', 'open and critical']);
      });
    });

    /* ------------------------------------------------------------------ */
    /* Branch rows                                                         */
    /* ------------------------------------------------------------------ */

    /*
     * A rule's branches are the conditions hanging straight off its trigger,
     * and they are alternatives to one another: "check if… otherwise if…
     * otherwise". First match wins.
     *
     * Every one of these would pass under a plain tree walk *except* by running
     * more branches than it should, so each asserts on what did not happen as
     * well as on what did. That is the whole failure: a rule that quietly does
     * two contradictory things to one task.
     */
    describe('branch rows', () => {
      /** One row: a condition under the trigger, with an action beside it. */
      const row = (
        id: string,
        configuration: Record<string, unknown>,
        action: Record<string, unknown>,
        order: number,
      ) => [
        {
          id,
          nodeType: 'CONDITION',
          subtype: 'FIELD_COMPARISON',
          parentId: 't',
          configuration,
          order,
        },
        { ...action, id: `${id}-action`, parentId: id, order: order + 0.5 },
      ];

      const trigger = {
        id: 't',
        nodeType: 'TRIGGER',
        subtype: 'TASK_MOVED_TO_SECTION',
        parentId: null,
        order: 0,
      };

      const assign = (scope: Scope) => ({
        nodeType: 'ACTION',
        subtype: 'ASSIGN_USER',
        configuration: { userId: scope.owner.userId },
      });

      const setPriority = (priority: string) => ({
        nodeType: 'ACTION',
        subtype: 'UPDATE_PRIORITY',
        configuration: { priority },
      });

      const matches = { field: 'title', operator: 'CONTAINS', value: 'task' };
      const misses = { field: 'title', operator: 'EQUALS', value: 'something else' };

      it('runs the first branch that matches and no other', async () => {
        const scope = await setupScope();

        await publishGraph(scope, [
          trigger,
          ...row('r1', matches, setPriority('HIGH'), 1),
          ...row('r2', matches, assign(scope), 3),
          ...row('r3', { fallback: true }, setPriority('LOW'), 5),
        ]);

        await runner.handle(moveEvent(scope));
        const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });

        expect(task?.priority).toBe('HIGH');
        // The second row's condition holds just as well, and must not run: two
        // branches acting on one event is the rule contradicting itself.
        expect(task?.assigneeId).toBeNull();
      });

      it('falls through to the next branch when the first does not match', async () => {
        const scope = await setupScope();

        await publishGraph(scope, [
          trigger,
          ...row('r1', misses, setPriority('HIGH'), 1),
          ...row('r2', matches, assign(scope), 3),
          ...row('r3', { fallback: true }, setPriority('LOW'), 5),
        ]);

        await runner.handle(moveEvent(scope));
        const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });

        expect(task?.assigneeId).toBe(scope.owner.userId);
        expect(task?.priority).not.toBe('HIGH');
        expect(task?.priority).not.toBe('LOW');
      });

      it('runs the fallback only when nothing before it matched', async () => {
        /*
         * The fallback carries no comparison at all, which every operator in
         * the evaluator reads as "unknown" and answers false. Without knowing
         * what the flag means, the one row somebody added to catch everything
         * would catch nothing.
         */
        const scope = await setupScope();

        await publishGraph(scope, [
          trigger,
          ...row('r1', misses, setPriority('HIGH'), 1),
          ...row('r2', misses, setPriority('LOW'), 3),
          ...row('r3', { fallback: true }, assign(scope), 5),
        ]);

        await runner.handle(moveEvent(scope));
        const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });

        expect(task?.assigneeId).toBe(scope.owner.userId);
        expect(task?.priority).not.toBe('HIGH');
        expect(task?.priority).not.toBe('LOW');
      });

      it('reads the branches in stored order, not in the order they arrived', async () => {
        // The canvas can add a question in front of the fallback without
        // rewriting what is already there, so the array a save happens to send
        // is not the order the rule runs in — `position` is.
        const scope = await setupScope();

        await publishGraph(scope, [
          trigger,
          ...row('r3', { fallback: true }, setPriority('LOW'), 5),
          ...row('r1', matches, assign(scope), 1),
        ]);

        await runner.handle(moveEvent(scope));
        const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });

        expect(task?.assigneeId).toBe(scope.owner.userId);
        expect(task?.priority).not.toBe('LOW');
      });

      it('does nothing when no branch matches and there is no fallback', async () => {
        const scope = await setupScope();

        await publishGraph(scope, [
          trigger,
          ...row('r1', misses, assign(scope), 1),
          ...row('r2', misses, setPriority('LOW'), 3),
        ]);

        await runner.handle(moveEvent(scope));

        const task = await context.prisma.task.findUnique({ where: { id: scope.taskId } });
        expect(task?.assigneeId).toBeNull();
        expect(task?.priority).not.toBe('LOW');

        // Recorded as a skip with a reason, so the history says "did not match"
        // rather than leaving somebody to wonder whether it ran at all.
        const execution = await context.prisma.automationExecution.findFirst({
          where: { projectId: scope.projectId },
        });
        expect(execution?.status).toBe('SKIPPED');
      });

      it('leaves a rule with a single branch exactly as it was', async () => {
        /*
         * The regression that matters most: every canvas rule written before
         * branches became rows has one condition under its trigger, and "first
         * match wins" over a list of one has to mean what it always did.
         */
        const scope = await setupScope();

        await publishGraph(scope, [trigger, ...row('r1', matches, assign(scope), 1)]);

        expect(await assigneeAfterRun(scope)).toBe(scope.owner.userId);
      });

      it('leaves a single branch that does not hold exactly as it was', async () => {
        const scope = await setupScope();

        await publishGraph(scope, [trigger, ...row('r1', misses, assign(scope), 1)]);

        expect(await assigneeAfterRun(scope)).toBeNull();
      });
    });
  });

  describe('the graph endpoints', () => {
    const draftWithNodes = async (scope: Scope, nodes: Record<string, unknown>[]) => {
      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Graph probe', triggerType: 'TASK_MOVED_TO_SECTION', nodes })
        .expect(201);

      return created.body.data.id as string;
    };

    const readGraph = async (scope: Scope, ruleId: string) => {
      const response = await request(server())
        .get(`${rulesUrl(scope)}/${ruleId}/graph`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      return response.body.data.graph as {
        nodes: {
          id: string;
          type: string;
          parentId: string | null;
          position: { x: number; y: number };
        }[];
        edges: { source: string; target: string; kind: string }[];
      };
    };

    const check = async (scope: Scope, ruleId: string, body: Record<string, unknown>) => {
      const response = await request(server())
        .post(`${rulesUrl(scope)}/${ruleId}/validate`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send(body)
        .expect(200);

      return response.body.data as {
        publishable: boolean;
        issues: { level: string; message: string }[];
      };
    };

    it('lays out a rule built before the canvas existed', async () => {
      /*
       * Every node of an old rule sits at (0, 0) — the columns are non-nullable
       * with a zero default, so there is no telling "never placed" from "placed
       * at the origin". Drawn literally they would stack on top of each other,
       * and an existing rule would look broken rather than un-arranged.
       */
      const scope = await setupScope();
      const ruleId = await draftWithNodes(scope, [
        { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
        { nodeType: 'CONDITION', subtype: 'FIELD_COMPARISON' },
        { nodeType: 'ACTION', subtype: 'ASSIGN_USER' },
      ]);

      const xs = (await readGraph(scope, ruleId)).nodes.map((node) => node.position.x);

      expect(new Set(xs).size).toBe(3);
      expect(xs[0]).toBeLessThan(xs[1] as number);
      expect(xs[1]).toBeLessThan(xs[2] as number);
    });

    it('keeps positions somebody actually chose', async () => {
      const scope = await setupScope();
      const ruleId = await draftWithNodes(scope, [
        {
          id: 'trigger-1',
          nodeType: 'TRIGGER',
          subtype: 'TASK_MOVED_TO_SECTION',
          position: { x: 123, y: 456 },
        },
      ]);

      expect((await readGraph(scope, ruleId)).nodes[0]?.position).toEqual({ x: 123, y: 456 });
    });

    it('derives an edge from each parent, and maps client ids to real ones', async () => {
      // No edge table: parentNodeId already says what an edge row would, and
      // keeping both is how two answers to one question start disagreeing. The
      // builder's own ids never become database keys — one that did would let a
      // caller point a parent at a row it does not own.
      const scope = await setupScope();
      const ruleId = await draftWithNodes(scope, [
        { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
        { id: 'a', nodeType: 'ACTION', subtype: 'ASSIGN_USER', parentId: 't' },
      ]);

      const { nodes, edges } = await readGraph(scope, ruleId);
      const trigger = nodes.find((node) => node.type === 'TRIGGER');
      const action = nodes.find((node) => node.type === 'ACTION');

      expect(edges).toHaveLength(1);
      expect(edges[0]).toMatchObject({ source: trigger?.id, target: action?.id, kind: 'DEFAULT' });
      expect(action?.parentId).toBe(trigger?.id);
      expect(trigger?.id).not.toBe('t');
    });

    it('reports why a graph cannot be published, without saving it', async () => {
      const scope = await setupScope();
      const ruleId = await draftWithNodes(scope, []);

      const result = await check(scope, ruleId, { name: '', nodes: [] });

      expect(result.publishable).toBe(false);
      expect(result.issues.map((issue) => issue.message)).toEqual(
        expect.arrayContaining(['Give the rule a name.', 'Add at least one action.']),
      );
    });

    it('asks a Wait step how long, now that the runner waits', async () => {
      const scope = await setupScope();
      const ruleId = await draftWithNodes(scope, []);
      const withWait = (configuration: Record<string, unknown>) =>
        check(scope, ruleId, {
          name: 'Has a delay',
          nodes: [
            { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_CREATED', parentId: null },
            { id: 'd', nodeType: 'DELAY', subtype: 'DELAY', parentId: 't', configuration },
            {
              id: 'a',
              nodeType: 'ACTION',
              subtype: 'ASSIGN_USER',
              parentId: 'd',
              configuration: { userId: scope.owner.userId },
            },
          ],
        });

      const unset = await withWait({});
      expect(unset.publishable).toBe(false);
      expect(unset.issues.map((issue) => issue.message)).toContain(
        'Choose minutes, hours or days.',
      );

      const set = await withWait({ amount: 2, unit: 'DAYS' });
      expect(set.issues.map((issue) => issue.message)).not.toContain(
        'Choose minutes, hours or days.',
      );
    });

    it('accepts a branch, now that the runner takes one arm', async () => {
      const scope = await setupScope();
      const ruleId = await draftWithNodes(scope, []);

      const result = await check(scope, ruleId, {
        name: 'Has a branch',
        nodes: [
          { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_CREATED', parentId: null },
          {
            id: 'b',
            nodeType: 'BRANCH',
            subtype: 'FIELD_COMPARISON',
            parentId: 't',
            configuration: { field: 'priority', operator: 'EQUALS', value: 'HIGH' },
          },
          {
            id: 'm',
            nodeType: 'ACTION',
            subtype: 'ASSIGN_USER',
            parentId: 'b',
            branchKey: 'match',
            configuration: { userId: scope.owner.userId },
          },
        ],
      });

      expect(result.issues.map((issue) => issue.message)).not.toContain(
        'This step type cannot run yet.',
      );
    });

    it('warns rather than refuses when an action can re-fire its own trigger', async () => {
      // Occasionally what somebody means, and the runner already has depth
      // limits and correlation ids. Refusing would block a legitimate rule to
      // prevent a survivable one.
      const scope = await setupScope();
      const ruleId = await draftWithNodes(scope, []);

      const result = await check(scope, ruleId, {
        name: 'Loop risk',
        nodes: [
          { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_STATUS_CHANGED', parentId: null },
          // With a status chosen: the warning is about the loop, and a step
          // missing its setting is refused on its own account.
          {
            id: 'a',
            nodeType: 'ACTION',
            subtype: 'UPDATE_STATUS',
            parentId: 't',
            configuration: { statusDefinitionId: 'IN_PROGRESS' },
          },
        ],
      });

      expect(result.publishable).toBe(true);
      expect(
        result.issues.filter((issue) => issue.level === 'WARNING').map((issue) => issue.message),
      ).toContain('This action can set off the same trigger again.');
    });

    it('refuses a graph naming a section from another project', async () => {
      const scope = await setupScope();
      const other = await setupScope();
      const ruleId = await draftWithNodes(scope, []);

      const result = await check(scope, ruleId, {
        name: 'Cross-project',
        nodes: [
          { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_CREATED', parentId: null },
          {
            id: 'a',
            nodeType: 'ACTION',
            subtype: 'MOVE_TO_SECTION',
            parentId: 't',
            configuration: { sectionId: other.sectionId },
          },
        ],
      });

      expect(result.issues.map((issue) => issue.message)).toContain(
        'That section is no longer in this project.',
      );
    });

    it('refuses a move to this project, to another workspace, or into a section elsewhere', async () => {
      /*
       * A move names another project and, optionally, a section of *that*
       * one. The rule's own project is not a destination, a project in
       * another workspace is a tenant boundary, and a section that is not
       * in the chosen project is the same reach one step down.
       */
      const scope = await setupScope();
      const other = await setupScope();
      const ruleId = await draftWithNodes(scope, []);

      const move = (configuration: Record<string, unknown>) =>
        check(scope, ruleId, {
          name: 'Hand-off',
          nodes: [
            { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_CREATED', parentId: null },
            {
              id: 'a',
              nodeType: 'ACTION',
              subtype: 'MOVE_TO_PROJECT',
              parentId: 't',
              configuration,
            },
          ],
        });

      const own = await move({ projectId: scope.projectId });
      expect(own.issues.map((issue) => issue.message)).toContain(
        'The task is already in this project — choose another one.',
      );

      const foreign = await move({ projectId: other.projectId });
      expect(foreign.issues.map((issue) => issue.message)).toContain(
        'That project is no longer in this workspace.',
      );

      const sibling = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Renewals' })
        .expect(201);

      const strayed = await move({
        projectId: sibling.body.data.id as string,
        targetSectionId: scope.sectionId,
      });
      expect(strayed.issues.map((issue) => issue.message)).toContain(
        'That section is no longer in the chosen project.',
      );

      const sound = await move({
        projectId: sibling.body.data.id as string,
        targetSectionId: (sibling.body.data.sections as { id: string }[])[1]?.id,
      });
      expect(sound.publishable).toBe(true);
    });

    it('refuses a subtask assigned to an outsider, or due on a day that is not one', async () => {
      /*
       * Each row's assignee is a reference like the assign action's, and a
       * rule assigning a subtask to somebody outside the workspace is a reach
       * across a tenant boundary, not a broken rule. The date is refused here
       * because the runner would fail on it every time the rule ran.
       */
      const scope = await setupScope();
      const other = await setupScope();
      const ruleId = await draftWithNodes(scope, []);

      const result = await check(scope, ruleId, {
        name: 'Checklist',
        nodes: [
          { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_CREATED', parentId: null },
          {
            id: 'a',
            nodeType: 'ACTION',
            subtype: 'CREATE_SUBTASK',
            parentId: 't',
            configuration: {
              subtasks: [
                { title: 'Review', assigneeId: other.owner.userId },
                { title: 'Sign off', dueDate: 'next Tuesday' },
              ],
            },
          },
        ],
      });

      expect(result.publishable).toBe(false);
      expect(result.issues.map((issue) => issue.message)).toEqual(
        expect.arrayContaining([
          'That person is no longer a member of this workspace.',
          'A subtask’s due date is not a real date.',
        ]),
      );
    });
  });

  describe('authoring', () => {
    it('creates a rule as a draft', async () => {
      const scope = await setupScope();

      const response = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Probe', triggerType: 'TASK_CREATED' })
        .expect(201);

      expect(response.body.data.status).toBe('DRAFT');
      expect(response.body.data.publishedAt).toBeNull();
    });

    /*
     * Stronger than the service defaulting to DRAFT: `status` is not an
     * accepted input at all, so there is no request that could ask for a rule
     * to start live. Publishing is the only way, and it validates.
     */
    it('does not accept a status on create', async () => {
      const scope = await setupScope();

      await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Probe', triggerType: 'TASK_CREATED', status: 'ACTIVE' })
        .expect(422);
    });

    /*
     * Each of these fails silently at run time otherwise — a rule with no
     * action does nothing, and one naming a deleted section never matches.
     */
    it('refuses to publish a rule with no action', async () => {
      const scope = await setupScope();

      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Empty', triggerType: 'TASK_CREATED' })
        .expect(201);

      const response = await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(400);

      expect(response.body.error.details.problems.join(' ')).toMatch(/at least one action/i);
    });

    it('refuses to publish an action the engine cannot run', async () => {
      const scope = await setupScope();

      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'Future',
          triggerType: 'TASK_CREATED',
          nodes: [{ nodeType: 'ACTION', subtype: 'DELAY', configuration: {} }],
        })
        .expect(201);

      await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(400);
    });

    it('keeps ticket rules to what a ticket can do, and task rules to tasks', async () => {
      const scope = await setupScope();
      const publish = async (
        triggerType: string,
        nodes: Record<string, unknown>[],
        expected: number,
      ) => {
        const created = await request(server())
          .post(rulesUrl(scope))
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ name: 'Rule', triggerType, nodes })
          .expect(201);
        return request(server())
          .post(`${rulesUrl(scope)}/${created.body.data.id as string}/publish`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .expect(expected);
      };

      // A ticket has no subtasks.
      const subtasks = await publish(
        'TICKET_CREATED',
        [
          { nodeType: 'TRIGGER', subtype: 'TICKET_CREATED', configuration: {} },
          { nodeType: 'ACTION', subtype: 'CREATE_SUBTASK', configuration: { subtasks: ['Look'] } },
        ],
        400,
      );
      expect(subtasks.body.error.details.problems.join(' ')).toMatch(/ticket rule cannot do this/i);

      // A task has no ticket status.
      const status = await publish(
        'TASK_CREATED',
        [
          { nodeType: 'TRIGGER', subtype: 'TASK_CREATED', configuration: {} },
          {
            nodeType: 'ACTION',
            subtype: 'SET_TICKET_STATUS',
            configuration: { status: 'TRIAGED' },
          },
        ],
        400,
      );
      expect(status.body.error.details.problems.join(' ')).toMatch(/choose a ticket trigger/i);

      // A ticket is checked with "Ticket is…", and its settings must be whole.
      const check = await publish(
        'TICKET_CREATED',
        [
          { nodeType: 'TRIGGER', subtype: 'TICKET_CREATED', configuration: {} },
          {
            nodeType: 'CONDITION',
            subtype: 'FIELD_COMPARISON',
            configuration: { field: 'ticket.type', operator: 'IS', value: 'PIZZA' },
          },
          { nodeType: 'ACTION', subtype: 'UNASSIGN_USER', configuration: {} },
        ],
        400,
      );
      expect(check.body.error.details.problems.join(' ')).toMatch(/not a value/i);

      await publish(
        'TICKET_CREATED',
        [
          { nodeType: 'TRIGGER', subtype: 'TICKET_CREATED', configuration: {} },
          {
            nodeType: 'ACTION',
            subtype: 'ASSIGN_USER',
            configuration: { userId: scope.owner.userId },
          },
        ],
        200,
      );
    });

    it('runs a ticket rule: checks the ticket, then triages it', async () => {
      const scope = await setupScope();
      await joinProject(scope);
      const ticketsUrl = url(`/workspaces/${scope.workspaceId}/tickets`);
      const report = async (title: string, type: string) =>
        (
          await request(server())
            .post(ticketsUrl)
            .set('Authorization', `Bearer ${scope.owner.token}`)
            .send({ title, projectId: scope.projectId, type, priority: 'LOW' })
            .expect(201)
        ).body.data as { id: string; key: string };

      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'Triage bugs',
          triggerType: 'TICKET_CREATED',
          nodes: [
            { id: 't', nodeType: 'TRIGGER', subtype: 'TICKET_CREATED', parentId: null },
            {
              id: 'c',
              nodeType: 'CONDITION',
              subtype: 'FIELD_COMPARISON',
              parentId: 't',
              configuration: {
                field: 'ticket.type',
                operator: 'IS_ONE_OF',
                value: ['BUG', 'INCIDENT'],
              },
            },
            {
              id: 'a1',
              nodeType: 'ACTION',
              subtype: 'ASSIGN_USER',
              parentId: 'c',
              configuration: { userId: scope.member.userId },
            },
            {
              id: 'a2',
              nodeType: 'ACTION',
              subtype: 'SET_TICKET_STATUS',
              parentId: 'a1',
              configuration: { status: 'TRIAGED' },
            },
            {
              id: 'a3',
              nodeType: 'ACTION',
              subtype: 'SET_TICKET_PRIORITY',
              parentId: 'a2',
              configuration: { priority: 'HIGH' },
            },
            {
              id: 'a4',
              nodeType: 'ACTION',
              subtype: 'MOVE_TO_SECTION',
              parentId: 'a3',
              configuration: { sectionId: scope.otherSectionId },
            },
            {
              id: 'a5',
              nodeType: 'ACTION',
              subtype: 'ADD_COMMENT',
              parentId: 'a4',
              configuration: { body: 'Triaged {{task.name}}' },
            },
            {
              id: 'a6',
              nodeType: 'ACTION',
              subtype: 'CREATE_TASK',
              parentId: 'a5',
              configuration: { title: 'Fix {{task.name}}' },
            },
          ],
        })
        .expect(201);
      await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id as string}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      const bug = await report('Login fails', 'BUG');
      const ticketEvent = (entityId: string) => ({
        ...moveEvent(scope),
        trigger: 'TICKET_CREATED' as const,
        entityType: 'TICKET' as const,
        entityId,
        after: { status: 'OPEN' },
      });

      const result = await runner.handle(ticketEvent(bug.id));
      expect(result.executed).toBe(1);
      // Its change of status is raised for the next rule, about the ticket; the
      // task it created is announced as any new task is.
      expect(result.events).toEqual([
        expect.objectContaining({
          trigger: 'TICKET_STATUS_CHANGED',
          entityType: 'TICKET',
          entityId: bug.id,
          after: { status: 'TRIAGED' },
        }),
        expect.objectContaining({ trigger: 'TASK_CREATED', entityType: 'TASK' }),
      ]);

      const after = await context.prisma.ticket.findUniqueOrThrow({ where: { id: bug.id } });
      expect(after).toMatchObject({
        assigneeId: scope.member.userId,
        status: 'TRIAGED',
        priority: 'HIGH',
        sectionId: scope.otherSectionId,
      });
      const comment = await context.prisma.comment.findFirstOrThrow({
        where: { ticketId: bug.id },
      });
      expect(comment.body).toBe(`Triaged ${bug.key} Login fails`);
      const task = await context.prisma.task.findFirst({
        where: { title: `Fix ${bug.key} Login fails` },
      });
      expect(task?.projectId).toBe(scope.projectId);
      // The assignee follows the ticket now.
      expect(
        await context.prisma.follower.count({
          where: { ticketId: bug.id, userId: scope.member.userId },
        }),
      ).toBe(1);

      // A question is not a bug: the condition holds it back.
      const question = await report('How do I export?', 'QUESTION');
      const skipped = await runner.handle(ticketEvent(question.id));
      expect(skipped.executed).toBe(0);
      expect(
        (await context.prisma.ticket.findUniqueOrThrow({ where: { id: question.id } })).status,
      ).toBe('OPEN');
    });

    it('fires "ticket status changes to" only for that status, and ignores a ticket in task rules', async () => {
      const scope = await setupScope();
      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'Close resolved',
          triggerType: 'TICKET_STATUS_CHANGED',
          triggerConfig: { status: 'RESOLVED' },
          nodes: [
            {
              nodeType: 'TRIGGER',
              subtype: 'TICKET_STATUS_CHANGED',
              configuration: { status: 'RESOLVED' },
            },
            {
              nodeType: 'ACTION',
              subtype: 'SET_TICKET_STATUS',
              configuration: { status: 'CLOSED' },
            },
          ],
        })
        .expect(201);
      await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id as string}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      const ticket = (
        await request(server())
          .post(url(`/workspaces/${scope.workspaceId}/tickets`))
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({ title: 'Printer jam', projectId: scope.projectId })
          .expect(201)
      ).body.data as { id: string };
      const statusEvent = (status: string) => ({
        ...moveEvent(scope),
        trigger: 'TICKET_STATUS_CHANGED' as const,
        entityType: 'TICKET' as const,
        entityId: ticket.id,
        before: { status: 'OPEN' },
        after: { status },
      });

      expect((await runner.handle(statusEvent('WAITING'))).executed).toBe(0);
      expect((await runner.handle(statusEvent('RESOLVED'))).executed).toBe(1);
      const closed = await context.prisma.ticket.findUniqueOrThrow({ where: { id: ticket.id } });
      expect(closed.status).toBe('CLOSED');
      // Closing stamps resolution and closure, as a person's change does.
      expect(closed.resolvedAt).not.toBeNull();
      expect(closed.closedAt).not.toBeNull();

      // A ticket dragged on a board raises the task trigger; task rules ignore it.
      const ignored = await runner.handle({
        ...moveEvent(scope),
        entityType: 'TICKET' as const,
        entityId: ticket.id,
      });
      expect(ignored).toMatchObject({ executed: 0, skipped: 0 });
    });

    /*
     * The endpoint refuses what the form will not build.
     *
     * Every fault below is one the builder counts as a problem and disables
     * Publish for, and every one of them used to publish anyway: `publish` ran a
     * shorter check of its own that knew about a missing action and an unknown
     * subtype and nothing else. So a rule posted straight to this route went
     * ACTIVE carrying a section from another project, or a comparison the field
     * cannot be asked — and the runner then failed that action on every event.
     *
     * Which is the point of asserting it here rather than through the panel: a
     * greyed-out button is not a refusal, it is the part somebody can see.
     */
    describe('refusing what the builder refuses', () => {
      const draft = async (scope: Scope, nodes: Record<string, unknown>[]) => {
        const created = await request(server())
          .post(rulesUrl(scope))
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .send({
            name: 'Posted straight to the endpoint',
            triggerType: 'TASK_MOVED_TO_SECTION',
            triggerConfig: { sectionId: scope.sectionId },
            nodes,
          })
          .expect(201);

        return created.body.data.id as string;
      };

      /** Why publish refused, as one string to match against. */
      const refusal = async (scope: Scope, ruleId: string) => {
        const response = await request(server())
          .post(`${rulesUrl(scope)}/${ruleId}/publish`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .expect(400);

        return (response.body.error.details.problems as string[]).join(' ');
      };

      it('gives each fault once, in one voice', async () => {
        /*
         * The two halves used to overlap. `AutomationsService` counted the
         * actions and so did the structural check, in different words — so an
         * empty rule came back saying "Add at least one action." and "Add at
         * least one action — a rule with none would do nothing.", which reads
         * as two problems to fix rather than one said twice.
         *
         * Asserted as the exact list rather than a match, because the absence
         * of the second sentence is the whole point: a `toContain` would go on
         * passing the day something starts double-reporting again.
         */
        const scope = await setupScope();
        const ruleId = await draft(scope, []);

        const response = await request(server())
          .post(`${rulesUrl(scope)}/${ruleId}/publish`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .expect(400);

        expect(response.body.error.details.problems).toEqual([
          'Choose what starts this rule.',
          'Add at least one action.',
        ]);
      });

      it('refuses a computed date on a field that cannot hold one', async () => {
        const scope = await setupScope();

        const text = await context.prisma.customField.create({
          data: {
            workspaceId: scope.workspaceId,
            name: 'Notes',
            type: 'TEXT',
            projects: { create: { projectId: scope.projectId } },
          },
        });

        const ruleId = await draft(scope, [
          { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
          {
            id: 'a',
            nodeType: 'ACTION',
            subtype: 'SET_CUSTOM_FIELD',
            parentId: 't',
            configuration: { customFieldId: text.id, value: { token: 'TRIGGER_DATE' } },
          },
        ]);

        expect(await refusal(scope, ruleId)).toMatch(/date field/);
      });

      it('refuses an action naming a section from another project', async () => {
        // Not merely a broken rule: a section from somewhere else is a way of
        // reaching across a tenant boundary, and it has to be refused by the
        // endpoint rather than by the list the panel happened to offer.
        const scope = await setupScope();
        const other = await setupScope();

        const ruleId = await draft(scope, [
          { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
          {
            id: 'a',
            nodeType: 'ACTION',
            subtype: 'MOVE_TO_SECTION',
            parentId: 't',
            configuration: { sectionId: other.sectionId },
          },
        ]);

        expect(await refusal(scope, ruleId)).toMatch(/no longer in this project/);
      });

      it('refuses a comparison the field cannot be asked', async () => {
        // "Due date contains…" is a question with no answer: the evaluator reads
        // it as an unknown operator and returns false, so the rule publishes
        // cleanly and can never fire — nothing anywhere reports a failure.
        const scope = await setupScope();

        const ruleId = await draft(scope, [
          { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
          {
            id: 'c',
            nodeType: 'CONDITION',
            subtype: 'FIELD_COMPARISON',
            parentId: 't',
            configuration: { field: 'dueDate', operator: 'CONTAINS', value: 'soon' },
          },
          {
            id: 'a',
            nodeType: 'ACTION',
            subtype: 'ASSIGN_USER',
            parentId: 'c',
            configuration: { userId: scope.owner.userId },
          },
        ]);

        expect(await refusal(scope, ruleId)).toMatch(/cannot be used with this kind of field/);
      });

      it('refuses a step nothing connects to, in a rule that has parentage', async () => {
        const scope = await setupScope();

        const ruleId = await draft(scope, [
          { id: 't', nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', parentId: null },
          {
            id: 'a',
            nodeType: 'ACTION',
            subtype: 'ASSIGN_USER',
            parentId: 't',
            configuration: { userId: scope.owner.userId },
          },
          {
            id: 'stranded',
            nodeType: 'ACTION',
            subtype: 'UPDATE_PRIORITY',
            parentId: null,
            configuration: { priority: 'LOW' },
          },
        ]);

        expect(await refusal(scope, ruleId)).toMatch(/not connected to anything/);
      });

      it('still publishes a rule from before the canvas, where nothing is parented', async () => {
        /*
         * The deliberate exception, and the reason the check above says "in a
         * rule that has parentage".
         *
         * Every node of a pre-canvas rule has a null parent, and the runner
         * reads that shape as "every condition must hold, then every action
         * runs" — it tells the two apart by whether a single parent link exists.
         * Refusing it as disconnected would strand every rule written before the
         * canvas, for being the shape it was always allowed to have.
         */
        const scope = await setupScope();

        const ruleId = await draft(scope, [
          { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' },
          {
            nodeType: 'CONDITION',
            subtype: 'FIELD_COMPARISON',
            configuration: { field: 'title', operator: 'CONTAINS', value: 'task' },
          },
          {
            nodeType: 'ACTION',
            subtype: 'ASSIGN_USER',
            configuration: { userId: scope.owner.userId },
          },
        ]);

        await request(server())
          .post(`${rulesUrl(scope)}/${ruleId}/publish`)
          .set('Authorization', `Bearer ${scope.owner.token}`)
          .expect(200);
      });
    });

    it('publishes a valid rule', async () => {
      const scope = await setupScope();
      const ruleId = await publishedRule(scope);

      const rule = await request(server())
        .get(`${rulesUrl(scope)}/${ruleId}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(rule.body.data.status).toBe('ACTIVE');
      expect(rule.body.data.publishedAt).not.toBeNull();
    });

    it('lists only the rules watching a given section', async () => {
      const scope = await setupScope();
      await publishedRule(scope);

      const matching = await request(server())
        .get(`${rulesUrl(scope)}?sectionId=${scope.sectionId}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      const other = await request(server())
        .get(`${rulesUrl(scope)}?sectionId=${scope.otherSectionId}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(matching.body.data).toHaveLength(1);
      expect(other.body.data).toHaveLength(0);
    });

    it('keeps a rule under its section when only a condition names it', async () => {
      /*
       * The rule a section's lightning menu starts: the trigger came from the
       * click, and so did a "Section is…" check. Somebody then changed the
       * trigger to "task completed" — the section is no longer on the trigger
       * but the check still says which section the rule is about. It used to
       * vanish from the section's list while staying on the project's.
       */
      const scope = await setupScope();

      await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'When done in triage',
          triggerType: 'TASK_COMPLETED',
          triggerConfig: {},
          nodes: [
            { nodeType: 'TRIGGER', subtype: 'TASK_COMPLETED', configuration: {} },
            {
              nodeType: 'CONDITION',
              subtype: 'FIELD_COMPARISON',
              configuration: { field: 'sectionId', operator: 'EQUALS', value: scope.sectionId },
            },
            {
              nodeType: 'ACTION',
              subtype: 'MOVE_TO_SECTION',
              configuration: { sectionId: scope.otherSectionId },
            },
          ],
        })
        .expect(201);

      const matching = await request(server())
        .get(`${rulesUrl(scope)}?sectionId=${scope.sectionId}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);
      // Where the rule sends tasks is not where it lives.
      const destination = await request(server())
        .get(`${rulesUrl(scope)}?sectionId=${scope.otherSectionId}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(matching.body.data.map((rule: { name: string }) => rule.name)).toEqual([
        'When done in triage',
      ]);
      expect(destination.body.data).toHaveLength(0);
    });

    it('refuses a member without the manager role', async () => {
      const scope = await setupScope();

      await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.member.token}`)
        .send({ name: 'Sneaky', triggerType: 'TASK_CREATED' })
        .expect(403);
    });

    it('does not reach across workspaces', async () => {
      const scope = await setupScope();
      const other = await setupScope();
      const theirs = await publishedRule(other);

      await request(server())
        .get(`${rulesUrl(scope)}/${theirs}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(404);
    });

    it('archives a rule that has run, deletes a draft', async () => {
      const scope = await setupScope();

      const draft = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Never ran', triggerType: 'TASK_CREATED' })
        .expect(201);

      const deleted = await request(server())
        .delete(`${rulesUrl(scope)}/${draft.body.data.id}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(deleted.body.data).toEqual({ deleted: true, archived: false });

      const published = await publishedRule(scope);
      const archived = await request(server())
        .delete(`${rulesUrl(scope)}/${published}`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      expect(archived.body.data).toEqual({ deleted: false, archived: true });
    });
  });

  // -------------------------------------------------------------------------
  describe('execution', () => {
    it('pages the run history newest first, with the page numbers in meta', async () => {
      const scope = await setupScope();
      const ruleId = await publishedRule(scope);
      const base = Date.UTC(2026, 9, 1);
      await context.prisma.automationExecution.createMany({
        data: Array.from({ length: 30 }, (_, index) => ({
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          ruleId,
          status: 'COMPLETED' as const,
          triggerType: 'TASK_MOVED_TO_SECTION',
          correlationId: randomUUID(),
          startedAt: new Date(base + index * 60_000),
        })),
      });
      const history = (query: string) =>
        request(server())
          .get(`${rulesUrl(scope)}/${ruleId}/executions${query}`)
          .set('Authorization', `Bearer ${scope.member.token}`)
          .expect(200);

      // No page asked for: the 25 newest, as the history always showed.
      const first = await history('');
      expect(first.body.data).toHaveLength(25);
      expect(first.body.meta).toEqual({ page: 1, limit: 25, total: 30, totalPages: 2 });
      expect(new Date(first.body.data[0].startedAt).getTime()).toBe(base + 29 * 60_000);

      const second = await history('?page=2');
      expect(second.body.data).toHaveLength(5);
      const seen = new Set(first.body.data.map((row: { id: string }) => row.id));
      expect(second.body.data.some((row: { id: string }) => seen.has(row.id))).toBe(false);
      expect(new Date(second.body.data[4].startedAt).getTime()).toBe(base);

      await request(server())
        .get(`${rulesUrl(scope)}/${ruleId}/executions?limit=500`)
        .set('Authorization', `Bearer ${scope.member.token}`)
        .expect(422);
    });

    it('runs a matching rule and performs its action', async () => {
      const scope = await setupScope();
      const ruleId = await publishedRule(scope);

      const result = await runner.handle(moveEvent(scope));

      expect(result.executed).toBe(1);

      const task = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
      expect(task.assigneeId).toBe(scope.owner.userId);

      const execution = await context.prisma.automationExecution.findFirstOrThrow({
        where: { ruleId },
      });
      expect(execution.status).toBe('COMPLETED');
    });

    it('writes a log for every action attempted', async () => {
      const scope = await setupScope();
      const ruleId = await publishedRule(scope);

      await runner.handle(moveEvent(scope));

      const logs = await context.prisma.automationExecutionLog.findMany({
        where: { execution: { ruleId } },
      });

      expect(logs).toHaveLength(1);
      expect(logs[0]?.succeeded).toBe(true);
      expect(logs[0]?.subtype).toBe('ASSIGN_USER');
    });

    it('names the rule in the activity feed', async () => {
      const scope = await setupScope();
      await publishedRule(scope);

      await runner.handle(moveEvent(scope));

      const activity = await context.prisma.activityLog.findFirst({
        where: { entityId: scope.taskId, summary: { contains: 'Automation' } },
      });

      expect(activity?.summary).toContain('Assign on arrival');
    });

    it('does not run when the trigger names a different section', async () => {
      const scope = await setupScope();
      await publishedRule(scope);

      const result = await runner.handle(
        moveEvent(scope, { after: { sectionId: scope.otherSectionId } }),
      );

      expect(result.executed).toBe(0);
    });

    /*
     * A rule whose conditions do not hold has not failed; it does not apply.
     * The history has to distinguish the two.
     */
    it('skips with a reason when a condition does not hold', async () => {
      const scope = await setupScope();
      const ruleId = await publishedRule(scope, {
        nodes: [
          { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', configuration: {} },
          {
            nodeType: 'CONDITION',
            subtype: 'priority',
            configuration: { field: 'priority', operator: 'EQUALS', value: 'CRITICAL' },
          },
          {
            nodeType: 'ACTION',
            subtype: 'ASSIGN_USER',
            configuration: { userId: scope.owner.userId },
          },
        ],
      });

      await runner.handle(moveEvent(scope));

      const execution = await context.prisma.automationExecution.findFirstOrThrow({
        where: { ruleId },
      });
      expect(execution.status).toBe('SKIPPED');
      expect(execution.skippedReason).toMatch(/condition not met/i);

      const task = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
      expect(task.assigneeId).toBeNull();
    });

    it('does not run a paused rule', async () => {
      const scope = await setupScope();
      const ruleId = await publishedRule(scope);

      await request(server())
        .post(`${rulesUrl(scope)}/${ruleId}/pause`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      const result = await runner.handle(moveEvent(scope));

      expect(result.executed).toBe(0);
    });

    it('fails an action loudly rather than reporting a false success', async () => {
      const scope = await setupScope();
      const stranger = await registerUser('Stranger');

      // Published with a valid member, then the target is swapped for someone
      // outside the workspace — which is what happens when a person leaves.
      const ruleId = await publishedRule(scope);
      const live = await context.prisma.automationRule.findUniqueOrThrow({ where: { id: ruleId } });
      const version = await context.prisma.automationRuleVersion.findUniqueOrThrow({
        where: { id: live.publishedVersionId ?? '' },
      });
      await context.prisma.automationRuleVersion.update({
        where: { id: version.id },
        data: {
          nodes: (version.nodes as { subtype: string }[]).map((node) =>
            node.subtype === 'ASSIGN_USER'
              ? { ...node, configuration: { userId: stranger.userId } }
              : node,
          ),
        },
      });

      await runner.handle(moveEvent(scope));

      const execution = await context.prisma.automationExecution.findFirstOrThrow({
        where: { ruleId },
      });
      expect(execution.status).toBe('FAILED');

      const log = await context.prisma.automationExecutionLog.findFirstOrThrow({
        where: { execution: { ruleId } },
      });
      expect(log.succeeded).toBe(false);
      expect(log.message).toMatch(/no longer in this workspace/i);
    });

    it('gives no work to someone in the workspace but not in the project', async () => {
      // As the picker never offers them: a rule may not hand them the task either.
      const scope = await setupScope();
      const ruleId = await publishedRule(scope);
      const live = await context.prisma.automationRule.findUniqueOrThrow({ where: { id: ruleId } });
      const version = await context.prisma.automationRuleVersion.findUniqueOrThrow({
        where: { id: live.publishedVersionId ?? '' },
      });
      await context.prisma.automationRuleVersion.update({
        where: { id: version.id },
        data: {
          nodes: (version.nodes as { subtype: string }[]).map((node) =>
            node.subtype === 'ASSIGN_USER'
              ? { ...node, configuration: { userId: scope.member.userId } }
              : node,
          ),
        },
      });

      await runner.handle(moveEvent(scope));

      const task = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
      expect(task.assigneeId).not.toBe(scope.member.userId);
      const log = await context.prisma.automationExecutionLog.findFirstOrThrow({
        where: { execution: { ruleId } },
      });
      expect(log.succeeded).toBe(false);
      expect(log.message).toBe('That person is not a member of this project.');
    });
  });

  // -------------------------------------------------------------------------
  describe('loop protection', () => {
    it('stops a chain at the depth limit and says why', async () => {
      const scope = await setupScope();
      const ruleId = await publishedRule(scope);

      const result = await runner.handle(moveEvent(scope, { depth: MAX_AUTOMATION_DEPTH }));

      expect(result.executed).toBe(0);

      const execution = await context.prisma.automationExecution.findFirstOrThrow({
        where: { ruleId },
      });
      expect(execution.status).toBe('SKIPPED');
      expect(execution.skippedReason).toMatch(/depth limit/i);
    });

    /* The commonest loop: a rule reacting to its own write. */
    it('never lets a rule react to a change it made', async () => {
      const scope = await setupScope();
      const ruleId = await publishedRule(scope);

      const result = await runner.handle(moveEvent(scope, { causedByRuleId: ruleId }));

      expect(result.executed).toBe(0);
      expect(await context.prisma.automationExecution.count({ where: { ruleId } })).toBe(0);
    });

    it('carries one correlation id across a chain', async () => {
      const scope = await setupScope();
      const ruleId = await publishedRule(scope);
      const correlationId = '019fc8d5-0000-7000-8000-00000000abcd';

      await runner.handle(moveEvent(scope, { correlationId }));

      const execution = await context.prisma.automationExecution.findFirstOrThrow({
        where: { ruleId },
      });
      expect(execution.correlationId).toBe(correlationId);
    });
  });

  // -------------------------------------------------------------------------
  /**
   * One rule setting off another.
   *
   * Driven the way the processor drives it — `handle`, then feed what came
   * back in again — because the worker is a separate process the e2e app does
   * not start. What is pinned is the contract between the two: every change a
   * rule makes comes back as the event a person making that change would have
   * raised, tagged so the guards at the top of `handle` can read it on the
   * next hop.
   */
  describe('chaining', () => {
    const trigger = { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION' };

    /** A published rule, scoped to a section, with the actions given. */
    const publishRule = async (
      scope: Scope,
      name: string,
      triggerConfig: Record<string, unknown>,
      actions: Record<string, unknown>[],
    ) => {
      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name,
          triggerType: 'TASK_MOVED_TO_SECTION',
          triggerConfig,
          nodes: [trigger, ...actions],
        })
        .expect(201);

      await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      return created.body.data.id as string;
    };

    /** The one event a run raised, or a failure that says how many it raised. */
    const soleEvent = (result: { events: AutomationEvent[] }): AutomationEvent => {
      expect(result.events).toHaveLength(1);

      return result.events[0] as AutomationEvent;
    };

    /**
     * A published "when completed, if in `from`, then…" rule — the flat shape
     * a rule started from a section's lightning menu keeps when its trigger is
     * changed to "task completed".
     */
    const publishCompletedRule = async (
      scope: Scope,
      name: string,
      from: string,
      actions: Record<string, unknown>[],
    ) => {
      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name,
          triggerType: 'TASK_COMPLETED',
          nodes: [
            { nodeType: 'TRIGGER', subtype: 'TASK_COMPLETED', configuration: {} },
            {
              nodeType: 'CONDITION',
              subtype: 'FIELD_COMPARISON',
              configuration: { field: 'sectionId', operator: 'IS', value: from },
            },
            ...actions,
          ],
        })
        .expect(201);

      await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      return created.body.data.id as string;
    };

    const moveTo = (sectionId: string) => ({
      nodeType: 'ACTION',
      subtype: 'MOVE_TO_SECTION',
      configuration: { sectionId },
    });

    /** The project's sections in column order; a new project has four. */
    const sectionIds = async (scope: Scope) => {
      const sections = await context.prisma.section.findMany({
        where: { projectId: scope.projectId },
        orderBy: { position: 'asc' },
        select: { id: true },
      });

      return sections.map((section) => section.id);
    };

    /** Ticks the task complete, and returns the event a person doing so raises. */
    const completeTask = async (scope: Scope) => {
      await context.prisma.task.update({
        where: { id: scope.taskId },
        data: { status: 'DONE', completedAt: new Date() },
      });

      return {
        ...moveEvent(scope),
        trigger: 'TASK_COMPLETED' as const,
        before: { status: 'TODO' },
        after: { status: 'DONE' },
      };
    };

    describe('several rules on one event', () => {
      it('judges every rule on the task as the event found it, not on a sibling rule’s write', async () => {
        /*
         * The report that found this. Four "when completed in this column,
         * move to the next" rules, one per column; ticking a task in the first
         * column landed it in the last. Each rule re-read the task before
         * checking its condition, so each saw the column the rule before it
         * had just written — all at depth zero, where no loop guard looks.
         */
        const scope = await setupScope();
        const [first = '', second = '', third = '', fourth = ''] = await sectionIds(scope);
        expect(fourth).not.toBe('');

        const opener = await publishCompletedRule(scope, 'First to second', first, [
          moveTo(second),
        ]);
        const middle = await publishCompletedRule(scope, 'Second to third', second, [
          moveTo(third),
        ]);
        const closer = await publishCompletedRule(scope, 'Third to fourth', third, [
          moveTo(fourth),
        ]);

        const result = await runner.handle(await completeTask(scope));

        expect(result).toMatchObject({ executed: 1, skipped: 2 });
        const task = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
        expect(task.sectionId).toBe(second);

        // The one move it did make reaches the next rule as an event of its
        // own, one hop deeper, where chaining and the depth limit can see it.
        expect(soleEvent(result)).toEqual(
          expect.objectContaining({
            trigger: 'TASK_MOVED_TO_SECTION',
            entityId: scope.taskId,
            depth: 1,
            causedByRuleId: opener,
            before: expect.objectContaining({ sectionId: first }),
            after: expect.objectContaining({ sectionId: second }),
          }),
        );

        const executions = new Map(
          (await context.prisma.automationExecution.findMany()).map((row) => [row.ruleId, row]),
        );
        expect(executions.get(opener)?.status).toBe('COMPLETED');
        expect(executions.get(middle)).toMatchObject({
          status: 'SKIPPED',
          skippedReason: expect.stringMatching(/condition not met/i),
        });
        expect(executions.get(closer)?.status).toBe('SKIPPED');
      });

      it('still runs every rule whose condition held, against the task as it now is', async () => {
        // The snapshot is for judging, not for writing: a second rule that
        // applies must act on what the first left, or the two would clobber
        // each other and the second's "before" would be a lie.
        const scope = await setupScope();
        const [first = '', second = ''] = await sectionIds(scope);

        await publishCompletedRule(scope, 'Move it on', first, [moveTo(second)]);
        await publishCompletedRule(scope, 'Raise it', first, [
          { nodeType: 'ACTION', subtype: 'UPDATE_PRIORITY', configuration: { priority: 'HIGH' } },
        ]);

        const result = await runner.handle(await completeTask(scope));

        expect(result).toMatchObject({ executed: 2, skipped: 0 });
        const task = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
        expect(task).toMatchObject({ sectionId: second, priority: 'HIGH' });

        expect(result.events.map((raised) => raised.trigger)).toEqual([
          'TASK_MOVED_TO_SECTION',
          'TASK_UPDATED',
          'TASK_PRIORITY_CHANGED',
        ]);
        // The priority change diffed against the moved task, not the morning's.
        expect(result.events[1]?.before).toEqual(expect.objectContaining({ sectionId: second }));
      });
    });

    it('lets a rule that moves a task set off the rule waiting in that section', async () => {
      /*
       * The report that found this. One rule moved a task to a section when a
       * field changed; another added a subtask when a task arrived there. The
       * second ran only when somebody dragged the task by hand, because a
       * rule's move announced nothing — so the two rules each worked, and
       * never together.
       */
      const scope = await setupScope();

      const mover = await publishRule(scope, 'Move along', { sectionId: scope.sectionId }, [
        {
          nodeType: 'ACTION',
          subtype: 'MOVE_TO_SECTION',
          configuration: { sectionId: scope.otherSectionId },
        },
      ]);
      const greeter = await publishRule(
        scope,
        'Add checklist',
        { sectionId: scope.otherSectionId },
        [
          {
            nodeType: 'ACTION',
            subtype: 'CREATE_SUBTASK',
            configuration: { subtasks: ['Review'] },
          },
        ],
      );

      const first = await runner.handle(moveEvent(scope));

      // The first hop: only the mover matched, and its move came back as the
      // event a drag into that section would have been — one hop deeper, on
      // the same thread, and naming the rule that did it.
      expect(first.executed).toBe(1);
      expect(soleEvent(first)).toEqual(
        expect.objectContaining({
          trigger: 'TASK_MOVED_TO_SECTION',
          entityType: 'TASK',
          entityId: scope.taskId,
          actorId: scope.owner.userId,
          before: expect.objectContaining({ sectionId: scope.sectionId }),
          after: expect.objectContaining({ sectionId: scope.otherSectionId }),
          correlationId: moveEvent(scope).correlationId,
          depth: 1,
          causedByRuleId: mover,
        }),
      );

      // The second hop, as the processor would deliver it.
      const second = await runner.handle(soleEvent(first));

      expect(second.executed).toBe(1);

      const subtasks = await context.prisma.task.findMany({
        where: { parentTaskId: scope.taskId },
      });
      expect(subtasks.map((subtask) => subtask.title)).toEqual(['Review']);

      // And the subtask's creation is announced in turn, a hop deeper again.
      expect(soleEvent(second)).toEqual(
        expect.objectContaining({
          trigger: 'TASK_CREATED',
          entityId: subtasks[0]?.id,
          depth: 2,
          causedByRuleId: greeter,
        }),
      );

      const executions = await context.prisma.automationExecution.findMany({
        orderBy: { depth: 'asc' },
      });
      expect(executions.map((execution) => [execution.ruleId, execution.depth])).toEqual([
        [mover, 0],
        [greeter, 1],
      ]);
    });

    it('creates each subtask with the assignee and due date its row names', async () => {
      /*
       * A checklist is rarely three bare titles: the review goes to the
       * reviewer and is due before the sign-off. Each row carries its own,
       * and a row naming neither is created bare, as every row was before.
       */
      const scope = await setupScope();
      await joinProject(scope);

      await publishRule(scope, 'Checklist', { sectionId: scope.sectionId }, [
        {
          nodeType: 'ACTION',
          subtype: 'CREATE_SUBTASK',
          configuration: {
            subtasks: [
              { title: 'Review', assigneeId: scope.member.userId, dueInDays: 3 },
              { title: 'Sign off', dueDate: '2030-01-15' },
              'File it',
            ],
          },
        },
      ]);

      const result = await runner.handle(moveEvent(scope));
      expect(result.executed).toBe(1);

      const subtasks = await context.prisma.task.findMany({
        where: { parentTaskId: scope.taskId },
        orderBy: { position: 'asc' },
      });

      const inThreeDays = new Date();
      inThreeDays.setUTCDate(inThreeDays.getUTCDate() + 3);
      const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

      expect(
        subtasks.map((subtask) => [subtask.title, subtask.assigneeId, day(subtask.dueDate)]),
      ).toEqual([
        ['Review', scope.member.userId, day(inThreeDays)],
        ['Sign off', null, '2030-01-15'],
        ['File it', null, null],
      ]);

      // A day, not a moment — what every date column holds.
      expect(subtasks[0]?.dueDate?.toISOString()).toMatch(/T00:00:00\.000Z$/);
      expect(subtasks[0]?.dueAt).toBeNull();

      // The assignee follows the subtask, as one a rule assigns later does.
      const followers = await context.prisma.follower.findMany({
        where: { taskId: subtasks[0]?.id },
      });
      expect(followers.map((row) => row.userId)).toEqual([scope.member.userId]);

      // Each creation is announced with what it was created as.
      expect(result.events.map((raised) => raised.after)).toEqual([
        expect.objectContaining({ title: 'Review', assigneeId: scope.member.userId }),
        expect.objectContaining({ title: 'Sign off', dueDate: '2030-01-15T00:00:00.000Z' }),
        expect.objectContaining({ title: 'File it', assigneeId: null, dueDate: null }),
      ]);
    });

    it('dates a subtask on the day of next week its row names', async () => {
      const scope = await setupScope();

      await publishRule(scope, 'Weekly plan', { sectionId: scope.sectionId }, [
        {
          nodeType: 'ACTION',
          subtype: 'CREATE_SUBTASK',
          configuration: {
            subtasks: [
              { title: 'Update the owner', dueWeekdayNextWeek: 2 },
              { title: 'Schedule paint', dueWeekdayNextWeek: 4 },
            ],
          },
        },
      ]);

      await runner.handle(moveEvent(scope));

      const subtasks = await context.prisma.task.findMany({
        where: { parentTaskId: scope.taskId },
        orderBy: { position: 'asc' },
      });
      const now = new Date();
      expect(subtasks.map((subtask) => subtask.dueDate?.toISOString().slice(0, 10))).toEqual([
        dayNextWeek(now, 2).toISOString().slice(0, 10),
        dayNextWeek(now, 4).toISOString().slice(0, 10),
      ]);
    });

    it('creates a subtask unassigned, rather than not at all, when its person has left', async () => {
      // The rule's job is the checklist. A departed name is noted in the log
      // and refused by the validator the next time the rule is edited.
      const scope = await setupScope();

      await publishRule(scope, 'Checklist', { sectionId: scope.sectionId }, [
        {
          nodeType: 'ACTION',
          subtype: 'CREATE_SUBTASK',
          configuration: { subtasks: [{ title: 'Review', assigneeId: scope.member.userId }] },
        },
      ]);
      await context.prisma.workspaceMember.deleteMany({
        where: { workspaceId: scope.workspaceId, userId: scope.member.userId },
      });

      const result = await runner.handle(moveEvent(scope));
      expect(result.executed).toBe(1);

      const subtasks = await context.prisma.task.findMany({
        where: { parentTaskId: scope.taskId },
      });
      expect(subtasks.map((subtask) => [subtask.title, subtask.assigneeId])).toEqual([
        ['Review', null],
      ]);

      const logs = await context.prisma.automationExecutionLog.findMany();
      expect(logs.map((log) => [log.succeeded, log.message])).toEqual([
        [true, expect.stringContaining('no longer in this workspace')],
      ]);
    });

    it('creates a subtask unassigned when its person is not in the project', async () => {
      // In the workspace, not the project: no work here may go to them, but
      // the checklist is still made.
      const scope = await setupScope();

      await publishRule(scope, 'Checklist', { sectionId: scope.sectionId }, [
        {
          nodeType: 'ACTION',
          subtype: 'CREATE_SUBTASK',
          configuration: { subtasks: [{ title: 'Review', assigneeId: scope.member.userId }] },
        },
      ]);

      const result = await runner.handle(moveEvent(scope));
      expect(result.executed).toBe(1);

      const subtasks = await context.prisma.task.findMany({
        where: { parentTaskId: scope.taskId },
      });
      expect(subtasks.map((subtask) => [subtask.title, subtask.assigneeId])).toEqual([
        ['Review', null],
      ]);
      const logs = await context.prisma.automationExecutionLog.findMany();
      expect(logs.map((log) => [log.succeeded, log.message])).toEqual([
        [true, expect.stringContaining('or this project')],
      ]);
    });

    it('announces nothing for a write that changed nothing', async () => {
      const scope = await setupScope();

      // Moves the task to the section it is already in.
      await publishRule(scope, 'Stay put', { sectionId: scope.sectionId }, [
        {
          nodeType: 'ACTION',
          subtype: 'MOVE_TO_SECTION',
          configuration: { sectionId: scope.sectionId },
        },
      ]);

      const result = await runner.handle(moveEvent(scope));

      expect(result.executed).toBe(1);
      expect(result.events).toEqual([]);
    });

    it('never hands a rule its own change back', async () => {
      const scope = await setupScope();

      // Listens for any move, and moves. Its own move must not be a second turn.
      const ruleId = await publishRule(scope, 'Bounce', {}, [
        {
          nodeType: 'ACTION',
          subtype: 'MOVE_TO_SECTION',
          configuration: { sectionId: scope.otherSectionId },
        },
      ]);

      const first = await runner.handle(moveEvent(scope));
      const second = await runner.handle(soleEvent(first));

      expect(second.executed).toBe(0);
      expect(await context.prisma.automationExecution.count({ where: { ruleId } })).toBe(1);
    });

    it('announces a status change the way a person’s edit is announced', async () => {
      const scope = await setupScope();

      await publishRule(scope, 'Finish', { sectionId: scope.sectionId }, [
        { nodeType: 'ACTION', subtype: 'UPDATE_STATUS', configuration: { status: 'DONE' } },
      ]);

      const result = await runner.handle(moveEvent(scope));

      expect(result.events.map((next) => next.trigger)).toEqual([
        'TASK_UPDATED',
        'TASK_STATUS_CHANGED',
        'TASK_COMPLETED',
      ]);
      expect(result.events[0]?.after).toEqual(
        expect.objectContaining({ status: 'DONE', completedAt: expect.any(String) }),
      );
    });

    it('announces a custom field a rule set, by id and by name, once', async () => {
      const scope = await setupScope();

      const field = await context.prisma.customField.create({
        data: {
          workspaceId: scope.workspaceId,
          name: 'Effort',
          type: 'TEXT',
          projects: { create: { projectId: scope.projectId } },
        },
      });

      await publishRule(scope, 'Size it', { sectionId: scope.sectionId }, [
        {
          nodeType: 'ACTION',
          subtype: 'SET_CUSTOM_FIELD',
          configuration: { fieldId: field.id, value: 'Large' },
        },
      ]);

      const first = await runner.handle(moveEvent(scope));

      expect(soleEvent(first)).toEqual(
        expect.objectContaining({
          trigger: 'CUSTOM_FIELD_CHANGED',
          before: { fieldId: field.id, fieldName: 'Effort', value: null },
          after: {
            fieldId: field.id,
            fieldName: 'Effort',
            value: expect.objectContaining({ text: 'Large' }),
          },
        }),
      );

      // Writing the same value again is not a change.
      const second = await runner.handle(moveEvent(scope));

      expect(second.executed).toBe(1);
      expect(second.events).toEqual([]);
    });

    it('raises the parent’s completion when the last of its subtasks is completed', async () => {
      /*
       * The other half of "task or all subtasks completed". A person finishing
       * the last item on a checklist has finished the checklist, and a rule
       * written for that only ever heard about the subtask. The roll-up is the
       * engine's to work out: nothing in the request path knows the siblings.
       */
      const scope = await setupScope();

      // Out of the watched section themselves, so the rule answers the parent
      // and not the subtask that raised it.
      const subtasks = await Promise.all(
        ['Review', 'Assign', 'Schedule'].map((title, index) =>
          context.prisma.task.create({
            data: {
              workspaceId: scope.workspaceId,
              projectId: scope.projectId,
              sectionId: null,
              parentTaskId: scope.taskId,
              title,
              position: index,
              createdById: scope.owner.userId,
              ...(index < 2 ? { status: 'DONE', completedAt: new Date() } : {}),
            },
          }),
        ),
      );
      const [, second, last] = subtasks;

      const created = await request(server())
        .post(rulesUrl(scope))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({
          name: 'When all tasks are complete',
          triggerType: 'TASK_COMPLETED',
          nodes: [
            { nodeType: 'TRIGGER', subtype: 'TASK_COMPLETED' },
            {
              nodeType: 'CONDITION',
              subtype: 'FIELD_COMPARISON',
              configuration: { field: 'sectionId', operator: 'IS', value: scope.sectionId },
            },
            // The condition of the same name has to hold for the roll-up too,
            // or the label promises a check the rule cannot pass.
            {
              nodeType: 'CONDITION',
              subtype: 'FIELD_COMPARISON',
              configuration: { field: 'completed', operator: 'IS', value: true },
            },
            {
              nodeType: 'ACTION',
              subtype: 'MOVE_TO_SECTION',
              configuration: { sectionId: scope.otherSectionId },
            },
          ],
        })
        .expect(201);
      await request(server())
        .post(`${rulesUrl(scope)}/${created.body.data.id}/publish`)
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .expect(200);

      const completedEvent = (subtaskId: string) => ({
        ...moveEvent(scope),
        trigger: 'TASK_COMPLETED' as const,
        entityId: subtaskId,
        after: { status: 'DONE' },
      });

      // The second of three: the checklist is not finished, so nothing rolls up.
      const early = await runner.handle(completedEvent(second?.id ?? ''));
      expect(early.events).toEqual([]);

      await context.prisma.task.update({
        where: { id: last?.id ?? '' },
        data: { status: 'DONE', completedAt: new Date() },
      });

      const result = await runner.handle(completedEvent(last?.id ?? ''));

      // The subtask is not in the watched section, so the rule skipped it.
      // What came back is the same event for the parent, at the same depth: a
      // person finishing the last subtask is still a person doing it.
      expect(result.executed).toBe(0);
      expect(soleEvent(result)).toEqual(
        expect.objectContaining({
          trigger: 'TASK_COMPLETED',
          entityId: scope.taskId,
          depth: 0,
          correlationId: moveEvent(scope).correlationId,
          after: expect.objectContaining({ allSubtasksCompleted: true, subtaskCount: 3 }),
        }),
      );

      // Delivered, the rule runs on the parent — whose own column still says
      // it is open, which is what the "completion status" condition has to see
      // past.
      const delivered = await runner.handle(soleEvent(result));
      expect(delivered.executed).toBe(1);

      const parent = await context.prisma.task.findUniqueOrThrow({ where: { id: scope.taskId } });
      expect(parent.sectionId).toBe(scope.otherSectionId);
      expect(parent.completedAt).toBeNull();

      // Once the parent is complete in its own right, the roll-up stays quiet:
      // its own completion is the event, and a second would run every rule twice.
      await context.prisma.task.update({
        where: { id: scope.taskId },
        data: { status: 'DONE', completedAt: new Date() },
      });
      const again = await runner.handle(completedEvent(last?.id ?? ''));
      expect(again.events).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  /**
   * The catalogue, over the wire, answered from one project.
   *
   * The unit spec pins `available` to the engine; these pin the other half —
   * that the lists and the values in them belong to *this* project. A section
   * from somebody else's project or a status the board stopped showing produces
   * a rule that saves, publishes, and can never match.
   */
  describe('the builder’s metadata', () => {
    interface CatalogueEntry {
      subtype: string;
      label: string;
      category: string;
      available: boolean;
      reason: string | null;
      fieldId?: string;
      fieldName?: string;
    }

    interface Metadata {
      triggers: (CatalogueEntry & {
        configForms: { form: string; label: string; available: boolean; reason: string | null }[];
      })[];
      conditions: (CatalogueEntry & { valueType: string })[];
      actions: CatalogueEntry[];
      conditionFields: { field: string; valueKind: string; options?: unknown[] }[];
      sections: { id: string; name: string }[];
      statuses: { id: string; name: string }[];
      priorities: { id: string; name: string }[];
      customFields: { id: string; name: string; type: string; options: { label: string }[] }[];
      capabilities: Record<string, unknown>;
      permissions: Record<string, unknown>;
    }

    const readMetadata = async (scope: Scope, token = scope.owner.token): Promise<Metadata> => {
      const response = await request(server())
        .get(`${rulesUrl(scope)}/metadata`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      return response.body.data as Metadata;
    };

    /** A workspace field, attached to one project, with two options. */
    const addCustomField = async (
      scope: Scope,
      name: string,
      type: 'SINGLE_SELECT' | 'NUMBER' = 'SINGLE_SELECT',
      projectId = scope.projectId,
      position = 0,
    ) => {
      const field = await context.prisma.customField.create({
        data: {
          workspaceId: scope.workspaceId,
          name,
          type,
          projects: { create: { projectId, position } },
          ...(type === 'SINGLE_SELECT'
            ? {
                options: {
                  create: [
                    { label: 'Low', position: 0 },
                    { label: 'High', position: 1 },
                  ],
                },
              }
            : {}),
        },
      });

      return field.id;
    };

    it('explains every entry it will not let somebody choose', async () => {
      /*
       * The convention, end to end. A greyed row with no explanation says "not
       * for you" without saying why or whether that changes, and is worse than
       * the row being absent — so this is the property worth testing over the
       * wire rather than only where the lists are built.
       */
      const scope = await setupScope();
      await addCustomField(scope, 'Risk');

      const metadata = await readMetadata(scope);
      const entries = [...metadata.triggers, ...metadata.conditions, ...metadata.actions];

      expect(entries.length).toBeGreaterThan(0);

      const unexplained = entries
        .filter((entry) => !entry.available)
        .filter((entry) => typeof entry.reason !== 'string' || entry.reason.trim() === '');

      expect(unexplained.map((entry) => `${entry.category} / ${entry.label}`)).toEqual([]);

      const forms = metadata.triggers.flatMap((trigger) => trigger.configForms);
      expect(forms.filter((form) => !form.available && !form.reason)).toEqual([]);
    });

    it('generates the custom field rows from the fields the project really has', async () => {
      const scope = await setupScope();
      // The catalogue lists fields in the order the project arranges them, not
      // alphabetically, so the rows read the way the board does. Risk is added
      // first but sits second on the project.
      await addCustomField(scope, 'Risk', 'SINGLE_SELECT', scope.projectId, 1);
      await addCustomField(scope, 'Effort', 'NUMBER', scope.projectId, 0);

      const metadata = await readMetadata(scope);

      expect(metadata.customFields.map((field) => field.name)).toEqual(['Effort', 'Risk']);
      // The options travel with the field: "Risk is…" is unusable without the
      // values Risk can take, and a request per row would be absurd.
      expect(
        metadata.customFields.find((field) => field.name === 'Risk')?.options.map((o) => o.label),
      ).toEqual(['Low', 'High']);

      const generated = metadata.conditions.filter(
        (entry) => entry.category === 'Custom field is…',
      );
      expect(generated.map((entry) => entry.label)).toEqual(['Effort is…', 'Risk is…']);
      expect(generated.map((entry) => entry.fieldName)).toEqual(['Effort', 'Risk']);
      expect(generated.every((entry) => entry.fieldId)).toBe(true);
      expect(generated.map((entry) => entry.valueType)).toEqual(['NUMBER', 'SINGLE_SELECT']);

      const writes = metadata.actions.filter(
        (entry) => entry.category === 'Change custom field to…',
      );
      expect(writes.map((entry) => entry.label)).toEqual(['Change Effort to…', 'Change Risk to…']);
      expect(writes.every((entry) => entry.subtype === 'SET_CUSTOM_FIELD')).toBe(true);
      // The engine writes custom fields and reads them back for a check
      // (`conditionHolds` compares by membership), so the same field is an
      // available action and an available condition.
      expect(writes.every((entry) => entry.available)).toBe(true);
      expect(generated.every((entry) => entry.available && !entry.reason)).toBe(true);
    });

    it('leaves out a field another project uses, and one that was archived', async () => {
      const scope = await setupScope();

      const other = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Somebody else’s project' })
        .expect(201);

      await addCustomField(scope, 'Mine');
      await addCustomField(scope, 'Theirs', 'SINGLE_SELECT', other.body.data.id as string);

      const archived = await addCustomField(scope, 'Retired');
      await context.prisma.customField.update({
        where: { id: archived },
        data: { isArchived: true },
      });

      const metadata = await readMetadata(scope);

      expect(metadata.customFields.map((field) => field.name)).toEqual(['Mine']);
      expect(
        metadata.conditions.filter((entry) => entry.category === 'Custom field is…').length,
      ).toBe(1);
    });

    it('offers this project’s sections and never another project’s', async () => {
      /*
       * Scoping rather than tidiness. A rule that moves a task into another
       * project's section is a reach across a tenant boundary, and the runner
       * refuses it at execution time — so a form that offers one produces a rule
       * that looks right and quietly fails every time it runs.
       */
      const scope = await setupScope();

      const other = await request(server())
        .post(url(`/workspaces/${scope.workspaceId}/projects`))
        .set('Authorization', `Bearer ${scope.owner.token}`)
        .send({ name: 'Somebody else’s project' })
        .expect(201);

      const theirs = await context.prisma.section.create({
        data: {
          workspaceId: scope.workspaceId,
          projectId: other.body.data.id as string,
          name: 'Their column',
          position: 0,
        },
      });

      const metadata = await readMetadata(scope);
      const ids = metadata.sections.map((section) => section.id);

      expect(ids).toContain(scope.sectionId);
      expect(ids).not.toContain(theirs.id);

      const mine = await context.prisma.section.findMany({
        where: { projectId: scope.projectId },
        orderBy: { position: 'asc' },
      });
      expect(ids).toEqual(mine.map((section) => section.id));
    });

    it('drops an archived status and stops mixing the workspace set into the project’s', async () => {
      /*
       * The old query was `OR: [{ projectId }, { projectId: null }]` with no
       * archive filter, so a project that had defined its own statuses saw them
       * *and* the workspace's, duplicated — with nothing to say which of two
       * identically named rows a rule would compare against. Archived rows came
       * through as well.
       */
      const scope = await setupScope();

      // Seeded here rather than relied upon: a workspace only grows definitions
      // once something reads a project view, so this flow has none of its own.
      await context.prisma.statusDefinition.createMany({
        data: [
          {
            workspaceId: scope.workspaceId,
            name: 'Workspace wide',
            slug: 'workspace-wide',
            category: 'NOT_STARTED',
            position: 0,
          },
          {
            workspaceId: scope.workspaceId,
            projectId: scope.projectId,
            name: 'Triage',
            slug: 'triage',
            category: 'NOT_STARTED',
            position: 0,
          },
          {
            workspaceId: scope.workspaceId,
            projectId: scope.projectId,
            name: 'Retired',
            slug: 'retired',
            category: 'CANCELLED',
            position: 1,
            isArchived: true,
          },
        ],
      });

      const metadata = await readMetadata(scope);

      expect(metadata.statuses.map((status) => status.name)).toEqual(['Triage']);
    });

    it('falls back to the workspace set for a project with no statuses of its own', async () => {
      // A project that has never overridden its statuses has none, and an empty
      // list would leave "Status is…" impossible to complete.
      const scope = await setupScope();

      await context.prisma.statusDefinition.create({
        data: {
          workspaceId: scope.workspaceId,
          name: 'Workspace wide',
          slug: 'workspace-wide',
          category: 'NOT_STARTED',
          position: 0,
        },
      });

      const metadata = await readMetadata(scope);

      expect(metadata.statuses.map((status) => status.name)).toEqual(['Workspace wide']);
    });

    it('drops an archived priority', async () => {
      const scope = await setupScope();

      await context.prisma.priorityDefinition.createMany({
        data: [
          { workspaceId: scope.workspaceId, name: 'Low', slug: 'low', level: 1 },
          { workspaceId: scope.workspaceId, name: 'Retired', slug: 'retired', level: 2 },
        ],
      });
      await context.prisma.priorityDefinition.update({
        where: { workspaceId_slug: { workspaceId: scope.workspaceId, slug: 'retired' } },
        data: { isArchived: true },
      });

      const metadata = await readMetadata(scope);

      expect(metadata.priorities.map((priority) => priority.name)).toEqual(['Low']);
    });

    it('offers the forms this project’s own values', async () => {
      const scope = await setupScope();
      const metadata = await readMetadata(scope);

      expect(metadata.triggers.length).toBeGreaterThan(0);
      expect(metadata.sections.length).toBeGreaterThan(0);

      // A status field offering free text is a field that silently never
      // matches.
      const status = metadata.conditionFields.find((field) => field.field === 'status');
      expect(status?.valueKind).toBe('ENUM');
      expect(status?.options?.length).toBeGreaterThan(0);
    });

    it('defines every condition it offers, so the panel can edit it', async () => {
      const scope = await setupScope();
      await addCustomField(scope, 'Stage');
      const metadata = await readMetadata(scope);

      // The panel finds a condition's name and comparisons here by its field;
      // without one it prints the key and offers no comparison at all. The AI
      // check asks a question rather than reading a field.
      const fields = new Set(metadata.conditionFields.map((field) => field.field));
      const undefinedFields = metadata.conditions
        .filter((entry) => entry.available && entry.subtype !== AI_CHECK_FIELD)
        .map((entry) => entry.subtype)
        .filter((subtype) => !fields.has(subtype));

      expect(undefinedFields).toEqual([]);
    });

    it('says which of the four move forms the engine can honour', async () => {
      const scope = await setupScope();
      const metadata = await readMetadata(scope);

      const moved = metadata.triggers.find((entry) => entry.subtype === 'TASK_MOVED_TO_SECTION');

      expect(moved?.configForms.map((form) => form.label)).toEqual([
        'Section is changed',
        'Section is…',
        'Section is not…',
        'Section is one of…',
      ]);
      // All four run as written now — `automation-triggers` drives the two
      // that used to be disabled through the runner.
      expect(moved?.configForms.filter((form) => form.available).map((form) => form.form)).toEqual([
        'SECTION_CHANGED',
        'SECTION_CHANGED_TO',
        'SECTION_CHANGED_TO_NOT',
        'SECTION_CHANGED_TO_ANY_OF',
      ]);
    });

    it('tells a member they may read the rules and not write them', async () => {
      /*
       * Sent so the builder can present a rule as read-only rather than let
       * somebody fill in a form and meet a 403 on save. It is not the check —
       * the service still refuses — because a permission the client is told
       * about is one the client could ignore.
       */
      const scope = await setupScope();

      expect(await readMetadata(scope, scope.owner.token)).toMatchObject({
        permissions: { role: 'OWNER', canView: true, canCreate: true, canPublish: true },
      });

      expect(await readMetadata(scope, scope.member.token)).toMatchObject({
        permissions: {
          role: 'MEMBER',
          canView: true,
          canCreate: false,
          canEdit: false,
          canPublish: false,
          canDelete: false,
        },
      });
    });
  });
});
