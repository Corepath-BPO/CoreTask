-- CreateEnum
CREATE TYPE "AsanaWriteBackKind" AS ENUM ('CREATE_TASK', 'UPDATE_TASK', 'MOVE_TASK', 'ADD_COMMENT');

-- CreateEnum
CREATE TYPE "AsanaWriteBackStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'SKIPPED', 'CONFLICT', 'FAILED', 'DISMISSED');

-- CreateTable
CREATE TABLE "asana_write_back_settings" (
    "workspaceId" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "allProjects" BOOLEAN NOT NULL DEFAULT false,
    "projectIds" UUID[] DEFAULT ARRAY[]::UUID[],
    "enabledById" UUID,
    "enabledAt" TIMESTAMP(3),
    "actorGid" VARCHAR(64),
    "lastSentAt" TIMESTAMP(3),
    "sentToday" INTEGER NOT NULL DEFAULT 0,
    "countedOn" DATE,
    "lastError" VARCHAR(500),
    "lastErrorAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "asana_write_back_settings_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "asana_write_backs" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "taskId" UUID NOT NULL,
    "commentId" UUID,
    "kind" "AsanaWriteBackKind" NOT NULL,
    "fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "actorId" UUID,
    "eventId" UUID NOT NULL,
    "status" "AsanaWriteBackStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" VARCHAR(500),
    "detail" JSONB,
    "asanaGid" VARCHAR(64),
    "asanaModifiedAt" TIMESTAMP(3),
    "sendStartedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "asana_write_backs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "asana_write_backs_eventId_key" ON "asana_write_backs"("eventId");

-- CreateIndex
CREATE INDEX "asana_write_backs_workspaceId_status_nextAttemptAt_idx" ON "asana_write_backs"("workspaceId", "status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "asana_write_backs_taskId_status_idx" ON "asana_write_backs"("taskId", "status");

-- AddForeignKey
ALTER TABLE "asana_write_back_settings" ADD CONSTRAINT "asana_write_back_settings_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asana_write_back_settings" ADD CONSTRAINT "asana_write_back_settings_enabledById_fkey" FOREIGN KEY ("enabledById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asana_write_backs" ADD CONSTRAINT "asana_write_backs_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asana_write_backs" ADD CONSTRAINT "asana_write_backs_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "asana_write_backs" ADD CONSTRAINT "asana_write_backs_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

