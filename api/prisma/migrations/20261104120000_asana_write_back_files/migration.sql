-- AlterEnum
ALTER TYPE "AsanaWriteBackKind" ADD VALUE 'ADD_ATTACHMENT';

-- AlterTable
ALTER TABLE "asana_write_backs" ADD COLUMN     "attachmentId" UUID;

