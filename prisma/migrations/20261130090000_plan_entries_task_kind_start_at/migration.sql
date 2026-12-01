-- My Work planner: a kind, a start time and a free-text note on the two existing to-do tables, and a
-- new PlanEntry table for the FREE-STANDING entries that have no lead and no account at all.
--
-- NOTES arrived after the first draft of this file and were folded into it rather than shipped as a
-- second migration, because nothing but local dev/test had applied it yet (nothing deployed). The
-- column is nullable text on all three tables with NO default: absent and empty are the same fact
-- ("no note"), and NULL is the honest spelling of that.
--
-- ADDITIVE ONLY. No column is dropped, renamed, retyped or narrowed; nothing is deleted; there is
-- NO BACKFILL. The one default that exists ('TASK') is already the correct value for every
-- pre-existing row, because the planner did not exist when those rows were written: they are plain
-- to-dos, which is exactly what TASK means. Writing an UPDATE to set what the default already says
-- would be a full table rewrite for no change in meaning.
--
-- SAFE TO APPLY BEFORE THE NEW CODE DEPLOYS, which is the order this repo uses (see
-- memory/deployment: migrate first, then Vercel). The running production build selects named
-- columns through the Prisma client, so a column it has never heard of is not read and not written;
-- "kind" has a DEFAULT and "startAt" / "notes" are NULL-able, so the INSERTs the old build still issues (which
-- name neither column) keep succeeding. "PlanEntry" is a brand-new table with no reader at all. So
-- the window between this migration and the deploy is a no-op, and a ROLLBACK of the app code to
-- the previous build stays live against this schema.
--
-- EXPLICIT BEGIN/COMMIT. Prisma Migrate does NOT wrap a migration file in a transaction, and this
-- repo has the scar to prove what that costs: 20261030120000_org_teams_building_claim_partner_audit
-- was left HALF-APPLIED. Without the wrapper, a failure on any statement below (a lock timeout on
-- a busy "Task" is the realistic one) would leave the CREATE TYPE committed and the retry would die
-- on 'type "TaskKind" already exists'. Postgres has transactional DDL; this makes it all-or-nothing.
--
-- LOCKING. The six ADD COLUMNs are metadata-only on Postgres 11+ (a CONSTANT default is recorded
-- in the catalog instead of rewriting the heap, and a nullable column needs no default at all), so
-- neither table is rewritten. The two CREATE INDEXes on the existing tables are NOT run
-- CONCURRENTLY, because CONCURRENTLY is illegal inside a transaction block and the all-or-nothing
-- property above is worth more here: they take a SHARE lock that blocks WRITES to "Task" /
-- "AccountTask" (reads continue) for the length of the build. On Qonshu's row counts that is
-- sub-second. If "Task" has grown large by the time this reaches production, drop those two
-- statements from this file and run them separately as CREATE INDEX CONCURRENTLY outside any
-- transaction -- the indexes are a performance change only and the feature is correct without them.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. The kind of planned item
-- ---------------------------------------------------------------------------

-- CreateEnum
-- Deliberately NOT a reuse of "ActivityKind": that type carries NOTE and STAGE_CHANGE, which are
-- log-only facts and cannot be scheduled. Created in this file (not a separate one) because no
-- statement below uses a value of it in a CHECK or a backfill -- the only uses are a column DEFAULT
-- and a column type, both of which Postgres accepts for a type created in the same transaction.
-- (The rule that bit 20261124090100 is about ALTER TYPE ... ADD VALUE, not CREATE TYPE.)
CREATE TYPE "TaskKind" AS ENUM ('TASK', 'CALL', 'MEETING', 'EMAIL');

