import { randomUUID } from 'node:crypto';

import {
  API_PREFIX,
  CONTACT_MESSAGES_UNAVAILABLE_REASON,
  SMS_UNAVAILABLE_REASON,
  fieldVariable,
  variableToken,
} from '@coretask/contracts';
import request from 'supertest';

import { AppConfigService } from '../../src/config/app-config.service';
import { AutomationRunnerService } from '../../src/modules/automations/automation-runner.service';
import { AutomationSendFailures } from '../../src/modules/automations/automation-send-failures.service';

import {
  closeTestContext,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

/**
 * A rule that writes to somebody outside the workspace: an email and a text to
 * the address and number held in the task's own fields.
 *
 * The runner is driven in-process, as in the other automation suites, and what
 * it *asks* to be sent is read back. Nothing is sent: handing a request to a
 * provider is the worker's half, covered by its own specs.
 */
describe('Rules that write to people outside the workspace (e2e)', () => {
  let context: TestContext;
  let runner: AutomationRunnerService;
  let config: AppConfigService;
  let emailProblem: jest.SpyInstance;
  let smsProblem: jest.SpyInstance;

  beforeAll(async () => {
    context = await createTestContext();
    config = context.app.get(AppConfigService);
    runner = new AutomationRunnerService(
      context.prisma,
      {
        toProject: async () => undefined,
        toProjectAudience: async () => undefined,
        toWorkspace: async () => undefined,
      } as never,
      undefined,
      undefined,
      config,
    );
  });

  beforeEach(async () => {
    await context.prisma.truncateAllTables();
    // Which workspaces may is read from the environment, by an id that does
    // not exist until a test makes it. The reading has a spec of its own.
    emailProblem = jest.spyOn(config, 'contactEmailProblem').mockReturnValue(null);
    smsProblem = jest.spyOn(config, 'contactSmsProblem').mockReturnValue(null);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await closeTestContext(context);
  });

  const server = () => context.app.getHttpServer();
  const url = (path: string) => `${API_PREFIX}${path}`;

  interface Scope {
    token: string;
    userId: string;
    email: string;
    workspaceId: string;
    projectId: string;
    sectionId: string;
    taskId: string;
    fields: Record<'first' | 'email' | 'phone' | 'invited', string>;
  }

  const setupScope = async (): Promise<Scope> => {
    const email = uniqueEmail();
    const user = await request(server())
      .post(url('/auth/register'))
      .send({ name: 'Mia Agent', email, password: VALID_PASSWORD })
      .expect(201);
    const token = user.body.data.accessToken as string;
    const userId = user.body.data.user.id as string;
    const post = async (path: string, body: object) =>
      (
        await request(server())
          .post(url(path))
          .set('Authorization', `Bearer ${token}`)
          .send(body)
          .expect(201)
      ).body.data;

    const workspaceId = (await post('/workspaces', { name: 'Acme Rentals' })).id as string;
    const project = await post(`/workspaces/${workspaceId}/projects`, { name: 'Owner check-ins' });
    const projectId = project.id as string;
    const sectionId = project.sections[1].id as string;
    const task = await post(`/workspaces/${workspaceId}/tasks`, {
      title: '12 Elm St (internal)',
      sectionId: project.sections[0].id,
      assigneeId: userId,
    });

    const field = async (name: string, type: 'TEXT' | 'EMAIL' | 'DATE', position: number) =>
      (
        await context.prisma.customField.create({
          data: { workspaceId, name, type, projects: { create: { projectId, position } } },
        })
      ).id;

    return {
      token,
      userId,
      email,
      workspaceId,
      projectId,
      sectionId,
      taskId: task.id as string,
      fields: {
        first: await field('Owner First Name', 'TEXT', 0),
        email: await field('Owner Email', 'EMAIL', 1),
        phone: await field('Owner Phone', 'TEXT', 2),
        invited: await field('Initial Invitation Date', 'DATE', 3),
      },
    };
  };

  const fill = (scope: Scope, values: Partial<Record<keyof Scope['fields'], string>>) =>
    Promise.all(
      Object.entries(values).map(([key, textValue]) => {
        const customFieldId = scope.fields[key as keyof Scope['fields']];
        return context.prisma.taskCustomFieldValue.upsert({
          where: { taskId_customFieldId: { taskId: scope.taskId, customFieldId } },
          create: { taskId: scope.taskId, customFieldId, textValue },
          update: { textValue },
        });
      }),
    );

  const owner = { first: 'Ada', email: 'ada@mail.example.com', phone: '(713) 222-0143' };
  const token = (scope: Scope, key: keyof Scope['fields']) =>
    variableToken(fieldVariable(scope.fields[key]));

  const inviteEmail = (scope: Scope, extra: object = {}) => ({
    nodeType: 'ACTION',
    subtype: 'SEND_EMAIL',
    configuration: {
      fieldId: scope.fields.email,
      subject: 'Book your visit',
      body: `Hi ${token(scope, 'first')},\n\n[Book a time](https://book.example.com)\n\n{{task.assignee}}`,
      ...extra,
    },
  });
  const inviteText = (scope: Scope, extra: object = {}) => ({
    nodeType: 'ACTION',
    subtype: 'SEND_SMS',
    configuration: {
      fieldId: scope.fields.phone,
      body: `Hi ${token(scope, 'first')}, this is {{task.assignee}}.`,
      ...extra,
    },
  });

  const rulesUrl = (scope: Scope) =>
    url(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/automations`);

  const createRule = async (scope: Scope, actions: object[]) => {
    const created = await request(server())
      .post(rulesUrl(scope))
      .set('Authorization', `Bearer ${scope.token}`)
      .send({
        name: 'Invite owners (internal)',
        triggerType: 'TASK_MOVED_TO_SECTION',
        triggerConfig: { sectionId: scope.sectionId },
        nodes: [
          { nodeType: 'TRIGGER', subtype: 'TASK_MOVED_TO_SECTION', configuration: {} },
          ...actions,
        ],
      })
      .expect(201);
    return created.body.data.id as string;
  };

  const publish = (scope: Scope, ruleId: string) =>
    request(server())
      .post(`${rulesUrl(scope)}/${ruleId}/publish`)
      .set('Authorization', `Bearer ${scope.token}`);

  const publishRule = async (scope: Scope, actions: object[]) => {
    const ruleId = await createRule(scope, actions);
    await publish(scope, ruleId).expect(200);
    return ruleId;
  };

  const problemsOf = async (scope: Scope, actions: object[]): Promise<string> => {
    const response = await publish(scope, await createRule(scope, actions)).expect(400);
    return (response.body.error.details.problems as string[]).join('\n');
  };

  const moved = (scope: Scope) => ({
    eventId: randomUUID(),
    workspaceId: scope.workspaceId,
    projectId: scope.projectId,
    trigger: 'TASK_MOVED_TO_SECTION' as const,
    entityType: 'TASK' as const,
    entityId: scope.taskId,
    actorId: scope.userId,
    after: { sectionId: scope.sectionId },
    correlationId: '019fc8d5-0000-7000-8000-000000000001',
    depth: 0,
  });

  const steps = async (scope: Scope) =>
    JSON.stringify(
      await context.prisma.automationExecutionLog.findMany({
        where: { execution: { workspaceId: scope.workspaceId } },
        orderBy: { createdAt: 'asc' },
      }),
    );

  it('sends the invitation email and the text together, in the owner’s name', async () => {
    const scope = await setupScope();
    await fill(scope, owner);
    const ruleId = await publishRule(scope, [
      inviteEmail(scope),
      inviteText(scope),
      {
        nodeType: 'ACTION',
        subtype: 'SET_CUSTOM_FIELD',
        configuration: { fieldId: scope.fields.invited, value: { token: 'TRIGGER_DATE' } },
      },
    ]);

    const result = await runner.handle(moved(scope));

    expect(result.emails).toEqual([
      expect.objectContaining({
        to: 'ada@mail.example.com',
        subject: 'Book your visit',
        body: 'Hi Ada,\n\n[Book a time](https://book.example.com)\n\nMia Agent',
        contact: { fromName: 'Acme Rentals', replyTo: scope.email, key: expect.any(String) },
      }),
    ]);
    expect(result.sms).toEqual([
      {
        to: '+17132220143',
        body: 'Hi Ada, this is Mia Agent.',
        taskId: scope.taskId,
        ruleId,
        key: expect.any(String),
        runLogId: expect.any(String),
      },
    ]);
    const invited = await context.prisma.taskCustomFieldValue.findFirst({
      where: { taskId: scope.taskId, customFieldId: scope.fields.invited },
    });
    expect(invited?.dateValue).toBeInstanceOf(Date);
  });

  it('asks for the same messages under the same names when a job is run again', async () => {
    const scope = await setupScope();
    await fill(scope, owner);
    await publishRule(scope, [inviteEmail(scope), inviteText(scope)]);
    const event = moved(scope);

    const first = await runner.handle(event);
    const again = await runner.handle(event);
    const later = await runner.handle(moved(scope));

    // The key is the queue's job id, so a repeat is the same job, not a second.
    expect(again.sms.map((text) => text.key)).toEqual(first.sms.map((text) => text.key));
    expect(again.emails.map((email) => email.contact?.key)).toEqual(
      first.emails.map((email) => email.contact?.key),
    );
    expect(later.sms[0]?.key).not.toBe(first.sms[0]?.key);
  });

  it('shows on the run that a message was refused after it was queued', async () => {
    const scope = await setupScope();
    await fill(scope, owner);
    const ruleId = await publishRule(scope, [inviteEmail(scope), inviteText(scope)]);
    const event = moved(scope);
    const { emails, sms } = await runner.handle(event);
    const failures = new AutomationSendFailures(context.prisma);

    const history = async () => {
      const response = await request(server())
        .get(
          url(
            `/workspaces/${scope.workspaceId}/projects/${scope.projectId}/automations/${ruleId}/executions`,
          ),
        )
        .set('Authorization', `Bearer ${scope.token}`)
        .expect(200);
      const [run] = response.body.data;
      const rule = await context.prisma.automationRule.findUniqueOrThrow({
        where: { id: ruleId },
        select: { lastRunStatus: true, failureCount: true, runCount: true },
      });
      return {
        status: run.status,
        lines: run.logs.map((log: { succeeded: boolean; message: string }) => [
          log.succeeded,
          log.message,
        ]),
        rule,
      };
    };

    await failures.record(sms[0]?.runLogId, '+17132220143', 'Twilio refused the text.');
    expect(await history()).toEqual({
      status: 'PARTIALLY_FAILED',
      lines: [
        [true, 'Queued an email to ada@mail.example.com'],
        [false, 'Sending to +17132220143 failed: Twilio refused the text.'],
      ],
      rule: { lastRunStatus: 'PARTIALLY_FAILED', failureCount: 1, runCount: 1 },
    });

    // The other message fails too: nothing got out, and it is still one failed run.
    await failures.record(emails[0]?.runLogId, 'ada@mail.example.com', 'No such mailbox');
    expect(await history()).toMatchObject({
      status: 'FAILED',
      rule: { lastRunStatus: 'FAILED', failureCount: 1, runCount: 1 },
    });

    // A repeat of the job names the same line, so a late failure still lands on it.
    const again = await runner.handle(event);
    expect(again.sms[0]?.runLogId).toBe(sms[0]?.runLogId);

    // A run whose history is gone is nobody's to tell.
    await expect(failures.record(randomUUID(), 'x', 'y')).resolves.toBeUndefined();
  });

  it('sends nothing it cannot be sure of, and says which field to fill in', async () => {
    const scope = await setupScope();
    await publishRule(scope, [inviteEmail(scope), inviteText(scope)]);

    const nothingSent = async () => {
      const result = await runner.handle(moved(scope));
      expect(result.emails).toEqual([]);
      expect(result.sms).toEqual([]);
      return steps(scope);
    };

    expect(await nothingSent()).toMatch(/“Owner Email” is empty.*“Owner Phone” is empty/s);

    // An address and a number, but nobody to say hi to.
    await fill(scope, { email: owner.email, phone: owner.phone });
    expect(await nothingSent()).toContain('“Owner First Name” is empty');

    await fill(scope, { first: 'Ada', email: 'ada@x.example.com, bo@x.example.com', phone: '555' });
    expect(await nothingSent()).toMatch(
      /“Owner Email” does not hold one email address.*“Owner Phone” does not hold one phone number/s,
    );
  });

  it('sends nothing from a workspace that is no longer allowed to', async () => {
    const scope = await setupScope();
    await fill(scope, owner);
    await publishRule(scope, [inviteEmail(scope), inviteText(scope)]);
    emailProblem.mockReturnValue(CONTACT_MESSAGES_UNAVAILABLE_REASON);
    smsProblem.mockReturnValue(SMS_UNAVAILABLE_REASON);

    const result = await runner.handle(moved(scope));

    expect(result.emails).toEqual([]);
    expect(result.sms).toEqual([]);
    const said = await steps(scope);
    expect(said).toContain(CONTACT_MESSAGES_UNAVAILABLE_REASON);
    expect(said).toContain(SMS_UNAVAILABLE_REASON);
  });

  it('refuses to publish a message that would go out wrong', async () => {
    const scope = await setupScope();

    expect(await problemsOf(scope, [inviteEmail(scope, { body: '' })])).toMatch(/message/);
    expect(await problemsOf(scope, [inviteEmail(scope, { body: 'Hi {{Owner Name}}' })])).toMatch(
      /Owner Name/,
    );
    expect(await problemsOf(scope, [inviteEmail(scope, { fieldId: scope.fields.first })])).toMatch(
      /email field/,
    );
    expect(await problemsOf(scope, [inviteText(scope, { fieldId: scope.fields.email })])).toMatch(
      /phone number/,
    );
    expect(
      await problemsOf(scope, [
        inviteText(scope, { body: `Hi ${variableToken(fieldVariable(randomUUID()))}` }),
      ]),
    ).toMatch(/no longer exists/);
    expect(await problemsOf(scope, [inviteText(scope, { body: 'a'.repeat(1_601) })])).toMatch(
      /1600/,
    );

    emailProblem.mockReturnValue(CONTACT_MESSAGES_UNAVAILABLE_REASON);
    smsProblem.mockReturnValue(SMS_UNAVAILABLE_REASON);
    expect(await problemsOf(scope, [inviteEmail(scope)])).toContain(
      CONTACT_MESSAGES_UNAVAILABLE_REASON,
    );
    expect(await problemsOf(scope, [inviteText(scope)])).toContain(SMS_UNAVAILABLE_REASON);
  });

  it('tells the builder what this workspace may send', async () => {
    const scope = await setupScope();
    const offered = async () => {
      const response = await request(server())
        .get(`${rulesUrl(scope)}/metadata`)
        .set('Authorization', `Bearer ${scope.token}`)
        .expect(200);
      const data = response.body.data as {
        actions: { subtype: string; available: boolean; reason: string | null }[];
        capabilities: { contactEmail: boolean };
      };
      return {
        email: data.capabilities.contactEmail,
        sms: data.actions.find((action) => action.subtype === 'SEND_SMS'),
      };
    };

    expect(await offered()).toMatchObject({ email: true, sms: { available: true } });

    jest.restoreAllMocks();
    // As the server really stands: no workspace named, and no Twilio.
    expect(await offered()).toMatchObject({
      email: false,
      sms: { available: false, reason: CONTACT_MESSAGES_UNAVAILABLE_REASON },
    });
  });

  it('writes a field into a comment too, by its value on the task', async () => {
    const scope = await setupScope();
    await fill(scope, owner);
    await publishRule(scope, [
      {
        nodeType: 'ACTION',
        subtype: 'ADD_COMMENT',
        configuration: { body: `Invited ${token(scope, 'first')} at ${token(scope, 'phone')}` },
      },
    ]);

    await runner.handle(moved(scope));

    const comment = await context.prisma.comment.findFirstOrThrow({
      where: { taskId: scope.taskId },
    });
    expect(comment.body).toContain('Invited Ada at (713) 222-0143');
  });

  it('carries the fields a message names into another project’s own, through a template', async () => {
    const scope = await setupScope();
    const ruleId = await createRule(scope, [inviteText(scope)]);
    const template = await request(server())
      .post(url(`/workspaces/${scope.workspaceId}/automation-templates`))
      .set('Authorization', `Bearer ${scope.token}`)
      .send({ projectId: scope.projectId, ruleId })
      .expect(201);

    const project = await request(server())
      .post(url(`/workspaces/${scope.workspaceId}/projects`))
      .set('Authorization', `Bearer ${scope.token}`)
      .send({ name: 'Tenants' })
      .expect(201);
    const projectId = project.body.data.id as string;
    // It has a phone field of its own, and nothing called "Owner First Name".
    const phone = await context.prisma.customField.create({
      data: {
        workspaceId: scope.workspaceId,
        name: 'owner phone',
        type: 'TEXT',
        projects: { create: { projectId, position: 0 } },
      },
    });

    const applied = await request(server())
      .post(
        url(`/workspaces/${scope.workspaceId}/automation-templates/${template.body.data.id}/apply`),
      )
      .set('Authorization', `Bearer ${scope.token}`)
      .send({ projectId, sectionId: project.body.data.sections[0].id })
      .expect(201);

    const sms = (applied.body.data.rule.nodes as { subtype: string; configuration: object }[]).find(
      (node) => node.subtype === 'SEND_SMS',
    );
    expect(sms?.configuration).toEqual({
      fieldId: phone.id,
      body: 'Hi {{Owner First Name}}, this is {{task.assignee}}.',
    });
    expect(applied.body.data.unresolved).toContainEqual({
      nodeType: 'ACTION',
      subtype: 'SEND_SMS',
      kind: 'CUSTOM_FIELD',
      name: 'Owner First Name',
    });
  });
});
