-- Building planning rework: a "ProspectPlan" (a named plan over an area and a date range) that
-- groups Prospects, plus building detail columns on "Prospect".
--
-- PURELY ADDITIVE. One enum and one table are new; seven nullable columns are added to "Prospect".
-- Nothing is dropped, renamed, retyped, backfilled or deleted: NO DATA LOSS, NO BACKFILL. Every
-- existing "Prospect" row simply has NULL in the new columns.
--
-- SAFE TO APPLY BEFORE THE NEW CODE DEPLOYS (the order this repo uses: migrate first, then Vercel).
-- The running production build selects and writes named "Prospect" columns through the Prisma
-- client, so a column, table or enum it has never heard of is neither read nor written. Every new
-- column is NULLABLE with no default, so its INSERTs (which name none of them) keep succeeding and
-- no existing constraint is tightened. "ProspectPlan" is new and unreferenced by the old build.
-- ROLLBACK: the old build keeps working against the migrated schema; the changes can be reverted by
-- dropping the new columns, table and type (only discarding data written by the new code).
--
-- "startDate"/"endDate" on "ProspectPlan" are nullable in the DB on purpose; the application
-- (zod) requires them. That keeps the migration additive and lets a dateless plan exist later
-- without another migration.
--
-- EXPLICIT BEGIN/COMMIT. Prisma Migrate does NOT wrap a migration file in a transaction (see
-- 20261030120000_org_teams_building_claim_partner_audit, left half-applied). Postgres has
-- transactional DDL, so this is all-or-nothing and a failed run can simply be retried.
--
-- LOCKING. ADD COLUMN with no default is catalog-only (no rewrite). The FK on "Prospect"."planId"
-- is validated against an all-NULL column and a brand-new empty table, and takes a brief SHARE ROW
-- EXCLUSIVE lock on "Prospect" and "ProspectPlan". The new index is built on the small "Prospect"
-- table inside the transaction; its write lock is momentary at this size.

BEGIN;

-- CreateEnum
-- CREATE TYPE is legal inside a transaction (ALTER TYPE ... ADD VALUE is the one that is not), and
-- no statement below uses a value of the enum, so no commit boundary is needed. Safe for the old
-- build: nothing references the type until the new column below, which is nullable.
CREATE TYPE "ProspectBuildingType" AS ENUM ('BUSINESS', 'RESIDENTIAL');

-- CreateTable
-- "teamId" / "ownerId" are the row's visibility, NOT NULL and RESTRICT like "Prospect" / "Lead": a
-- dangling value would be work in nobody's scope. Safe: a new empty table the old build never queries.
CREATE TABLE "ProspectPlan" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "areaName" TEXT,
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProspectPlan_pkey" PRIMARY KEY ("id")
);

-- AlterTable
-- All nullable, no default: catalog-only, no rewrite, and no INSERT from the old build can fail.
-- "dueDate" is the contact/visit-by date and replaces the old per-building From/To.
ALTER TABLE "Prospect"
    ADD COLUMN     "buildingType" "ProspectBuildingType",
    ADD COLUMN     "street" TEXT,
    ADD COLUMN     "floors" INTEGER,
    ADD COLUMN     "units" INTEGER,
    ADD COLUMN     "sourceUrl" TEXT,
    ADD COLUMN     "dueDate" TIMESTAMP(3),
    ADD COLUMN     "planId" TEXT;

-- CreateIndex
-- Safe: purely additive read path; costs the old build only negligible write maintenance.
CREATE INDEX "ProspectPlan_companyId_ownerId_idx" ON "ProspectPlan"("companyId", "ownerId");

-- CreateIndex
CREATE INDEX "Prospect_companyId_planId_idx" ON "Prospect"("companyId", "planId");

-- AddForeignKey
ALTER TABLE "ProspectPlan" ADD CONSTRAINT "ProspectPlan_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectPlan" ADD CONSTRAINT "ProspectPlan_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProspectPlan" ADD CONSTRAINT "ProspectPlan_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
-- SET NULL: deleting a plan un-groups its prospects rather than blocking or deleting them. Safe: the
-- column is all NULL and the old build never writes it, so the constraint can never reject its writes.
ALTER TABLE "Prospect" ADD CONSTRAINT "Prospect_planId_fkey" FOREIGN KEY ("planId") REFERENCES "ProspectPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
