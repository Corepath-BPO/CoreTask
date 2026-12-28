import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';

import { AppException } from '../../common/exceptions/app.exception';
import type { PrismaService } from '../../database/prisma.service';
import {
  AsanaApiError,
  type AsanaApiClient,
  type AsanaParams,
} from '../../integrations/asana/asana-api.client';
import type { StorageService } from '../../integrations/storage/storage.service';
import { AsanaWriteBackLedger } from '../asana-write-back/asana-write-back.ledger';

import {
  AsanaImportRun,
  pool,
  readableError,
  changeLine,
  historyId,
  type AsanaImportDeps,
} from './asana-import-run';
import { AsanaLiveSyncService } from './asana-live-sync.service';

// ---------------------------------------------------------------------------
// An in-memory stand-in for the Prisma calls the importer makes
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

/** Composite keys `createMany({ skipDuplicates })` and `upsert` match on. */
const UNIQUE: Record<string, string[][]> = {
  user: [['email']],
  workspaceMember: [['workspaceId', 'userId']],
  teamMember: [['teamId', 'userId']],
  projectMember: [['projectId', 'userId']],
  projectCustomField: [['projectId', 'customFieldId']],
  taskCustomFieldValue: [['taskId', 'customFieldId']],
  taskProject: [['taskId', 'projectId']],
  taskTag: [['taskId', 'tagId']],
  tag: [['workspaceId', 'nameKey']],
  follower: [['taskId', 'userId']],
  taskLike: [['taskId', 'userId']],
  commentMention: [['commentId', 'userId']],
  commentLike: [['commentId', 'userId']],
  portfolioProject: [['portfolioId', 'projectId']],
  taskDependency: [['blockedTaskId', 'blockingTaskId']],
  externalRef: [['workspaceId', 'source', 'entityType', 'externalId']],
  activityLog: [['id']],
};

function notFound(): Error {
  return new Prisma.PrismaClientKnownRequestError('Record not found', {
    code: 'P2025',
    clientVersion: 'test',
  });
}

/** `{ a_b: { a, b } }` and `{ a: 1 }` alike become a flat set of conditions. */
function flatten(where: Row = {}): Row {
  const flat: Row = {};
  for (const [key, value] of Object.entries(where)) {
    const isCompound =
      key.includes('_') && value !== null && typeof value === 'object' && !Array.isArray(value);
    if (isCompound) Object.assign(flat, value as Row);
    else flat[key] = value;
  }
  return flat;
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(flatten(where)).every(([key, condition]) => {
    const value = row[key];
    // A column never written reads as null, as it does in the database.
    if (condition === null) return value === null || value === undefined;
    if (condition !== null && typeof condition === 'object' && !(condition instanceof Date)) {
      const operator = condition as { in?: unknown[]; not?: unknown; gt?: Date; lt?: Date };
      if ('in' in operator) return (operator.in ?? []).includes(value);
      if ('not' in operator) {
        return operator.not === null
          ? value !== null && value !== undefined
          : value !== operator.not;
      }
      if ('gt' in operator) return value instanceof Date && value > (operator.gt as Date);
      if ('lt' in operator) return value instanceof Date && value < (operator.lt as Date);
      return false;
    }
    return value === condition;
  });
}

class FakeTable {
  rows: Row[] = [];

  constructor(private readonly name: string) {}

  private sameKey(a: Row, b: Row): boolean {
    return (UNIQUE[this.name] ?? []).some((fields) =>
      fields.every((field) => a[field] === b[field]),
    );
  }

  private insert(data: Row): Row {
    const row: Row = Object.fromEntries(
      Object.entries(data).filter(([, value]) => value !== undefined),
    );
    row['id'] ??= randomUUID();
    row['createdAt'] ??= new Date();
    if (this.rows.some((existing) => this.sameKey(existing, row))) {
      throw new Prisma.PrismaClientKnownRequestError('Unique constraint', {
        code: 'P2002',
        clientVersion: 'test',
      });
    }
    this.rows.push(row);
    return row;
  }

  findUnique = async ({ where }: { where: Row }) =>
    this.rows.find((row) => matches(row, where)) ?? null;
  findUniqueOrThrow = async ({ where }: { where: Row }) => {
    const row = this.rows.find((candidate) => matches(candidate, where));
    if (!row) throw notFound();
    return row;
  };
  findFirst = async ({ where }: { where?: Row } = {}) =>
    this.rows.find((row) => matches(row, where)) ?? null;
  findMany = async ({ where, distinct }: { where?: Row; distinct?: string[] } = {}) => {
    const found = this.rows.filter((row) => matches(row, where));
    if (!distinct) return found;
    const seen = new Set<string>();
    return found.filter((row) => {
      const key = distinct.map((field) => String(row[field])).join('|');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  count = async ({ where }: { where?: Row } = {}) =>
    this.rows.filter((row) => matches(row, where)).length;
  create = async ({ data }: { data: Row }) => this.insert(data);
  createMany = async ({ data }: { data: Row[] }) => {
    let count = 0;
    for (const row of data) {
      if (this.rows.some((existing) => this.sameKey(existing, row))) continue;
      this.insert(row);
      count += 1;
    }
    return { count };
  };
  update = async ({ where, data }: { where: Row; data: Row }) => {
    const row = this.rows.find((candidate) => matches(candidate, where));
    if (!row) throw notFound();
    Object.assign(row, data);
    return row;
  };
  updateMany = async ({ where, data }: { where: Row; data: Row }) => {
    const found = this.rows.filter((row) => matches(row, where));
    for (const row of found) Object.assign(row, data);
    return { count: found.length };
  };
  upsert = async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
    const row = this.rows.find((candidate) => matches(candidate, where));
    if (row) return Object.assign(row, update);
    return this.insert(create);
  };
  aggregate = async ({ where, _max }: { where?: Row; _max: Record<string, boolean> }) => {
    const found = this.rows.filter((row) => matches(row, where));
    const max = Object.fromEntries(
      Object.keys(_max).map((field) => {
        const values = found
          .map((row) => row[field])
          .filter((v): v is number => typeof v === 'number');
        return [field, values.length ? Math.max(...values) : null];
      }),
    );
    return { _max: max };
  };
  deleteMany = async ({ where }: { where: Row }) => {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => !matches(row, where));
    return { count: before - this.rows.length };
  };
}

function fakePrisma() {
  const tables = new Map<string, FakeTable>();
  const table = (name: string) => {
    if (!tables.has(name)) tables.set(name, new FakeTable(name));
    return tables.get(name) as FakeTable;
  };
  const prisma = new Proxy({}, { get: (_target, name: string) => table(name) });
  return { prisma: prisma as unknown as PrismaService, table };
}

// ---------------------------------------------------------------------------
// A small Asana organisation
// ---------------------------------------------------------------------------

const WS = '100';

function organisation() {
  const task1 = {
    gid: 'T1',
    name: 'Fix the boiler',
    resource_subtype: 'default_task',
    html_notes:
      '<body>Call <a data-asana-gid="U2" data-asana-type="user">@Bob</a> first\nThen order parts</body>',
    completed: false,
    assignee: { gid: 'U2' },
    due_on: '2026-11-01',
    created_at: '2026-10-01T10:00:00.000Z',
    created_by: { gid: 'U1' },
    num_subtasks: 1,
    memberships: [
      { project: { gid: 'P1' }, section: { gid: 'S1' } },
      { project: { gid: 'P2' }, section: null },
    ],
    tags: [],
    followers: [{ gid: 'U1' }, { gid: 'U2' }],
    likes: [{ user: { gid: 'U1' } }],
    dependencies: [{ gid: 'T2' }],
    custom_type: { gid: 'CT', name: 'Ticket' },
    custom_fields: [
      { gid: 'F1', resource_subtype: 'enum', enum_value: { gid: 'O2' } },
      { gid: 'F2', resource_subtype: 'text', text_value: 'Unit 4B' },
      { gid: 'F3', resource_subtype: 'reference', display_value: 'Acme Holdings' },
    ],
  };
  const task2 = {
    gid: 'T2',
    name: 'Order parts',
    completed: true,
    completed_at: '2026-10-02T12:00:00.000Z',
    num_subtasks: 0,
    memberships: [{ project: { gid: 'P1' }, section: { gid: 'S2' } }],
    custom_fields: [{ gid: 'F2', resource_subtype: 'text', text_value: null }],
  };

  return {
    tasks: { T1: task1, T2: task2 } as Record<string, Row>,
    routes: (path: string, params: AsanaParams): unknown[] => {
      switch (path) {
        case `/workspaces/${WS}/workspace_memberships`:
          return [
            {
              gid: 'M1',
              user: { gid: 'U1', name: 'Ada Lovelace', email: 'Ada@Example.com' },
              is_admin: true,
            },
            { gid: 'M2', user: { gid: 'U2', name: 'Bob Builder', email: 'bob@example.com' } },
          ];
        case `/workspaces/${WS}/teams`:
          return [{ gid: 'TEAM1', name: 'Leasing' }];
        case '/teams/TEAM1/users':
          return [{ gid: 'U1' }, { gid: 'U2' }];
        case `/workspaces/${WS}/custom_fields`:
          return [
            {
              gid: 'F1',
              name: 'Priority',
              resource_subtype: 'enum',
              enum_options: [
                { gid: 'O1', name: 'Low', color: 'green', enabled: true },
                { gid: 'O2', name: 'High', color: 'red', enabled: true },
              ],
            },
            { gid: 'F2', name: 'Unit', resource_subtype: 'text' },
            { gid: 'F3', name: 'Client record', resource_subtype: 'reference' },
          ];
        case `/workspaces/${WS}/tags`:
          return [];
        case '/projects':
          return params['archived'] === true
            ? [
                {
                  gid: 'P2',
                  name: 'Old leases',
                  archived: true,
                  privacy_setting: 'public_to_workspace',
                },
              ]
            : [
                {
                  gid: 'P1',
                  name: 'Maintenance',
                  color: 'dark-green',
                  privacy_setting: 'private',
                  owner: { gid: 'U1' },
                  team: { gid: 'TEAM1' },
                  html_notes: '<body>Repairs</body>',
                },
              ];
        case '/memberships':
          return params['parent'] === 'P1'
            ? [
                { gid: 'PM1', member: { gid: 'U1', resource_type: 'user' }, access_level: 'admin' },
                {
                  gid: 'PM2',
                  member: { gid: 'TEAM1', resource_type: 'team' },
                  access_level: 'editor',
                },
              ]
            : [];
        case '/projects/P1/sections':
          return [
            { gid: 'S1', name: 'To do' },
            { gid: 'S2', name: 'Done' },
          ];
        case '/projects/P2/sections':
          return [{ gid: 'S3', name: 'Untitled section' }];
        // A section's tasks in Asana's order, which live sync places a task by.
        case '/sections/S1/tasks':
          return [{ gid: 'T1' }];
        case '/sections/S2/tasks':
          return [{ gid: 'T2' }];
        case '/projects/P1/custom_field_settings':
          return [
            { gid: 'CFS1', custom_field: { gid: 'F1' } },
            { gid: 'CFS2', custom_field: { gid: 'F2' } },
            { gid: 'CFS3', custom_field: { gid: 'F3' } },
          ];
        case '/projects/P2/custom_field_settings':
        case '/status_updates':
        case '/portfolios':
        case `/workspaces/${WS}/typeahead`:
          return [];
        case '/task_templates':
          return params['project'] === 'P1'
            ? [
                {
                  gid: 'TT1',
                  name: 'New hire',
                  created_by: { gid: 'U2' },
                  template: {
                    name: 'Onboard a new hire',
                    html_description: '<body>Welcome aboard</body>',
                    relative_due_on: 5,
                    task_resource_subtype: 'default_task',
                    subtasks: [{ name: 'Laptop' }, { name: 'Badge' }],
                  },
                },
              ]
            : [];
        case '/tasks':
          return params['project'] === 'P1' ? [task1, task2] : [task1];
        case '/tasks/T1/subtasks':
          return [{ gid: 'ST1', name: 'Check pressure', num_subtasks: 1, assignee: { gid: 'U2' } }];
        case '/tasks/ST1/subtasks':
          return [{ gid: 'SST1', name: 'Write down the reading', num_subtasks: 0 }];
        case '/tasks/T1/stories':
          return [
            { gid: 'ST-sys', resource_subtype: 'assigned', text: 'assigned to Bob' },
            {
              gid: 'C1',
              resource_subtype: 'comment_added',
              html_text:
                '<body>Thanks <a data-asana-gid="U2" data-asana-type="user">@Bob</a></body>',
              created_at: '2026-10-03T08:00:00.000Z',
              created_by: { gid: 'U1', name: 'Ada Lovelace' },
              likes: [{ user: { gid: 'U2' } }],
            },
            {
              gid: 'C2',
              resource_subtype: 'comment_added',
              text: 'From a contractor',
              created_by: { gid: 'X9', name: 'Outside Contractor' },
            },
            { gid: 'ST-att', resource_subtype: 'attachment_added' },
          ];
        case '/attachments':
          return [
            {
              gid: 'A1',
              name: 'boiler.png',
              host: 'asana',
              size: 9,
              download_url: 'https://files.asana.test/a1',
            },
            { gid: 'A2', name: 'Lease.pdf', host: 'gdrive', view_url: 'https://drive.test/lease' },
          ];
        default:
          if (path.endsWith('/subtasks') || path.endsWith('/stories')) return [];
          if (/^\/sections\/[^/]+\/tasks$/.test(path)) return [];
          throw new Error(`Unexpected Asana call: ${path}`);
      }
    },
  };
}

type Search = (params: AsanaParams) => Row[];

function fakeAsana(
  routes: (path: string, params: AsanaParams) => unknown[] | Promise<unknown[]>,
  search?: Search,
) {
  const client = {
    requestCount: 0,
    list: jest.fn(async (path: string, params: AsanaParams = {}) => {
      client.requestCount += 1;
      return routes(path, params);
    }),
    get: jest.fn(async (path: string, params: AsanaParams = {}) => {
      client.requestCount += 1;
      if (path.endsWith('/tasks/search')) {
        if (search) return search(params);
        // Without `search`, this organisation has no search: a free Asana plan, refused.
        throw new AsanaApiError(path, 402, 'Search is only available to premium users.');
      }
      // One task or field, asked for by gid: the organisation answers, or refuses.
      if (/^\/(tasks|custom_fields|tags|projects)\/[^/]+$/.test(path)) return routes(path, params);
      if (path.endsWith('/typeahead')) return routes(path, params);
      // The contractor is not in the workspace, and Asana will not say who they are.
      throw new Error(`Not found: ${path}`);
    }),
    download: jest.fn(async () => ({ body: Buffer.from('png-bytes'), contentType: 'image/png' })),
  };
  return client;
}

function fakeStorage() {
  return {
    maxFileSizeBytes: 25 * 1024 * 1024,
    assertUploadAllowed: jest.fn(),
    buildObjectKey: jest.fn(
      (workspaceId: string) => `workspaces/${workspaceId}/${randomUUID()}.png`,
    ),
    putObject: jest.fn(async () => undefined),
  };
}

const logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };

async function setUp() {
  const db = fakePrisma();
  const workspaceId = randomUUID();
  const starter = await db
    .table('user')
    .create({ data: { email: 'ada@example.com', name: 'Ada L.' } });
  await db.table('workspaceMember').create({
    data: { workspaceId, userId: starter['id'], role: 'OWNER' },
  });
  const run = await db.table('importRun').create({ data: { workspaceId, status: 'RUNNING' } });
  return { db, workspaceId, starterId: starter['id'] as string, runId: run['id'] as string };
}

async function runImport(
  context: Awaited<ReturnType<typeof setUp>>,
  org = organisation(),
  storage = fakeStorage(),
  search?: Search,
  beside?: Parameters<AsanaImportRun['execute']>[0],
) {
  const asana = fakeAsana(org.routes, search);
  const job = new AsanaImportRun(
    {
      prisma: context.db.prisma,
      asana: asana as unknown as AsanaApiClient,
      storage: storage as unknown as StorageService,
      logger: logger as never,
      concurrency: 3,
    },
    context.runId,
    context.workspaceId,
    WS,
    context.starterId,
  );
  const status = await job.execute(beside);
  return { status, job, asana, storage };
}

const rows = (context: Awaited<ReturnType<typeof setUp>>, name: string) =>
  context.db.table(name).rows;

const bobOf = (context: Awaited<ReturnType<typeof setUp>>) =>
  rows(context, 'user').find((user) => user['email'] === 'bob@example.com') as Row;

/** Someone's rows in a table that names people by `userId`. */
const rowsOf = (context: Awaited<ReturnType<typeof setUp>>, name: string, person: Row) =>
  rows(context, name).filter((row) => row['userId'] === person['id']);

/**
 * What a project's List shows, by section name, in order: its top-level tasks
 * and the tasks linked in — a subtask that is a row of it among them — each
 * at its place there.
 */
function listOf(
  context: Awaited<ReturnType<typeof setUp>>,
  projectName: string,
): Record<string, string[]> {
  const project = rows(context, 'project').find((row) => row['name'] === projectName) as Row;
  const sectionName = new Map(
    rows(context, 'section').map((row) => [row['id'], row['name'] as string]),
  );
  const tasks = new Map(rows(context, 'task').map((row) => [row['id'], row]));
  const placed: { title: string; section: string; position: number }[] = [];
  const place = (task: Row, sectionId: unknown, position: unknown) => {
    if (task['archivedAt']) return;
    placed.push({
      title: task['title'] as string,
      section: sectionName.get(sectionId) ?? '(none)',
      position: position as number,
    });
  };
  for (const task of tasks.values()) {
    if (task['projectId'] === project['id'] && !task['parentTaskId']) {
      place(task, task['sectionId'], task['position']);
    }
  }
  for (const link of rows(context, 'taskProject')) {
    if (link['projectId'] !== project['id']) continue;
    place(tasks.get(link['taskId']) as Row, link['sectionId'], link['position']);
  }
  const list: Record<string, string[]> = {};
  for (const row of placed.sort((a, b) => a.position - b.position)) {
    (list[row.section] ??= []).push(row.title);
  }
  return list;
}

