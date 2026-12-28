import {
  DEFAULT_PRIORITY_DEFINITIONS,
  DEFAULT_STATUS_DEFINITIONS,
  FilterOperator,
} from '@coretask/contracts';

import { AppException } from '../../src/common/exceptions/app.exception';
import {
  compileDefined,
  namesDefinition,
  type DefinitionLists,
} from '../../src/modules/project-views/lib/definition-filter';

const PROJECT = '0190aaaa-0000-7000-8000-000000000000';
const idOf = (list: number, index: number) =>
  `0190000${list}-0000-7000-8000-00000000000${index.toString(16)}`;

const workspaceStatuses = DEFAULT_STATUS_DEFINITIONS.map(({ slug, category }, index) => ({
  id: idOf(1, index),
  slug,
  category,
  projectId: null as string | null,
  isArchived: false,
}));
const definitions: DefinitionLists = {
  statuses: workspaceStatuses,
  priorities: DEFAULT_PRIORITY_DEFINITIONS.map(({ name, level }, index) => ({
    id: idOf(2, index),
    slug: name.toLowerCase(),
    level,
    isArchived: false,
  })),
};

const status = (slug: string) =>
  definitions.statuses.find((row) => row.slug === slug && row.projectId === null)!.id;
const priority = (slug: string) => definitions.priorities.find((row) => row.slug === slug)!.id;

const compile = (
  field: 'status' | 'priority',
  operator: FilterOperator,
  value?: string | string[],
  lists = definitions,
) => compileDefined(field, { field, operator, ...(value === undefined ? {} : { value }) }, lists);

/**
 * What each clause selects is the e2e suite's to prove, against rows. These
 * hold the shape of the ones a wrong shape would quietly narrow.
 */
describe('filtering by a definition', () => {
  it('asks for the enum value when the definition is the only one of it', () => {
    expect(compile('status', FilterOperator.EQUALS, status('done'))).toEqual({
      OR: [{ status: 'DONE' }],
    });
    expect(compile('priority', FilterOperator.NOT_IN, [priority('high')])).toEqual({
      AND: [{ priority: { not: 'HIGH' } }],
    });
  });

  it('takes definitions and enum names in one list', () => {
    expect(compile('priority', FilterOperator.IN, [priority('high'), 'LOW'])).toEqual({
      OR: [{ priority: 'HIGH' }, { priority: 'LOW' }],
    });
  });

  it('tells two statuses of one enum value apart, a task with neither included', () => {
    expect(compile('status', FilterOperator.IN, [status('blocked')])).toEqual({
      OR: [
        {
          status: 'BLOCKED',
          OR: [
            { statusDefinitionId: null },
            { statusDefinitionId: { notIn: [status('waiting')] } },
          ],
        },
      ],
    });
    expect(compile('status', FilterOperator.IN, [status('waiting')])).toEqual({
      OR: [{ status: 'BLOCKED', statusDefinitionId: { in: [status('waiting')] } }],
    });
  });

  // SQL's "not in (…)" is not true of a null, and most tasks have no definition.
  it('says so when a task without a definition is one of the others', () => {
    expect(compile('status', FilterOperator.NOT_EQUALS, status('waiting'))).toEqual({
      AND: [
        {
          OR: [
            { status: { not: 'BLOCKED' } },
            { statusDefinitionId: null },
            { statusDefinitionId: { notIn: [status('waiting')] } },
          ],
        },
      ],
    });
  });

  it('reads a project’s status and the workspace’s of the same name as one', () => {
    const own = workspaceStatuses.map((row, index) => ({
      ...row,
      id: idOf(3, index),
      projectId: PROJECT,
    }));
    const lists = { ...definitions, statuses: [...workspaceStatuses, ...own] };
    const ownWaiting = own.find((row) => row.slug === 'waiting')!.id;

    expect(compile('status', FilterOperator.IN, [ownWaiting], lists)).toEqual({
      OR: [{ status: 'BLOCKED', statusDefinitionId: { in: [status('waiting'), ownWaiting] } }],
    });
  });

  it('matches nothing by a definition it cannot find, and refuses a word', () => {
    const gone = idOf(9, 0);

    // Not an empty `OR`, which Prisma drops when it is nested: that is every task.
    expect(compile('status', FilterOperator.EQUALS, gone)).toEqual({ id: { in: [] } });
    expect(compile('status', FilterOperator.IS_EMPTY)).toEqual({ id: { in: [] } });
    expect(compile('status', FilterOperator.NOT_EQUALS, gone)).toEqual({ AND: [] });
    expect(() => compile('status', FilterOperator.EQUALS, 'finished')).toThrow(AppException);
  });

  it('needs the definitions only for what is not an enum name', () => {
    const names = (field: string, value?: string | string[]) =>
      namesDefinition({
        field,
        operator: FilterOperator.IN,
        ...(value === undefined ? {} : { value }),
      });

    expect(names('status', ['DONE', 'TODO'])).toBe(false);
    expect(names('status', ['DONE', status('todo')])).toBe(true);
    expect(names('status')).toBe(false);
    expect(names('assigneeId', status('todo'))).toBe(false);
  });
});
