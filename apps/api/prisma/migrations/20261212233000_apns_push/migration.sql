-- AlterEnum
-- Nothing here uses the new values, which PostgreSQL only allows after this transaction.
ALTER TYPE "PushKind" ADD VALUE 'APNS';
ALTER TYPE "PushKind" ADD VALUE 'APNS_SANDBOX';