/** What removing someone from the workspace leaves, as `MembersService.endMembership` does it. */
async function removeFromWorkspace(context: Awaited<ReturnType<typeof setUp>>, person: Row) {
  const { db, workspaceId } = context;
  const userId = person['id'];
  await db.table('task').updateMany({
    where: { workspaceId, assigneeId: userId, status: 'TODO' },
    data: { assigneeId: null },
  });
  for (const name of ['teamMember', 'projectMember', 'follower']) {
    await db.table(name).deleteMany({ where: { userId } });
  }
  await db
    .table('project')
    .updateMany({ where: { workspaceId, leadId: userId }, data: { leadId: null } });
  await db.table('workspaceMember').deleteMany({ where: { workspaceId, userId } });
}

// ---------------------------------------------------------------------------

describe('AsanaImportRun', () => {
  it('brings people across by e-mail, with a placeholder for anyone without an account', async () => {
    const context = await setUp();
    const { status, job } = await runImport(context);

    expect(job.snapshot().errors).toEqual([]);
    expect(status).toBe('SUCCEEDED');

    const users = rows(context, 'user');
    expect(users).toHaveLength(2);
    const bob = users.find((user) => user['email'] === 'bob@example.com') as Row;
    expect(bob['passwordHash']).toBeNull();
    expect(bob['name']).toBe('Bob Builder');

    const roles = rows(context, 'workspaceMember')
      .map((member) => member['role'])
      .sort();
    // Ada keeps OWNER: an import never lowers the person who ran it.
    expect(roles).toEqual(['MEMBER', 'OWNER']);
    expect(rows(context, 'teamMember')).toHaveLength(2);
    expect(job.snapshot().counts['placeholders']).toEqual({ done: 1 });
  });

  it('maps projects, sections, fields and tasks the way CoreTask holds them', async () => {
    const context = await setUp();
    await runImport(context);

    const [maintenance, old] = ['Maintenance', 'Old leases'].map(
      (name) => rows(context, 'project').find((project) => project['name'] === name) as Row,
    ) as [Row, Row];
    expect(maintenance['visibility']).toBe('PRIVATE');
    expect(maintenance['color']).toBe('#22C55E');
    expect(maintenance['description']).toBe('<p>Repairs</p>');
    expect(maintenance['teamId']).toBe(rows(context, 'team')[0]?.['id']);
    expect(old['status']).toBe('ARCHIVED');
    expect(old['archivedAt']).toBeInstanceOf(Date);
    expect(rows(context, 'section').map((section) => section['name'])).toEqual([
      'To do',
      'Done',
      'Untitled section',
    ]);

    const task = rows(context, 'task').find((row) => row['title'] === 'Fix the boiler') as Row;
    const bob = rows(context, 'user').find((user) => user['email'] === 'bob@example.com') as Row;
    expect(task['projectId']).toBe(maintenance['id']);
    expect(task['sectionId']).toBe(rows(context, 'section')[0]?.['id']);
    expect(task['assigneeId']).toBe(bob['id']);
    expect(task['dueDate']).toEqual(new Date('2026-11-01T00:00:00.000Z'));
    expect(task['description']).toBe(
      `<p>Call <span data-mention="${String(bob['id'])}">@Bob Builder</span> first</p><p>Then order parts</p>` +
        '<p><strong>Linked files</strong></p><ul><li><a href="https://drive.test/lease" target="_blank" rel="noopener noreferrer">Lease.pdf</a></li></ul>',
    );
    // Also in the archived project, where Asana multi-homed it.
    expect(rows(context, 'taskProject')).toEqual([
      expect.objectContaining({ taskId: task['id'], projectId: old['id'] }),
    ]);

    const done = rows(context, 'task').find((row) => row['title'] === 'Order parts') as Row;
    expect(done['status']).toBe('DONE');
    expect(done['completedAt']).toEqual(new Date('2026-10-02T12:00:00.000Z'));

    const ticket = rows(context, 'tag').find((tag) => tag['name'] === 'Ticket') as Row;
    expect(rows(context, 'taskTag')).toEqual([
      expect.objectContaining({ taskId: task['id'], tagId: ticket['id'] }),
    ]);

    const values = rows(context, 'taskCustomFieldValue').filter(
      (value) => value['taskId'] === task['id'],
    );
    const high = rows(context, 'customFieldOption').find(
      (option) => option['label'] === 'High',
    ) as Row;
    expect(values.map((value) => value['optionIds'])).toContainEqual([high['id']]);
    expect(values.map((value) => value['textValue'])).toEqual(
      expect.arrayContaining(['Unit 4B', 'Acme Holdings']),
    );
    expect(rows(context, 'projectCustomField')).toHaveLength(3);

    expect(rows(context, 'follower')).toHaveLength(2);
    expect(rows(context, 'taskLike')).toHaveLength(1);
    expect(rows(context, 'taskDependency')).toEqual([
      expect.objectContaining({ blockedTaskId: task['id'], blockingTaskId: done['id'] }),
    ]);
  });

  it('makes whoever Asana gives work to in a project a member of it', async () => {
    const context = await setUp();
    await runImport(context);
    const maintenance = rows(context, 'project').find(
      (project) => project['name'] === 'Maintenance',
    ) as Row;
    const bob = rows(context, 'user').find((user) => user['email'] === 'bob@example.com') as Row;
    const carol = await context.db
      .table('user')
      .create({ data: { email: 'carol@example.com', name: 'Carol' } });
    await context.db.table('workspaceMember').create({
      data: { workspaceId: context.workspaceId, userId: carol['id'], role: 'MEMBER' },
    });
    // A rule here hands Carol a checklist subtask, though no Asana membership names her.
    await context.db.table('automationRule').create({
      data: {
        workspaceId: context.workspaceId,
        projectId: maintenance['id'],
        status: 'ACTIVE',
        publishedVersion: {
          nodes: [
            {
              id: 'n1',
              nodeType: 'ACTION',
              subtype: 'CREATE_SUBTASK',
              configuration: { subtasks: [{ title: 'Sign the lease', assigneeId: carol['id'] }] },
            },
          ],
        },
      },
    });

    const { job } = await runImport(context);

    const members = rows(context, 'projectMember').filter(
      (row) => row['projectId'] === maintenance['id'],
    );
    // Bob, assigned "Fix the boiler", and Carol, named by the rule.
    expect(members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: bob['id'], role: 'EDITOR' }),
        expect.objectContaining({ userId: carol['id'], role: 'EDITOR' }),
      ]),
    );
    expect(job.snapshot().counts['assigneesAddedToProjects']).toEqual({ done: 1 });
  });

  /** The organisation with Bob leading Maintenance and having done "Order parts". */
  function bobLeads() {
    const org = organisation();
    (org.tasks['T2'] as Row)['assignee'] = { gid: 'U2' };
    const routes = org.routes;
    return {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        const result = routes(path, params);
        if (path !== '/projects') return result;
        return result.map((project) =>
          (project as Row)['gid'] === 'P1'
            ? { ...(project as Row), owner: { gid: 'U2' } }
            : project,
        );
      },
    };
  }

  const titledTask = (context: Awaited<ReturnType<typeof setUp>>, title: string) =>
    rows(context, 'task').find((row) => row['title'] === title) as Row;

  it('does not add back someone removed here while Asana still lists them', async () => {
    const context = await setUp();
    await runImport(context, bobLeads());
    const bob = bobOf(context);
    const ada = rows(context, 'user').find((user) => user['id'] === context.starterId) as Row;
    const maintenance = rows(context, 'project').find(
      (project) => project['name'] === 'Maintenance',
    ) as Row;
    expect(maintenance['leadId']).toBe(bob['id']);
    const adaBefore = ['workspaceMember', 'teamMember', 'projectMember', 'follower'].map(
      (name) => rowsOf(context, name, ada).length,
    );
    await removeFromWorkspace(context, bob);

    const { status, job } = await runImport(context, bobLeads());

    expect(status).toBe('SUCCEEDED');
    expect(rowsOf(context, 'workspaceMember', bob)).toEqual([]);
    expect(rowsOf(context, 'teamMember', bob)).toEqual([]);
    expect(rowsOf(context, 'projectMember', bob)).toEqual([]);
    expect(rowsOf(context, 'follower', bob)).toEqual([]);
    expect(maintenance['leadId']).toBeNull();
    // Open work stays unassigned; finished work still says who did it.
    expect(titledTask(context, 'Fix the boiler')['assigneeId']).toBeNull();
    expect(titledTask(context, 'Check pressure')['assigneeId']).toBeNull();
    expect(titledTask(context, 'Order parts')['assigneeId']).toBe(bob['id']);
    // Still Bob to the run: no second account, and the task's text still names him.
    expect(rows(context, 'user')).toHaveLength(2);
    expect(String(titledTask(context, 'Fix the boiler')['description'])).toContain(
      `data-mention="${String(bob['id'])}"`,
    );
    expect(job.snapshot().counts['keptOut']).toEqual({ done: 1 });

    // Ada, still here, keeps everything she had.
    expect(
      ['workspaceMember', 'teamMember', 'projectMember', 'follower'].map(
        (name) => rowsOf(context, name, ada).length,
      ),
    ).toEqual(adaBefore);
    expect(rowsOf(context, 'workspaceMember', ada)).toEqual([
      expect.objectContaining({ role: 'OWNER' }),
    ]);
    expect(adaBefore.every((count) => count > 0)).toBe(true);
  });

  it('brings someone back with everything Asana gives them once they are invited again', async () => {
    const context = await setUp();
    await runImport(context);
    const bob = bobOf(context);
    await removeFromWorkspace(context, bob);
    await runImport(context);
    expect(rowsOf(context, 'workspaceMember', bob)).toEqual([]);

    // Accepting an invitation makes the membership; there is nothing else to undo.
    await context.db.table('workspaceMember').create({
      data: { workspaceId: context.workspaceId, userId: bob['id'], role: 'MEMBER' },
    });
    const { job } = await runImport(context);

    expect(titledTask(context, 'Fix the boiler')['assigneeId']).toBe(bob['id']);
    expect(rowsOf(context, 'teamMember', bob)).toHaveLength(1);
    expect(rowsOf(context, 'follower', bob)).toHaveLength(1);
    expect(rowsOf(context, 'projectMember', bob)).not.toEqual([]);
    expect(job.snapshot().counts['keptOut']).toBeUndefined();
  });

  it('keeps a deleted account’s work on it, rather than a new account in their name', async () => {
    const context = await setUp();
    await runImport(context, bobLeads());
    const bob = bobOf(context);
    await removeFromWorkspace(context, bob);
    // As `AccountDeletionService.scrub` leaves the account.
    Object.assign(bob, {
      email: `deleted+${String(bob['id'])}@deleted.coretask.invalid`,
      name: 'Deleted user',
    });

    await runImport(context, bobLeads());

    expect(rows(context, 'user')).toHaveLength(2);
    expect(rows(context, 'user').map((user) => user['email'])).not.toContain('bob@example.com');
    expect(titledTask(context, 'Order parts')['assigneeId']).toBe(bob['id']);
    expect(rowsOf(context, 'workspaceMember', bob)).toEqual([]);
  });

  it('nests subtasks as Asana does, a subtask’s own under it', async () => {
    const context = await setUp();
    const { job } = await runImport(context);

    const titled = (title: string) =>
      rows(context, 'task').find((row) => row['title'] === title) as Row;
    const top = titled('Fix the boiler');
    const check = titled('Check pressure');
    const reading = titled('Write down the reading');
    expect(check['parentTaskId']).toBe(top['id']);
    expect(reading['parentTaskId']).toBe(check['id']);
    expect(
      [check, reading].every(
        (row) => row['projectId'] === top['projectId'] && row['sectionId'] === null,
      ),
    ).toBe(true);
    expect(job.snapshot().counts['nested']).toEqual({ done: 1 });
  });

  it('moves a subtask an earlier run laid under the top task back under its parent', async () => {
    const context = await setUp();
    await runImport(context);
    const titled = (title: string) =>
      rows(context, 'task').find((row) => row['title'] === title) as Row;
    // As a run that nested one level left it.
    titled('Write down the reading')['parentTaskId'] = titled('Fix the boiler')['id'];

    await runImport(context);

    expect(titled('Write down the reading')['parentTaskId']).toBe(titled('Check pressure')['id']);
  });

  it('keeps comments, not system history, crediting whoever wrote them', async () => {
    const context = await setUp();
    await runImport(context);

    const comments = rows(context, 'comment');
    expect(comments).toHaveLength(2);
    const fromAda = comments.find((comment) => String(comment['body']).includes('Thanks')) as Row;
    expect(fromAda['authorId']).toBe(context.starterId);
    expect(fromAda['createdAt']).toEqual(new Date('2026-10-03T08:00:00.000Z'));
    expect(rows(context, 'commentMention')).toHaveLength(1);
    expect(rows(context, 'commentLike')).toHaveLength(1);

    // Nobody to credit: posted by whoever ran it, saying whose words they are.
    const outside = comments.find((comment) =>
      String(comment['body']).includes('contractor'),
    ) as Row;
    expect(outside['body']).toBe(
      '<p><em>Outside Contractor wrote in Asana:</em></p><p>From a contractor</p>',
    );
  });

  it('copies Asana-held files into storage and links the rest', async () => {
    const context = await setUp();
    const { storage, asana } = await runImport(context);

    expect(asana.download).toHaveBeenCalledWith('https://files.asana.test/a1', 25 * 1024 * 1024);
    expect(storage.putObject).toHaveBeenCalledTimes(1);
    expect(rows(context, 'attachment')).toEqual([
      expect.objectContaining({
        filename: 'boiler.png',
        mimeType: 'image/png',
        status: 'READY',
        sizeBytes: 9,
      }),
    ]);
  });

  it('keeps every record as Asana sent it, for mapping later', async () => {
    const context = await setUp();
    const org = organisation();
    await runImport(context, org);

    const taskRef = rows(context, 'externalRef').find(
      (ref) => ref['entityType'] === 'task' && ref['externalId'] === 'T1',
    ) as Row;
    expect(taskRef['snapshot']).toEqual(org.tasks['T1']);

    const fileRef = rows(context, 'externalRef').find(
      (ref) => ref['entityType'] === 'attachment',
    ) as Row;
    // The signed download address is short-lived, so it is not kept.
    expect(fileRef['snapshot']).not.toHaveProperty('download_url');
  });

  it('updates in place when run again, instead of making a second copy', async () => {
    const context = await setUp();
    await runImport(context);
    const counts = () =>
      Object.fromEntries(
        [
          'user',
          'project',
          'section',
          'task',
          'comment',
          'attachment',
          'externalRef',
          'taskCustomFieldValue',
          'follower',
        ].map((name) => [name, rows(context, name).length]),
      );
    const before = counts();

    const org = organisation();
    (org.tasks['T1'] as Row)['name'] = 'Fix the boiler today';
    const storage = fakeStorage();
    const { status } = await runImport(context, org, storage);

    expect(status).toBe('SUCCEEDED');
    expect(counts()).toEqual(before);
    expect(rows(context, 'task').map((row) => row['title'])).toContain('Fix the boiler today');
    // The file came across the first time; it is not copied again.
    expect(storage.putObject).not.toHaveBeenCalled();
    const task = rows(context, 'task').find(
      (row) => row['title'] === 'Fix the boiler today',
    ) as Row;
    expect(String(task['description']).match(/Linked files/g)).toHaveLength(1);
  });

  /** The organisation after T1 was deleted: gone from every list, and 404 by gid. */
  function withoutT1(answer: () => unknown = () => notInAsana('T1')) {
    const org = organisation();
    const routes = org.routes;
    return {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        if (path === '/tasks/T1') return answer() as unknown[];
        const result = routes(path, params);
        return path === '/tasks' ? result.filter((task) => (task as Row)['gid'] !== 'T1') : result;
      },
    };
  }

  function notInAsana(gid: string): never {
    throw new AsanaApiError(`/tasks/${gid}`, 404, 'Unknown object: ' + gid);
  }

  const taskTitled = (context: Awaited<ReturnType<typeof setUp>>, title: string) =>
    rows(context, 'task').find((row) => row['title'] === title) as Row;

  const taskRef = (context: Awaited<ReturnType<typeof setUp>>, gid: string) =>
    rows(context, 'externalRef').find(
      (ref) => ref['entityType'] === 'task' && ref['externalId'] === gid,
    ) as Row;

  it('archives a task deleted in Asana, with its subtasks, when run again', async () => {
    const context = await setUp();
    await runImport(context);

    const { status, job, asana } = await runImport(context, withoutT1());

    expect(status).toBe('SUCCEEDED');
    for (const title of ['Fix the boiler', 'Check pressure', 'Write down the reading']) {
      expect(taskTitled(context, title)['archivedAt']).toBeInstanceOf(Date);
    }
    expect(taskTitled(context, 'Order parts')['archivedAt']).toBeUndefined();
    for (const gid of ['T1', 'ST1', 'SST1']) {
      expect(taskRef(context, gid)['sourceDeletedAt']).toBeInstanceOf(Date);
    }
    // Asked about the parent only: Asana answers 403 for a deleted task's subtasks.
    const asked = asana.get.mock.calls
      .map(([path]) => path)
      .filter((path) => path.startsWith('/tasks/T') || path.startsWith('/tasks/S'));
    expect(asked).toEqual(['/tasks/T1']);
    expect(job.snapshot().counts['archived']).toEqual({ done: 3 });
    expect(rows(context, 'activityLog')).toContainEqual(
      expect.objectContaining({
        action: 'ARCHIVED',
        entity: 'TASK',
        entityId: taskTitled(context, 'Fix the boiler')['id'],
        summary: 'Archived task "Fix the boiler": deleted in Asana',
      }),
    );
  });

  it('leaves a task restored in CoreTask alone while Asana still has it deleted', async () => {
    const context = await setUp();
    await runImport(context);
    await runImport(context, withoutT1());
    taskTitled(context, 'Fix the boiler')['archivedAt'] = null;

    const { status, asana } = await runImport(context, withoutT1());

    expect(status).toBe('SUCCEEDED');
    expect(taskTitled(context, 'Fix the boiler')['archivedAt']).toBeNull();
    expect(asana.get).not.toHaveBeenCalledWith('/tasks/T1', expect.anything());
  });

  it('restores a task that comes back out of Asana’s trash', async () => {
    const context = await setUp();
    await runImport(context);
    await runImport(context, withoutT1());

    const { job } = await runImport(context);

    for (const title of ['Fix the boiler', 'Check pressure', 'Write down the reading']) {
      expect(taskTitled(context, title)['archivedAt']).toBeNull();
    }
    for (const gid of ['T1', 'ST1', 'SST1']) {
      expect(taskRef(context, gid)['sourceDeletedAt']).toBeNull();
    }
    expect(job.snapshot().counts['restored']).toEqual({ done: 3 });
  });

  /** `T1`'s rows in a linking table. */
  const ofT1 = (context: Awaited<ReturnType<typeof setUp>>, table: string) =>
    rows(context, table).filter(
      (row) => row['taskId'] === taskTitled(context, 'Fix the boiler')['id'],
    );

  /** The organisation with `T1` changed, and P1 or P2 no longer listing it if it left. */
  function withT1(change: Row) {
    const org = organisation();
    Object.assign(org.tasks['T1'] as Row, change);
    const projects = ((org.tasks['T1'] as Row)['memberships'] as Row[]).map(
      (membership) => (membership['project'] as Row)['gid'],
    );
    const routes = org.routes;
    return {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        const result = routes(path, params);
        if (path !== '/tasks' || projects.includes(params['project'])) return result;
        return result.filter((task) => (task as Row)['gid'] !== 'T1');
      },
    };
  }

  it('takes off what Asana took off since the last run', async () => {
    const context = await setUp();
    await runImport(context);
    expect(ofT1(context, 'taskProject')).toHaveLength(1);
    expect(ofT1(context, 'taskTag')).toHaveLength(1);
    expect(ofT1(context, 'follower')).toHaveLength(2);
    expect(ofT1(context, 'taskLike')).toHaveLength(1);

    const { status, job } = await runImport(
      context,
      withT1({
        memberships: [{ project: { gid: 'P1' }, section: { gid: 'S1' } }],
        custom_type: null,
        followers: [{ gid: 'U1' }],
        likes: [],
      }),
    );

    expect(status).toBe('SUCCEEDED');
    expect(ofT1(context, 'taskProject')).toEqual([]);
    expect(ofT1(context, 'taskTag')).toEqual([]);
    expect(ofT1(context, 'follower').map((row) => row['userId'])).toEqual([context.starterId]);
    expect(ofT1(context, 'taskLike')).toEqual([]);
    expect(job.snapshot().counts).toMatchObject({
      unlinked: { done: 1 },
      untagged: { done: 1 },
      unfollowed: { done: 1 },
    });
  });

  it('leaves a tag or a follower added in CoreTask alone', async () => {
    const context = await setUp();
    await runImport(context);
    const taskId = taskTitled(context, 'Fix the boiler')['id'];
    const urgent = await context.db.table('tag').create({
      data: { workspaceId: context.workspaceId, name: 'Urgent', nameKey: 'urgent' },
    });
    await context.db.table('taskTag').create({ data: { taskId, tagId: urgent['id'] } });
    const cy = await context.db
      .table('user')
      .create({ data: { email: 'cy@example.com', name: 'Cy' } });
    await context.db
      .table('follower')
      .create({ data: { workspaceId: context.workspaceId, userId: cy['id'], taskId } });

    await runImport(context, withT1({ custom_type: null, followers: [{ gid: 'U1' }] }));

    expect(ofT1(context, 'taskTag').map((row) => row['tagId'])).toEqual([urgent['id']]);
    expect(
      ofT1(context, 'follower')
        .map((row) => row['userId'])
        .sort(),
    ).toEqual([context.starterId, cy['id']].sort());
  });

  it('moves a task taken out of its home project to the one it was linked to', async () => {
    const context = await setUp();
    await runImport(context);
    const p2 = rows(context, 'project').find((row) => row['name'] === 'Old leases') as Row;

    await runImport(context, withT1({ memberships: [{ project: { gid: 'P2' }, section: null }] }));

    expect(taskTitled(context, 'Fix the boiler')['projectId']).toBe(p2['id']);
    // Its home now, so no longer a link as well.
    expect(ofT1(context, 'taskProject')).toEqual([]);
  });

  it('keeps the link to a project Asana no longer lists, which the task did not leave', async () => {
    const context = await setUp();
    await runImport(context);
    const org = withT1({ memberships: [{ project: { gid: 'P1' }, section: { gid: 'S1' } }] });
    const routes = org.routes;

    // P2 made private: gone from the project list and from T1's memberships.
    const { job } = await runImport(context, {
      ...org,
      routes: (path: string, params: AsanaParams) =>
        path === '/projects' && params['archived'] === true ? [] : routes(path, params),
    });

    expect(ofT1(context, 'taskProject')).toHaveLength(1);
    expect(job.snapshot().counts['unlinked']).toBeUndefined();
  });

  it('deletes a comment deleted in Asana, and brings it back if Asana lists it again', async () => {
    const context = await setUp();
    await runImport(context);
    const taskId = taskTitled(context, 'Fix the boiler')['id'];
    const local = await context.db.table('comment').create({
      data: { workspaceId: context.workspaceId, authorId: context.starterId, taskId, body: 'Here' },
    });
    const org = organisation();
    const routes = org.routes;
    const withoutC1 = {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        const result = routes(path, params);
        return path === '/tasks/T1/stories'
          ? result.filter((story) => (story as Row)['gid'] !== 'C1')
          : result;
      },
    };

    const { job } = await runImport(context, withoutC1);

    const thanks = rows(context, 'comment').find((row) =>
      String(row['body']).includes('Thanks'),
    ) as Row;
    expect(thanks['deletedAt']).toBeInstanceOf(Date);
    const others = rows(context, 'comment').filter((row) => row !== thanks);
    expect(others.map((row) => row['deletedAt'] ?? null)).toEqual([null, null]);
    expect(others).toContain(local);
    const ref = rows(context, 'externalRef').find(
      (row) => row['entityType'] === 'story' && row['externalId'] === 'C1',
    ) as Row;
    expect(ref['sourceDeletedAt']).toBeInstanceOf(Date);
    expect(job.snapshot().counts['commentsDeleted']).toEqual({ done: 1 });

    await runImport(context);

    expect(thanks['deletedAt']).toBeNull();
    expect(ref['sourceDeletedAt']).toBeNull();
  });

  it('reads a commented subtask that search no longer finds, so a deletion comes across', async () => {
    const context = await setUp();
    const org = organisation();
    const routes = org.routes;
    const withSubtaskComment = (comments: Row[]) => ({
      ...org,
      routes: (path: string, params: AsanaParams) =>
        path === '/tasks/SST1/stories' ? comments : routes(path, params),
    });
    const commentedOn =
      (found: boolean): Search =>
      (params) =>
        found && params['commented_on_by.any']
          ? [{ gid: 'SST1', created_at: '2026-10-05T00:00:00.000Z' }]
          : [];
    await runImport(
      context,
      withSubtaskComment([
        {
          gid: 'C9',
          resource_subtype: 'comment_added',
          text: 'Reading is 2 bar',
          created_by: { gid: 'U2', name: 'Bob Builder' },
        },
      ]),
      fakeStorage(),
      commentedOn(true),
    );
    const reading = rows(context, 'comment').find((row) =>
      String(row['body']).includes('2 bar'),
    ) as Row;
    expect(reading['deletedAt'] ?? null).toBeNull();

    await runImport(context, withSubtaskComment([]), fakeStorage(), commentedOn(false));

    expect(reading['deletedAt']).toBeInstanceOf(Date);
  });

  /** The organisation with Asana's record of two changes to T1. */
  function withChanges() {
    const org = organisation();
    const routes = org.routes;
    return {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        const result = routes(path, params);
        if (path !== '/tasks/T1/stories') return result;
        return [
          ...result,
          {
            gid: 'H1',
            resource_subtype: 'assigned',
            text: 'Ada Lovelace assigned to Bob Builder',
            created_at: '2026-10-02T09:00:00.000Z',
            created_by: { gid: 'U1', name: 'Ada Lovelace' },
          },
          {
            gid: 'H2',
            resource_subtype: 'enum_custom_field_changed',
            text: 'Asana changed Priority to High',
            created_at: '2026-10-02T10:00:00.000Z',
            created_by: { gid: 'U1', name: 'Ada Lovelace' },
          },
        ];
      },
    };
  }

  /** Activity lines made from Asana's stories, not the run's own. */
  const fromAsana = (context: Awaited<ReturnType<typeof setUp>>) =>
    rows(context, 'activityLog').filter((row) => (row['metadata'] as Row | null)?.['story']);

  it('keeps Asana’s record of what changed on a task, once, in time order', async () => {
    const context = await setUp();
    const { job } = await runImport(context, withChanges());
    const again = await runImport(context, withChanges());

    const task = taskTitled(context, 'Fix the boiler');
    const lines = fromAsana(context).sort((a, b) => String(a['id']).localeCompare(String(b['id'])));
    expect(lines).toEqual([
      expect.objectContaining({
        entity: 'TASK',
        entityId: task['id'],
        projectId: task['projectId'],
        action: 'ASSIGNED',
        actorId: context.starterId,
        summary: 'assigned to Bob Builder',
        createdAt: new Date('2026-10-02T09:00:00.000Z'),
      }),
      // A rule's change: no person, as CoreTask shows a rule's.
      expect.objectContaining({
        action: 'UPDATED',
        actorId: null,
        summary: 'changed Priority to High',
      }),
    ]);
    expect(job.snapshot().counts['changeHistory']).toEqual({ done: 2 });
    expect(again.job.snapshot().counts['changeHistory']).toEqual({ done: 0 });
  });

  it('brings a project’s task templates, and lets one deleted in Asana go', async () => {
    const context = await setUp();
    await runImport(context);
    const p1 = rows(context, 'project').find((row) => row['name'] === 'Maintenance') as Row;
    expect(rows(context, 'taskTemplate')).toEqual([
      expect.objectContaining({
        projectId: p1['id'],
        name: 'New hire',
        title: 'Onboard a new hire',
        kind: 'TASK',
        dueInDays: 5,
        subtasks: [{ title: 'Laptop' }, { title: 'Badge' }],
      }),
    ]);
    expect(String(rows(context, 'taskTemplate')[0]?.['description'])).toContain('Welcome aboard');
    const ours = await context.db.table('taskTemplate').create({
      data: { workspaceId: context.workspaceId, projectId: p1['id'], name: 'Ours', title: 'Ours' },
    });

    const org = organisation();
    const routes = org.routes;
    await runImport(context, {
      ...org,
      routes: (path: string, params: AsanaParams) =>
        path === '/task_templates' ? [] : routes(path, params),
    });

    expect(rows(context, 'taskTemplate')).toEqual([ours]);
  });

  describe('portfolios', () => {
    const typeaheadQueries = (asana: ReturnType<typeof fakeAsana>) =>
      asana.get.mock.calls
        .filter(([path]) => path.endsWith('/typeahead'))
        .map(([, params]) => params?.['query']);

    it('brings every portfolio the token can open, not only the ones it owns', async () => {
      const context = await setUp();
      const org = organisation();
      const routes = org.routes;
      const { job, asana } = await runImport(context, {
        ...org,
        routes: (path: string, params: AsanaParams) => {
          switch (path) {
            // Asana lists a person's token its own portfolios, and no one else's.
            case '/portfolios':
              return [{ gid: 'PF1', name: 'Mine', color: 'dark-blue', owner: { gid: 'U1' } }];
            // Typeahead finds a portfolio by the start of any word in its name.
            case `/workspaces/${WS}/typeahead`:
              if (params['query'] === 'l') {
                return [{ gid: 'PF2', name: 'Leasing list', owner: { gid: 'U2' } }];
              }
              if (params['query'] === 'm') return [{ gid: 'PF1', name: 'Mine' }];
              return [];
            case '/portfolios/PF1/items':
              return [{ gid: 'P1', resource_type: 'project' }];
            // One inside another is found there, whatever its name.
            case '/portfolios/PF2/items':
              return [
                { gid: 'PF3', name: 'Inside', resource_type: 'portfolio', owner: { gid: 'U2' } },
                { gid: 'P1', resource_type: 'project' },
                { gid: 'P2', resource_type: 'project' },
              ];
            case '/portfolios/PF3/items':
              return [{ gid: 'PF2', name: 'Leasing list', resource_type: 'portfolio' }];
            default:
              return routes(path, params);
          }
        },
      });

      expect(job.snapshot().errors).toEqual([]);
      const portfolios = rows(context, 'portfolio');
      const named = (name: string) => portfolios.find((row) => row['name'] === name) as Row;
      expect(portfolios.map((row) => row['name']).sort()).toEqual([
        'Inside',
        'Leasing list',
        'Mine',
      ]);
      expect(named('Leasing list')['ownerId']).toBe(bobOf(context)['id']);
      expect(named('Inside')['ownerId']).toBe(bobOf(context)['id']);

      const projectOf = (name: string) =>
        (rows(context, 'project').find((row) => row['name'] === name) as Row)['id'];
      const projectsIn = (name: string) =>
        rows(context, 'portfolioProject')
          .filter((row) => row['portfolioId'] === named(name)['id'])
          .map((row) => row['projectId']);
      expect(projectsIn('Mine')).toEqual([projectOf('Maintenance')]);
      expect(projectsIn('Leasing list')).toEqual([
        projectOf('Maintenance'),
        projectOf('Old leases'),
      ]);
      expect(projectsIn('Inside')).toEqual([]);

      expect(job.snapshot().counts['portfolios']).toEqual({ done: 3, total: 3 });
      // Once per letter and digit: no page came back full.
      expect(typeaheadQueries(asana)).toHaveLength(36);
    });

    it('asks again a character longer when a typeahead page comes back full', async () => {
      const context = await setUp();
      const org = organisation();
      const routes = org.routes;
      const full = Array.from({ length: 100 }, (_, index) => ({
        gid: `PFA${index}`,
        name: `Area ${index}`,
      }));
      const { job, asana } = await runImport(context, {
        ...org,
        routes: (path: string, params: AsanaParams) => {
          if (path === `/workspaces/${WS}/typeahead`) {
            if (params['query'] === 'a') return full;
            if (params['query'] === 'ab') return [{ gid: 'PFB', name: 'Abbey' }];
            return [];
          }
          if (/^\/portfolios\/[^/]+\/items$/.test(path)) return [];
          return routes(path, params);
        },
      });

      expect(job.snapshot().errors).toEqual([]);
      const queries = typeaheadQueries(asana);
      expect(queries).toHaveLength(36 * 2);
      expect(queries).toEqual(expect.arrayContaining(['ab', 'a9']));
      expect(queries).not.toContain('ba');
      expect(rows(context, 'portfolio')).toHaveLength(101);
    });

    it('still brings its own, and says what failed, when typeahead cannot be reached', async () => {
      const context = await setUp();
      const org = organisation();
      const routes = org.routes;
      const { status, job, asana } = await runImport(context, {
        ...org,
        routes: (path: string, params: AsanaParams) => {
          if (path === '/portfolios') return [{ gid: 'PF1', name: 'Mine' }];
          if (path === `/workspaces/${WS}/typeahead`) {
            throw new AsanaApiError(path, 503, 'Asana is unavailable.');
          }
          if (path === '/portfolios/PF1/items') return [];
          return routes(path, params);
        },
      });

      expect(status).toBe('PARTIAL');
      expect(rows(context, 'portfolio').map((row) => row['name'])).toEqual(['Mine']);
      expect(job.snapshot().errors).toEqual([
        expect.objectContaining({ kind: 'portfolios', externalId: null }),
      ]);
      // One refusal is enough: the run does not ask 35 more times.
      expect(typeaheadQueries(asana)).toHaveLength(1);
    });
  });

  it('keeps a task Asana still has that this run did not reach', async () => {
    const context = await setUp();
    await runImport(context);

    // Moved to a project that does not come across.
    const { status } = await runImport(
      context,
      withoutT1(() => ({ gid: 'T1' })),
    );

    expect(status).toBe('SUCCEEDED');
    expect(taskTitled(context, 'Fix the boiler')['archivedAt']).toBeUndefined();
    expect(taskRef(context, 'T1')['sourceDeletedAt']).toBeUndefined();
  });

  const hiddenT1 = () =>
    withoutT1(() => {
      throw new AsanaApiError('/tasks/T1', 403, 'Not authorized');
    });

  it('archives a task its project no longer lists and Asana will not show', async () => {
    const context = await setUp();
    await runImport(context);

    // Made private, or moved to a project the token cannot open.
    const { status, job } = await runImport(context, hiddenT1());

    expect(status).toBe('SUCCEEDED');
    for (const title of ['Fix the boiler', 'Check pressure', 'Write down the reading']) {
      expect(taskTitled(context, title)['archivedAt']).toBeInstanceOf(Date);
    }
    expect(taskTitled(context, 'Order parts')['archivedAt']).toBeUndefined();
    expect(taskRef(context, 'T1')['sourceDeletedAt']).toBeInstanceOf(Date);
    expect(job.snapshot().counts['hidden']).toEqual({ done: 3 });
    expect(job.snapshot().counts['archived']).toEqual({ done: 0 });
    expect(job.snapshot().errors).toEqual([]);
    expect(rows(context, 'activityLog')).toContainEqual(
      expect.objectContaining({
        action: 'ARCHIVED',
        entityId: taskTitled(context, 'Fix the boiler')['id'],
        summary: 'Archived task "Fix the boiler": Asana no longer shows it to this sync',
      }),
    );
  });

  it('restores a hidden task once Asana shows it again', async () => {
    const context = await setUp();
    await runImport(context);
    await runImport(context, hiddenT1());

    const { job } = await runImport(context);

    expect(taskTitled(context, 'Fix the boiler')['archivedAt']).toBeNull();
    expect(taskRef(context, 'T1')['sourceDeletedAt']).toBeNull();
    expect(job.snapshot().counts['restored']).toEqual({ done: 3 });
  });

  it('keeps the tasks of a project the token can no longer see', async () => {
    const context = await setUp();
    await runImport(context);
    const org = organisation();
    const routes = org.routes;

    // The token lost P1 itself: Asana lists neither the project nor its tasks.
    const { status, job } = await runImport(context, {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        if (/^\/tasks\/[^/]+$/.test(path)) throw new AsanaApiError(path, 403, 'Not authorized');
        const result = routes(path, params);
        if (path === '/projects')
          return result.filter((project) => (project as Row)['gid'] !== 'P1');
        if (path === '/tasks' && params['project'] === 'P1') return [];
        return path === '/tasks' ? result.filter((task) => (task as Row)['gid'] !== 'T1') : result;
      },
    });

    expect(status).toBe('SUCCEEDED');
    expect(taskTitled(context, 'Fix the boiler')['archivedAt']).toBeUndefined();
    expect(taskTitled(context, 'Order parts')['archivedAt']).toBeUndefined();
    expect(job.snapshot().counts['hidden']).toBeUndefined();
  });

  it('does not ask about the tasks of a project Asana would not list', async () => {
    const context = await setUp();
    await runImport(context);
    const org = organisation();
    const routes = org.routes;

    const { status, asana } = await runImport(context, {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        if (path === '/tasks' && params['project'] === 'P1') throw new Error('Asana timed out');
        return routes(path, params);
      },
    });

    expect(status).toBe('PARTIAL');
    // T2 is only in P1, which was not listed; T1 was reached through P2.
    expect(asana.get).not.toHaveBeenCalledWith('/tasks/T2', expect.anything());
    expect(taskTitled(context, 'Order parts')['archivedAt']).toBeUndefined();
  });

  it('imports a subtask Asana also lists in a project once, under its parent', async () => {
    const context = await setUp();
    const org = organisation();
    const routes = org.routes;
    const listedSubtask = {
      gid: 'ST1',
      name: 'Check pressure',
      num_subtasks: 1,
      parent: { gid: 'T1' },
      memberships: [{ project: { gid: 'P1' }, section: { gid: 'S2' } }],
    };
    const { job } = await runImport(context, {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        const result = routes(path, params);
        if (path === '/tasks/T1/subtasks') {
          return (result as Row[]).map((child) =>
            child['gid'] === 'ST1' ? { ...child, memberships: listedSubtask.memberships } : child,
          );
        }
        return path === '/tasks' && params['project'] === 'P1'
          ? [...result, listedSubtask]
          : result;
      },
    });

    const top = rows(context, 'task').find((row) => row['title'] === 'Fix the boiler') as Row;
    const copies = rows(context, 'task').filter((row) => row['title'] === 'Check pressure');
    expect(copies).toHaveLength(1);
    expect(copies[0]?.['parentTaskId']).toBe(top['id']);
    expect(rows(context, 'task')).toHaveLength(4);
    expect(job.snapshot().counts['subtasksInProjects']).toEqual({ done: 1 });
    // And a row of its parent's project, where Asana's list has it: in Done,
    // after Order parts. Its own section is still its place under its parent.
    expect(listOf(context, 'Maintenance')).toEqual({
      'To do': ['Fix the boiler'],
      Done: ['Order parts', 'Check pressure'],
    });
    expect(copies[0]?.['sectionId']).toBeNull();
  });

  it('creates a tag once when tasks naming it are written at the same time', async () => {
    const context = await setUp();
    const org = organisation();
    (org.tasks['T2'] as Row)['custom_type'] = { gid: 'CT', name: 'Ticket' };
    // The real database can interleave two upserts between the look and the insert.
    const tags = context.db.table('tag');
    const upsert = tags.upsert;
    tags.upsert = async (args) => {
      const existing = await tags.findUnique({ where: args.where });
      await new Promise((resolve) => setImmediate(resolve));
      return existing ? Object.assign(existing, args.update) : tags.create({ data: args.create });
    };
    const { job } = await runImport(context, org);
    tags.upsert = upsert;

    expect(job.snapshot().errors).toEqual([]);
    expect(rows(context, 'tag').filter((tag) => tag['name'] === 'Ticket')).toHaveLength(1);
    expect(rows(context, 'taskTag')).toHaveLength(2);
  });

  it('keeps a long text value to the 2,000 characters the field editor allows', async () => {
    const context = await setUp();
    const org = organisation();
    const long = 'x'.repeat(2_500);
    (org.tasks['T1'] as { custom_fields: Row[] }).custom_fields[1] = {
      gid: 'F2',
      resource_subtype: 'text',
      text_value: long,
    };
    const { job } = await runImport(context, org);

    const unit = rows(context, 'taskCustomFieldValue').find((value) =>
      String(value['textValue']).startsWith('xxx'),
    );
    expect(String(unit?.['textValue'])).toHaveLength(2_000);
    expect(job.snapshot().counts['textShortened']).toEqual({ done: 1 });
  });

  it('reads only the subtasks search says have comments or files, and every top-level task', async () => {
    const context = await setUp();
    const search: Search = (params) =>
      params['commented_on_by.any']
        ? [{ gid: 'SST1', created_at: '2026-10-05T00:00:00.000Z' }]
        : [];
    const { asana, job } = await runImport(context, organisation(), fakeStorage(), search);

    const storyCalls = asana.list.mock.calls
      .map(([path]) => path as string)
      .filter((path) => path.endsWith('/stories'));
    expect(storyCalls.sort()).toEqual([
      '/tasks/SST1/stories',
      '/tasks/T1/stories',
      '/tasks/T2/stories',
    ]);
    expect(job.snapshot().counts['historySkipped']).toEqual({ done: 1 });
    expect(job.snapshot().counts['historySearch']).toEqual({ done: 1 });
    // Both people went into the commenter search; files were searched for too.
    const searches = asana.get.mock.calls.filter(([path]) =>
      String(path).endsWith('/tasks/search'),
    );
    expect(searches.map(([, params]) => (params as AsanaParams)['commented_on_by.any'])).toContain(
      'U1,U2',
    );
    expect(searches.map(([, params]) => (params as AsanaParams)['has_attachment'])).toContain(true);
  });

  it('pages through search by creation time, dropping the overlap', async () => {
    const context = await setUp();
    const page = Array.from({ length: 100 }, (_, i) => ({
      gid: `S${i}`,
      created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    }));
    const afters: (string | undefined)[] = [];
    const search: Search = (params) => {
      if (!params['has_attachment']) return [];
      afters.push(params['created_at.after'] as string | undefined);
      return afters.length === 1
        ? page
        : [page[99] as Row, { gid: 'S100', created_at: '2026-01-02T00:00:00.000Z' }];
    };
    const { job } = await runImport(context, organisation(), fakeStorage(), search);

    expect(afters).toEqual([undefined, '2026-01-01T00:01:38.999Z']);
    expect(job.snapshot().counts['historySearch']).toEqual({ done: 101 });
  });

  it('reads every subtask’s history when Asana refuses search', async () => {
    const context = await setUp();
    // No `search`: the fake answers 402, as Asana does on a plan without it.
    const { job, status } = await runImport(context);

    expect(status).toBe('SUCCEEDED');
    expect(job.snapshot().counts['historySearch']).toEqual({ done: 0, skipped: 1 });
  });

  it('ends the run, rather than reading every subtask, when search cannot be reached', async () => {
    const context = await setUp();
    const search: Search = () => {
      throw new TypeError('fetch failed');
    };

    await expect(runImport(context, organisation(), fakeStorage(), search)).rejects.toThrow(
      'Asana search did not answer: fetch failed',
    );
  });

  it('links a file storage refuses back to Asana, and counts it rather than failing', async () => {
    const context = await setUp();
    const storage = fakeStorage();
    // A `.url` shortcut, say: a type an upload here is refused for.
    storage.assertUploadAllowed.mockImplementation(() => {
      throw AppException.badRequest('UNSUPPORTED_MEDIA_TYPE');
    });
    const org = organisation();
    const routes = org.routes;
    const { job } = await runImport(
      context,
      {
        ...org,
        routes: (path: string, params: AsanaParams) =>
          path === '/attachments'
            ? routes(path, params).map((file) =>
                (file as Row)['gid'] === 'A1'
                  ? {
                      ...(file as Row),
                      permanent_url: 'https://app.asana.com/app/asana/-/get_asset?asset_id=A1',
                    }
                  : file,
              )
            : routes(path, params),
      },
      storage,
    );

    expect(rows(context, 'attachment')).toHaveLength(0);
    const task = rows(context, 'task').find((row) => row['title'] === 'Fix the boiler') as Row;
    expect(String(task['description'])).toContain('get_asset?asset_id=A1');
    expect(String(task['description'])).toContain('>boiler.png</a>');
    // The same answer every run: nothing for an admin to act on.
    expect(job.snapshot().errors).toEqual([]);
    expect(job.snapshot().counts['refusedFiles']).toEqual({ done: 1 });
  });

  it('still reports a file that could not be stored for any other reason', async () => {
    const context = await setUp();
    const storage = fakeStorage();
    storage.putObject.mockImplementation(async () => {
      throw new Error('Storage is not answering.');
    });

    const { job } = await runImport(context, organisation(), storage);

    expect(rows(context, 'attachment')).toHaveLength(0);
    expect(job.snapshot().errors).toEqual([
      expect.objectContaining({
        kind: 'attachment',
        externalId: 'A1',
        message: 'Storage is not answering.',
      }),
    ]);
    expect(job.snapshot().counts['refusedFiles']).toBeUndefined();
  });

  it('skips an empty file rather than reporting it or linking to it', async () => {
    const context = await setUp();
    const org = organisation();
    const routes = org.routes;
    const { job, asana, storage } = await runImport(context, {
      ...org,
      routes: (path: string, params: AsanaParams) =>
        path === '/attachments'
          ? [
              {
                gid: 'A0',
                name: 'void(0).url',
                host: 'asana',
                size: 0,
                download_url: 'https://files.asana.test/a0',
              },
            ]
          : routes(path, params),
    });

    expect(job.snapshot().errors).toEqual([]);
    expect(job.snapshot().counts['emptyFiles']).toEqual({ done: 1 });
    expect(rows(context, 'attachment')).toHaveLength(0);
    expect(asana.download).not.toHaveBeenCalled();
    expect(storage.putObject).not.toHaveBeenCalled();
    const task = rows(context, 'task').find((row) => row['title'] === 'Fix the boiler') as Row;
    expect(String(task['description'])).not.toContain('void(0).url');
  });

  it('records a failed record and carries on', async () => {
    const context = await setUp();
    const org = organisation();
    const routes = org.routes;
    const failing = {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        if (path === '/tasks/T1/stories') throw new Error('Asana timed out');
        return routes(path, params);
      },
    };
    const { status, job } = await runImport(context, failing);

    expect(status).toBe('PARTIAL');
    expect(job.snapshot().errors).toEqual([
      expect.objectContaining({ kind: 'history', externalId: 'T1', message: 'Asana timed out' }),
    ]);
    expect(rows(context, 'task')).toHaveLength(4);
  });
});

