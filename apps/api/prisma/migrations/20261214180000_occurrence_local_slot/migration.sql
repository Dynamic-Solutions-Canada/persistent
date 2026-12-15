-- Each firing records the date and clock time its schedule named, so moving the
-- account to another time zone cannot fire the same date and time twice
-- (GitHub issue #57).
ALTER TABLE "ReminderOccurrence" ADD COLUMN "localSlot" TEXT;

-- Fill it in for existing firings of dated schedules, read in the owner's
-- current zone. Unscheduled and note reminders have no slot. A zone PostgreSQL
-- does not know (older clients could store one) is left out rather than failing
-- the migration, and where two firings of one reminder read as the same slot
-- (the hour repeated by a daylight-saving change), only the earlier keeps it.
UPDATE "ReminderOccurrence" AS o
SET "localSlot" = slots."localSlot"
FROM (
  SELECT
    o2."id",
    to_char(
      (o2."scheduledFor" AT TIME ZONE 'UTC') AT TIME ZONE u."timeZone",
      'YYYY-MM-DD"T"HH24:MI'
    ) AS "localSlot",
    row_number() OVER (
      PARTITION BY
        o2."reminderId",
        to_char(
          (o2."scheduledFor" AT TIME ZONE 'UTC') AT TIME ZONE u."timeZone",
          'YYYY-MM-DD"T"HH24:MI'
        )
      ORDER BY o2."scheduledFor"
    ) AS "rank"
  FROM "ReminderOccurrence" AS o2
  JOIN "Reminder" AS r ON r."id" = o2."reminderId"
  JOIN "User" AS u ON u."id" = r."userId"
  WHERE r."schedule"->>'kind' NOT IN ('none', 'never')
    AND u."timeZone" IN (SELECT "name" FROM pg_timezone_names)
) AS slots
WHERE o."id" = slots."id" AND slots."rank" = 1;

-- CreateIndex
CREATE UNIQUE INDEX "ReminderOccurrence_reminderId_localSlot_key" ON "ReminderOccurrence"("reminderId", "localSlot");
