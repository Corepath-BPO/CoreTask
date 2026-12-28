import type { Section } from '@coretask/types';
import type { Prisma } from '@prisma/client';

const SECTION_INCLUDE = {
  // Tasks at home in the section, and tasks linked into it from elsewhere;
  // not the deleted ones, which keep their place in it for a restore.
  _count: {
    select: {
      tasks: { where: { archivedAt: null } },
      taskLinks: { where: { task: { archivedAt: null } } },
    },
  },
} satisfies Prisma.SectionInclude;

export const sectionInclude = SECTION_INCLUDE;

export type SectionWithCount = Prisma.SectionGetPayload<{ include: typeof SECTION_INCLUDE }>;

/**
 * Shared by both the sections and projects services — the board endpoint
 * returns sections nested inside a project, and the two must not diverge.
 */
export function toSectionDto(section: SectionWithCount): Section {
  return {
    id: section.id,
    workspaceId: section.workspaceId,
    projectId: section.projectId,
    name: section.name,
    position: section.position,
    defaultStatusId: section.defaultStatusId,
    taskCount: section._count.tasks + section._count.taskLinks,
    createdAt: section.createdAt.toISOString(),
    updatedAt: section.updatedAt.toISOString(),
  };
}