describe('AsanaImportRun list layout, images and options', () => {
  const columnsOf = (context: Awaited<ReturnType<typeof setUp>>, projectName: string) => {
    const project = rows(context, 'project').find((row) => row['name'] === projectName) as Row;
    const view = rows(context, 'projectView').find(
      (row) => row['projectId'] === project['id'] && row['type'] === 'LIST',
    ) as Row | undefined;
    const settings = (view?.['settings'] ?? {}) as {
      columns?: { field: string; width?: number }[];
    };
    return settings.columns ?? [];
  };
  const fieldColumn = (context: Awaited<ReturnType<typeof setUp>>, gid: string) => {
    const ref = rows(context, 'externalRef').find(
      (row) => row['entityType'] === 'custom_field' && row['externalId'] === gid,
    ) as Row;
    return `custom:${ref['entityId'] as string}`;
  };

  it('lays a project’s List view out as Asana does, with its fields and none of CoreTask’s own', async () => {
    const context = await setUp();
    await runImport(context);

    const fields = columnsOf(context, 'Maintenance').map((column) => column.field);
    expect(fields).toEqual([
      'title',
      'assigneeId',
      'dueDate',
      fieldColumn(context, 'F1'),
      fieldColumn(context, 'F2'),
      fieldColumn(context, 'F3'),
      'tags',
    ]);
    expect(columnsOf(context, 'Old leases').map((column) => column.field)).toEqual([
      'title',
      'assigneeId',
      'dueDate',
      'tags',
    ]);
  });

  it('keeps widths and extra columns of a List view that was already there', async () => {
    const context = await setUp();
    await runImport(context);
    const view = rows(context, 'projectView').find((row) => row['type'] === 'LIST') as Row;
    const project = rows(context, 'project').find((row) => row['id'] === view['projectId']) as Row;
    // As CoreTask first made it, then widened, before the layout ran.
    view['settings'] = {
      columns: [
        { field: 'title', width: 420 },
        { field: 'assigneeId' },
        { field: 'priority' },
        { field: 'status' },
        { field: 'dueDate' },
        { field: 'createdAt' },
      ],
    };
    context.db.table('externalRef').rows = rows(context, 'externalRef').filter(
      (row) => row['entityType'] !== 'list_layout',
    );

    await runImport(context);

    const columns = columnsOf(context, project['name'] as string);
    expect(columns[0]).toEqual({ field: 'title', width: 420 });
    expect(columns.map((column) => column.field)).not.toContain('priority');
    expect(columns.map((column) => column.field)).not.toContain('status');
    expect(columns.at(-1)).toEqual({ field: 'createdAt' });
  });

  it('leaves a laid-out view as someone left it, adding only fields Asana added since', async () => {
    const context = await setUp();
    await runImport(context);
    const view = rows(context, 'projectView').find((row) => row['type'] === 'LIST') as Row;
    const removed = fieldColumn(context, 'F2');
    const settings = view['settings'] as { columns: { field: string }[] };
    settings.columns = settings.columns.filter((column) => column.field !== removed);

    const org = organisation();
    const routes = org.routes;
    await runImport(context, {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        if (path === `/workspaces/${WS}/custom_fields`) {
          return [
            ...routes(path, params),
            { gid: 'F4', name: 'Budget', resource_subtype: 'number' },
          ];
        }
        if (path === '/projects/P1/custom_field_settings') {
          return [...routes(path, params), { gid: 'CFS4', custom_field: { gid: 'F4' } }];
        }
        return routes(path, params);
      },
    });

    const fields = columnsOf(context, 'Maintenance').map((column) => column.field);
    expect(fields).not.toContain(removed);
    expect(fields.slice(-2)).toEqual([fieldColumn(context, 'F4'), 'tags']);
  });

  it('puts an image pasted into a task’s text back in place, though no story told of the file', async () => {
    const context = await setUp();
    const org = organisation();
    (org.tasks['T2'] as Row)['html_notes'] =
      '<body>Parts list\n<img src="https://asanausercontent.com/p.png" data-asana-gid="A1" data-asana-type="attachment"></body>';
    await runImport(context, org);

    const attachmentRef = rows(context, 'externalRef').find(
      (row) => row['entityType'] === 'attachment' && row['externalId'] === 'A1',
    ) as Row;
    const task = rows(context, 'task').find((row) => row['title'] === 'Order parts') as Row;
    expect(String(task['description'])).toContain(
      `data-attachment="${attachmentRef['entityId'] as string}"`,
    );
  });

  it('reads a field again for an option added to it since, rather than clearing the value', async () => {
    const context = await setUp();
    const org = organisation();
    (org.tasks['T1'] as Row)['custom_fields'] = [
      { gid: 'F1', resource_subtype: 'enum', enum_value: { gid: 'O3' } },
    ];
    const routes = org.routes;
    await runImport(context, {
      ...org,
      routes: (path: string, params: AsanaParams) =>
        path === '/custom_fields/F1'
          ? ({
              gid: 'F1',
              name: 'Priority',
              resource_subtype: 'enum',
              enum_options: [
                { gid: 'O1', name: 'Low', color: 'green', enabled: true },
                { gid: 'O2', name: 'High', color: 'red', enabled: true },
                { gid: 'O3', name: 'Urgent', color: 'red', enabled: true },
              ],
            } as unknown as unknown[])
          : routes(path, params),
    });

    const urgent = rows(context, 'customFieldOption').find(
      (row) => row['label'] === 'Urgent',
    ) as Row;
    expect(urgent).toBeDefined();
    const task = rows(context, 'task').find((row) => row['title'] === 'Fix the boiler') as Row;
    const value = rows(context, 'taskCustomFieldValue').find(
      (row) => row['taskId'] === task['id'] && (row['optionIds'] as string[] | undefined)?.length,
    ) as Row;
    expect(value['optionIds']).toEqual([urgent['id']]);
  });
});

