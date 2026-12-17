/**
 * Browse projects' order: the reader's own drag order, or last modified.
 *
 * The saved order is personal and may name projects the current list does not
 * hold (another team's, while a team filter is on), so a drop is worked out
 * against the whole saved order, never just the rows on screen. Projects the
 * reader has not placed yet sort first, newest first: a new project shows up
 * where it can be found and dragged into place.
 */

export type ProjectSort = 'custom' | 'updated-desc' | 'updated-asc';

interface Orderable {
  id: string;
  updatedAt: string;
}

function byUpdated<T extends Orderable>(projects: T[], descending: boolean): T[] {
  const direction = descending ? -1 : 1;
  return [...projects].sort(
    (a, b) => direction * (Date.parse(a.updatedAt) - Date.parse(b.updatedAt)),
  );
}

/** The list as it shows under `sort`, with `order` the reader's saved ids. */
export function sortProjects<T extends Orderable>(
  projects: T[],
  sort: ProjectSort,
  order: readonly string[],
): T[] {
  if (sort !== 'custom') return byUpdated(projects, sort === 'updated-desc');

  const rank = new Map(order.map((id, index) => [id, index]));
  const unplaced = byUpdated(
    projects.filter((project) => !rank.has(project.id)),
    true,
  );
  const placed = projects
    .filter((project) => rank.has(project.id))
    .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  return [...unplaced, ...placed];
}

/**
 * The whole saved order after `activeId` is dropped on `overId`, or `null`
 * when the drop changes nothing.
 *
 * `projects` is every project the page holds, before the client-side filters;
 * `visibleIds` the rows on screen, in the order they show. The dragged project
 * lands just before the row it was dropped on when moving up, just after it
 * when moving down — what the reader saw — and every project hidden by a filter
 * keeps its place.
 */
export function reorderProjects<T extends Orderable>({
  projects,
  visibleIds,
  sort,
  order,
  activeId,
  overId,
}: {
  projects: T[];
  visibleIds: readonly string[];
  sort: ProjectSort;
  order: readonly string[];
  activeId: string;
  overId: string;
}): string[] | null {
  const from = visibleIds.indexOf(activeId);
  const to = visibleIds.indexOf(overId);
  if (from === -1 || to === -1 || from === to) return null;

  // The order the drop starts from: what the reader is looking at, with the
  // saved projects this list does not hold kept where they were.
  const shown = sortProjects(projects, sort, order).map((project) => project.id);
  let base: string[];
  if (sort === 'custom') {
    const saved = new Set(order);
    base = [...shown.filter((id) => !saved.has(id)), ...order];
  } else {
    const held = new Set(shown);
    base = [...shown, ...order.filter((id) => !held.has(id))];
  }

  const next = base.filter((id) => id !== activeId);
  const anchor = next.indexOf(overId);
  if (anchor === -1) return null;
  next.splice(to > from ? anchor + 1 : anchor, 0, activeId);
  return next;
}
