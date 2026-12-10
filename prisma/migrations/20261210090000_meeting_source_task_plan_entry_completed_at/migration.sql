-- Two-way meeting sync: "Activity" / "AccountActivity" gain a link to the task whose tick wrote them
-- ("sourceTaskId"), and "PlanEntry" gains "completedAt", the moment it was ticked done.
--
-- PURELY ADDITIVE. Three nullable columns, three indexes, two foreign keys. Nothing is dropped,
-- renamed, retyped or deleted: NO DATA LOSS. The only data written is the two backfills below, and
-- both write only to the new columns.
--
-- SAFE TO APPLY BEFORE THE NEW CODE DEPLOYS (the order this repo uses: migrate first, then Vercel).
-- The running production build selects and writes named columns through the Prisma client, so columns
-- it has never heard of are neither read nor written, and all three are nullable with no default, so
-- its INSERTs keep succeeding.
-- THE GAP BETWEEN MIGRATING AND DEPLOYING: a plan entry ticked done by the OLD build in that window
-- gets no "completedAt", so the new build would not count it as a meeting held. Re-running the
-- "PlanEntry" backfill UPDATE once after the deploy closes the gap; it is idempotent.
--
-- EXPLICIT BEGIN/COMMIT. Prisma Migrate does NOT wrap a migration file in a transaction (see
-- 20261030120000_org_teams_building_claim_partner_audit, left half-applied). Postgres has
-- transactional DDL, so this is all-or-nothing and a failed run can simply be retried.
--
-- LOCKING. ADD COLUMN with no default is catalog-only. The indexes are built, and the foreign keys
-- validated, on small tables inside the transaction; the write locks are momentary at this size.

BEGIN;

-- AlterTable
ALTER TABLE "Activity" ADD COLUMN     "sourceTaskId" TEXT;

-- AlterTable
ALTER TABLE "AccountActivity" ADD COLUMN     "sourceTaskId" TEXT;

-- AlterTable
ALTER TABLE "PlanEntry" ADD COLUMN     "completedAt" TIMESTAMP(3);

-- BACKFILL 1. "dueDate" is what the dashboard counted a done planner meeting by until now, so copying
-- it keeps every historical figure where it was. A done entry with no due date stays NULL and, as
-- before, is counted in no period.
UPDATE "PlanEntry" SET "completedAt" = "dueDate"
WHERE "done" AND "completedAt" IS NULL AND "dueDate" IS NOT NULL;

-- BACKFILL 2. Link the meetings that ticking has already logged, so un-ticking one of those tasks
-- removes its row and re-ticking does not add a second.
--
-- ONLY WHERE THE PAIR IS UNAMBIGUOUS, because a wrong link would let an un-tick delete somebody's
-- hand-written record: exactly one done MEETING task and exactly one MEETING activity with that title
-- on the same parent, and the activity must look like one a tick wrote (no outcome, stamped when it
-- was inserted, not older than the task). Everything else keeps a NULL link and is never removed.
WITH "t" AS (
    SELECT MIN("id") AS "id", "leadId", "title", MIN("createdAt") AS "createdAt"
    FROM "Task"
    WHERE "done" AND "kind" = 'MEETING'
    GROUP BY "leadId", "title"
    HAVING COUNT(*) = 1
), "a" AS (
    SELECT MIN("id") AS "id", "leadId", "body"
    FROM "Activity"
    WHERE "kind" = 'MEETING'
    GROUP BY "leadId", "body"
    HAVING COUNT(*) = 1
)
UPDATE "Activity" AS act
SET "sourceTaskId" = t."id"
FROM "t" AS t
JOIN "a" AS a ON a."leadId" = t."leadId" AND a."body" = t."title"
WHERE act."id" = a."id"
  AND act."outcome" IS NULL
  AND act."createdAt" >= t."createdAt"
  AND abs(extract(epoch FROM act."occurredAt" - act."createdAt")) < 60;

WITH "t" AS (
    SELECT MIN("id") AS "id", "accountId", "title", MIN("createdAt") AS "createdAt"
    FROM "AccountTask"
    WHERE "done" AND "kind" = 'MEETING'
    GROUP BY "accountId", "title"
    HAVING COUNT(*) = 1
), "a" AS (
    SELECT MIN("id") AS "id", "accountId", "body"
    FROM "AccountActivity"
    WHERE "kind" = 'MEETING'
    GROUP BY "accountId", "body"
    HAVING COUNT(*) = 1
)
UPDATE "AccountActivity" AS act
SET "sourceTaskId" = t."id"
FROM "t" AS t
JOIN "a" AS a ON a."accountId" = t."accountId" AND a."body" = t."title"
WHERE act."id" = a."id"
  AND act."outcome" IS NULL
  AND act."createdAt" >= t."createdAt"
  AND abs(extract(epoch FROM act."occurredAt" - act."createdAt")) < 60;

-- CreateIndex
-- UNIQUE: a task logs its meeting once. Postgres treats NULLs as distinct, so hand-logged rows (no
-- link) are unconstrained.
CREATE UNIQUE INDEX "Activity_sourceTaskId_key" ON "Activity"("sourceTaskId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountActivity_sourceTaskId_key" ON "AccountActivity"("sourceTaskId");

-- CreateIndex
CREATE INDEX "PlanEntry_companyId_completedAt_idx" ON "PlanEntry"("companyId", "completedAt");

-- AddForeignKey
-- SET NULL: deleting a task keeps the record that the meeting happened.
ALTER TABLE "Activity" ADD CONSTRAINT "Activity_sourceTaskId_fkey" FOREIGN KEY ("sourceTaskId") REFERENCES "Task"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountActivity" ADD CONSTRAINT "AccountActivity_sourceTaskId_fkey" FOREIGN KEY ("sourceTaskId") REFERENCES "AccountTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