describe('AsanaImportRun live sync', () => {
  /** The organisation, with single tasks answered as `tasks` says. */
  function liveOrg(
    tasks: Record<string, () => unknown>,
    extra?: (path: string) => unknown[] | null,
  ) {
    const org = organisation();
    const routes = org.routes;
    return {
      ...org,
      routes: (path: string, params: AsanaParams) => {
        const one = /^\/tasks\/([^/]+)$/.exec(path)?.[1];
        if (one && tasks[one]) return tasks[one]() as unknown[];
        const answered = extra?.(path);
        if (answered) return answered;
        return routes(path, params);
      },
    };
  }

  async function liveRun(
    context: Awaited<ReturnType<typeof setUp>>,
    org: ReturnType<typeof liveOrg>,
    writeBack?: AsanaImportDeps['writeBack'],
  ) {
    const asana = fakeAsana(org.routes);
    const run = new AsanaImportRun(
      {
        prisma: context.db.prisma,
        asana: asana as unknown as AsanaApiClient,
        storage: fakeStorage() as unknown as StorageService,
        logger: logger as never,
        concurrency: 3,
        writeBack,
      },
      null,
      context.workspaceId,
      WS,
      context.starterId,
    );
    await run.prepareLive();
    return { run, asana };
  }

  const titled = (context: Awaited<ReturnType<typeof setUp>>, title: string) =>
    rows(context, 'task').find((row) => row['title'] === title) as Row;

  it('brings a changed task across and keeps its place', async () => {
    const context = await setUp();
    await runImport(context);
    const before = { ...titled(context, 'Fix the boiler') };
    const org = organisation();
    const changed = { ...org.tasks['T1'], name: 'Fix the boiler today', assignee: { gid: 'U1' } };
    const { run } = await liveRun(context, liveOrg({ T1: () => changed }));

    const changes = await run.syncTasks(['T1'], new Set());

    const task = titled(context, 'Fix the boiler today');
    expect(task['id']).toBe(before['id']);
    expect(task['position']).toBe(before['position']);
    const ada = rows(context, 'user').find((row) => row['email'] === 'ada@example.com') as Row;
    expect(task['assigneeId']).toBe(ada['id']);
    expect(changes).toEqual([{ taskId: before['id'], projectIds: expect.any(Array) }]);
    expect(changes[0]?.projectIds).toContain(before['projectId']);
  });

  it('names the project a task has left, so a board open on it lets go of the task', async () => {
    const context = await setUp();
    await runImport(context);
    const before = { ...titled(context, 'Order parts') };
    const org = organisation();
    const moved = { ...org.tasks['T2'], memberships: [{ project: { gid: 'P2' }, section: null }] };
    const { run } = await liveRun(context, liveOrg({ T2: () => moved }));

    const [change] = await run.syncTasks(['T2'], new Set());

    const after = titled(context, 'Order parts');
    expect(after['projectId']).not.toBe(before['projectId']);
    expect(change?.projectIds).toEqual(
      expect.arrayContaining([before['projectId'], after['projectId']]),
    );
  });

  describe('beside a full run', () => {
    /** Live sync of `gids` through the run itself, started when `when` is asked for. */
    function besideRun(gids: string[], when?: string) {
      let syncing: Promise<unknown> = Promise.resolve();
      let run: AsanaImportRun | undefined;
      const go = () => {
        syncing = (run as AsanaImportRun).syncTasks(gids, new Set());
      };
      return {
        asked: (path: string) => {
          if (run && path === when) go();
        },
        start: (running: AsanaImportRun) => {
          run = running;
          if (!when) go();
          return { stop: async () => void (await syncing) };
        },
      };
    }

    it.each([
      ['before its lists are read', undefined],
      ['while its tasks are being written', '/tasks/T1/subtasks'],
    ])('keeps what live sync wrote %s, and makes no task twice', async (_name, when) => {
      const context = await setUp();
      const org = organisation();
      const changed = { ...org.tasks['T1'], name: 'Fix the boiler today' };
      const fresh = {
        gid: 'T9',
        name: 'Call the plumber',
        memberships: [{ project: { gid: 'P1' }, section: { gid: 'S1' } }],
      };
      const beside = besideRun(['T1', 'T9'], when);
      const live = liveOrg({ T1: () => changed, T9: () => fresh }, (path) => {
        beside.asked(path);
        return null;
      });

      const { status } = await runImport(context, live, fakeStorage(), undefined, beside.start);

      expect(status).toBe('SUCCEEDED');
      const titles = rows(context, 'task').map((row) => row['title']);
      expect(titles.filter((title) => title === 'Fix the boiler today')).toHaveLength(1);
      expect(titles).not.toContain('Fix the boiler');
      expect(titles.filter((title) => title === 'Call the plumber')).toHaveLength(1);
      // The run's own end still links what each task waits for.
      expect(rows(context, 'taskDependency')).toHaveLength(1);
    });
  });

  /*
   * A move made here is held only until it is sent. Asana does not count a
   * move as modifying the task, so a copy read before the move looks as new as
   * one read after it: written once the hold is off, it put the task back.
   */
  describe('a task closed here while a sync holds an older copy of it', () => {
    /** Fix the boiler, dragged to Done here and sent; Asana has it there from then on. */
    async function closedHere() {
      const context = await setUp();
      await runImport(context);
      const task = titled(context, 'Fix the boiler');
      const done = rows(context, 'section').find((row) => row['name'] === 'Done') as Row;
      const changes: Row[] = [];
      const ledger = new AsanaWriteBackLedger({
        asanaWriteBack: {
          findUnique: async () => ({
            enabled: true,
            allProjects: true,
            projectIds: [],
            actorGid: null,
          }),
        },
        asanaWriteBackChange: { findMany: async () => changes.map((change) => ({ ...change })) },
      } as unknown as PrismaService);
      const inSection = (gid: string) => ({
        ...organisation().tasks['T1'],
        memberships: [{ project: { gid: 'P1' }, section: { gid } }],
      });
      const asana = { section: 'S1' };
      const close = () => {
        task['sectionId'] = done['id'];
        asana.section = 'S2';
        const now = new Date();
        changes.push({
          taskId: task['id'],
          projectId: task['projectId'],
          kind: 'MOVE_TASK',
          fields: ['section'],
          status: 'SENT',
          asanaGid: 'T1',
          sendStartedAt: now,
          sentAt: now,
          task: { title: 'Fix the boiler' },
        });
        ledger.forget(context.workspaceId);
      };
      return { context, ledger, task, done, asana, inSection, close };
    }

    const keptSection = (context: Awaited<ReturnType<typeof setUp>>) => {
      const ref = rows(context, 'externalRef').find(
        (row) => row['entityType'] === 'task' && row['externalId'] === 'T1',
      ) as Row;
      const snapshot = ref['snapshot'] as { memberships: { section: { gid: string } }[] };
      return snapshot.memberships[0]?.section.gid;
    };

    /**
     * An answer from Asana takes a moment to arrive. Given at once, every read
     * after a change was sent could begin in the millisecond it was sent in,
     * and be taken for one from before it.
     */
    const aMoment = () => new Promise((resolve) => setTimeout(resolve, 5));

    /** A full run that lists the task, which is then closed here before it is saved. */
    async function closedWhileListed(readAgain?: () => never) {
      const closed = await closedHere();
      const { context, ledger, asana, inSection, close } = closed;
      let listed = false;
      const paths: string[] = [];
      const org = liveOrg({ T1: () => inSection(asana.section) });
      const client = fakeAsana(async (path, params) => {
        paths.push(path);
        if (path === '/tasks/T1') readAgain?.();
        const answer = org.routes(path, params);
        if (path === '/tasks' && params['project'] === 'P1' && !listed) {
          listed = true;
          close();
          await aMoment();
        }
        return answer;
      });
      const run = new AsanaImportRun(
        {
          prisma: context.db.prisma,
          asana: client as unknown as AsanaApiClient,
          storage: fakeStorage() as unknown as StorageService,
          logger: logger as never,
          concurrency: 3,
          writeBack: ledger,
        },
        context.runId,
        context.workspaceId,
        WS,
        context.starterId,
      );
      await run.execute();
      expect(listed).toBe(true);
      return { ...closed, paths };
    }

    it('stays closed when a full run listed it before', async () => {
      const { context, task, done } = await closedWhileListed();

      expect(task['sectionId']).toBe(done['id']);
      // Kept as Asana has it now: the next change here is not taken for a conflict.
      expect(keptSection(context)).toBe('S2');
    });

    it('stays closed, its subtasks and comments still read, when it cannot be read again', async () => {
      const { task, done, paths } = await closedWhileListed(() => {
        throw new Error('Asana is down');
      });

      expect(task['sectionId']).toBe(done['id']);
      expect(paths).toContain('/tasks/T1');
      expect(paths).toContain('/tasks/T1/stories');
    });

    it('stays closed when live sync read it before', async () => {
      const { context, ledger, task, done, asana, inSection, close } = await closedHere();
      let reads = 0;
      const org = liveOrg({
        T1: async () => {
          const copy = inSection(asana.section);
          reads += 1;
          if (reads === 1) {
            close();
            await aMoment();
          }
          return copy;
        },
      });
      const { run } = await liveRun(context, org, ledger);

      await run.syncTasks(['T1'], new Set());

      expect(task['sectionId']).toBe(done['id']);
      expect(keptSection(context)).toBe('S2');
    });

    it('still goes where somebody moves it in Asana afterwards', async () => {
      const { context, ledger, task, asana, inSection, close } = await closedHere();
      const toDo = task['sectionId'];
      close();
      await aMoment();
      asana.section = 'S1';
      const { run } = await liveRun(
        context,
        liveOrg({ T1: () => inSection(asana.section) }),
        ledger,
      );

      await run.syncTasks(['T1'], new Set());

      expect(task['sectionId']).toBe(toDo);
    });
  });

  it('puts a new subtask under its parent, last', async () => {
    const context = await setUp();
    await runImport(context);
    const parent = titled(context, 'Fix the boiler');
    const subtask = { gid: 'ST2', name: 'Order a valve', parent: { gid: 'T1' }, num_subtasks: 0 };
    const { run } = await liveRun(context, liveOrg({ ST2: () => subtask }));

    await run.syncTasks(['ST2'], new Set());

    const added = titled(context, 'Order a valve');
    expect(added['parentTaskId']).toBe(parent['id']);
    const siblings = rows(context, 'task').filter(
      (row) => row['parentTaskId'] === parent['id'] && row['id'] !== added['id'],
    );
    for (const sibling of siblings) {
      expect(added['position'] as number).toBeGreaterThan(sibling['position'] as number);
    }
  });

  describe('a subtask Asana also lists in a project', () => {
    const inToDo = [{ project: { gid: 'P1' }, section: { gid: 'S1' } }];
    /** Check pressure, under Fix the boiler, with these memberships. */
    const checkPressure = (memberships: Row[], parent: Row | null = { gid: 'T1' }) => ({
      gid: 'ST1',
      name: 'Check pressure',
      num_subtasks: 1,
      assignee: { gid: 'U2' },
      parent,
      memberships,
    });
    /** To do in Asana's order: Check pressure, then Fix the boiler. */
    const toDoOrder = (path: string) =>
      path === '/sections/S1/tasks' ? [{ gid: 'ST1' }, { gid: 'T1' }] : null;

    it('becomes a row of its parent’s project, where Asana has it, and stays under its parent', async () => {
      const context = await setUp();
      await runImport(context);
      const parent = titled(context, 'Fix the boiler');
      const before = { ...titled(context, 'Check pressure') };
      const { run } = await liveRun(
        context,
        liveOrg({ ST1: () => checkPressure(inToDo) }, toDoOrder),
      );

      const changes = await run.syncTasks(['ST1'], new Set());

      const subtask = titled(context, 'Check pressure');
      expect(subtask['parentTaskId']).toBe(parent['id']);
      expect(subtask['position']).toBe(before['position']);
      expect(listOf(context, 'Maintenance')).toEqual({
        'To do': ['Check pressure', 'Fix the boiler'],
        Done: ['Order parts'],
      });
      expect(changes).toEqual([{ taskId: subtask['id'], projectIds: [parent['projectId']] }]);
    });

    it('is no longer a row once Asana takes it out of the project', async () => {
      const context = await setUp();
      await runImport(context);
      await (
        await liveRun(context, liveOrg({ ST1: () => checkPressure(inToDo) }, toDoOrder))
      ).run.syncTasks(['ST1'], new Set());
      const { run } = await liveRun(context, liveOrg({ ST1: () => checkPressure([]) }));

      await run.syncTasks(['ST1'], new Set());

      expect(listOf(context, 'Maintenance')).toEqual({
        'To do': ['Fix the boiler'],
        Done: ['Order parts'],
      });
      const subtask = titled(context, 'Check pressure');
      expect(subtask['parentTaskId']).toBe(titled(context, 'Fix the boiler')['id']);
      expect(subtask['archivedAt']).toBeFalsy();
    });

    it('keeps its row where a move made here put it, until the move reaches Asana', async () => {
      const context = await setUp();
      await runImport(context);
      await (
        await liveRun(context, liveOrg({ ST1: () => checkPressure(inToDo) }, toDoOrder))
      ).run.syncTasks(['ST1'], new Set());
      const subtask = titled(context, 'Check pressure');
      const done = rows(context, 'section').find((row) => row['name'] === 'Done') as Row;
      // Dragged to Done here; Asana still has it in To do.
      const link = rows(context, 'taskProject').find(
        (row) => row['taskId'] === subtask['id'],
      ) as Row;
      link['sectionId'] = done['id'];
      const writeBack = {
        settingsOf: async () => null,
        copyState: async (_workspaceId: string, taskId: string) => ({
          held: new Set(taskId === subtask['id'] ? ['sectionId', 'position'] : []),
          outdated: false,
        }),
        isOwnHistory: async () => false,
        isPostedComment: async () => false,
        isBeingCreated: async () => false,
      } as unknown as AsanaImportDeps['writeBack'];
      const { run } = await liveRun(
        context,
        liveOrg({ ST1: () => checkPressure(inToDo) }, toDoOrder),
        writeBack,
      );

      await run.syncTasks(['ST1'], new Set());

      expect(link['sectionId']).toBe(done['id']);
    });

    it('made a task of its own in that project, sits there by its home, not a link', async () => {
      const context = await setUp();
      await runImport(context);
      await (
        await liveRun(context, liveOrg({ ST1: () => checkPressure(inToDo) }, toDoOrder))
      ).run.syncTasks(['ST1'], new Set());
      const { run } = await liveRun(
        context,
        liveOrg({ ST1: () => checkPressure(inToDo, null) }, toDoOrder),
      );

      await run.syncTasks(['ST1'], new Set());

      const promoted = titled(context, 'Check pressure');
      expect(promoted['parentTaskId']).toBeNull();
      expect(
        rows(context, 'taskProject').filter((row) => row['taskId'] === promoted['id']),
      ).toEqual([]);
      expect(listOf(context, 'Maintenance')).toEqual({
        'To do': ['Check pressure', 'Fix the boiler'],
        Done: ['Order parts'],
      });
    });
  });

  describe('a top-level task made or moved in Asana', () => {
    const newTask = {
      gid: 'T3',
      name: 'Bleed the radiators',
      completed: false,
      num_subtasks: 0,
      memberships: [{ project: { gid: 'P1' }, section: { gid: 'S1' } }],
    };

    it('goes where Asana shows it in its section: made at the top', async () => {
      const context = await setUp();
      await runImport(context);
      const first = titled(context, 'Fix the boiler');
      const { run } = await liveRun(
        context,
        liveOrg({ T3: () => newTask }, (path) =>
          path === '/sections/S1/tasks' ? [{ gid: 'T3' }, { gid: 'T1' }] : null,
        ),
      );

      await run.syncTasks(['T3'], new Set());

      const added = titled(context, 'Bleed the radiators');
      expect(added['sectionId']).toBe(first['sectionId']);
      expect(added['position'] as number).toBeLessThan(first['position'] as number);
    });

    it('goes between the tasks Asana has either side of it: moved in from another section', async () => {
      const context = await setUp();
      await runImport(context);
      const org = organisation();
      // Two tasks already in To do, and Order parts moved in between them.
      const { run: first } = await liveRun(
        context,
        liveOrg({ T3: () => newTask }, (path) =>
          path === '/sections/S1/tasks' ? [{ gid: 'T1' }, { gid: 'T3' }] : null,
        ),
      );
      await first.syncTasks(['T3'], new Set());
      const moved = {
        ...org.tasks['T2'],
        memberships: [{ project: { gid: 'P1' }, section: { gid: 'S1' } }],
      };
      const { run } = await liveRun(
        context,
        liveOrg({ T2: () => moved }, (path) =>
          path === '/sections/S1/tasks' ? [{ gid: 'T1' }, { gid: 'T2' }, { gid: 'T3' }] : null,
        ),
      );

      await run.syncTasks(['T2'], new Set());

      const order = rows(context, 'task')
        .filter((row) => row['sectionId'] === titled(context, 'Fix the boiler')['sectionId'])
        .filter((row) => row['parentTaskId'] === null)
        .sort((a, b) => (a['position'] as number) - (b['position'] as number))
        .map((row) => row['title']);
      expect(order).toEqual(['Fix the boiler', 'Order parts', 'Bleed the radiators']);
    });

    it('goes last when Asana will not list the section', async () => {
      const context = await setUp();
      await runImport(context);
      const first = titled(context, 'Fix the boiler');
      const { run } = await liveRun(
        context,
        liveOrg({ T3: () => newTask }, (path) => {
          if (path !== '/sections/S1/tasks') return null;
          throw new AsanaApiError(path, 403, 'Forbidden');
        }),
      );

      await run.syncTasks(['T3'], new Set());

      const added = titled(context, 'Bleed the radiators');
      expect(added['position'] as number).toBeGreaterThan(first['position'] as number);
    });

    describe('arriving in one tick with its subtasks, as one made from a template does', () => {
      const subtask = (gid: string, name: string) => ({
        gid,
        name,
        completed: false,
        num_subtasks: 0,
        parent: { gid: 'T3' },
      });
      const template = {
        T3: () => ({ ...newTask, num_subtasks: 3 }),
        ST31: () => subtask('ST31', 'Call the tenant'),
        ST32: () => subtask('ST32', 'Book the plumber'),
        ST33: () => subtask('ST33', 'Send the invoice'),
      };
      const copiesOf = (context: Awaited<ReturnType<typeof setUp>>, title: string) =>
        rows(context, 'task').filter((row) => row['title'] === title);

      it('makes the task once, with every subtask under it', async () => {
        const context = await setUp();
        await runImport(context);
        const { run } = await liveRun(context, liveOrg(template));

        await run.syncTasks(['T3', 'ST31', 'ST32', 'ST33'], new Set());

        const copies = copiesOf(context, 'Bleed the radiators');
        expect(copies).toHaveLength(1);
        const parentId = copies[0]?.['id'];
        const ref = rows(context, 'externalRef').find(
          (row) => row['entityType'] === 'task' && row['externalId'] === 'T3',
        ) as Row;
        expect(ref['entityId']).toBe(parentId);
        for (const title of ['Call the tenant', 'Book the plumber', 'Send the invoice']) {
          expect(copiesOf(context, title)).toHaveLength(1);
          expect(titled(context, title)['parentTaskId']).toBe(parentId);
        }
      });

      it('makes the task once when only its subtasks are named', async () => {
        const context = await setUp();
        await runImport(context);
        const { run } = await liveRun(context, liveOrg(template));

        await run.syncTasks(['ST31', 'ST32', 'ST33'], new Set());

        const copies = copiesOf(context, 'Bleed the radiators');
        expect(copies).toHaveLength(1);
        for (const title of ['Call the tenant', 'Book the plumber', 'Send the invoice']) {
          expect(titled(context, title)['parentTaskId']).toBe(copies[0]?.['id']);
        }
      });

      it('still reads the comments the events asked for when a subtask reached it first', async () => {
        const context = await setUp();
        await runImport(context);
        const comment = {
          gid: 'C31',
          resource_subtype: 'comment_added',
          text: 'Tenant prefers mornings',
          created_at: '2026-10-06T08:00:00.000Z',
          created_by: { gid: 'U1', name: 'Ada Lovelace' },
        };
        const { run } = await liveRun(
          context,
          liveOrg(template, (path) => (path === '/tasks/T3/stories' ? [comment] : null)),
        );

        // The subtask's reach for its parent starts before the parent's own turn.
        await run.syncTasks(['ST31', 'T3'], new Set(['T3']));

        const copies = copiesOf(context, 'Bleed the radiators');
        expect(copies).toHaveLength(1);
        const comments = rows(context, 'comment').filter(
          (row) => row['taskId'] === copies[0]?.['id'],
        );
        expect(comments).toHaveLength(1);
      });
    });
  });

  it('keeps what is on its way to Asana as CoreTask has it', async () => {
    const context = await setUp();
    await runImport(context);
    const before = { ...titled(context, 'Fix the boiler') };
    const tagged = rows(context, 'taskTag').filter((row) => row['taskId'] === before['id']);
    expect(tagged).toHaveLength(1);
    // The title and the tags were changed in CoreTask, and have not reached Asana yet.
    const writeBack = {
      settingsOf: async () => ({
        enabled: true,
        allProjects: true,
        projectIds: new Set<string>(),
        actorGid: null,
      }),
      copyState: async () => ({ held: new Set(['title', 'tags']), outdated: false }),
      isOwnHistory: async () => false,
      isPostedComment: async () => false,
      isBeingCreated: async () => false,
    } as unknown as AsanaImportDeps['writeBack'];
    const org = organisation();
    const changed = {
      ...org.tasks['T1'],
      name: 'Renamed in Asana',
      custom_type: null,
      assignee: { gid: 'U1' },
    };
    const { run } = await liveRun(context, liveOrg({ T1: () => changed }), writeBack);

    await run.syncTasks(['T1'], new Set());

    const task = rows(context, 'task').find((row) => row['id'] === before['id']) as Row;
    expect(task['title']).toBe('Fix the boiler');
    expect(rows(context, 'taskTag').filter((row) => row['taskId'] === before['id'])).toHaveLength(
      1,
    );
    // What nothing is on its way for still comes across.
    const ada = rows(context, 'user').find((row) => row['email'] === 'ada@example.com') as Row;
    expect(task['assigneeId']).toBe(ada['id']);
  });

  describe('a task’s status', () => {
    /** A workspace with statuses of its own, and Fix the boiler in one of them. */
    async function holding(status: string, slug: string | null, completedAt: Date | null = null) {
      const context = await setUp();
      await runImport(context);
      for (const [name, category] of [
        ['Triage', 'NOT_STARTED'],
        ['Doing', 'ACTIVE'],
        ['Shipped', 'COMPLETED'],
      ] as const) {
        await context.db.table('statusDefinition').create({
          data: {
            workspaceId: context.workspaceId,
            projectId: null,
            slug: name.toLowerCase(),
            category,
            isArchived: false,
          },
        });
      }
      const task = titled(context, 'Fix the boiler');
      const definition = rows(context, 'statusDefinition').find((row) => row['slug'] === slug);
      Object.assign(task, { status, statusDefinitionId: definition?.['id'] ?? null, completedAt });
      return { context, task };
    }

    /** What the task holds: its enum, its definition by slug, and when it was finished. */
    const held = (context: Awaited<ReturnType<typeof setUp>>, task: Row) => ({
      status: task['status'],
      definition:
        rows(context, 'statusDefinition').find((row) => row['id'] === task['statusDefinitionId'])?.[
          'slug'
        ] ?? null,
      completedAt: task['completedAt'],
    });

    async function syncAs(
      context: Awaited<ReturnType<typeof setUp>>,
      changes: Row,
      writeBack?: AsanaImportDeps['writeBack'],
    ) {
      const changed = { ...organisation().tasks['T1'], ...changes };
      const { run } = await liveRun(context, liveOrg({ T1: () => changed }), writeBack);
      await run.syncTasks(['T1'], new Set());
    }

    it('moves to one that means done when Asana completes it', async () => {
      const { context, task } = await holding('IN_PROGRESS', 'doing');

      await syncAs(context, { completed: true, completed_at: '2026-10-05T09:00:00.000Z' });

      expect(held(context, task)).toEqual({
        status: 'DONE',
        definition: 'shipped',
        completedAt: new Date('2026-10-05T09:00:00.000Z'),
      });
    });

    it('moves to an open one when Asana reopens it', async () => {
      const { context, task } = await holding('DONE', 'shipped', new Date('2026-10-05'));

      await syncAs(context, { completed: false });

      expect(held(context, task)).toEqual({
        status: 'TODO',
        definition: 'triage',
        completedAt: null,
      });
    });

    it('is reopened by its definition too, where only that says done', async () => {
      const { context, task } = await holding('TODO', 'shipped', new Date('2026-10-05'));

      await syncAs(context, { completed: false });

      expect(held(context, task)).toEqual({
        status: 'TODO',
        definition: 'triage',
        completedAt: null,
      });
    });

    it.each([
      ['IN_PROGRESS', null],
      ['IN_PROGRESS', 'doing'],
      ['CANCELLED', null],
    ])('stays %s (%s) while Asana only changes something else', async (status, slug) => {
      const { context, task } = await holding(status, slug);
      const lists = jest.spyOn(context.db.table('statusDefinition'), 'findMany');

      await syncAs(context, { name: 'Fix the boiler today' });

      expect(task['title']).toBe('Fix the boiler today');
      expect(held(context, task)).toEqual({ status, definition: slug, completedAt: null });
      // A sync saves many tasks: the statuses are only listed for one that changes.
      expect(lists).not.toHaveBeenCalled();
    });

    it('keeps when Asana says it was finished, on a task already done here', async () => {
      const { context, task } = await holding('DONE', 'shipped', new Date('2026-10-04'));

      await syncAs(context, { completed: true, completed_at: '2026-10-05T09:00:00.000Z' });

      expect(held(context, task)).toEqual({
        status: 'DONE',
        definition: 'shipped',
        completedAt: new Date('2026-10-05T09:00:00.000Z'),
      });
    });

    it('is left whole while closing it here is on its way to Asana', async () => {
      const finished = new Date('2026-10-05');
      const { context, task } = await holding('DONE', 'shipped', finished);
      const ledger = new AsanaWriteBackLedger({
        asanaWriteBack: {
          findUnique: async () => ({
            enabled: true,
            allProjects: true,
            projectIds: [],
            actorGid: null,
          }),
        },
        asanaWriteBackChange: {
          findMany: async () => [
            {
              taskId: task['id'],
              projectId: task['projectId'],
              kind: 'UPDATE_TASK',
              fields: ['completed'],
              status: 'PENDING',
              asanaGid: 'T1',
              sendStartedAt: null,
              sentAt: null,
              task: { title: 'Fix the boiler' },
            },
          ],
        },
      } as unknown as PrismaService);

      await syncAs(context, { completed: false, name: 'Fix the boiler today' }, ledger);

      expect(task['title']).toBe('Fix the boiler today');
      expect(held(context, task)).toEqual({
        status: 'DONE',
        definition: 'shipped',
        completedAt: finished,
      });
    });
  });

  it('archives a task Asana deleted', async () => {
    const context = await setUp();
    await runImport(context);
    const { run } = await liveRun(
      context,
      liveOrg({
        T2: () => {
          throw new AsanaApiError('/tasks/T2', 404, 'Unknown object: T2');
        },
      }),
    );

    await run.syncTasks(['T2'], new Set());

    expect(titled(context, 'Order parts')['archivedAt']).toBeInstanceOf(Date);
    const ref = rows(context, 'externalRef').find(
      (row) => row['entityType'] === 'task' && row['externalId'] === 'T2',
    ) as Row;
    expect(ref['sourceDeletedAt']).toBeInstanceOf(Date);
  });

  /** The organisation with some answers replaced; `null` from `change` keeps the original. */
  function changedOrg(change: (path: string, params: AsanaParams) => unknown) {
    const org = organisation();
    const routes = org.routes;
    return {
      ...org,
      routes: (path: string, params: AsanaParams) =>
        (change(path, params) ?? routes(path, params)) as unknown[],
    };
  }

  const urgent = { gid: 'TG1', name: 'Urgent', color: 'dark-red' };
  const withTag = (path: string) => (path === `/workspaces/${WS}/tags` ? [urgent] : null);

  it('looks at fields, tags and projects, and writes nothing when none changed', async () => {
    const context = await setUp();
    await runImport(context, changedOrg(withTag));
    const { run, asana } = await liveRun(context, changedOrg(withTag));
    const writes = ['customField', 'tag', 'project'].map((name) =>
      jest.spyOn(context.db.table(name), 'update'),
    );
    const openStream = jest.fn(async () => undefined);
    // Preparing read the fields and tags once already.
    asana.list.mockClear();

    const changes = await run.syncDefinitions(openStream);

    expect(changes).toEqual({ fieldIds: [], createdProjectIds: [], updatedProjectIds: [] });
    for (const write of writes) expect(write).not.toHaveBeenCalled();
    expect(openStream).not.toHaveBeenCalled();
    expect(asana.list.mock.calls.map(([path]) => path).sort()).toEqual([
      '/projects',
      '/projects',
      `/workspaces/${WS}/custom_fields`,
      `/workspaces/${WS}/tags`,
    ]);
  });

  it('writes a field, a tag and a project Asana changed', async () => {
    const context = await setUp();
    await runImport(context, changedOrg(withTag));
    const tagId = (rows(context, 'tag').find((row) => row['name'] === 'Urgent') as Row)['id'];
    const org = organisation();
    // Changed in Asana after live sync got ready, as it would be.
    let changed = false;
    const { run } = await liveRun(
      context,
      changedOrg((path, params) => {
        if (!changed) return withTag(path);
        if (path === `/workspaces/${WS}/custom_fields`) {
          return org
            .routes(path, params)
            .map((field) =>
              (field as Row)['gid'] === 'F2' ? { ...(field as Row), name: 'Unit number' } : field,
            );
        }
        if (path === `/workspaces/${WS}/tags`) return [{ ...urgent, name: 'Very urgent' }];
        if (path === '/projects' && params['archived'] === false) {
          return org
            .routes(path, params)
            .map((project) => ({ ...(project as Row), name: 'Maintenance and repairs' }));
        }
        return null;
      }),
    );
    changed = true;

    const changes = await run.syncDefinitions(async () => undefined);

    const unit = rows(context, 'customField').find((row) => row['name'] === 'Unit number') as Row;
    expect(changes.fieldIds).toEqual([unit['id']]);
    // Renamed, not made again under its new name.
    expect(rows(context, 'tag').filter((row) => String(row['name']).includes('rgent'))).toEqual([
      expect.objectContaining({ id: tagId, name: 'Very urgent', nameKey: 'very urgent' }),
    ]);
    const project = rows(context, 'project').find(
      (row) => row['name'] === 'Maintenance and repairs',
    ) as Row;
    expect(changes.updatedProjectIds).toEqual([project['id']]);
    expect(changes.createdProjectIds).toEqual([]);
  });

  it('brings a new project across with its tasks, its stream opened first', async () => {
    const context = await setUp();
    await runImport(context);
    const org = organisation();
    const log: string[] = [];
    const renewals = { gid: 'P3', name: 'Renewals', privacy_setting: 'public_to_workspace' };
    const newTask = {
      gid: 'T9',
      name: 'Renew the lease',
      num_subtasks: 0,
      memberships: [{ project: { gid: 'P3' }, section: { gid: 'S9' } }],
    };
    const alsoHere = {
      ...org.tasks['T2'],
      memberships: [
        { project: { gid: 'P1' }, section: { gid: 'S2' } },
        { project: { gid: 'P3' }, section: { gid: 'S9' } },
      ],
    };
    const { run } = await liveRun(
      context,
      changedOrg((path, params) => {
        if (path === '/projects' && params['archived'] === false) {
          return [...org.routes(path, params), renewals];
        }
        if (path === '/projects/P3/sections') return [{ gid: 'S9', name: 'Up next' }];
        if (path === '/projects/P3/custom_field_settings') return [];
        if (path === '/tasks' && params['project'] === 'P3') {
          log.push('listed');
          return [newTask, alsoHere];
        }
        return null;
      }),
    );

    const changes = await run.syncDefinitions(async (projectGid) => {
      log.push(`opened ${projectGid}`);
    });

    expect(log).toEqual(['opened P3', 'listed']);
    const p3 = rows(context, 'project').find((row) => row['name'] === 'Renewals') as Row;
    expect(changes.createdProjectIds).toEqual([p3['id']]);
    const s9 = rows(context, 'section').find((row) => row['name'] === 'Up next') as Row;
    expect(titled(context, 'Renew the lease')).toMatchObject({
      projectId: p3['id'],
      sectionId: s9['id'],
    });
    // Already here from P1: it stays there, and P3 is one more of its projects.
    const orderParts = titled(context, 'Order parts');
    const p1 = rows(context, 'project').find((row) => row['name'] === 'Maintenance') as Row;
    expect(orderParts['projectId']).toBe(p1['id']);
    expect(
      rows(context, 'taskProject').filter((row) => row['taskId'] === orderParts['id']),
    ).toEqual([expect.objectContaining({ projectId: p3['id'], sectionId: s9['id'] })]);
    expect(run.liveProjectGids()).toContain('P3');
  });

  it('writes what changed on a task it reads, and leaves its comments be', async () => {
    const context = await setUp();
    await runImport(context);
    const org = organisation();
    const dueDateMoved = {
      gid: 'H3',
      resource_subtype: 'due_date_changed',
      text: 'Bob Builder changed the due date to Nov 2',
      created_at: '2026-10-04T09:00:00.000Z',
      created_by: { gid: 'U2', name: 'Bob Builder' },
    };
    const { run, asana } = await liveRun(
      context,
      liveOrg({ T1: () => org.tasks['T1'] }, (path) =>
        path === '/tasks/T1/stories' ? [...org.routes(path, {}), dueDateMoved] : null,
      ),
    );
    const commentWrites = jest.spyOn(context.db.table('comment'), 'update');

    await run.syncTasks(['T1'], new Set());

    const bob = rows(context, 'user').find((row) => row['email'] === 'bob@example.com') as Row;
    expect(
      rows(context, 'activityLog').find(
        (row) => (row['metadata'] as Row | null)?.['story'] === 'H3',
      ),
    ).toMatchObject({ actorId: bob['id'], summary: 'changed the due date to Nov 2' });
    expect(commentWrites).not.toHaveBeenCalled();
    // Files only when the events were about one.
    expect(asana.list).not.toHaveBeenCalledWith('/attachments', expect.anything());
  });

  it('reads a tag a task names that it has not seen', async () => {
    const context = await setUp();
    await runImport(context);
    const org = organisation();
    const tagged = { ...org.tasks['T1'], tags: [{ gid: 'TG7' }] };
    const { run } = await liveRun(
      context,
      liveOrg({ T1: () => tagged }, (path) =>
        path === '/tags/TG7'
          ? ({ gid: 'TG7', name: 'Waiting', color: 'light-yellow' } as unknown as unknown[])
          : null,
      ),
    );

    await run.syncTasks(['T1'], new Set());

    const waiting = rows(context, 'tag').find((row) => row['name'] === 'Waiting') as Row;
    expect(
      rows(context, 'taskTag').filter(
        (row) => row['taskId'] === titled(context, 'Fix the boiler')['id'],
      ),
    ).toContainEqual(expect.objectContaining({ tagId: waiting['id'] }));
    expect(
      rows(context, 'externalRef').find(
        (row) => row['entityType'] === 'tag' && row['externalId'] === 'TG7',
      ),
    ).toMatchObject({ entityId: waiting['id'] });
  });

  it('reads a project again when its events say it changed, writing it only if it did', async () => {
    const context = await setUp();
    await runImport(context);
    const org = organisation();
    const [listed] = org.routes('/projects', { archived: false }) as Row[];
    let answer: Row = { ...listed };
    const { run } = await liveRun(
      context,
      liveOrg({}, (path) => (path === '/projects/P1' ? (answer as unknown as unknown[]) : null)),
    );
    const update = jest.spyOn(context.db.table('project'), 'update');
    const p1 = rows(context, 'project').find((row) => row['name'] === 'Maintenance') as Row;

    expect(await run.syncProject('P1', new Set(['details']))).toBeNull();
    expect(update).not.toHaveBeenCalled();

    answer = { ...listed, name: 'Maintenance and repairs' };
    expect(await run.syncProject('P1', new Set(['details']))).toBe(p1['id']);
    expect(p1['name']).toBe('Maintenance and repairs');
  });

  it('deletes comments whose deletion an event told of without their task', async () => {
    const context = await setUp();
    await runImport(context);
    const task = titled(context, 'Fix the boiler');
    const { run } = await liveRun(context, liveOrg({}));

    const changes = await run.removeComments(['C1', 'C-unknown']);

    const thanks = rows(context, 'comment').find((row) =>
      String(row['body']).includes('Thanks'),
    ) as Row;
    expect(thanks['deletedAt']).toBeInstanceOf(Date);
    expect(changes).toEqual([{ taskId: task['id'], projectIds: [task['projectId']] }]);
    // Already gone: nothing to announce the second time.
    expect(await run.removeComments(['C1'])).toEqual([]);
  });

  it('reads a project’s sections again for a task moved into a new one', async () => {
    const context = await setUp();
    await runImport(context);
    const org = organisation();
    const moved = {
      ...org.tasks['T2'],
      memberships: [{ project: { gid: 'P1' }, section: { gid: 'S9' } }],
    };
    const { run } = await liveRun(
      context,
      liveOrg({ T2: () => moved }, (path) =>
        path === '/projects/P1/sections'
          ? [
              { gid: 'S1', name: 'To do' },
              { gid: 'S2', name: 'Done' },
              { gid: 'S9', name: 'Blocked' },
            ]
          : null,
      ),
    );

    await run.syncTasks(['T2'], new Set());

    const blocked = rows(context, 'section').find((row) => row['name'] === 'Blocked') as Row;
    expect(blocked).toBeDefined();
    expect(titled(context, 'Order parts')['sectionId']).toBe(blocked['id']);
  });

  it('leaves a new task in a project that did not come across, to come with its project', async () => {
    const context = await setUp();
    await runImport(context);
    const before = rows(context, 'task').length;
    const elsewhere = { gid: 'T9', name: 'Elsewhere', memberships: [{ project: { gid: 'PX' } }] };
    const { run } = await liveRun(context, liveOrg({ T9: () => elsewhere }));

    expect(await run.syncTasks(['T9'], new Set())).toEqual([]);
    expect(rows(context, 'task')).toHaveLength(before);
  });
});

