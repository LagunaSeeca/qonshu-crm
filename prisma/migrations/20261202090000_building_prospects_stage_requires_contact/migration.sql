-- Building prospecting: a per-user register of buildings to approach ("Prospect") with a log of
-- outreach attempts ("ProspectAttempt"), plus two changes to existing tables that the promote-to-lead
-- flow needs: "Lead"."contactName" becomes nullable and "Stage" gains "requiresContact".
--
-- ADDITIVE, EXCEPT ONE RELAXATION. Two enums and two tables are new; one column is added; one
-- NOT NULL constraint is dropped. Nothing is dropped, renamed, retyped or deleted: NO DATA LOSS.
-- The only data written is the "requiresContact" backfill below (an UPDATE of "Stage" flags, which
-- is reversible by setting the column back to false).
--
-- SAFE TO APPLY BEFORE THE NEW CODE DEPLOYS (the order this repo uses: migrate first, then Vercel).
-- The running production build selects named columns through the Prisma client, so a column or
-- table it has never heard of is neither read nor written; "requiresContact" has a DEFAULT, so its
-- Stage INSERTs (which name no such column) keep succeeding. Dropping NOT NULL on
-- "Lead"."contactName" cannot break it either: that build only ever WRITES a value to the column
-- (its create/update always supply one), and a constraint that forbids NULL being relaxed cannot
-- reject a non-NULL write. Nothing yet stores a NULL there, so its reads still return strings.
-- CAVEAT FOR ROLLBACK: once the NEW code is live and a lead has been saved without a contact name,
-- rolling the app back to the old build would read NULL into a non-nullable field. Roll back the
-- code only before such leads exist, or fill the column first.
--
-- EXPLICIT BEGIN/COMMIT. Prisma Migrate does NOT wrap a migration file in a transaction (see
-- 20261030120000_org_teams_building_claim_partner_audit, left half-applied). Postgres has
-- transactional DDL, so this is all-or-nothing and a failed run can simply be retried.
--
-- LOCKING. DROP NOT NULL and ADD COLUMN with a constant default are catalog-only; the backfill is an
-- UPDATE of a few dozen "Stage" rows. The new tables are empty and unreferenced.

BEGIN;

-- CreateEnum
-- CREATE TYPE is legal inside a transaction (ALTER TYPE ... ADD VALUE is the one that is not), and
-- nothing below uses a value of either enum in a statement, so no commit boundary is needed.
CREATE TYPE "ProspectChannel" AS ENUM ('CALL', 'SMS', 'EMAIL', 'VISIT');

-- CreateEnum
CREATE TYPE "ProspectOutcome" AS ENUM ('NO_ANSWER', 'REACHED', 'CALL_BACK', 'MEETING_ARRANGED', 'NOT_INTERESTED', 'WRONG_CONTACT');

-- AlterTable
-- Contact name becomes optional at creation. Dropping NOT NULL is metadata-only (no rewrite, no
-- scan). The rule "contact name AND phone are required to enter a qualified stage" lives in the lead
-- service, keyed off "Stage"."requiresContact" below, NOT in the schema.
ALTER TABLE "Lead" ALTER COLUMN "contactName" DROP NOT NULL;

-- AlterTable
-- A constant default is catalog-only on Postgres 11+, so no table rewrite. A flag on the stage and
-- not a check on the NAME "Qualified": stages are per-team and renameable.
ALTER TABLE "Stage" ADD COLUMN     "requiresContact" boolean NOT NULL DEFAULT false;

-- BACKFILL. Per team (and, separately, for the org-level template rows where "teamId" IS NULL, so
-- future teams inherit it): find the lowest "order" of a stage named 'qualified' (case-insensitive,
-- trimmed). Every stage of that team at or after that order is flagged, EXCEPT LOST stages, and a
-- WON stage is always at or after it in a sane pipeline. A team with NO stage called Qualified
-- gets nothing flagged (the INNER JOIN drops it), so the rule stays off until an admin ticks it.
-- Idempotent: it only ever sets true, and the column was just created as false everywhere.
WITH "threshold" AS (
    SELECT "companyId", "teamId", MIN("order") AS "qualifiedOrder"
    FROM "Stage"
    WHERE lower(btrim("name")) = 'qualified'
    GROUP BY "companyId", "teamId"
)
UPDATE "Stage" AS s
SET "requiresContact" = true
FROM "threshold" AS t
WHERE s."companyId" = t."companyId"
  AND s."teamId" IS NOT DISTINCT FROM t."teamId"
  AND s."type" <> 'LOST'
  AND (s."type" = 'WON' OR s."order" >= t."qualifiedOrder");

-- CreateTable
-- "teamId" / "ownerId" are the row's visibility, NOT NULL and RESTRICT like "Lead" / "PlanEntry": a
-- dangling value would be work in nobody's scope. "areaKey" / "buildingKey" are normalizeBuildingName
-- of the free-text columns, recomputed by the app. There is deliberately NO status column: it is
-- computed at read time from "promotedLeadId" plus the latest attempt.
CREATE TABLE "Prospect" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "area" TEXT NOT NULL,
    "areaKey" TEXT NOT NULL,
    "buildingName" TEXT NOT NULL,
    "buildingKey" TEXT NOT NULL,
    "address" TEXT,
    "contactName" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "notes" TEXT,
    "promotedLeadId" TEXT,
    "promotedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Prospect_pkey" PRIMARY KEY ("id")
);

-- CreateTable
-- "authorId" is a bare user id with NO foreign key, like "Task"."assigneeId": deleting a user must
-- not be blocked by, nor cascade through, their outreach history.
CREATE TABLE "ProspectAttempt" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "prospectId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "channel" "ProspectChannel" NOT NULL,
    "outcome" "ProspectOutcome" NOT NULL,
    "note" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProspectAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Prospect_promotedLeadId_key" ON "Prospect"("promotedLeadId");

-- CreateIndex
-- The "a colleague is also working this" lookup.
CREATE INDEX "Prospect_companyId_buildingKey_idx" ON "Prospect"("companyId", "buildingKey");

-- CreateIndex
CREATE INDEX "Prospect_companyId_ownerId_areaKey_idx" ON "Prospect"("companyId", "ownerId", "areaKey");

-- CreateIndex
-- No self-duplicates; colleagues MAY hold the same building (deliberate, unlike "Lead").
CREATE UNIQUE INDEX "Prospect_companyId_ownerId_buildingKey_key" ON "Prospect"("companyId", "ownerId", "buildingKey");

-- CreateIndex
CREATE INDEX "ProspectAttempt_companyId_prospectId_idx" ON "ProspectAttempt"("companyId", "prospectId");

-- AddForeignKey
ALTER TABLE "Prospect" ADD CONSTRAINT "Prospect_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Prospect" ADD CONSTRAINT "Prospect_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Prospect" ADD CONSTRAINT "Prospect_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
-- SET NULL: deleting a lead un-promotes the prospect rather than blocking or deleting it.
ALTER TABLE "Prospect" ADD CONSTRAINT "Prospect_promotedLeadId_fkey" FOREIGN KEY ("promotedLeadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectAttempt" ADD CONSTRAINT "ProspectAttempt_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectAttempt" ADD CONSTRAINT "ProspectAttempt_prospectId_fkey" FOREIGN KEY ("prospectId") REFERENCES "Prospect"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
