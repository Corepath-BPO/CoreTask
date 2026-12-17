-- AlterTable
ALTER TABLE "asana_live_syncs" ADD COLUMN     "catchUpFrom" TIMESTAMP(3),
ADD COLUMN     "caughtUpAt" TIMESTAMP(3),
ADD COLUMN     "lastCatchUpAt" TIMESTAMP(3);