describe('AsanaImportRun catch-up', () => {
  /** When Asana last changed each task, as the import kept it. */
  const THEN = '2026-10-05T09:00:00.000Z';
  /** A change made while the event streams were not being read. */
  const NOW = '2026-10-06T09:00:00.000Z';
  const SINCE = new Date('2026-10-06T00:00:00.000Z');

  /**
   * The organisation with every task stamped with when Asana last changed it,
   * each answered by its gid as the lists have it (404 once no list has it),
   * and some answers replaced: `null` from `change` keeps the original.
   */
  function stampedOrg(change: (path: string, params: AsanaParams) => unknown = () => null) {
    const org = organisation();
    const stamp = (path: string, answer: unknown): unknown[] => {
      const parent = /^\/tasks\/([^/]+)\/subtasks$/.exec(path)?.[1];
      if (path !== '/tasks' && !parent) return answer as unknown[];
      return (answer as Row[]).map((task) => ({
        modified_at: THEN,
        ...(parent ? { parent: { gid: parent } } : {}),
        ...task,
      }));
    };
    const routes = (path: string, params: AsanaParams): unknown[] => {
      const changed = change(path, params);
      if (changed !== null && changed !== undefined) return stamp(path, changed);
      const one = /^\/tasks\/([^/]+)$/.exec(path)?.[1];
      if (!one) return stamp(path, org.routes(path, params));
      const found = known().get(one);
      if (!found) throw new AsanaApiError(path, 404, `Unknown object: ${one}`);
      return found as unknown as unknown[];
    };
    /** Every task and subtask the lists have now, by gid. */
    const known = () => {
      const byGid = new Map<string, Row>();
      const queue: Row[] = ['P1', 'P2'].flatMap(
        (project) => routes('/tasks', { project }) as Row[],
      );
      while (queue.length > 0) {
        const task = queue.shift() as Row;
        const gid = task['gid'] as string;
        if (byGid.has(gid)) continue;
        byGid.set(gid, task);
        queue.push(...(routes(`/tasks/${gid}/subtasks`, {}) as Row[]));
      }
      return byGid;
    };
    return { ...org, routes };
  }

  /** P1's list with its tasks as `edit` leaves them; a task `edit` drops is gone from it. */
  const p1Listed =
    (edit: (tasks: Row[]) => Row[]) =>
    (path: string, params: AsanaParams): unknown =>
      path === '/tasks' && params['project'] === 'P1'
        ? edit(stampedOrg().routes(path, params) as Row[])
        : null;

  async function catchUpRun(
    context: Awaited<ReturnType<typeof setUp>>,
    org: ReturnType<typeof stampedOrg>,
    options: { search?: Search; writeBack?: AsanaImportDeps['writeBack'] } = {},
  ) {
    const asana = fakeAsana(org.routes, options.search);
    const run = new AsanaImportRun(
      {
        prisma: context.db.prisma,
        asana: asana as unknown as AsanaApiClient,
        storage: fakeStorage() as unknown as StorageService,
        logger: logger as never,
        concurrency: 3,
        writeBack: options.writeBack,
      },
      null,
      context.workspaceId,
      WS,
      context.starterId,
    );
    await run.prepareLive();
    asana.get.mockClear();
    asana.list.mockClear();
    return { run, asana };
  }

  const titled = (context: Awaited<ReturnType<typeof setUp>>, title: string) =>
    rows(context, 'task').find((row) => row['title'] === title) as Row;
  /** The single tasks read again. */
  const read = (asana: ReturnType<typeof fakeAsana>) =>
    asana.get.mock.calls
      .map(([path]) => path)
      .filter((path) => /^\/tasks\/[^/]+$/.test(path) && !path.endsWith('/search'));

  async function imported(org = stampedOrg()) {
    const context = await setUp();
    await runImport(context, org);
    return context;
  }

  it('reads nothing again when nothing changed', async () => {
    const context = await imported();
    const { run, asana } = await catchUpRun(context, stampedOrg());

    expect(await run.catchUp(SINCE)).toEqual({ changes: [], read: 0, reorderedProjectIds: [] });
    expect(read(asana)).toEqual([]);
    // Only the followed projects' lists: never a subtask list, a story or a file.
    expect(new Set(asana.list.mock.calls.map(([path]) => path))).toEqual(new Set(['/tasks']));
  });

  it('reads only the task Asana changed since, not the whole organisation', async () => {
    const context = await imported();
    const before = titled(context, 'Fix the boiler');
    const renamed = (task: Row) =>
      task['gid'] === 'T1' ? { ...task, name: 'Fix the boiler today', modified_at: NOW } : task;
    const { run, asana } = await catchUpRun(
      context,
      stampedOrg((path, params) =>
        path === '/tasks' ? (stampedOrg().routes(path, params) as Row[]).map(renamed) : null,
      ),
    );

    const result = await run.catchUp(SINCE);

    expect(titled(context, 'Fix the boiler today')['id']).toBe(before['id']);
    expect(read(asana)).toEqual(['/tasks/T1']);
    expect(result.read).toBe(1);
    expect(result.changes).toEqual([
      { taskId: before['id'], projectIds: expect.arrayContaining([before['projectId']]) },
    ]);
  });

  it('finds a changed subtask by search, and leaves a task in no followed project', async () => {
    const context = await imported();
    const search = jest.fn((): Row[] => [
      { gid: 'ST1', modified_at: NOW, parent: { gid: 'T1' } },
      { gid: 'TX', modified_at: NOW, memberships: [{ project: { gid: 'PX' } }] },
    ]);
    const { run, asana } = await catchUpRun(
      context,
      stampedOrg((path) =>
        path === '/tasks/ST1'
          ? {
              gid: 'ST1',
              name: 'Check the pressure twice',
              parent: { gid: 'T1' },
              num_subtasks: 1,
              modified_at: NOW,
            }
          : null,
      ),
      { search },
    );

    await run.catchUp(SINCE);

    // From a little before, so a change made as the streams lapsed is not missed.
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ 'modified_at.after': '2026-10-05T23:50:00.000Z' }),
    );
    const subtask = titled(context, 'Check the pressure twice');
    expect(subtask['parentTaskId']).toBe(titled(context, 'Fix the boiler')['id']);
    expect(read(asana)).toEqual(['/tasks/ST1']);
  });

  it('archives a task Asana deleted, which only its project’s list shows', async () => {
    const context = await imported();
    const orderParts = titled(context, 'Order parts');
    const { run } = await catchUpRun(
      context,
      stampedOrg(p1Listed((tasks) => tasks.filter((task) => task['gid'] !== 'T2'))),
    );

    const result = await run.catchUp(SINCE);

    expect(orderParts['archivedAt']).toBeInstanceOf(Date);
    const ref = rows(context, 'externalRef').find(
      (row) => row['entityType'] === 'task' && row['externalId'] === 'T2',
    ) as Row;
    expect(ref['sourceDeletedAt']).toBeInstanceOf(Date);
    expect(result.changes.map((change) => change.taskId)).toEqual([orderParts['id']]);
  });

  it('archives a top-level task this token can no longer see', async () => {
    const context = await imported();
    const orderParts = titled(context, 'Order parts');
    const listed = p1Listed((tasks) => tasks.filter((task) => task['gid'] !== 'T2'));
    const { run } = await catchUpRun(
      context,
      stampedOrg((path, params) => {
        if (path === '/tasks/T2') throw new AsanaApiError(path, 403, 'Not authorized');
        return listed(path, params);
      }),
    );

    await run.catchUp(SINCE);

    expect(orderParts['archivedAt']).toBeInstanceOf(Date);
  });

  it('archives a subtask Asana deleted, found by its parent’s count', async () => {
    const context = await imported();
    const { run, asana } = await catchUpRun(
      context,
      stampedOrg((path, params) => {
        if (path === '/tasks') {
          return (stampedOrg().routes(path, params) as Row[]).map((task) =>
            task['gid'] === 'T1' ? { ...task, num_subtasks: 0 } : task,
          );
        }
        return path === '/tasks/T1/subtasks' ? [] : null;
      }),
    );

    await run.catchUp(SINCE);

    expect(titled(context, 'Check pressure')['archivedAt']).toBeInstanceOf(Date);
    expect(titled(context, 'Fix the boiler')['archivedAt']).toBeFalsy();
    expect(asana.list).toHaveBeenCalledWith('/tasks/T1/subtasks', expect.anything());
  });

  it('brings a new subtask across, which only its parent’s count shows', async () => {
    const context = await imported();
    const valve = { gid: 'ST2', name: 'Order a valve', num_subtasks: 0, modified_at: NOW };
    const { run, asana } = await catchUpRun(
      context,
      stampedOrg((path, params) => {
        if (path === '/tasks') {
          return (stampedOrg().routes(path, params) as Row[]).map((task) =>
            task['gid'] === 'T1' ? { ...task, num_subtasks: 2 } : task,
          );
        }
        if (path === '/tasks/T1/subtasks') {
          return [...(stampedOrg().routes(path, params) as Row[]), valve];
        }
        return null;
      }),
    );

    await run.catchUp(SINCE);

    expect(titled(context, 'Order a valve')['parentTaskId']).toBe(
      titled(context, 'Fix the boiler')['id'],
    );
    // The subtask that did not change is not read again, nor are its own subtasks listed.
    expect(read(asana)).toEqual(['/tasks/ST2']);
    expect(asana.list).not.toHaveBeenCalledWith('/tasks/ST1/subtasks', expect.anything());
  });

  it('moves a task to the section Asana moved it to, which does not change it in Asana', async () => {
    const context = await imported();
    const toDo = titled(context, 'Fix the boiler')['sectionId'];
    const listed = p1Listed((tasks) =>
      tasks.map((task) =>
        task['gid'] === 'T2'
          ? { ...task, memberships: [{ project: { gid: 'P1' }, section: { gid: 'S1' } }] }
          : task,
      ),
    );
    const { run } = await catchUpRun(
      context,
      stampedOrg((path, params) => {
        if (path === '/sections/S1/tasks') return [{ gid: 'T1' }, { gid: 'T2' }];
        if (path === '/sections/S2/tasks') return [];
        return listed(path, params);
      }),
    );

    await run.catchUp(SINCE);

    expect(titled(context, 'Order parts')['sectionId']).toBe(toDo);
  });

  describe('a subtask Asana also lists in a project', () => {
    const inToDo = [{ project: { gid: 'P1' }, section: { gid: 'S1' } }];
    const inDone = [{ project: { gid: 'P1' }, section: { gid: 'S2' } }];
    /**
     * Check pressure, under Fix the boiler, in P1 with these memberships,
     * where `place` puts it in P1's list; the sections list their tasks in
     * that order.
     */
    const listedOrg = (
      place: (tasks: Row[], subtask: Row) => Row[],
      memberships: Row[] = inToDo,
    ) => {
      const subtask = {
        gid: 'ST1',
        name: 'Check pressure',
        num_subtasks: 1,
        assignee: { gid: 'U2' },
        parent: { gid: 'T1' },
        memberships,
      };
      const p1 = () => place(stampedOrg().routes('/tasks', { project: 'P1' }) as Row[], subtask);
      const inSection = (gid: string) =>
        p1()
          .filter((task) =>
            (task['memberships'] as Row[] | undefined)?.some(
              (m) => (m['section'] as Row | null)?.['gid'] === gid,
            ),
          )
          .map((task) => ({ gid: task['gid'] }));
      return stampedOrg((path, params) => {
        if (path === '/tasks' && params['project'] === 'P1') return p1();
        if (path === '/tasks/T1/subtasks') return [subtask];
        const section = /^\/sections\/([^/]+)\/tasks$/.exec(path)?.[1];
        return section ? inSection(section) : null;
      });
    };
    const last = (tasks: Row[], subtask: Row) => [...tasks, subtask];
    const first = (tasks: Row[], subtask: Row) => [subtask, ...tasks];

    it('makes one already here a row of its parent’s project, where Asana has it', async () => {
      // Imported before subtasks were rows: under its parent, and nowhere else.
      const context = await imported();
      expect(listOf(context, 'Maintenance')).toEqual({
        'To do': ['Fix the boiler'],
        Done: ['Order parts'],
      });
      const { run, asana } = await catchUpRun(context, listedOrg(first));

      const result = await run.catchUp(SINCE);

      // As Asana's list has the project: three rows, the subtask first in To do.
      expect(listOf(context, 'Maintenance')).toEqual({
        'To do': ['Check pressure', 'Fix the boiler'],
        Done: ['Order parts'],
      });
      const subtask = titled(context, 'Check pressure');
      expect(subtask['parentTaskId']).toBe(titled(context, 'Fix the boiler')['id']);
      expect(read(asana)).toEqual(['/tasks/ST1']);
      expect(result.changes.map((change) => change.taskId)).toEqual([subtask['id']]);
    });

    it('puts its row back in Asana’s order, as a task’s, without reading it again', async () => {
      const context = await imported(listedOrg(last));
      expect(listOf(context, 'Maintenance')['To do']).toEqual(['Fix the boiler', 'Check pressure']);
      const { run, asana } = await catchUpRun(context, listedOrg(first));

      const result = await run.catchUp(SINCE);

      expect(listOf(context, 'Maintenance')['To do']).toEqual(['Check pressure', 'Fix the boiler']);
      expect(result.reorderedProjectIds).toEqual([titled(context, 'Fix the boiler')['projectId']]);
      expect(read(asana)).toEqual([]);
    });

    it('moves its row to the section Asana moved it to', async () => {
      const context = await imported(listedOrg(last));
      const { run } = await catchUpRun(context, listedOrg(last, inDone));

      await run.catchUp(SINCE);

      expect(listOf(context, 'Maintenance')).toEqual({
        'To do': ['Fix the boiler'],
        Done: ['Order parts', 'Check pressure'],
      });
    });

    it('takes its row away when Asana takes it out of the project, under its parent still', async () => {
      const context = await imported(listedOrg(last));
      const { run } = await catchUpRun(
        context,
        listedOrg((tasks) => tasks, []),
      );

      await run.catchUp(SINCE);

      expect(listOf(context, 'Maintenance')).toEqual({
        'To do': ['Fix the boiler'],
        Done: ['Order parts'],
      });
      const subtask = titled(context, 'Check pressure');
      expect(subtask['parentTaskId']).toBe(titled(context, 'Fix the boiler')['id']);
      expect(subtask['archivedAt']).toBeFalsy();
    });
  });

  describe('a section in another order in Asana', () => {
    const radiators = {
      gid: 'T3',
      name: 'Bleed the radiators',
      num_subtasks: 0,
      modified_at: THEN,
      memberships: [{ project: { gid: 'P1' }, section: { gid: 'S1' } }],
    };
    /** To do has Fix the boiler, then Bleed the radiators. */
    const withRadiators = () => stampedOrg(p1Listed((tasks) => [...tasks, radiators]));
    /** Bleed the radiators moved to the top in Asana, which does not change it there. */
    const movedUp = () =>
      stampedOrg(p1Listed((tasks) => [radiators, ...tasks.filter((task) => task['gid'] !== 'T3')]));
    const toDoOrder = (context: Awaited<ReturnType<typeof setUp>>) =>
      rows(context, 'task')
        .filter((row) => row['sectionId'] === titled(context, 'Fix the boiler')['sectionId'])
        .filter((row) => !row['parentTaskId'])
        .sort((a, b) => (a['position'] as number) - (b['position'] as number))
        .map((row) => row['title']);

    it('is put back in Asana’s order', async () => {
      const context = await imported(withRadiators());
      expect(toDoOrder(context)).toEqual(['Fix the boiler', 'Bleed the radiators']);
      const { run, asana } = await catchUpRun(context, movedUp());

      const result = await run.catchUp(SINCE);

      expect(toDoOrder(context)).toEqual(['Bleed the radiators', 'Fix the boiler']);
      expect(result.reorderedProjectIds).toEqual([titled(context, 'Fix the boiler')['projectId']]);
      expect(read(asana)).toEqual([]);
    });

    it('keeps the places of tasks whose moves made here are on their way to Asana', async () => {
      const context = await imported(withRadiators());
      const held = new Set(
        ['Fix the boiler', 'Bleed the radiators'].map((title) => titled(context, title)['id']),
      );
      const writeBack = {
        settingsOf: async () => null,
        copyState: async (_workspaceId: string, taskId: string) => ({
          held: new Set(held.has(taskId) ? ['position'] : []),
          outdated: false,
        }),
        isOwnHistory: async () => false,
        isPostedComment: async () => false,
        isBeingCreated: async () => false,
      } as unknown as AsanaImportDeps['writeBack'];
      const { run } = await catchUpRun(context, movedUp(), { writeBack });

      await run.catchUp(SINCE);

      expect(toDoOrder(context)).toEqual(['Fix the boiler', 'Bleed the radiators']);
    });
  });

  it('looks at the workspace’s people, teams and portfolios, which send no events', async () => {
    const context = await imported();
    const { run, asana } = await catchUpRun(context, stampedOrg());

    await run.syncWorkspaceExtras();

    const listed = asana.list.mock.calls.map(([path]) => path);
    expect(listed).toEqual(
      expect.arrayContaining([
        `/workspaces/${WS}/workspace_memberships`,
        `/workspaces/${WS}/teams`,
        '/portfolios',
      ]),
    );
    expect(run.takeFailures()).toEqual([]);
  });
});