-- AlterTable
-- "kind" NOT NULL DEFAULT 'TASK': every existing row is a plain to-do, so the default IS the
-- backfill and no table scan happens. "startAt" is the START of the time box; "dueDate" remains the
-- END and remains the only column overdue is computed from -- there is deliberately no status
-- column and no stored "deadline passed" flag anywhere in this migration.
-- "notes" is the optional free-text note from the plan form (the API caps it at 2000 characters;
-- the column is plain TEXT, so that cap lives in the route's schema and not as a CHECK here).
ALTER TABLE "Task" ADD COLUMN     "kind" "TaskKind" NOT NULL DEFAULT 'TASK',
ADD COLUMN     "startAt" TIMESTAMP(3),
ADD COLUMN     "notes" TEXT;

-- AlterTable
ALTER TABLE "AccountTask" ADD COLUMN     "kind" "TaskKind" NOT NULL DEFAULT 'TASK',
ADD COLUMN     "startAt" TIMESTAMP(3),
ADD COLUMN     "notes" TEXT;

-- CreateIndex
-- Serves the dashboard's two counts per table (companyId + done = false, and the same plus
-- dueDate < :to) and the due-date-ordered My Work read. The existing
-- ("companyId", "leadId") / ("companyId", "accountId") indexes cannot: neither "done" nor
-- "dueDate" is in them, so those counts scan every row of the company's tasks.
CREATE INDEX "Task_companyId_done_dueDate_idx" ON "Task"("companyId", "done", "dueDate");
CREATE INDEX "AccountTask_companyId_done_dueDate_idx" ON "AccountTask"("companyId", "done", "dueDate");

-- ---------------------------------------------------------------------------
-- 2. PlanEntry: the free-standing entries
-- ---------------------------------------------------------------------------

-- CreateTable
-- SELF-AUTHORIZING ROWS. A Task is authorized by its parent Lead and an AccountTask by its parent
-- Account; this row has neither parent, so ("companyId", "teamId", "ownerId") are what place it in
-- a scope -- the same three columns, with the same meanings, that leadScopeWhere already returns,
-- so it is read under the existing scope rule rather than a new one.
--
-- All three are NOT NULL and that is the point: a nullable scope column is a row that matches a
-- filter it should not, or no filter at all. There is no "global" plan entry.
CREATE TABLE "PlanEntry" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "kind" "TaskKind" NOT NULL DEFAULT 'TASK',
    "startAt" TIMESTAMP(3),
    "dueDate" TIMESTAMP(3),
    "notes" TEXT,
    "done" BOOLEAN NOT NULL DEFAULT false,
    -- Bare user id with NO foreign key, the same convention as "Task"."assigneeId" and
    -- "OnboardingStep"."assigneeId": deleting a user must never be blocked by, nor cascade through,
    -- somebody's to-do list. The assignment is cleaned up in application code, as it already is for
    -- tasks (leads.ts clearUnseeableAssignees).
    "assigneeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
-- ("companyId", "teamId")     a team admin's / super admin's read
-- ("companyId", "ownerId")    a MEMBER's read (leadScopeWhere adds ownerId for that role)
-- ("companyId", "assigneeId") "assigned to me" in My Work
-- ("companyId", "done", "dueDate") the open/overdue counts and the due-date ordering
CREATE INDEX "PlanEntry_companyId_teamId_idx" ON "PlanEntry"("companyId", "teamId");
CREATE INDEX "PlanEntry_companyId_ownerId_idx" ON "PlanEntry"("companyId", "ownerId");
CREATE INDEX "PlanEntry_companyId_assigneeId_idx" ON "PlanEntry"("companyId", "assigneeId");
CREATE INDEX "PlanEntry_companyId_done_dueDate_idx" ON "PlanEntry"("companyId", "done", "dueDate");

-- AddForeignKey
-- company CASCADE, matching every other tenant table: deleting a company takes its data with it.
ALTER TABLE "PlanEntry" ADD CONSTRAINT "PlanEntry_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- team / owner RESTRICT, matching "Lead"."teamId" / "Lead"."ownerId". These two are not decoration:
-- they are the row's visibility, so a dangling value would be an entry in NOBODY's scope -- work
-- silently lost rather than reassigned. RESTRICT forces the delete path to re-home the entries
-- first, which is the same contract leads already have.
ALTER TABLE "PlanEntry" ADD CONSTRAINT "PlanEntry_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PlanEntry" ADD CONSTRAINT "PlanEntry_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
