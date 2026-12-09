-- AlterTable
ALTER TABLE "Reminder" ADD COLUMN     "confirmDone" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "ReminderShare" ADD COLUMN     "confirmDone" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "confirmDoneDefault" BOOLEAN NOT NULL DEFAULT true;
