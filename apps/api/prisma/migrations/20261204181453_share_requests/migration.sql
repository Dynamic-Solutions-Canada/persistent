-- AlterEnum
ALTER TYPE "AssignmentState" ADD VALUE 'REQUESTED';

-- CreateTable
CREATE TABLE "ShareRequest" (
    "reminderId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "invitedById" TEXT,
    "permission" "SharePermission" NOT NULL DEFAULT 'EDIT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShareRequest_pkey" PRIMARY KEY ("reminderId","recipientId")
);

-- CreateIndex
CREATE INDEX "ShareRequest_recipientId_idx" ON "ShareRequest"("recipientId");

-- CreateIndex
CREATE INDEX "ShareRequest_invitedById_idx" ON "ShareRequest"("invitedById");

-- AddForeignKey
ALTER TABLE "ShareRequest" ADD CONSTRAINT "ShareRequest_reminderId_fkey" FOREIGN KEY ("reminderId") REFERENCES "Reminder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShareRequest" ADD CONSTRAINT "ShareRequest_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ShareRequest" ADD CONSTRAINT "ShareRequest_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
