-- Archive the copies Asana live sync made of a task that arrived in one tick
-- with its subtasks, as one made from an Asana template does.
--
-- The task's own turn and each subtask's reach for its parent each found no
-- ref and made the task, and only the last made got the ref. The others sat
-- in the section the task was made in, with no subtasks, and were never synced
-- again: a list showed each lead twice, the copy with nothing to expand.
--
-- A copy has no ref of its own, and the workspace, title, author and creation
-- time to the millisecond of a task that has an Asana ref. Only the importer
-- gives a task Asana's creation time; a task made in CoreTask takes the time
-- it was made here, so it cannot match. One with open subtasks of its own was
-- worked on since, and is left as it is.
--
-- Archived, not deleted: restoring one brings it back as it was.
UPDATE "tasks" AS copy
SET "archivedAt" = CURRENT_TIMESTAMP,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE copy."archivedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "external_refs" own
    WHERE own."workspaceId" = copy."workspaceId"
      AND own."entityType" = 'task'
      AND own."entityId" = copy."id"
  )
  AND EXISTS (
    SELECT 1
    FROM "tasks" synced
    JOIN "external_refs" ref
      ON ref."workspaceId" = synced."workspaceId"
     AND ref."source" = 'ASANA'
     AND ref."entityType" = 'task'
     AND ref."entityId" = synced."id"
    WHERE synced."workspaceId" = copy."workspaceId"
      AND synced."id" <> copy."id"
      AND synced."title" = copy."title"
      AND synced."createdById" = copy."createdById"
      AND synced."createdAt" = copy."createdAt"
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "tasks" child
    WHERE child."parentTaskId" = copy."id"
      AND child."archivedAt" IS NULL
  );
