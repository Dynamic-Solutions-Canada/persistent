-- The iOS app signs in under its own Apple client, with a refresh token of its own.
-- DropIndex
DROP INDEX "AppleSignIn_subject_key";

-- AlterTable
ALTER TABLE "AppleSignIn" ADD COLUMN     "fromApp" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "AppleSignIn_subject_fromApp_key" ON "AppleSignIn"("subject", "fromApp");
