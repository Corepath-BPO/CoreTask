# Custom fields, statuses and priorities

Three kinds of user-defined data on a project, sharing one principle: what a
workspace calls something must never determine what the code does with it.

## Custom fields

A `CustomField` belongs to a **workspace**, and a `ProjectCustomField` row says
which projects use it. Creating one makes it a usable List column and a usable
filter **immediately** — no frontend change — because operators are declared per
field _kind_ rather than per field.

This section is the short version. The full treatment is split across three
documents:

- [The custom field system](custom-field-system.md) — types, settings, lifecycle
- [The workspace field library](field-library.md) — sharing one field across projects
- [List view columns](list-view-columns.md) — how a field becomes a column

### Value storage

Typed columns on `TaskCustomFieldValue`, not a JSON blob:

| Field type                      | Column                  |
| ------------------------------- | ----------------------- |
| `TEXT`, `URL`, `EMAIL`          | `textValue`             |
| `NUMBER`                        | `numberValue` (Decimal) |
| `DATE`                          | `dateValue`             |
| `CHECKBOX`                      | `booleanValue`          |
| `SINGLE_SELECT`, `MULTI_SELECT` | `optionIds[]`           |
| `PEOPLE`                        | `userIds[]`             |

The List has to filter, sort and group by custom fields **server-side** — a
project with ten thousand tasks must not ship all of them for the browser to hide
most — and a JSON blob is opaque to an index. One nullable column per storage
class keeps every value queryable at one row per `(task, field)`, enforced by the
composite primary key.

`optionIds` and `userIds` are arrays so single- and multi-select share a shape; a
single-select simply holds at most one, and arity is checked in the service.

### Validation

Values are validated against the **definition**, not the request. A select value
must name a live option _of that field_ — it cannot borrow an id from another
field, or one archived precisely to retire it. A people value must be a member of
this workspace. Without that, a custom field is a way to store arbitrary ids
against a task.

### Destruction

| Situation                           | Behaviour |
| ----------------------------------- | --------- |
| field still used by another project | detached  |
| last project, field has values      | archived  |
| last project, unused field          | deleted   |
| option in use                       | archived  |
| unused option                       | deleted   |

A field is easy to recreate; its data is not. An archived option keeps rendering
its label in cells that still hold it, instead of leaving a dangling id.

`type` is absent from the update DTO entirely. Changing it would strand every
value in the old column, and there is no honest conversion from a date to a
checkbox.

## Statuses

`StatusDefinition` is project-scoped with a **workspace fallback**:
`projectId` is nullable, and a null row belongs to the workspace-wide set.

A task may have no project at all, so a workspace-level set has to exist for
those to point at. A project that has defined none uses the workspace set;
defining its _first_ status copies the whole set forward, because otherwise
adding one status would silently replace all eight and leave every task pointing
at something the project no longer offers.

### Category is the load-bearing field

`StatusCategory` (`NOT_STARTED`, `ACTIVE`, `BLOCKED`, `COMPLETED`, `CANCELLED`,
`ARCHIVED`) carries the meaning. The name is for people; the category is what
code counts.

A workspace can rename "In Progress" to "Working on it" and dashboards still
register it as active work. Rollups that match on names break the moment anyone
customises their vocabulary — which is the whole reason a workspace would want
custom statuses.

Renaming rewrites the slug too, because the backfill maps by slug and a stale one
would quietly break a re-run. `category` is untouched by a rename.

### Constraint subtlety

`@@unique([workspaceId, projectId, slug])` does **not** constrain the
workspace-level rows. PostgreSQL never treats `NULL` as equal to `NULL` in a
unique index, so any number of duplicate slugs would be accepted where
`projectId IS NULL`. A partial unique index covers that:

```sql
CREATE UNIQUE INDEX status_definitions_workspace_slug_key
  ON status_definitions ("workspaceId", slug)
  WHERE "projectId" IS NULL;
```

## Priorities

`PriorityDefinition` is **workspace-scoped**, not per project. "High" meaning
different things in two projects makes every cross-project view — My Tasks, the
dashboard — incoherent.

`level` is the sort key and the basis of every comparison, so renaming or
reordering never changes what "higher priority" means.

## Deletion guards

Deleting or archiving a status a task still holds is refused, **with the
count**. Otherwise those tasks point at something no picker will offer, with no
way to change them back. Deleting a priority is refused the same way.

Deleted tasks do not count. A deleted task keeps its row (`archivedAt`) but is on
no list, so nobody could move it first. It can be restored, though, and
`onDelete: SetNull` would bring it back without the status or priority it had. So
when only deleted tasks hold a definition, **deleting it archives it**: it is
offered nowhere, and a restored task is still grouped under its name. The
response says which happened, `{ deleted, archived }`.

The restored task keeps it until something else is chosen. Sending the built-in
value it already stands for changes nothing; any other moves the task to one the
list offers, and never back to the archived one.

An archived definition keeps its slug, so its name cannot be used again in the
same list. A create or a rename that tries is refused with a 409, and since
nothing on the screen shows the archived one, the message names it and says why.

## Sections are not statuses

`Section.defaultStatusId` exists and is nullable, and stays that way by default.
A section is a workflow column; a status is task state. Coupling them silently is
how "move a card" becomes an unexplained status change. Opting in makes it a
choice.

## Known limitations

- **The legacy enums are still authoritative.** `Task.status` and
  `Task.priority` remain `TaskStatus`/`TaskPriority`; the definition FKs shadow
  them, and name them on a project's screens. My Tasks, Home and the Calendar
  show the built-in names. See
  [the migration note](../database/project-view-migration.md).
- **Future field types** (`RELATION`, `ROLLUP`) are named in the spec and
  deliberately absent from the enum until implemented. A type that only creates
  a name would lose the values people put in it. `RATING` and `FORMULA` landed
  on 2026-09-10; a currency is a `NUMBER` display format rather than a type.
- **Formulas are not filterable or sortable.** They are worked out on read and
  never stored — see [ADR 0015](../decisions/0015-formula-fields-computed-on-read.md).
- **Field names are not unique within a workspace.** Two projects may legitimately
  have kept separate fields that share a name; the picker surfaces the existing
  one rather than a constraint refusing the second. See
  [the migration note](../database/custom-field-migration.md).
