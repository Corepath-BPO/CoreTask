-- CreateTable
CREATE TABLE "asana_webhooks" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectGid" VARCHAR(64) NOT NULL,
    "webhookGid" VARCHAR(64),
    "secret" TEXT,
    "lastEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "asana_webhooks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "asana_webhooks_workspaceId_projectGid_key" ON "asana_webhooks"("workspaceId", "projectGid");

-- AddForeignKey
ALTER TABLE "asana_webhooks" ADD CONSTRAINT "asana_webhooks_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
