-- CreateEnum
CREATE TYPE "CustomFieldAccess" AS ENUM ('MANAGERS', 'MEMBERS');

-- CreateEnum
CREATE TYPE "CustomFieldMemberLevel" AS ENUM ('ADMIN', 'EDITOR');

-- CreateEnum
CREATE TYPE "FieldValueEditing" AS ENUM ('EDITORS', 'ADMINS');

-- AlterTable
ALTER TABLE "custom_fields" ADD COLUMN     "access" "CustomFieldAccess" NOT NULL DEFAULT 'MANAGERS';

-- AlterTable
ALTER TABLE "project_custom_fields" ADD COLUMN     "valueEditing" "FieldValueEditing" NOT NULL DEFAULT 'EDITORS';

-- CreateTable
CREATE TABLE "custom_field_members" (
    "customFieldId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "level" "CustomFieldMemberLevel" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "custom_field_members_pkey" PRIMARY KEY ("customFieldId","userId")
);

-- CreateIndex
CREATE INDEX "custom_field_members_userId_idx" ON "custom_field_members"("userId");

-- AddForeignKey
ALTER TABLE "custom_field_members" ADD CONSTRAINT "custom_field_members_customFieldId_fkey" FOREIGN KEY ("customFieldId") REFERENCES "custom_fields"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "custom_field_members" ADD CONSTRAINT "custom_field_members_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

