-- CreateTable
CREATE TABLE "AppleSignIn" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "refreshToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppleSignIn_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AppleSignIn_subject_key" ON "AppleSignIn"("subject");

-- CreateIndex
CREATE INDEX "AppleSignIn_userId_idx" ON "AppleSignIn"("userId");

-- AddForeignKey
ALTER TABLE "AppleSignIn" ADD CONSTRAINT "AppleSignIn_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
