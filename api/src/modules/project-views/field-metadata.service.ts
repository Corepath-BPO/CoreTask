import { SystemField, type ColorToken, type CustomFieldType } from '@coretask/contracts';
import type { ProjectFieldMetadata } from '@coretask/types';
import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service';
import { CustomFieldsService, type FieldActor } from '../custom-fields/custom-fields.service';
import { DefinitionsService } from '../definitions/definitions.service';
import { assignableIds } from '../project-access/assignable';

import { namesDefinition, type DefinitionLists } from './lib/definition-filter';
import type { ListedStates } from './lib/order-compiler';
import type { CustomFieldMap, FilterCondition } from './lib/query-compiler';

/**
 * One request for everything the Fields menu and filter builder need.
 *
 * Opening a menu should not be five round trips, and the four sets are always
 * wanted together — a filter row needs the field list *and* the values that
 * field can take.
 */
@Injectable()
export class FieldMetadataService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fields: CustomFieldsService,
    private readonly definitions: DefinitionsService,
  ) {}

  /** With `actor`, each field says what they may do with it. */
  async forProject(
    workspaceId: string,
    projectId: string,
    actor?: FieldActor,
  ): Promise<ProjectFieldMetadata> {
    const [customFields, statuses, priorities, sections, members, tags, assignable] =
      await Promise.all([
        this.fields.list(workspaceId, projectId, actor),
        this.definitions.listStatuses(workspaceId, projectId),
        this.definitions.listPriorities(workspaceId),
        this.prisma.section.findMany({
          where: { projectId },
          orderBy: { position: 'asc' },
          select: { id: true, name: true },
        }),
        this.prisma.workspaceMember.findMany({
          where: { workspaceId, deactivatedAt: null, user: { isServiceAccount: false } },
          select: { user: { select: { id: true, name: true, email: true, avatarUrl: true } } },
          orderBy: { user: { name: 'asc' } },
        }),
        this.prisma.tag.findMany({
          where: { workspaceId },
          orderBy: { nameKey: 'asc' },
          select: { id: true, name: true, color: true },
        }),
        assignableIds(this.prisma, workspaceId, [projectId]),
      ]);

    return {
      customFields,
      statuses: statuses.map((status) => ({
        id: status.id,
        name: status.name,
        category: status.category,
        colorToken: status.colorToken,
      })),
      priorities: priorities.map((priority) => ({
        id: priority.id,
        name: priority.name,
        level: priority.level,
        colorToken: priority.colorToken,
      })),
      sections,
      members: members.map((member) => member.user),
      // Who may be given a task here; the server holds every other way in to
      // the same list (`project-access/assignable.ts`).
      assignees: members
        .map((member) => member.user)
        .filter((user) => assignable?.has(user.id) ?? true),
      tags: tags.map((tag) => ({ ...tag, color: tag.color as ColorToken })),
    };
  }

  /**
   * The project's fields keyed by id, for the query compiler.
   *
   * Only id and type: the compiler decides which column to read and which
   * operators apply, and never needs a label. Archived fields are included
   * deliberately — a saved view may still filter by one, and dropping it would
   * silently widen the result rather than report the problem.
   */
  async customFieldMap(workspaceId: string, projectId: string): Promise<CustomFieldMap> {
    const fields = await this.prisma.customField.findMany({
      where: { workspaceId, projects: { some: { projectId } } },
      select: { id: true, type: true },
    });

    return new Map(
      fields.map((field) => [field.id, { id: field.id, type: field.type as CustomFieldType }]),
    );
  }

  /**
   * The workspace's statuses and priorities, for the same compiler.
   *
   * Every project's statuses rather than this one's: a task linked in from
   * another project holds that project's. Archived ones too, as with fields.
   * Read only when a condition names a definition, which most do not.
   */
  async definitionLists(
    workspaceId: string,
    conditions: readonly FilterCondition[],
  ): Promise<DefinitionLists> {
    if (!conditions.some(namesDefinition)) return { statuses: [], priorities: [] };

    const [statuses, priorities] = await Promise.all([
      this.prisma.statusDefinition.findMany({
        where: { workspaceId },
        orderBy: { position: 'asc' },
        select: { id: true, slug: true, category: true, projectId: true, isArchived: true },
      }),
      this.prisma.priorityDefinition.findMany({
        where: { workspaceId },
        orderBy: { position: 'asc' },
        select: { id: true, slug: true, level: true, isArchived: true },
      }),
    ]);

    return { statuses, priorities };
  }

  /**
   * The statuses and priorities this project offers, for ordering by them.
   *
   * `orderedBy` is what the view groups and sorts by, so a read that uses
   * neither asks for neither.
   */
  async listedStates(
    workspaceId: string,
    projectId: string,
    orderedBy: readonly (string | null | undefined)[],
  ): Promise<ListedStates> {
    const [statuses, priorities] = await Promise.all([
      orderedBy.includes(SystemField.STATUS)
        ? this.definitions.listStatuses(workspaceId, projectId)
        : [],
      orderedBy.includes(SystemField.PRIORITY) ? this.definitions.listPriorities(workspaceId) : [],
    ]);

    return { statuses, priorities };
  }
}