describe('AsanaLiveSyncService', () => {
  async function setUpLive(options: { needsFullSync: boolean; tokens: boolean }) {
    const context = await setUp();
    await runImport(context);
    Object.assign(rows(context, 'importRun')[0] as Row, {
      source: 'ASANA',
      status: 'SUCCEEDED',
      externalWorkspaceId: WS,
      finishedAt: new Date(Date.now() - 60_000),
      updatedAt: new Date(Date.now() - 60_000),
    });
    await context.db.table('asanaLiveSync').create({
      data: {
        workspaceId: context.workspaceId,
        enabled: true,
        enabledById: context.starterId,
        needsFullSync: options.needsFullSync,
        changesToday: 0,
      },
    });
    if (options.tokens) {
      for (const projectGid of ['P1', 'P2']) {
        await context.db.table('asanaEventStream').create({
          data: { workspaceId: context.workspaceId, projectGid, syncToken: `${projectGid}-token` },
        });
      }
    }
    return context;
  }

  function service(
    context: Awaited<ReturnType<typeof setUp>>,
    events: (resource: string, sync: string | null) => unknown,
    tasks: Record<string, () => unknown> = {},
    options: {
      routes?: (path: string, params: AsanaParams) => unknown;
      definitionsEvery?: number;
    } = {},
  ) {
    const org = organisation();
    const routes = org.routes;
    const asana = Object.assign(
      fakeAsana((path, params) => {
        const one = /^\/tasks\/([^/]+)$/.exec(path)?.[1];
        if (one && tasks[one]) return tasks[one]() as unknown[];
        return (options.routes?.(path, params) ?? routes(path, params)) as unknown[];
      }),
      { events: jest.fn(async (resource: string, sync: string | null) => events(resource, sync)) },
    );
    const queue = { add: jest.fn(async () => undefined) };
    const relay = { toProjectAudience: jest.fn(async () => undefined) };
    const live = new AsanaLiveSyncService(
      context.db.prisma,
      {
        asana: {
          enabled: true,
          concurrency: 3,
          liveSyncIntervalMs: 60_000,
          liveDefinitionsIntervalMs: options.definitionsEvery,
        },
      } as never,
      asana as never,
      fakeStorage() as never,
      relay as never,
      queue as never,
    );
    return { live, queue, relay, asana };
  }

  const liveSync = (context: Awaited<ReturnType<typeof setUp>>) =>
    rows(context, 'asanaLiveSync')[0] as Row;

  it('starts with a full run, once every project’s stream has a token', async () => {
    const context = await setUpLive({ needsFullSync: true, tokens: false });
    const { live, queue } = service(context, (resource) => ({
      events: [],
      sync: `${resource}-fresh`,
      hasMore: false,
      lapsed: true,
    }));

    await live.tick();

    const streams = rows(context, 'asanaEventStream').map((row) => [
      row['projectGid'],
      row['syncToken'],
    ]);
    expect(streams).toEqual(
      expect.arrayContaining([
        ['P1', 'P1-fresh'],
        ['P2', 'P2-fresh'],
      ]),
    );
    expect(queue.add).toHaveBeenCalledWith('asana-import', expect.anything(), expect.anything());
    expect(liveSync(context)['needsFullSync']).toBe(false);
  });

  it('applies the tasks the events name and tells open boards', async () => {
    const context = await setUpLive({ needsFullSync: false, tokens: true });
    const org = organisation();
    const { live, queue, relay } = service(
      context,
      (resource, sync) => ({
        events:
          resource === 'P1'
            ? [{ action: 'changed', resource: { gid: 'T1', resource_type: 'task' } }]
            : [],
        sync: `${sync}+1`,
        hasMore: false,
        lapsed: false,
      }),
      { T1: () => ({ ...org.tasks['T1'], name: 'Fix the boiler today' }) },
    );

    const result = await live.tick();

    expect(result.changes).toBe(1);
    const task = rows(context, 'task').find((row) => row['title'] === 'Fix the boiler today');
    expect(task).toBeDefined();
    expect(relay.toProjectAudience).toHaveBeenCalledWith(
      context.workspaceId,
      task?.['projectId'],
      'work-item:updated',
      expect.objectContaining({ workItemId: task?.['id'], source: 'asana' }),
    );
    expect(queue.add).not.toHaveBeenCalled();
    expect(liveSync(context)['changesToday']).toBe(1);
    expect(liveSync(context)['lastChangeAt']).toBeInstanceOf(Date);
    const p1 = rows(context, 'asanaEventStream').find((row) => row['projectGid'] === 'P1') as Row;
    expect(p1['syncToken']).toBe('P1-token+1');
  });

  it('goes on beside a full run: a webhook’s project at once, and a catch-up left due', async () => {
    const context = await setUpLive({ needsFullSync: false, tokens: true });
    const hook = await context.db.table('asanaWebhook').create({
      data: { workspaceId: context.workspaceId, projectGid: 'P1', lastEventAt: null },
    });
    const org = organisation();
    let moved = false;
    const { live, relay, asana } = service(
      context,
      (resource, sync) => ({
        events:
          resource === 'P1' && moved
            ? [{ action: 'changed', resource: { gid: 'T1', resource_type: 'task' } }]
            : [],
        sync: `${sync}+1`,
        hasMore: false,
        lapsed: false,
      }),
      { T1: () => ({ ...org.tasks['T1'], name: 'Fix the boiler today' }) },
    );
    const run = new AsanaImportRun(
      {
        prisma: context.db.prisma,
        asana: asana as unknown as AsanaApiClient,
        storage: fakeStorage() as unknown as StorageService,
        logger: logger as never,
        concurrency: 3,
      },
      null,
      context.workspaceId,
      WS,
      context.starterId,
    );
    await run.prepareLive();

    const startedAt = new Date();
    const beside = live.beside(run, context.workspaceId, startedAt);
    const until = async (ready: () => boolean) => {
      for (let tries = 0; tries < 100 && !ready(); tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };
    await until(() => asana.events.mock.calls.length === 2);
    expect(liveSync(context)['catchUpFrom']).toEqual(startedAt);

    moved = true;
    (rows(context, 'asanaWebhook').find((row) => row['id'] === hook['id']) as Row)['lastEventAt'] =
      new Date();
    await until(() => relay.toProjectAudience.mock.calls.length > 0);
    await beside.stop();

    // Only the project the webhook named was read again, long before the interval.
    expect(asana.events.mock.calls.map(([resource]) => resource)).toEqual(['P1', 'P2', 'P1']);
    expect(rows(context, 'task').some((row) => row['title'] === 'Fix the boiler today')).toBe(true);
    expect(liveSync(context)['changesToday']).toBe(1);
  });

  it('gives nothing back to someone removed since the run was prepared', async () => {
    const context = await setUpLive({ needsFullSync: false, tokens: true });
    const org = organisation();
    let named: string[] = [];
    const { live } = service(
      context,
      (resource, sync) => ({
        events:
          resource === 'P1'
            ? named.map((gid) => ({ action: 'changed', resource: { gid, resource_type: 'task' } }))
            : [],
        sync: `${sync}+1`,
        hasMore: false,
        lapsed: false,
      }),
      { T1: () => ({ ...org.tasks['T1'], name: 'Fix the boiler today' }) },
    );
    // The first round prepares the run, and keeps it, while Bob is still here.
    await live.tick();
    const bob = bobOf(context);
    await removeFromWorkspace(context, bob);
    named = ['T1'];

    await live.tick();

    const task = rows(context, 'task').find((row) => row['title'] === 'Fix the boiler today');
    expect(task?.['assigneeId']).toBeNull();
    expect(rowsOf(context, 'follower', bob)).toEqual([]);
    expect(rowsOf(context, 'projectMember', bob)).toEqual([]);
  });

  it('brings a new project across and tells whoever may see it', async () => {
    const context = await setUpLive({ needsFullSync: false, tokens: true });
    const org = organisation();
    const { live, relay } = service(
      context,
      (resource, sync) =>
        sync === null
          ? { events: [], sync: `${resource}-fresh`, hasMore: false, lapsed: true }
          : { events: [], sync: `${sync}+1`, hasMore: false, lapsed: false },
      {},
      {
        definitionsEvery: 300_000,
        routes: (path, params) => {
          if (path === '/projects' && params['archived'] === false) {
            return [...org.routes(path, params), { gid: 'P3', name: 'Renewals' }];
          }
          if (path === '/projects/P3/sections' || path === '/projects/P3/custom_field_settings') {
            return [];
          }
          if (path === '/tasks' && params['project'] === 'P3') return [];
          return null;
        },
      },
    );

    const result = await live.tick();
    // Looked at once per interval, not every tick.
    const second = await live.tick();

    const p3 = rows(context, 'project').find((row) => row['name'] === 'Renewals') as Row;
    expect(relay.toProjectAudience).toHaveBeenCalledWith(
      context.workspaceId,
      p3['id'],
      'project:created',
      expect.objectContaining({ projectId: p3['id'], source: 'asana' }),
    );
    expect(result.changes).toBe(1);
    expect(second.changes).toBe(0);
    const stream = rows(context, 'asanaEventStream').find((row) => row['projectGid'] === 'P3');
    expect(stream?.['syncToken']).toBe('P3-fresh+1');
  });

  it('catches up on what changed, never a full run, when a stream’s token has lapsed', async () => {
    const context = await setUpLive({ needsFullSync: false, tokens: true });
    const org = organisation();
    const { live, queue, asana } = service(
      context,
      (resource, sync) => ({
        events: [],
        sync: resource === 'P1' ? 'P1-fresh' : `${sync}`,
        hasMore: false,
        lapsed: resource === 'P1',
      }),
      {
        T1: () => ({ ...org.tasks['T1'], name: 'Fix the boiler today' }),
        T2: () => org.tasks['T2'],
      },
    );

    await live.tick();

    expect(queue.add).not.toHaveBeenCalled();
    const run = rows(context, 'importRun')[0] as Row;
    expect(asana.list).toHaveBeenCalledWith('/tasks', expect.objectContaining({ project: 'P1' }));
    expect(rows(context, 'task').some((row) => row['title'] === 'Fix the boiler today')).toBe(true);
    const sync = liveSync(context);
    expect(sync['catchUpFrom']).toBeNull();
    expect(sync['lastCatchUpAt']).toBeInstanceOf(Date);
    expect((sync['caughtUpAt'] as Date).getTime()).toBeGreaterThan(
      (run['finishedAt'] as Date).getTime(),
    );
  });

  it('keeps the catch-up due when it fails, and tries it again on the next tick', async () => {
    const context = await setUpLive({ needsFullSync: false, tokens: true });
    const org = organisation();
    let down = true;
    const { live } = service(
      context,
      (resource, sync) => ({
        events: [],
        sync: resource === 'P1' && sync === 'P1-token' ? 'P1-fresh' : `${sync}`,
        hasMore: false,
        lapsed: resource === 'P1' && sync === 'P1-token',
      }),
      { T1: () => org.tasks['T1'], T2: () => org.tasks['T2'] },
      {
        routes: (path) => {
          if (down && path === '/tasks') throw new Error('Asana is unavailable.');
          return null;
        },
      },
    );

    await live.tick();
    const due = liveSync(context)['catchUpFrom'];
    expect(due).toBeInstanceOf(Date);
    expect(liveSync(context)['lastError']).toEqual(expect.stringContaining('unavailable'));

    down = false;
    await live.tick();
    expect(liveSync(context)['catchUpFrom']).toBeNull();
    expect(liveSync(context)['lastCatchUpAt']).toBeInstanceOf(Date);
  });

  it('catches up each night on the last day, rather than syncing everything again', async () => {
    const context = await setUpLive({ needsFullSync: false, tokens: true });
    const org = organisation();
    const { live, queue, asana } = service(
      context,
      (_resource, sync) => ({ events: [], sync: `${sync}`, hasMore: false, lapsed: false }),
      { T1: () => org.tasks['T1'], T2: () => org.tasks['T2'] },
    );

    await live.tick();
    expect(asana.list).not.toHaveBeenCalledWith('/tasks', expect.anything());

    expect(await live.requestNightlyCatchUps()).toBe(1);
    const from = liveSync(context)['catchUpFrom'] as Date;
    expect(Date.now() - from.getTime()).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000);

    await live.tick();

    expect(queue.add).not.toHaveBeenCalled();
    expect(asana.list).toHaveBeenCalledWith('/tasks', expect.objectContaining({ project: 'P1' }));
    expect(asana.list).toHaveBeenCalledWith('/portfolios', expect.anything());
    expect(liveSync(context)['catchUpFrom']).toBeNull();
  });

  it('waits while a full run is going', async () => {
    const context = await setUpLive({ needsFullSync: false, tokens: true });
    await context.db.table('importRun').create({
      data: { workspaceId: context.workspaceId, status: 'RUNNING', updatedAt: new Date() },
    });
    const { live, asana } = service(context, () => {
      throw new Error('not expected');
    });

    expect(await live.tick()).toEqual({ workspaces: 1, changes: 0 });
    expect(asana.events).not.toHaveBeenCalled();
  });
});

