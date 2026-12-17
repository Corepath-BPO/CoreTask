-- Each person's own order for Browse projects. Personal, so it lives on the
-- membership beside their My Tasks rules; an empty list means no order yet.
-- AlterTable
ALTER TABLE "workspace_members" ADD COLUMN     "projectOrder" UUID[] DEFAULT ARRAY[]::UUID[];
