-- CreateTable
CREATE TABLE "inbound_webhooks" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "token" VARCHAR(64) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sectionId" UUID,
    "titleTemplate" VARCHAR(500) NOT NULL,
    "descriptionTemplate" VARCHAR(5000),
    "keyTemplate" VARCHAR(200),
    "onRepeat" VARCHAR(16) NOT NULL DEFAULT 'IGNORE',
    "assigneeId" UUID,
    "dueInDays" INTEGER,
    "receivedCount" INTEGER NOT NULL DEFAULT 0,
    "lastReceivedAt" TIMESTAMP(3),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inbound_webhooks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inbound_webhook_requests" (
    "id" UUID NOT NULL,
    "webhookId" UUID NOT NULL,
    "outcome" VARCHAR(16) NOT NULL,
    "reason" VARCHAR(300),
    "taskId" UUID,
    "key" VARCHAR(200),
    "payload" JSONB NOT NULL,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inbound_webhook_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "inbound_webhooks_token_key" ON "inbound_webhooks"("token");

-- CreateIndex
CREATE INDEX "inbound_webhooks_projectId_idx" ON "inbound_webhooks"("projectId");

-- CreateIndex
CREATE INDEX "inbound_webhook_requests_webhookId_receivedAt_idx" ON "inbound_webhook_requests"("webhookId", "receivedAt");

-- CreateIndex
CREATE INDEX "inbound_webhook_requests_taskId_idx" ON "inbound_webhook_requests"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "inbound_webhook_requests_webhookId_key_key" ON "inbound_webhook_requests"("webhookId", "key");

-- AddForeignKey
ALTER TABLE "inbound_webhooks" ADD CONSTRAINT "inbound_webhooks_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbound_webhook_requests" ADD CONSTRAINT "inbound_webhook_requests_webhookId_fkey" FOREIGN KEY ("webhookId") REFERENCES "inbound_webhooks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inbound_webhook_requests" ADD CONSTRAINT "inbound_webhook_requests_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

