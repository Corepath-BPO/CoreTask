import { AutomationProcessor } from './automation.processor';

/**
 * The half of chaining that lives in the worker.
 *
 * The runner hands back the events its actions raised; this is what puts them
 * on the queue — every one, in order, and only once the run is over. Pinned
 * here because it is the one link between a rule's write and the next rule's
 * turn, and a processor that dropped the list would leave every rule working
 * alone again with nothing failing.
 */
describe('AutomationProcessor', () => {
  const event = {
    workspaceId: 'workspace',
    projectId: 'project',
    trigger: 'TASK_MOVED_TO_SECTION',
    entityType: 'TASK',
    entityId: 'task',
    correlationId: 'correlation',
    depth: 0,
  };

  const webhooks = { enqueueRuleSend: jest.fn().mockResolvedValue(undefined) };
  const emails = { enqueueMessage: jest.fn().mockResolvedValue(undefined) };
  const texts = { enqueueRuleSms: jest.fn().mockResolvedValue(undefined) };
  const config = { webOrigin: 'http://localhost:5173' };
  // No project sends to Asana here, so every event is the rules'.
  const writeBack = { capture: jest.fn().mockResolvedValue(false) };

  const build = (events: unknown[]) => {
    const runner = {
      handle: jest
        .fn()
        .mockResolvedValue({ executed: 1, skipped: 0, events, webhooks: [], emails: [], sms: [] }),
    };
    const publisher = { publish: jest.fn().mockResolvedValue(undefined) };
    const processor = new AutomationProcessor(
      runner as never,
      publisher as never,
      webhooks as never,
      emails as never,
      config as never,
      writeBack as never,
      texts as never,
    );

    return { runner, publisher, processor };
  };

  it('publishes every event the run raised, in order', async () => {
    const raised = [
      { ...event, depth: 1, causedByRuleId: 'rule' },
      { ...event, trigger: 'TASK_CREATED', entityId: 'subtask', depth: 1, causedByRuleId: 'rule' },
    ];
    const { runner, publisher, processor } = build(raised);

    const result = await processor.process({ data: event } as never);

    expect(runner.handle).toHaveBeenCalledWith(event);
    expect(publisher.publish.mock.calls.map(([published]) => published)).toEqual(raised);
    expect(result).toEqual({
      executed: 1,
      skipped: 0,
      published: 2,
      webhooks: 0,
      emails: 0,
      sms: 0,
    });
  });

  it('publishes nothing when the run raised nothing', async () => {
    const { publisher, processor } = build([]);

    await processor.process({ data: event } as never);

    expect(publisher.publish).not.toHaveBeenCalled();
  });

  it('publishes only once the run has finished', async () => {
    const order: string[] = [];
    const runner = {
      handle: jest.fn(async () => {
        order.push('run');
        return { executed: 1, skipped: 0, events: [event], webhooks: [], emails: [], sms: [] };
      }),
    };
    const publisher = {
      publish: jest.fn(async () => {
        order.push('publish');
      }),
    };

    await new AutomationProcessor(
      runner as never,
      publisher as never,
      webhooks as never,
      emails as never,
      config as never,
      writeBack as never,
      texts as never,
    ).process({
      data: event,
    } as never);

    expect(order).toEqual(['run', 'publish']);
  });

  it('queues a rule’s emails, composed with a link to the task', async () => {
    emails.enqueueMessage.mockClear();
    const runner = {
      handle: jest.fn().mockResolvedValue({
        executed: 1,
        skipped: 0,
        events: [],
        webhooks: [],
        emails: [
          {
            to: 'ada@example.com',
            subject: 'Renew',
            body: 'Unit 12.',
            taskId: 't-1',
            taskTitle: 'Renew the lease',
            ruleName: 'Nudge',
          },
        ],
        sms: [],
      }),
    };
    const processor = new AutomationProcessor(
      runner as never,
      { publish: jest.fn() } as never,
      webhooks as never,
      emails as never,
      config as never,
      writeBack as never,
      texts as never,
    );

    await processor.process({ data: event } as never);

    expect(emails.enqueueMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ada@example.com',
        subject: 'Renew',
        text: expect.stringContaining('http://localhost:5173/my-tasks?task=t-1'),
      }),
      undefined,
    );
  });

  it('queues what goes outside the workspace under a key, so a re-run sends it once', async () => {
    emails.enqueueMessage.mockClear();
    const text = { to: '+17132220143', body: 'Hi', taskId: 't-1', ruleId: 'r-1', key: 'k-2' };
    const { runner, processor } = build([]);
    runner.handle.mockResolvedValue({
      executed: 1,
      skipped: 0,
      events: [],
      webhooks: [],
      emails: [
        {
          to: 'owner@mail.example.com',
          subject: 'Check-in',
          body: 'Hi Ada',
          taskId: 't-1',
          taskTitle: 'Internal title',
          ruleName: 'Invite',
          contact: { fromName: 'Acme', replyTo: 'mia@acme.example.com', key: 'k-1' },
        },
      ],
      sms: [text],
    });

    const result = await processor.process({ data: event } as never);

    expect(emails.enqueueMessage).toHaveBeenCalledWith(
      expect.objectContaining({ fromName: 'Acme', replyTo: 'mia@acme.example.com' }),
      'k-1',
    );
    expect(texts.enqueueRuleSms).toHaveBeenCalledWith(text);
    expect(result).toMatchObject({ emails: 1, sms: 1 });
  });

  it('leaves a project that sends to Asana to Asana’s rules', async () => {
    const { runner, publisher } = build([]);
    const sending = { capture: jest.fn().mockResolvedValue(true) };
    const processor = new AutomationProcessor(
      runner as never,
      publisher as never,
      webhooks as never,
      emails as never,
      config as never,
      sending as never,
      texts as never,
    );

    await processor.process({ data: event } as never);

    expect(sending.capture).toHaveBeenCalledWith(event);
    expect(runner.handle).not.toHaveBeenCalled();
  });
});