describe('changeLine', () => {
  const story = (text: string, by: string | null) => ({
    gid: 'S',
    text,
    created_by: by ? { gid: 'U', name: by } : null,
  });

  it('leaves out whoever made the change, which CoreTask writes itself', () => {
    expect(changeLine(story('IT assigned to Earl', 'IT'))).toEqual({
      text: 'assigned to Earl',
      byRule: false,
    });
  });

  it('takes "Asana …" for a rule, whoever set it off', () => {
    expect(changeLine(story('Asana changed Status to New', 'IT'))).toEqual({
      text: 'changed Status to New',
      byRule: true,
    });
    expect(changeLine(story('created Review the request', null))).toEqual({
      text: 'created Review the request',
      byRule: true,
    });
  });

  it('has nothing to say for a story with no text', () => {
    expect(changeLine(story('', 'IT'))).toBeNull();
  });
});

describe('historyId', () => {
  it('is a UUID v7 at the story’s time, the same each time for the same story', () => {
    const at = new Date('2026-10-02T09:00:00.000Z');
    const id = historyId('ws', 'H1', at);

    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(parseInt(id.replace(/-/g, '').slice(0, 12), 16)).toBe(at.getTime());
    expect(historyId('ws', 'H1', at)).toBe(id);
    expect(historyId('ws', 'H2', at)).not.toBe(id);
    expect(historyId('other', 'H1', at)).not.toBe(id);
  });
});

