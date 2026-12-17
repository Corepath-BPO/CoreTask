import { API_PREFIX, INBOUND_WEBHOOK_DEFAULT_TITLE, WorkspaceRole } from '@coretask/contracts';
import request from 'supertest';

import {
  closeTestContext,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

/** Roughly what GoHighLevel's Webhook action posts for a contact. */
const contact = (overrides: Record<string, unknown> = {}) => ({
  contact_id: 'ghl-contact-1',
  first_name: 'Ada',
  last_name: 'Lovelace',
  full_name: 'Ada Lovelace',
  email: 'ada@example.com',
  phone: '+15125550100',
  tags: 'lead,austin',
  location: { id: 'loc-1', name: 'Texas Renters' },
  customData: { budget: '1800' },
  ...overrides,
});

/** Incoming webhooks: a URL per project that tools post to, each request a task. */
describe('Incoming webhooks (e2e)', () => {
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
  /** The path of a webhook's full URL, which is what Supertest posts to. */
  const pathOf = (webhookUrl: string) => new URL(webhookUrl).pathname;

  const register = async (name: string) => {
    const email = uniqueEmail();
    const response = await request(server())
      .post(url('/auth/register'))
      .send({ name, email, password: VALID_PASSWORD })
      .expect(201);
    return {
      auth: { Authorization: `Bearer ${response.body.data.accessToken as string}` },
      userId: response.body.data.user.id as string,
    };
  };

  const setUp = async () => {
    const owner = await register('Ada Owner');
    const member = await register('Bea Member');
    const guest = await register('Gus Guest');
    const workspace = await request(server())
      .post(url('/workspaces'))
      .set(owner.auth)
      .send({ name: 'Acme' })
      .expect(201);
    const workspaceId = workspace.body.data.id as string;
    await context.prisma.workspaceMember.createMany({
      data: [
        { workspaceId, userId: member.userId, role: WorkspaceRole.MEMBER },
        { workspaceId, userId: guest.userId, role: WorkspaceRole.GUEST },
      ],
    });
    const project = await request(server())
      .post(url(`/workspaces/${workspaceId}/projects`))
      .set(owner.auth)
      .send({ name: 'Leasing' })
      .expect(201);
    const projectId = project.body.data.id as string;
    const listUrl = url(`/workspaces/${workspaceId}/projects/${projectId}/inbound-webhooks`);
    return { owner, member, guest, workspaceId, projectId, listUrl };
  };

  const createWebhook = async (
    setup: Awaited<ReturnType<typeof setUp>>,
    body: Record<string, unknown> = { name: 'GHL leads' },
  ) => {
    const response = await request(server())
      .post(setup.listUrl)
      .set(setup.owner.auth)
      .send(body)
      .expect(201);
    return response.body.data as { id: string; url: string; titleTemplate: string };
  };

  it('gives a project a URL that turns a posted contact into a task, with no sign-in', async () => {
    const setup = await setUp();
    const { owner, guest, projectId, listUrl } = setup;
    const webhook = await createWebhook(setup);
    expect(webhook.url).toMatch(/\/api\/v1\/inbound\/webhooks\/cth_[A-Za-z0-9_-]{32}$/);
    expect(webhook.titleTemplate).toBe(INBOUND_WEBHOOK_DEFAULT_TITLE);
    // Only those who can edit the project's tasks see it.
    await request(server()).get(listUrl).set(guest.auth).expect(403);

    const posted = await request(server()).post(pathOf(webhook.url)).send(contact()).expect(201);
    expect(posted.body.data).toEqual({ outcome: 'TASK_CREATED', taskId: expect.any(String) });

    const task = await context.prisma.task.findUniqueOrThrow({
      where: { id: posted.body.data.taskId as string },
    });
    const first = await context.prisma.section.findFirstOrThrow({
      where: { projectId },
      orderBy: { position: 'asc' },
    });
    expect(task).toMatchObject({
      title: 'Ada Lovelace',
      projectId,
      sectionId: first.id,
      createdById: owner.userId,
      assigneeId: null,
    });
    expect(task.description).toContain('<strong>email</strong>');
    expect(task.description).toContain('ada@example.com');
    expect(task.description).toContain('<strong>location.name</strong>: Texas Renters');
    expect(task.description).toContain('Added by the “GHL leads” webhook.');

    const detail = await request(server())
      .get(`${listUrl}/${webhook.id}`)
      .set(owner.auth)
      .expect(200);
    expect(detail.body.data).toMatchObject({ receivedCount: 1 });
    expect(detail.body.data.recent).toEqual([
      expect.objectContaining({
        outcome: 'TASK_CREATED',
        taskId: task.id,
        payload: contact(),
        truncated: false,
      }),
    ]);
  });

  it('files the task where, to whom and when the webhook says, named by its templates', async () => {
    const setup = await setUp();
    const { member, workspaceId, projectId } = setup;
    const section = await context.prisma.section.create({
      data: { workspaceId, projectId, name: 'New leads', position: 99_000 },
    });
    // Work goes only to the project's members (and the workspace's owner).
    await context.prisma.projectMember.create({
      data: { workspaceId, projectId, userId: member.userId },
    });
    const webhook = await createWebhook(setup, {
      name: 'GHL leads',
      titleTemplate: 'New lead: {{ full_name }} ({{ company || "no company" }})',
      descriptionTemplate: 'Phone: {{ phone }}\nBudget: {{ customData.budget }}',
      sectionId: section.id,
      assigneeId: member.userId,
      dueInDays: 2,
    });

    const posted = await request(server()).post(pathOf(webhook.url)).send(contact()).expect(201);
    const task = await context.prisma.task.findUniqueOrThrow({
      where: { id: posted.body.data.taskId as string },
    });
    expect(task).toMatchObject({
      title: 'New lead: Ada Lovelace (no company)',
      sectionId: section.id,
      assigneeId: member.userId,
    });
    expect(task.description).toContain('Phone: +15125550100');
    expect(task.description).toContain('Budget: 1800');
    expect(task.description).not.toContain('<strong>email</strong>');
    const due = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect(task.dueDate?.toISOString().slice(0, 10)).toBe(due);

    // Once the assignee leaves the project, a lead still makes its task, unassigned.
    await context.prisma.projectMember.deleteMany({ where: { projectId, userId: member.userId } });
    const later = await request(server()).post(pathOf(webhook.url)).send(contact()).expect(201);
    const unassigned = await context.prisma.task.findUniqueOrThrow({
      where: { id: later.body.data.taskId as string },
    });
    expect(unassigned.assigneeId).toBeNull();
  });

  it('makes one task per key, ignoring repeats or commenting on the first task', async () => {
    const setup = await setUp();
    const { owner, projectId, listUrl } = setup;
    const webhook = await createWebhook(setup, {
      name: 'GHL leads',
      keyTemplate: '{{ contact_id }}',
    });
    const post = (body: Record<string, unknown>) =>
      request(server()).post(pathOf(webhook.url)).send(body);

    const first = await post(contact()).expect(201);
    const taskId = first.body.data.taskId as string;

    const ignored = await post(contact({ phone: '+15125550199' })).expect(200);
    expect(ignored.body.data).toEqual({ outcome: 'DUPLICATE', taskId });
    expect(await context.prisma.task.count({ where: { projectId } })).toBe(1);

    await request(server())
      .patch(`${listUrl}/${webhook.id}`)
      .set(owner.auth)
      .send({ onRepeat: 'COMMENT' })
      .expect(200);
    const commented = await post(contact({ phone: '+15125550199' })).expect(200);
    expect(commented.body.data).toEqual({ outcome: 'COMMENTED', taskId });
    const comments = await context.prisma.comment.findMany({ where: { taskId } });
    expect(comments).toHaveLength(1);
    expect(comments[0]?.body).toContain('Sent again through the “GHL leads” webhook');
    expect(comments[0]?.body).toContain('+15125550199');

    // Another contact is another task.
    await post(contact({ contact_id: 'ghl-contact-2', full_name: 'Bob Builder' })).expect(201);
    expect(await context.prisma.task.count({ where: { projectId } })).toBe(2);

    // With the first task deleted, its contact makes a new one.
    await context.prisma.task.update({ where: { id: taskId }, data: { archivedAt: new Date() } });
    const again = await post(contact()).expect(201);
    expect(again.body.data.taskId).not.toBe(taskId);
  });

  it('takes form fields as well as JSON', async () => {
    const setup = await setUp();
    const webhook = await createWebhook(setup);

    const posted = await request(server())
      .post(pathOf(webhook.url))
      .type('form')
      .send('name=Website+enquiry&email=visitor%40example.com')
      .expect(201);
    const task = await context.prisma.task.findUniqueOrThrow({
      where: { id: posted.body.data.taskId as string },
    });
    expect(task.title).toBe('Website enquiry');
  });

  it('turns away what it cannot take, says why, and keeps a record', async () => {
    const setup = await setUp();
    const { owner, projectId, listUrl } = setup;
    const webhook = await createWebhook(setup);

    await request(server())
      .post(url('/inbound/webhooks/cth_nosuchwebhookxxxxxxxxxxxxxxxxxxxx'))
      .send(contact())
      .expect(404);
    await request(server()).post(url('/inbound/webhooks/not-a-token')).send({}).expect(404);

    const list = await request(server()).post(pathOf(webhook.url)).send([contact()]).expect(422);
    expect(list.body.error.code).toBe('VALIDATION_FAILED');

    await request(server())
      .patch(`${listUrl}/${webhook.id}`)
      .set(owner.auth)
      .send({ isActive: false })
      .expect(200);
    const off = await request(server()).post(pathOf(webhook.url)).send(contact()).expect(403);
    expect(off.body.error.code).toBe('INBOUND_WEBHOOK_TURNED_OFF');
    expect(await context.prisma.task.count({ where: { projectId } })).toBe(0);

    const detail = await request(server())
      .get(`${listUrl}/${webhook.id}`)
      .set(owner.auth)
      .expect(200);
    expect(
      detail.body.data.recent.map((row: { outcome: string; reason: string }) => [
        row.outcome,
        row.reason,
      ]),
    ).toEqual([
      ['REJECTED', 'The webhook is turned off.'],
      ['REJECTED', 'Send one JSON object, or form fields, per request.'],
    ]);
  });

  it('gives a webhook a new URL, and the old one stops working', async () => {
    const setup = await setUp();
    const { owner, listUrl } = setup;
    const webhook = await createWebhook(setup);

    const reset = await request(server())
      .post(`${listUrl}/${webhook.id}/url`)
      .set(owner.auth)
      .expect(200);
    expect(reset.body.data.url).not.toBe(webhook.url);
    await request(server()).post(pathOf(webhook.url)).send(contact()).expect(404);
    await request(server()).post(pathOf(reset.body.data.url)).send(contact()).expect(201);
  });

  it('lets editors set webhooks up, within a limit, and checks the section and assignee', async () => {
    const setup = await setUp();
    const { member, guest, workspaceId, listUrl } = setup;

    await request(server()).post(listUrl).set(member.auth).send({ name: 'Zapier' }).expect(201);
    await request(server()).post(listUrl).set(guest.auth).send({ name: 'Nope' }).expect(403);
    const invalid = await request(server())
      .post(listUrl)
      .set(member.auth)
      .send({ name: '', dueInDays: -1 })
      .expect(422);
    expect(invalid.body.error.code).toBe('VALIDATION_FAILED');

    const other = await request(server())
      .post(url(`/workspaces/${workspaceId}/projects`))
      .set(setup.owner.auth)
      .send({ name: 'Elsewhere' })
      .expect(201);
    const otherSection = await context.prisma.section.findFirstOrThrow({
      where: { projectId: other.body.data.id as string },
    });
    await request(server())
      .post(listUrl)
      .set(member.auth)
      .send({ name: 'Wrong section', sectionId: otherSection.id })
      .expect(422);
    // Nor to someone outside the project, though they can see it.
    const outsider = await request(server())
      .post(listUrl)
      .set(member.auth)
      .send({ name: 'Wrong assignee', assigneeId: member.userId })
      .expect(422);
    expect(outsider.body.error.details.issues).toEqual([
      expect.objectContaining({ path: 'assigneeId' }),
    ]);

    for (let index = 1; index < 10; index += 1) {
      await request(server())
        .post(listUrl)
        .set(member.auth)
        .send({ name: `Hook ${index}` })
        .expect(201);
    }
    const full = await request(server())
      .post(listUrl)
      .set(member.auth)
      .send({ name: 'One too many' })
      .expect(409);
    expect(full.body.error.code).toBe('INBOUND_WEBHOOK_LIMIT_REACHED');

    const listed = await request(server()).get(listUrl).set(member.auth).expect(200);
    expect(listed.body.data).toHaveLength(10);
    const id = listed.body.data[0].id as string;
    await request(server()).delete(`${listUrl}/${id}`).set(member.auth).expect(204);
    await request(server()).get(`${listUrl}/${id}`).set(member.auth).expect(404);
  });
});
