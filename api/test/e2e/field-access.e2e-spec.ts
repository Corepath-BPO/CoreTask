import { API_PREFIX, ProjectMemberRole, WorkspaceRole } from '@coretask/contracts';
import request from 'supertest';

import {
  closeTestContext,
  confirmEmail,
  createTestContext,
  uniqueEmail,
  VALID_PASSWORD,
  type TestContext,
} from './test-app';

/**
 * Asana's field access and permissions. Per project: who may set a field's
 * values on its tasks. Per field: who may change the field itself. Workspace
 * admins may always do both.
 */
describe('Field access and permissions (e2e)', () => {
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
    sectionId: string;
    taskId: string;
    fieldId: string;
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
    put: (path: string, body: object = {}) =>
      request(server()).put(url(path)).set('Authorization', `Bearer ${actor.token}`).send(body),
    patch: (path: string, body: object) =>
      request(server()).patch(url(path)).set('Authorization', `Bearer ${actor.token}`).send(body),
    delete: (path: string) =>
      request(server()).delete(url(path)).set('Authorization', `Bearer ${actor.token}`),
  });

  /** A project with a text field and one task. */
  const setupScope = async (): Promise<Scope> => {
    const owner = await registerUser('Owner Person');
    const workspace = await as(owner).post('/workspaces', { name: 'Fields' }).expect(201);
    const workspaceId = workspace.body.data.id as string;
    const project = await as(owner)
      .post(`/workspaces/${workspaceId}/projects`, { name: 'Leases' })
      .expect(201);
    const projectId = project.body.data.id as string;
    const sectionId = project.body.data.sections[0].id as string;
    const field = await as(owner)
      .post(`/workspaces/${workspaceId}/projects/${projectId}/custom-fields`, {
        name: 'Lease ref',
        type: 'TEXT',
      })
      .expect(201);
    const task = await as(owner)
      .post(`/workspaces/${workspaceId}/tasks`, { title: 'Renew', sectionId })
      .expect(201);
    return {
      owner,
      workspaceId,
      projectId,
      sectionId,
      taskId: task.body.data.id as string,
      fieldId: field.body.data.id as string,
    };
  };

  /** Someone in the workspace with `role`, and in the project with `projectRole`. */
  const person = async (
    scope: Scope,
    name: string,
    role: WorkspaceRole,
    projectRole: ProjectMemberRole | null = ProjectMemberRole.EDITOR,
  ): Promise<Actor> => {
    const actor = await registerUser(name);
    await context.prisma.workspaceMember.create({
      data: { workspaceId: scope.workspaceId, userId: actor.userId, role },
    });
    if (projectRole) {
      await context.prisma.projectMember.create({
        data: {
          workspaceId: scope.workspaceId,
          projectId: scope.projectId,
          userId: actor.userId,
          role: projectRole,
        },
      });
    }
    return actor;
  };

  const fieldUrl = (scope: Scope) =>
    `/workspaces/${scope.workspaceId}/projects/${scope.projectId}/custom-fields/${scope.fieldId}`;
  const valueUrl = (scope: Scope) =>
    `/workspaces/${scope.workspaceId}/tasks/${scope.taskId}/custom-fields/${scope.fieldId}`;
  const accessUrl = (scope: Scope) =>
    `/workspaces/${scope.workspaceId}/custom-fields/${scope.fieldId}/access`;

  describe('who may edit a field’s values in a project', () => {
    it('is anyone who may edit the task until a project admin limits it', async () => {
      const scope = await setupScope();
      const editor = await person(scope, 'Editor', WorkspaceRole.MEMBER);

      await as(editor).put(valueUrl(scope), { text: 'L-1' }).expect(200);
      const fields = await as(editor)
        .get(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/custom-fields`)
        .expect(200);
      expect(fields.body.data[0]).toMatchObject({
        valueEditing: 'EDITORS',
        access: 'MANAGERS',
        permissions: { editValues: true, setValueEditing: false, changeField: false },
      });
    });

    it('can be limited to project admins, and then refuses an editor', async () => {
      const scope = await setupScope();
      const editor = await person(scope, 'Editor', WorkspaceRole.MEMBER);
      const projectAdmin = await person(
        scope,
        'Lead',
        WorkspaceRole.MEMBER,
        ProjectMemberRole.ADMIN,
      );

      // Only a project admin decides.
      await as(editor).patch(fieldUrl(scope), { valueEditing: 'ADMINS' }).expect(403);
      const limited = await as(projectAdmin)
        .patch(fieldUrl(scope), { valueEditing: 'ADMINS' })
        .expect(200);
      expect(limited.body.data.valueEditing).toBe('ADMINS');

      const refused = await as(editor).put(valueUrl(scope), { text: 'L-2' }).expect(403);
      expect(refused.body.error.message).toBe('Only this project’s admins can change “Lease ref”.');
      await as(editor).delete(valueUrl(scope)).expect(403);
      await as(projectAdmin).put(valueUrl(scope), { text: 'L-3' }).expect(200);
      // A workspace admin always may.
      await as(scope.owner).put(valueUrl(scope), { text: 'L-4' }).expect(200);

      const seen = await as(editor)
        .get(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/field-metadata`)
        .expect(200);
      expect(seen.body.data.customFields[0].permissions).toMatchObject({ editValues: false });
    });

    it('refuses a bulk edit naming a limited field before anything is written', async () => {
      const scope = await setupScope();
      const editor = await person(scope, 'Editor', WorkspaceRole.MEMBER);
      await as(scope.owner).patch(fieldUrl(scope), { valueEditing: 'ADMINS' }).expect(200);

      await as(editor)
        .post(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/work-items/bulk`, {
          workItemIds: [scope.taskId],
          update: { customFieldValues: { [scope.fieldId]: { text: 'L-9' } } },
        })
        .expect(403);
      const values = await context.prisma.taskCustomFieldValue.findMany({
        where: { taskId: scope.taskId },
      });
      expect(values).toHaveLength(0);
    });
  });

  describe('who may change the field itself', () => {
    it('is any workspace manager by default, as before', async () => {
      const scope = await setupScope();
      const manager = await person(scope, 'Manager', WorkspaceRole.MANAGER, null);
      const member = await person(scope, 'Member', WorkspaceRole.MEMBER);

      await as(manager).patch(fieldUrl(scope), { name: 'Lease number' }).expect(200);
      const refused = await as(member).patch(fieldUrl(scope), { name: 'Nope' }).expect(403);
      expect(refused.body.error.message).toBe(
        'Only a workspace manager can change a project’s fields.',
      );
    });

    it('can be limited to its own admins and editors, by level', async () => {
      const scope = await setupScope();
      const manager = await person(scope, 'Manager', WorkspaceRole.MANAGER, null);
      const editor = await person(scope, 'Field editor', WorkspaceRole.MEMBER);
      const select = await as(scope.owner)
        .post(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/custom-fields`, {
          name: 'Stage',
          type: 'SINGLE_SELECT',
          options: [{ label: 'Draft' }],
        })
        .expect(201);
      const stage = { ...scope, fieldId: select.body.data.id as string };

      const limited = await as(scope.owner)
        .put(accessUrl(stage), {
          access: 'MEMBERS',
          members: [{ userId: editor.userId, level: 'EDITOR' }],
        })
        .expect(200);
      // Whoever restricts it is one of its admins.
      expect(limited.body.data).toMatchObject({ access: 'MEMBERS', canChangeAccess: true });
      expect(
        limited.body.data.members.map((m: { user: { id: string }; level: string }) => [
          m.user.id,
          m.level,
        ]),
      ).toEqual(
        expect.arrayContaining([
          [editor.userId, 'EDITOR'],
          [scope.owner.userId, 'ADMIN'],
        ]),
      );

      // A manager who is not one of its members no longer may.
      const refused = await as(manager).patch(fieldUrl(stage), { name: 'Phase' }).expect(403);
      expect(refused.body.error.message).toBe('Only this field’s admins can change it.');
      await as(manager)
        .post(`${fieldUrl(stage)}/options`, { label: 'Signed' })
        .expect(403);

      // Its editor may change the options, not the name or who has access.
      await as(editor)
        .post(`${fieldUrl(stage)}/options`, { label: 'Signed' })
        .expect(201);
      await as(editor).patch(fieldUrl(stage), { name: 'Phase' }).expect(403);
      await as(editor).put(accessUrl(stage), { access: 'MANAGERS', members: [] }).expect(403);

      const access = await as(editor).get(accessUrl(stage)).expect(200);
      expect(access.body.data).toMatchObject({ access: 'MEMBERS', canChangeAccess: false });
      const seen = await as(editor)
        .get(`/workspaces/${scope.workspaceId}/projects/${scope.projectId}/custom-fields`)
        .expect(200);
      expect(
        seen.body.data.find((field: { id: string }) => field.id === stage.fieldId).permissions,
      ).toMatchObject({ changeOptions: true, changeField: false, changeAccess: false });
    });

    it('makes whoever restricts a field one of its admins, and records it', async () => {
      const scope = await setupScope();
      const manager = await person(scope, 'Manager', WorkspaceRole.MANAGER, null);

      const limited = await as(manager)
        .put(accessUrl(scope), { access: 'MEMBERS', members: [] })
        .expect(200);
      expect(limited.body.data.members).toEqual([
        expect.objectContaining({
          user: expect.objectContaining({ id: manager.userId }),
          level: 'ADMIN',
        }),
      ]);
      await as(manager).patch(fieldUrl(scope), { name: 'Lease number' }).expect(200);

      const line = await context.prisma.activityLog.findFirst({
        where: {
          workspaceId: scope.workspaceId,
          summary: { startsWith: 'Limited who can change' },
        },
      });
      expect(line?.actorId).toBe(manager.userId);
    });

    it('refuses to give access to someone outside the workspace', async () => {
      const scope = await setupScope();
      const outsider = await registerUser('Outsider');

      await as(scope.owner)
        .put(accessUrl(scope), {
          access: 'MEMBERS',
          members: [{ userId: outsider.userId, level: 'ADMIN' }],
        })
        .expect(400);
    });

    it('leaves deleting the field to its admins, though a manager may still take it off the project', async () => {
      const scope = await setupScope();
      const manager = await person(scope, 'Manager', WorkspaceRole.MANAGER, null);
      await as(scope.owner).put(accessUrl(scope), { access: 'MEMBERS', members: [] }).expect(200);

      await as(manager)
        .delete(`${fieldUrl(scope)}?mode=delete`)
        .expect(403);
      const removed = await as(manager).delete(fieldUrl(scope)).expect(200);
      // Taken off this project only: the field stays in the library.
      expect(removed.body.data).toMatchObject({ deleted: false, archived: false });
      const field = await context.prisma.customField.findUnique({ where: { id: scope.fieldId } });
      expect(field?.isArchived).toBe(false);
    });
  });
});