describe('readableError', () => {
  it('keeps the database’s own words from a Prisma error', () => {
    const prisma = new Error(
      [
        '',
        'Invalid `this.prisma.taskCustomFieldValue.upsert()` invocation in',
        'C:\\build\\run.js:938:52',
        '',
        '→ 938 await this.prisma.x(',
        'Error occurred during query execution:',
        'ConnectorError(ConnectorError { kind: QueryError(PostgresError { code: "54000", message: "index row size 3304 exceeds btree version 4 maximum 2704", severity: "ERROR" }) })',
      ].join('\n'),
    );
    const plain = new Error(
      ['', 'Invalid `x()` invocation in', 'C:\\run.js:1:1', 'Unique constraint failed'].join('\n'),
    );
    expect(readableError(prisma)).toBe('index row size 3304 exceeds btree version 4 maximum 2704');
    expect(readableError(plain)).toBe('Unique constraint failed');
    expect(readableError(new Error(' Asana timed out '))).toBe('Asana timed out');
  });
});

describe('pool', () => {
  it('runs every item, never more than the size at once', async () => {
    let running = 0;
    let peak = 0;
    const seen: number[] = [];
    await pool([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setImmediate(resolve));
      seen.push(item);
      running -= 1;
    });
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(peak).toBe(3);
  });
});
