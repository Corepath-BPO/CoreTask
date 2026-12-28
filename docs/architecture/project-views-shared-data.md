# One dataset, two views

## What it looked like before

Every layer had two of everything.

| Layer          | Board                                  | List                                            |
| -------------- | -------------------------------------- | ----------------------------------------------- |
| Endpoint       | `GET /workspaces/:ws/tasks?projectId=` | `POST /workspaces/:ws/projects/:id/tasks/query` |
| Query key      | `tasks.board(ws, projectId)`           | `projectViews.tasks(ws, projectId)`             |
| Backend module | `TasksModule`                          | `ProjectViewsModule`                            |
| Create         | `TaskComposer` → `useCreateTask`       | _nothing_                                       |
| Move           | `useMoveTask`                          | `useMoveTaskToSection`                          |

Two consequences followed directly.

**Only tasks existed.** Both queries read the `tasks` table, so a ticket filed
against a project appeared in neither view. Tickets had no `sectionId` and no
`position` — the schema could not express "this ticket is in that column" at all.

**Invalidation was one-directional.** `invalidateTasks()` invalidated `tasks.*`
and `projects.*`, never `projectViews.*`. A List edit refreshed the Board; a
Board create left the List showing the previous answer. Which is exactly the
symptom this work started from.

## What it looks like now

```
                    GET .../projects/:id/work-items
                                 │
                    ProjectWorkItemService
                       ├── tasks  ─┐
                       └── tickets ┘  merged, one ordering
                                 │
                    queryKeys.workItems.all(ws, projectId)
                          ┌──────┴──────┐
                        List           Board
```

Both views call `useProjectWorkItems`. Both write through
`useCreateProjectWorkItem`, `useUpdateProjectWorkItem` and
`useMoveProjectWorkItem`. There is no `createFromList` / `createFromBoard` pair,
at any layer — the endpoint describes what happens to the project, not which
screen asked.

## The transitional seam

The List's cells were written against `Task` and there are a dozen of them.
`toWorkItemRow` converts a `ProjectWorkItem` into that shape at the boundary
rather than rewriting every cell in the same change that introduced tickets to
the grid.

It is a seam, not a destination:

- the original item is carried alongside as `row.workItem`, so a cell that needs
  the truth asks for it rather than inferring it from a `Task` a ticket is only
  borrowing;
- `isTicketRow(row)` is how the status and priority cells choose a vocabulary.
  A ticket's statuses are OPEN, TRIAGED, RESOLVED, CLOSED — offering a task's
  list would present choices the API refuses and render a badge with no colour
  for the current value.

### A task's status and priority by name

A project names its own statuses and a workspace its own priorities, so what a
task is shown and offered comes from those, never from the built-in list:

- `rowStatusRef` / `rowPriorityRef` give the name and colour, off `row.workItem`
  or, on a subtask row, off the row itself. `StateBadge` and
  `PriorityStateBadge` draw them;
- `stateChoices` gives a picker its list from the field metadata, plus the value
  the task holds when the list does not offer it: one archived while the task
  itself was deleted, or another project's on a task linked in.

The List's cells, its bulk bar, the task panel and the Board card's priority all
go through these. The panel reads and saves both on the work-item routes, in the
project it is opened in. My Tasks, Home and the Calendar still show the built-in
values, because `GET /tasks` carries nothing else, and so does the panel on a
task in no project.

`toWorkItemUpdate` does the same in the other direction: the cells emit
`{ status, priority, assigneeId }` and the endpoint takes
`{ statusId, priorityId, assigneeIds }`. Until it existed, every inline edit
went to `PATCH /tasks/:id` — a 404 for any ticket row, so editing a ticket in
the grid quietly did nothing and the cell reverted.

Both live in `webapp/src/features/work-items/lib/`. Deleting them means moving the
cells onto `ProjectWorkItem` directly, which is a contained change once nothing
else is moving.

## What each view still owns

Sharing the data does not mean the views are the same screen.

**List** — spreadsheet editing, custom-field columns, column resize/reorder/pin,
expandable subtasks, per-section quick add, section cards.

**Board** — columns, drag between them, card layout, WIP at a glance.

Both support create, inline edit, assign, status, priority, due date, open
details, and the per-section automation popover. A capability present in one and
missing from the other is a bug, not a design.

Each view type is its own `ProjectView` row with its own settings, so the List
and the Board share data but not toolbar state — as in Asana, a filter on the
List does not narrow the Board. The four toolbar menus are the same component
on both; see [project-views.md](./project-views.md#the-toolbar).

## See also

- [Project work items](./project-work-items.md)
- [Keeping List and Board in step](./list-board-synchronization.md)
