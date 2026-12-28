# Status and priority migration

The riskiest change in the project upgrade, and the one that is **deliberately
incomplete**. Read this before touching `Task.status` or `Task.priority`.

## Current state: both live

`Task` carries four columns where two would do:

```prisma
status               TaskStatus    // legacy enum — AUTHORITATIVE
priority             TaskPriority  // legacy enum — AUTHORITATIVE
statusDefinitionId   String?       // new FK — names it on a project's screens
priorityDefinitionId String?       // new FK — names it on a project's screens
```

The enums still decide: whether a task is done, what a filter matches, what a
rule reads, what the dashboards count. The FKs say what a value is called and
what colour it is, on the List, the Board and the task panel. My Tasks, Home and
the Calendar still draw the enums. That is the intended state until the cut-over
is verified in a real deployment.

## Why phased

The enums are load-bearing across more of the app than a schema diff suggests:

- `TasksService` filtering, sorting and summaries
- `CLOSED_TASK_STATUSES` in dashboard rollups
- ticket status/priority, which are separate enums that look similar
- My Tasks, Home and the Calendar, which draw the enums
- the seed script
- `enum-parity.spec.ts`, which asserts contracts mirror Prisma

A single migration that dropped the enums and repointed all of it would either
work or leave every task in the system with no status. Splitting it means the
irreversible step happens only after the reversible ones are confirmed.

## Steps taken

1. **`20260804201515_add_project_configuration`** — creates
   `status_definitions`, `priority_definitions` and the nullable FK columns.
   Purely additive: no drops, no type changes.
2. **`20260804202000_add_status_definition_workspace_unique`** — the partial
   unique index for workspace-level rows (see
   [custom-fields.md](../architecture/custom-fields.md#constraint-subtlety)).
3. **`prisma/backfill-definitions.ts`** — creates one definition set per
   workspace and links every task.

## Running the backfill

```bash
docker exec -w /app/api coretask-api npx tsx prisma/backfill-definitions.ts
```

A script, not SQL inside a migration, because it has to be **verifiable before
anything reads the new columns** and it has to report rather than assume. It
ends with a count and exits non-zero if any task is unlinked:

```
Status definitions created:    24
Priority definitions created:  15
Tasks newly linked:            18

Tasks total:                   18
Tasks without a status link:   0
Tasks without a priority link: 0

OK: every task is linked to a definition.
```

Idempotent: nothing already present is rewritten, so a second run reports all
zeros. That distinction matters — it is how you tell a real run from a repeat.

It never writes `Task.status` or `Task.priority`.

The enum-to-slug maps are typed `Record<TaskStatus, string>`, so adding a status
to the enum without a mapping **fails to compile**. That is the failure that
would otherwise leave tasks silently unlinked.

New workspaces are covered by `DefinitionsService.ensureWorkspaceDefaults`, so
the backfill and the live path converge without a second migration.

## The cut-over, when you are ready

Not yet done. In order:

1. Confirm `SELECT count(*) FROM tasks WHERE "statusDefinitionId" IS NULL` is 0
   in production, not only in development.
2. Make writes set both the enum and the FK. Choosing a status does, through
   `statusColumns` in `tasks/task-status.ts`: a definition always sets its enum
   value too, and an enum value moves the FK along with it on a task that has
   one. A section’s default status and the Asana sync go through it too.
   Choosing a priority does the same through `priorityColumns` in
   `tasks/task-priority.ts`, from the task and work-item routes and from a rule.
   A task without an FK still gets only the enum. Nothing goes back over tasks
   whose two halves already disagree: such a task comes right the next time its
   status or priority is chosen, or, for a status, when a sync saves it and
   either half contradicts Asana about whether it is done.
3. Switch reads to the definitions: filters, the badges that still draw the
   enums, and crucially the rollups, which must move from `CLOSED_TASK_STATUSES`
   to `CLOSED_STATUS_CATEGORIES`. Grouping, report charts, and the badges on the
   List, the Board and the task panel, read them already. Until every task has
   an FK, those put one with only the enum under the definition of the same
   name, so a status is one group, one bar and one place in the order.
4. Run with both populated for long enough to trust it.
5. **Only then** a separate migration dropping `Task.status`, `Task.priority`
   and the enums, with the parity spec updated in the same commit.

Step 5 is irreversible and has no safe rollback once data has been written under
the new scheme. Do not fold it into an earlier step.

## Rollback

Until step 5 the enums hold every task's status and priority, so the old reads
can be put back without losing any. Dropping the new tables and columns is not
free: it takes the names and colours people gave their own statuses and
priorities, and every task that held one is left with the built-in value it
stands for.
